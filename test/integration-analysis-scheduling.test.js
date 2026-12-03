import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { INTEGRATION_ANALYSIS_PLANNER_SCHEMA_VERSION } from "../src/integration-analysis-planner.js";
import { createTestOnlyIntegrationAnalysisServerLifecycle } from "../src/integration-analysis-server.js";
import {
  createTestOnlyIntegrationAnalysisSessionService as open,
  integrationAnalysisStateScopeDigest,
} from "../src/integration-analysis-session-service.js";
import { FILE_WORKER_ROUTES } from "../src/integration-file-worker-contract.js";
import { paperRecoveryRunner } from "./fixtures/paper-recovery-runner.js";
import { createPaperHttpWorker } from "./fixtures/paper-worker.js";

const owner = { principalId: "principal-scheduler-paper", browserSessionId: "a".repeat(64) };
const other = { principalId: "principal-scheduler-chat", browserSessionId: "b".repeat(64) };
const missingId = "00000000-0000-4000-8000-000000000000";

async function reply(text, options) {
  const result = { schemaVersion: INTEGRATION_ANALYSIS_PLANNER_SCHEMA_VERSION, kind: "direct",
    text, toolCalls: 0, executionStatus: null, artifacts: [] };
  await options.onFinal(result);
  return result;
}

async function stateFor(root, scope) {
  const file = path.join(root, "scopes", integrationAnalysisStateScopeDigest(scope), "state.json");
  return JSON.parse(await fs.readFile(file, "utf8")).state;
}

test("an unacknowledged deletion fences its paper planner while other chats use both slots", { timeout: 15000 }, async t => {
  const worker = await createPaperHttpWorker(t);
  const seedRoot = path.join(worker.parent, "seed");
  const restartRoot = path.join(worker.parent, "restart");
  const checkpoint = Promise.withResolvers();
  const finishSeed = Promise.withResolvers();
  const deleteAck = Promise.withResolvers();
  const releaseAck = Promise.withResolvers();
  const started = Array.from({ length: 3 }, () => Promise.withResolvers());
  const proceed = Array.from({ length: 3 }, () => Promise.withResolvers());
  let stage = "setup";

  const client = worker.client((url, init) => {
    if (stage === "snapshot" && new URL(url).pathname === FILE_WORKER_ROUTES.delete) {
      throw new TypeError("synthetic deletion outage");
    }
    return fetch(url, init);
  });
  worker.server.server.prependListener("request", (req, res) => {
    if (stage !== "restored" || req.url !== FILE_WORKER_ROUTES.delete) return;
    const end = res.end.bind(res);
    res.end = (bytes, ...args) => {
      const ack = JSON.parse(bytes);
      if (ack.phase !== "commit") return end(bytes, ...args);
      deleteAck.resolve({ status: ack.status, http: res.statusCode });
      releaseAck.promise.then(() => end(bytes, ...args));
      return res;
    };
  });

  const paper = paperRecoveryRunner(client, { async stage(name) {
    if (stage === "snapshot" && name === "before-download") {
      checkpoint.resolve();
      await finishSeed.promise;
      throw new Error("synthetic checkpoint captured");
    }
  } });
  const chats = [];
  const runner = { attestation: paper.attestation, async run(scope, input, options) {
    if (scope.principalId === owner.principalId) return paper.run(scope, input, options);
    const index = Number(input.prompt);
    chats.push(index);
    started[index].resolve();
    await proceed[index].promise;
    return reply("Reply " + index, options);
  } };
  const makeService = stateRoot => open({ stateRoot, analysisRunner: runner, searchEnabled: true,
    fileWorkerEnabled: true, fileWorkerClient: client });
  let service = makeService(seedRoot);
  let contender;
  async function startPaper(title) {
    const { thread } = await service.createThread({ title }, owner);
    const { run } = await service.startRun({ threadId: thread.id, input: {
      text: "Find the source paper PDF.", search: { mode: "papers", limit: 2 },
    } }, owner);
    return run;
  }
  function unblock() {
    finishSeed.resolve();
    releaseAck.resolve();
    for (const gate of proceed) gate.resolve();
  }
  t.signal.addEventListener("abort", unblock, { once: true });
  try {
    const first = await startPaper("Completed file");
    await service.waitForIdle();
    assert.equal((await service.getRunStatus({ runId: first.id }, owner)).run.status, "completed");
    const threads = [];
    for (let i = 0; i < 3; i++) threads.push((await service.createThread({ title: "Chat " + i }, other)).thread.id);
    stage = "snapshot";
    const pending = await startPaper("Interrupted paper");
    await checkpoint.promise;
    await assert.rejects(service.deleteThread({ threadId: first.threadId }, owner),
      { code: "ANALYSIS_DOCUMENT_WORKER_UNAVAILABLE" });
    // Capture only persisted scope files. The replacement acquires its own root lease.
    await fs.mkdir(restartRoot, { mode: 0o700 });
    await fs.cp(path.join(seedRoot, "scopes"), path.join(restartRoot, "scopes"), { recursive: true });
    finishSeed.resolve();
    await service.waitForIdle();
    await service.close({ mode: "wait" });

    stage = "restored";
    service = makeService(restartRoot);
    contender = makeService(restartRoot);
    const reading = service.getRunStatus({ runId: pending.id }, owner);
    assert.deepEqual(await deleteAck.promise, { status: "committed", http: 200 });
    const runs = [];
    for (let i = 0; i < 3; i++) {
      runs.push((await service.startRun({ threadId: threads[i], input: { text: String(i) } }, other)).run.id);
    }
    await Promise.all([started[0].promise, started[1].promise]);
    assert.deepEqual(chats, [0, 1]);
    assert.deepEqual((await stateFor(restartRoot, other)).runs.map(run => run.schedulingState),
      ["running", "running", "queued"]);
    proceed[0].resolve();
    await started[2].promise;
    const completed = (await service.getRunStatus({ runId: runs[0] }, other)).run;
    assert.equal(completed.status, "completed");
    assert.equal(completed.output, "Reply 0");
    const held = await stateFor(restartRoot, owner);
    assert.equal(held.runs.find(run => run.id === pending.id).paperPlannerCheckpoint.recoveryAttempts, 0);
    assert.equal(held.documentDeletionIntents[0].status, "pending");

    await assert.rejects(service.beginDrain({ timeoutMs: 100 }), { code: "ANALYSIS_DRAIN_TIMEOUT" });
    await assert.rejects(contender.getThread({ threadId: threads[0] }, other), { code: "ANALYSIS_SERVICE_BUSY" });
    const joined = service.beginDrain({ timeoutMs: 5000 });
    unblock();
    await reading;
    assert.equal((await joined).closed, true);
    assert.equal((await contender.getRunStatus({ runId: pending.id }, owner)).run.status, "completed");
    assert.equal(paper.resumed.filter(Boolean).length, 1);
    assert.deepEqual(chats, [0, 1, 2]);
    assert.deepEqual((await stateFor(restartRoot, other)).runs.map(run => run.status),
      ["completed", "completed", "completed"]);
  } finally {
    unblock();
    await service.close();
    await contender?.close();
  }
});

test("start and resume share bounded admissions before their first state wait", { timeout: 10000 }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "analysis-admissions-"));
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  t.signal.addEventListener("abort", release.resolve, { once: true });
  const scopes = "abcde".split("").map(letter => ({
    principalId: "principal-admissions-" + letter, browserSessionId: letter.repeat(64),
  }));
  const runner = { run: (_scope, _input, options) => reply("Ready", options) };
  let service = open({ stateRoot: root, analysisRunner: runner });
  function missingStart(scope) {
    return service.startRun({ threadId: "thr_" + missingId, input: { text: "Missing" } }, scope);
  }
  function missingResume(scope) {
    return service.resumeRun({ runId: "run_" + missingId }, scope);
  }
  try {
    const { thread } = await service.createThread({ title: "Seed" }, scopes[0]);
    await service.close();
    service = open({ stateRoot: root, analysisRunner: runner, async beforeStartupRecoveryScope() {
      entered.resolve();
      await release.promise;
    } });
    const startup = service.recoverBeforeListen({ timeoutMs: 5000 });
    await entered.promise;
    const pending = [];
    for (const scope of scopes.slice(0, 4)) {
      for (const submit of [missingStart, missingResume, missingStart, missingResume]) {
        pending.push(assert.rejects(submit(scope), { code: "NOT_FOUND" }));
      }
      if (scope === scopes[0]) {
        await assert.rejects(missingStart(scope), { code: "ANALYSIS_SCOPE_QUEUE_SATURATED" });
        await assert.rejects(missingResume(scope), { code: "ANALYSIS_SCOPE_QUEUE_SATURATED" });
      }
    }
    await assert.rejects(missingResume(scopes[4]), { code: "ANALYSIS_QUEUE_SATURATED" });
    assert.equal((await stateFor(root, scopes[0])).runs.length, 0);
    release.resolve();
    await startup;
    await Promise.all(pending);
    const { run } = await service.startRun({ threadId: thread.id, input: { text: "Retry" } }, scopes[0]);
    await service.waitForIdle();
    assert.equal((await service.getRunStatus({ runId: run.id }, scopes[0])).run.status, "completed");
  } finally {
    release.resolve();
    await service.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("managed shutdown keeps the coordinator descriptor usable after a caller timeout", { timeout: 8000 }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "analysis-managed-drain-"));
  const fd = await fs.open(path.join(root, "fixture.fd"), "wx+", 0o600);
  const started = Promise.withResolvers(), cancelled = Promise.withResolvers(), release = Promise.withResolvers();
  t.signal.addEventListener("abort", release.resolve, { once: true });
  let coordinatorCloses = 0;
  const service = open({ stateRoot: path.join(root, "state"), analysisRunner: { async run(_scope, _input, options) {
    started.resolve();
    options.signal.addEventListener("abort", () => cancelled.resolve(), { once: true });
    await release.promise;
    await fd.write("last runner write");
    throw options.signal.reason;
  } } });
  const managed = createTestOnlyIntegrationAnalysisServerLifecycle({ sessionService: service, activation: {},
    server: { async start() {}, async close() { return { closed: true, forced: false }; } },
    coordinator: { async close() { coordinatorCloses++; await fd.close(); } },
  });
  try {
    const { thread } = await service.createThread({ title: "Drain" }, owner);
    await service.startRun({ threadId: thread.id, input: { text: "Hold" } }, owner);
    await started.promise;
    await assert.rejects(managed.close({ timeoutMs: 100 }), { code: "ANALYSIS_DRAIN_TIMEOUT" });
    await cancelled.promise;
    assert.equal(coordinatorCloses, 0);
    assert.ok((await fd.stat()).isFile());
    const retry = managed.close({ timeoutMs: 3000 });
    release.resolve();
    assert.equal((await retry).closed, true);
    assert.equal(coordinatorCloses, 1);
    assert.equal(await fs.readFile(path.join(root, "fixture.fd"), "utf8"), "last runner write");
  } finally {
    release.resolve();
    await service.close();
    await fd.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
