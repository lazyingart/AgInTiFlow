import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import {
  createTestOnlyIntegrationAnalysisSessionService,
  serializeIntegrationAnalysisStateForPersistence,
} from "../src/integration-analysis-session-service.js";
import { assertAnalysisPrelistenRecoveryProof, INTEGRATION_ANALYSIS_PRELISTEN_RECOVERY_SCHEMA_VERSION } from "../src/integration-api.js";
import { createFileIntegrationIdempotencyStore } from "../src/integration-idempotency-store.js";
import { contractDigest } from "../src/integration-policy.js";
import { INTEGRATION_ANALYSIS_STATE_PERSISTENCE_MODES as MODES } from "../src/integration-analysis-state-persistence.js";
import { validatePaperCheckpoint, PAPER_RECOVERY_ATTEMPTS } from "../src/integration-paper-checkpoint.js";
import { createPaperHttpWorker } from "./fixtures/paper-worker.js";
import { paperRecoveryRunner } from "./fixtures/paper-recovery-runner.js";

const owner = { principalId: "paper-recovery-owner", browserSessionId: "a".repeat(64) };

async function persisted(stateRoot) {
  const dirs = await fs.readdir(path.join(stateRoot, "scopes"));
  assert.equal(dirs.length, 1);
  return JSON.parse(await fs.readFile(path.join(stateRoot, "scopes", dirs[0], "state.json"), "utf8")).state;
}

async function crashAt(t, config) {
  const child = fork(new URL("./fixtures/paper-recovery-child.js", import.meta.url), [], {
    stdio: ["ignore", "ignore", "pipe", "ipc"], env: {},
  });
  let stderr = "";
  child.stderr.on("data", chunk => { stderr += chunk; });
  const exited = once(child, "exit");
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); await exited; });
  const messages = [];
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`fixture checkpoint timed out: ${stderr}`)), 10000);
    const finish = error => { clearTimeout(timer); error ? reject(error) : resolve(); };
    child.on("message", message => {
      messages.push(message);
      if (message.error) finish(new Error(message.error));
      else if (message.stage === config.stopAt) finish();
    });
    child.once("error", finish);
    child.once("exit", (code, signal) => finish(new Error(`child exited ${code}/${signal}: ${stderr}`)));
    child.send({ owner, ...config });
  });
  child.kill("SIGKILL");
  const [, signal] = await exited;
  assert.equal(signal, "SIGKILL");
  // Accelerate only the dead fixture lock's 60-second age threshold. Its actual
  // PID/boot identity and every durable run/worker byte remain untouched.
  const lockPath = path.join(config.stateRoot, ".analysis-session-owner.lock", "owner.json");
  const lock = JSON.parse(await fs.readFile(lockPath, "utf8"));
  assert.equal(lock.pid, child.pid);
  lock.acquiredAt = "2000-01-01T00:00:00.000Z";
  await fs.writeFile(lockPath, JSON.stringify(lock), { mode: 0o600 });
  return messages;
}

async function open(t, worker, stateRoot, options = {}) {
  const client = worker.client();
  const runner = paperRecoveryRunner(client, options);
  const service = createTestOnlyIntegrationAnalysisSessionService({ stateRoot, analysisRunner: runner,
    fileWorkerClient: client, fileWorkerEnabled: true, searchEnabled: true, statePersistenceMode: MODES.nativeV3 });
  // Registered after worker cleanup by node:test; close explicitly in tests too.
  t.after(() => service.close({ mode: "abort" }));
  const proof = await service.recoverBeforeListen();
  return { service, runner, proof };
}

for (const stopAt of ["before-download", "after-issue", "after-import", "after-commit", "after-final-callback"]) {
  test(`process loss ${stopAt} resumes the same selected PDF and run`, async t => {
    const worker = await createPaperHttpWorker(t);
    const stateRoot = path.join(worker.parent, "analysis");
    await crashAt(t, { stateRoot, endpoint: `http://127.0.0.1:${worker.port}`, stopAt });
    const before = await persisted(stateRoot);
    const original = before.runs[0];
    const { service, runner, proof } = await open(t, worker, stateRoot);
    assert.equal(proof.rescheduledPaperRuns, 1);
    assert.equal(proof.nonterminalRunsRecovered, 0, "queued work is not completed work");
    await service.waitForIdle();
    const state = await persisted(stateRoot);
    assert.equal(state.runs.length, 1);
    const run = state.runs[0];
    assert.equal(run.id, original.id);
    assert.equal(run.startedAt, original.startedAt);
    assert.equal(run.status, "completed", JSON.stringify(run.error));
    assert.equal(run.paperPlannerCheckpoint.recoveryAttempts, 1);
    assert.equal(run.paperPlannerCheckpoint.completionText, run.output);
    const completed = run.events.filter(event => event.type === "tool.completed");
    assert(completed.some(event => event.payload.callId === "source-paper-1-recovery-1"));
    assert.deepEqual(run.paperAcquisitionIntent.selection, original.paperAcquisitionIntent.selection);
    if (original.paperAcquisitionIntent.issued) assert.deepEqual(run.paperAcquisitionIntent.issued, original.paperAcquisitionIntent.issued);
    assert.equal(runner.resumed.length, 1);
    assert.equal(runner.resumed[0].selection.sourceArtifactId, original.paperPlannerCheckpoint.selection.sourceArtifactId);
    assert.equal(state.artifacts.filter(item => item.kind === "file").length, 1);
    assert.equal(state.documentCommitIntents.length, 1);
    assert(state.documentCommitIntents.every(intent => intent.status === "committed" && intent.eventsPublished));
    assert.equal(state.threads[0].messages.filter(message => message.role === "assistant").length, 1);
    await assert.rejects(service.getRunStatus({ runId: run.id }, { ...owner, principalId: "other-owner" }));
    await assert.rejects(service.getRunStatus({ runId: run.id }, { ...owner, browserSessionId: "b".repeat(64) }));
    const artifacts = (await service.listArtifacts({ runId: run.id }, owner)).artifacts;
    assert.equal(artifacts.filter(item => item.kind === "file").length, 1);
    await service.close({ mode: "wait" });
    const reopened = await open(t, worker, stateRoot);
    await reopened.service.waitForIdle();
    assert.equal(reopened.runner.resumed.length, 0, "completed work never replays");
    await reopened.service.close({ mode: "wait" });
  });
}

test("continuation interrupted after paper commit stays incomplete", async t => {
  const worker = await createPaperHttpWorker(t);
  const stateRoot = path.join(worker.parent, "analysis");
  await crashAt(t, { stateRoot, endpoint: `http://127.0.0.1:${worker.port}`, stopAt: "continuation", additionalOutputs: true });
  const { service, runner } = await open(t, worker, stateRoot, { additionalOutputs: true });
  await service.waitForIdle();
  const state = await persisted(stateRoot);
  assert.equal(state.runs[0].status, "failed");
  assert.equal(state.runs[0].error.code, "RUN_INTERRUPTED");
  assert.equal(state.runs[0].paperPlannerCheckpoint.completionText, null);
  assert.equal(runner.resumed.length, 0, "uncheckpointed follow-on work must not repeat");
  assert.equal(state.artifacts.filter(item => item.kind === "file").length, 1);
  await service.close({ mode: "wait" });
});

test("paper continuation failure and callback disagreement are not promoted to success", async t => {
  const worker = await createPaperHttpWorker(t);
  for (const options of [{ additionalOutputs: true, failContinuation: true }, { disagreeAfterFinal: true }]) {
    const stateRoot = path.join(worker.parent, options.failContinuation ? "failed" : "disagreed");
    const { service } = await open(t, worker, stateRoot, options);
    const { thread } = await service.createThread({ title: "Completion boundary" }, owner);
    const { run } = await service.startRun({ threadId: thread.id, input: { text: "Find the source paper PDF.", search: { mode: "papers", limit: 2 } } }, owner);
    await service.waitForIdle();
    await service.getRunStatus({ runId: run.id }, owner);
    const state = await persisted(stateRoot);
    assert.equal(state.runs[0].status, "failed");
    assert.equal(state.runs[0].paperPlannerCheckpoint.completionText, null);
    assert.equal(state.threads[0].messages.filter(message => message.role === "assistant").length, 0);
    await service.close({ mode: "wait" });
  }
});

test("automatic process recovery has a durable two-restart budget", async t => {
  const worker = await createPaperHttpWorker(t);
  const stateRoot = path.join(worker.parent, "analysis");
  const config = { stateRoot, endpoint: `http://127.0.0.1:${worker.port}`, stopAt: "before-download" };
  await crashAt(t, config);
  for (let attempt = 1; attempt <= PAPER_RECOVERY_ATTEMPTS; attempt += 1) {
    await crashAt(t, { ...config, restart: true });
    assert.equal((await persisted(stateRoot)).runs[0].paperPlannerCheckpoint.recoveryAttempts, attempt);
  }
  const { service, runner } = await open(t, worker, stateRoot);
  await service.waitForIdle();
  assert.equal(runner.resumed.length, 0);
  const exhausted = (await persisted(stateRoot)).runs[0];
  assert.equal(exhausted.status, "failed");
  assert.equal(exhausted.error.code, "RUN_INTERRUPTED");
  assert.equal(exhausted.paperPlannerCheckpoint.recoveryAttempts, PAPER_RECOVERY_ATTEMPTS);
  await service.close({ mode: "wait" });
});

test("checkpoint has a bounded exact schema", async t => {
  const worker = await createPaperHttpWorker(t);
  const stateRoot = path.join(worker.parent, "analysis");
  await crashAt(t, { stateRoot, endpoint: `http://127.0.0.1:${worker.port}`, stopAt: "before-download" });
  const checkpoint = (await persisted(stateRoot)).runs[0].paperPlannerCheckpoint;
  assert.deepEqual(validatePaperCheckpoint(checkpoint), checkpoint);
  for (const patch of [{ recoveryAttempts: 3 }, { token: "not-a-state-field" }, { report: "x".repeat(16385) }, { continuationStarted: 1 }]) {
    assert.throws(() => validatePaperCheckpoint({ ...checkpoint, ...patch }));
  }
});

async function checkRouterRecoveryProof(opened, parent) {
  const store = createFileIntegrationIdempotencyStore({ rootDir: path.join(parent, "idempotency") });
  const idempotencyRecovery = await store.recoverBeforeListen();
  const signed = fields => Object.freeze({ ...fields, digest: contractDigest(fields) });
  function check(stateRecovery, service) {
    const proof = signed({ schemaVersion: INTEGRATION_ANALYSIS_PRELISTEN_RECOVERY_SCHEMA_VERSION, owner: "aginti",
      beforeListen: true, listenerCreatedBeforeRecovery: false, statePersistenceMode: stateRecovery.statePersistenceMode,
      stateRecovery, idempotencyRecovery, bounded: true, timeoutMs: 1000 });
    assert.equal(assertAnalysisPrelistenRecoveryProof(proof, service, store), proof);
  }
  check(opened.proof, opened.service); // 16 admitted and 4 deferred in the native scan below.

  // Exercise accounting independently of integrity and inter-object identity.
  // Give every synthetic case its own valid digest and matching owner reference.
  const { digest, rescheduledPaperRuns, deferredPaperRuns, ...ordinary } = opened.proof;
  function checkFields(fields) {
    const state = signed(fields);
    check(state, { getStartupRecoveryProof: () => state });
  }
  const mixed = { ...ordinary, nonterminalRunsRecovered: 2, nonterminalRunsRemaining: 18,
    pendingDocumentIntentsObserved: 3, deferredOptionalDocumentRuns: 1,
    rescheduledPaperRuns, deferredPaperRuns: 1 };
  checkFields(mixed);
  checkFields({ ...ordinary, nonterminalRunsRemaining: 0, nonterminalRunsRecovered: 20 });
  const compatible = { ...ordinary, statePersistenceMode: MODES.r67CompatibleV2, performed: false, scopeCount: null,
    nonterminalRunsObserved: null, nonterminalRunsRecovered: 0, nonterminalRunsRemaining: null,
    deferredOptionalDocumentRuns: null, pendingDocumentIntentsObserved: null, recoveryScopeDigests: Object.freeze([]) };
  checkFields(compatible);
  for (const invalid of [
    { ...ordinary, rescheduledPaperRuns }, { ...ordinary, deferredPaperRuns },
    { ...mixed, rescheduledPaperRuns: 0, deferredPaperRuns: 0 },
    { ...mixed, rescheduledPaperRuns: -1 }, { ...mixed, deferredPaperRuns: 1.5 }, { ...mixed, deferredPaperRuns: "1" },
    { ...mixed, nonterminalRunsRemaining: 17 }, { ...mixed, nonterminalRunsRecovered: 3 },
    { ...mixed, pendingDocumentIntentsObserved: 0 }, { ...mixed, pendingDocumentIntentsObserved: 21 },
    { ...mixed, unexpectedCount: 0 }, { ...compatible, rescheduledPaperRuns, deferredPaperRuns },
  ]) {
    assert.throws(() => checkFields(invalid), { code: "AGENT_UNAVAILABLE" });
  }
}

test("startup shares the bounded queue, drains deferred owners, and honors queued cancellation", async t => {
  const worker = await createPaperHttpWorker(t);
  const stateRoot = path.join(worker.parent, "combined");
  const scopesRoot = path.join(stateRoot, "scopes");
  await fs.mkdir(scopesRoot, { recursive: true, mode: 0o700 });
  await fs.chmod(stateRoot, 0o700);
  // Twenty independent real interrupted scopes; combine only their immutable
  // fixture scope directories. Live-state roots/locks are never involved.
  for (let index = 0; index < 20; index += 1) {
    const sourceRoot = path.join(worker.parent, `owner-${index}`);
    await crashAt(t, { stateRoot: sourceRoot, endpoint: `http://127.0.0.1:${worker.port}`,
      stopAt: "before-download", owner: { ...owner, principalId: `${owner.principalId}-${index}` } });
    for (const dir of await fs.readdir(path.join(sourceRoot, "scopes"))) {
      await fs.cp(path.join(sourceRoot, "scopes", dir), path.join(scopesRoot, dir), { recursive: true });
    }
  }
  let release;
  const held = new Promise(resolve => { release = resolve; });
  let running = 0;
  let peak = 0;
  let service;
  try {
    const opened = await open(t, worker, stateRoot, { stage: async name => {
      if (name !== "before-download") return;
      running += 1;
      peak = Math.max(peak, running);
      await held;
      running -= 1;
      throw new Error("fixture stops after queue admission; no network or model call");
    } });
    service = opened.service;
    assert.equal(opened.proof.rescheduledPaperRuns, 16);
    assert.equal(opened.proof.deferredPaperRuns, 4);
    assert.equal(opened.proof.nonterminalRunsRemaining, 20);
    await checkRouterRecoveryProof(opened, worker.parent);
    for (let attempt = 0; running < 2 && attempt < 200; attempt += 1) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(running, 2);
    // The first two admitted scopes hold the executors. The third is in the
    // bounded recovery queue and has the same public running status as before.
    const files = opened.proof.recoveryScopeDigests.map(dir => path.join(scopesRoot, dir, "state.json"));
    const queued = JSON.parse(await fs.readFile(files[2], "utf8")).state;
    const [waiting] = queued.runs;
    assert.equal(waiting.schedulingState, "running");
    assert.equal(waiting.paperPlannerCheckpoint.recoveryAttempts, 0);
    const publicRun = (await service.getRunStatus({ runId: waiting.id }, queued.scope)).run;
    assert.equal(publicRun.status, "running");
    assert.equal(Object.hasOwn(publicRun, "schedulingState"), false);
    const { thread } = await service.createThread({ title: "Admission at capacity" }, queued.scope);
    await assert.rejects(service.startRun({ threadId: thread.id, input: { text: "Wait for a slot." } }, queued.scope),
      { code: "ANALYSIS_QUEUE_SATURATED" });
    const cancelled = await service.cancelRun({ runId: waiting.id }, queued.scope);
    assert.equal(cancelled.run.status, "cancelled");
    release();
    await service.waitForIdle();
    assert.equal(peak, 2);
    assert.equal(opened.runner.resumed.length, 19);
    assert.equal(opened.runner.downloads.length, 0);
    const final = await Promise.all(files.map(async file => JSON.parse(await fs.readFile(file, "utf8")).state.runs[0]));
    assert.equal(final.filter(run => run.status === "cancelled").length, 1);
    assert.equal(final.filter(run => run.status === "failed").length, 19);
    for (const run of final) {
      assert.equal(run.paperPlannerCheckpoint.recoveryAttempts, run.id === waiting.id ? 0 : 1);
    }
  } finally {
    release();
    await service?.close({ mode: "wait" });
  }
});

test("aborted and timed-out startup leave the same paper recoverable on the next boot", async t => {
  const worker = await createPaperHttpWorker(t);
  const stateRoot = path.join(worker.parent, "combined");
  await fs.mkdir(path.join(stateRoot, "scopes"), { recursive: true, mode: 0o700 });
  await fs.chmod(stateRoot, 0o700);
  for (let index = 0; index < 2; index += 1) {
    const sourceRoot = path.join(worker.parent, `owner-${index}`);
    await crashAt(t, { stateRoot: sourceRoot, endpoint: `http://127.0.0.1:${worker.port}`, stopAt: "before-download",
      owner: { ...owner, principalId: `${owner.principalId}-${index}` } });
    for (const dir of await fs.readdir(path.join(sourceRoot, "scopes"))) {
      await fs.cp(path.join(sourceRoot, "scopes", dir), path.join(stateRoot, "scopes", dir), { recursive: true });
    }
  }
  const scopeDirs = (await fs.readdir(path.join(stateRoot, "scopes"))).sort();
  const firstFile = path.join(stateRoot, "scopes", scopeDirs[0], "state.json");
  const readFirst = async () => JSON.parse(await fs.readFile(firstFile, "utf8")).state;
  const [original] = (await readFirst()).runs;
  // The offline cross-version gate supplies an unpacked prior SDK.
  const previousPackage = process.env.AGINTI_TEST_PAPER_PREVIOUS_PACKAGE;
  const previousReader = previousPackage && await import(pathToFileURL(
    path.resolve(previousPackage, "src/integration-analysis-session-service.js")));
  for (const outage of ["abort", "timeout"]) {
    const client = worker.client();
    const runner = paperRecoveryRunner(client);
    let reachedSecond = false;
    const service = createTestOnlyIntegrationAnalysisSessionService({ stateRoot, analysisRunner: runner,
      fileWorkerClient: client, fileWorkerEnabled: true, searchEnabled: true, statePersistenceMode: MODES.nativeV3,
      beforeStartupRecoveryScope: async ({ index, signal }) => {
        if (index !== 1) return;
        reachedSecond = true;
        if (outage === "abort") throw new Error("fixture pre-listen failure");
        await once(signal, "abort");
      } });
    try {
      await assert.rejects(service.recoverBeforeListen({ timeoutMs: outage === "timeout" ? 1000 : 10000 }),
        outage === "timeout" ? { code: "ANALYSIS_STARTUP_RECOVERY_TIMEOUT" } : /fixture pre-listen failure/);
      assert(reachedSecond, "the first reservation was processed before the scan failed");
      await service.waitForIdle();
      assert.equal(runner.resumed.length, 0);
      assert.equal(runner.downloads.length, 0);
    } finally { await service.close({ mode: "wait" }); }
    const state = await readFirst();
    const [reserved] = state.runs;
    assert.equal(reserved.id, original.id);
    assert.equal(reserved.status, "running");
    assert.equal(reserved.schedulingState, "running");
    assert.deepEqual(reserved.paperPlannerCheckpoint, original.paperPlannerCheckpoint);
    if (previousReader) {
      const bytes = await fs.readFile(firstFile, "utf8");
      const old = previousReader.parseIntegrationAnalysisStateMigrationSource(bytes, state.scope);
      assert.deepEqual(old.state.runs[0], reserved);
    }
  }

  // Also exercise an old native envelope in which both reservations were
  // already charged. The real event history still contains only the initial run.
  const legacyRoot = path.join(worker.parent, "old-writer");
  const legacyFile = path.join(legacyRoot, "scopes", scopeDirs[0], "state.json");
  await fs.mkdir(path.dirname(legacyFile), { recursive: true, mode: 0o700 });
  const legacy = await readFirst();
  legacy.runs[0].schedulingState = "queued";
  legacy.runs[0].paperPlannerCheckpoint.recoveryAttempts = PAPER_RECOVERY_ATTEMPTS;
  await fs.writeFile(legacyFile, serializeIntegrationAnalysisStateForPersistence(legacy, legacy.scope, MODES.nativeV3),
    { mode: 0o600 });
  for (const root of [stateRoot, legacyRoot]) {
    const targetWorker = root === stateRoot ? worker : await createPaperHttpWorker(t);
    const { service, runner, proof } = await open(t, targetWorker, root);
    try {
      assert.equal(proof.rescheduledPaperRuns, root === stateRoot ? 2 : 1);
      await service.waitForIdle();
      assert.equal(runner.resumed.length, proof.rescheduledPaperRuns);
      const { runs, artifacts, threads } = JSON.parse(await fs.readFile(
        path.join(root, "scopes", scopeDirs[0], "state.json"), "utf8")).state;
      assert.equal(runs.length, 1);
      assert.equal(runs[0].id, original.id);
      assert.equal(runs[0].status, "completed", JSON.stringify(runs[0].error));
      assert.equal(runs[0].paperPlannerCheckpoint.recoveryAttempts, 1);
      assert.deepEqual(runs[0].paperPlannerCheckpoint.selection, original.paperPlannerCheckpoint.selection);
      assert.equal(artifacts.filter(item => item.kind === "file").length, 1);
      assert.equal(threads[0].messages.filter(message => message.role === "assistant").length, 1);
    } finally { await service.close({ mode: "wait" }); }
  }
});
