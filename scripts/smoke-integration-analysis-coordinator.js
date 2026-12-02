import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  EXECUTION_WORKER_API_SCHEMA_VERSION,
  EXECUTION_WORKER_RPC_PATHS,
} from "../src/execution-worker-api.js";
import { createExecutionJobManager } from "../src/execution-worker-jobs.js";
import {
  EXECUTION_LIMITS,
  EXECUTION_RESULT_SCHEMA_VERSION,
  EXECUTION_WORKER_SCHEMA_VERSION,
  validateExecutionResult,
} from "../src/execution-worker.js";
import {
  createTestOnlyExecutionWorkerClient,
  createSystemdExecutionWorkerClient,
  loadExecutionWorkerSystemdCredential,
  validateExecutionWorkerSystemdCredentialMetadata,
} from "../src/execution-worker-client.js";
import {
  INTEGRATION_ANALYSIS_MAX_INVOCATION_ORDINAL,
  INTEGRATION_ANALYSIS_TOOL_NAME,
  createTestOnlyIntegrationAnalysisCoordinator,
  createTestOnlyRoutedIntegrationAnalysisCoordinator,
} from "../src/integration-analysis-coordinator.js";
import { sanitizeIntegrationArtifact } from "../src/integration-artifacts.js";
import { projectCoreEvent } from "../src/integration-core-event-projector.js";
import {
  INTEGRATION_EXECUTION_WORKER_LEASE_TTL_MS,
  createIntegrationExecutionWorkerRouter,
  createTestOnlyExecutionWorkerBindingAuthority,
} from "../src/integration-execution-worker-router.js";
import { contractDigest } from "../src/integration-policy.js";
import {
  createIntegrationWorkerDirectory,
  createWorkerAdmission,
} from "../src/integration-worker-directory.js";

const PRINCIPAL_ID = "principal_analysis_smoke_001";
const BROWSER_SESSION_ID = "a".repeat(64);
const THREAD_ID = "thr_00000000-0000-4000-8000-000000000041";
const RUN_ID = "run_00000000-0000-4000-8000-000000000042";
const WORKER_ID = "worker_analysis_smoke_000000000001";
const POLICY_DIGEST = "b".repeat(64);
const RUNTIME_DIGEST = "c".repeat(64);
const PROOF_DIGEST = "d".repeat(64);
const SECCOMP_DIGEST = "e".repeat(64);
const BUNDLE_DIGEST = "f".repeat(64);
const CGROUP_DIGEST = "1".repeat(64);

function capability({
  aggregateCgroupVerified = true,
  requiresAggregateCgroupContainment = true,
  testOnlyBypassConfigured = false,
} = {}) {
  const core = Object.freeze({
    schemaVersion: EXECUTION_WORKER_SCHEMA_VERSION,
    workerId: WORKER_ID,
    implementation: "aginti-execution-worker",
    implementationVersion: "1",
    runtime: Object.freeze({
      profile: "python-bwrap-netless-v1",
      policyDigest: POLICY_DIGEST,
      runtimeDigest: RUNTIME_DIGEST,
      proofDigest: PROOF_DIGEST,
      seccomp: true,
      seccompPolicyVerified: true,
      seccompPolicyDigest: SECCOMP_DIGEST,
      deniedSyscallsProven: true,
      minimalRuntimeRoot: true,
      runtimeBundleDigestPinned: true,
      runtimeBundleRootDigest: BUNDLE_DIGEST,
    }),
    containment: Object.freeze({
      aggregateCgroupVerified,
      cgroupPolicyDigest: CGROUP_DIGEST,
    }),
    languages: Object.freeze(["python"]),
    artifacts: Object.freeze({ schemaVersion: "1", kinds: Object.freeze(["plot", "table", "markdown"]) }),
    limits: EXECUTION_LIMITS,
    executionGate: Object.freeze({
      requiresVerifiedSeccompPolicy: true,
      requiresAggregateCgroupContainment,
      testOnlyBypassConfigured,
    }),
  });
  const capabilityDigest = contractDigest(core);
  const admission = Object.freeze({ state: "ready", activeJobs: 0, maximumConcurrentJobs: 2 });
  const activation = Object.freeze({ publicReady: true, blockers: Object.freeze([]) });
  return Object.freeze({
    ...core,
    ready: true,
    admission,
    activation,
    capabilityDigest,
    healthDigest: contractDigest({ capabilityDigest, ready: true, admission, activation }),
  });
}

function artifactId(request, index, artifact) {
  return `art_${contractDigest({
    jobId: request.jobId,
    attempt: request.attempt,
    index,
    kind: artifact.kind,
    title: artifact.title,
    spec: artifact.spec,
  }).slice(0, 64)}`;
}

function resultArtifacts(request) {
  const withoutIds = [
    Object.freeze({
      title: "Computed trend",
      kind: "plot",
      spec: Object.freeze({
        schemaVersion: "1",
        type: "line",
        xLabel: "Sample",
        yLabel: "Value",
        labels: Object.freeze(["A", "B", "C"]),
        series: Object.freeze([
          Object.freeze({ name: "Result", data: Object.freeze([1, 4, 9]) }),
        ]),
      }),
    }),
    Object.freeze({
      title: "Computed values",
      kind: "table",
      spec: Object.freeze({
        schemaVersion: "1",
        columns: Object.freeze([
          Object.freeze({ key: "sample", label: "Sample" }),
          Object.freeze({ key: "value", label: "Value" }),
        ]),
        rows: Object.freeze([
          Object.freeze({ sample: "A", value: 1 }),
          Object.freeze({ sample: "B", value: 4 }),
          Object.freeze({ sample: "C", value: 9 }),
        ]),
      }),
    }),
    Object.freeze({
      title: "Analysis note",
      kind: "markdown",
      spec: Object.freeze({ schemaVersion: "1", markdown: "The values follow a square-number pattern." }),
    }),
  ];
  return Object.freeze(withoutIds.map((item, index) => sanitizeIntegrationArtifact({
    id: artifactId(request, index, item),
    ...item,
  })));
}

function terminalResult(request, status = "succeeded") {
  const artifacts = status === "succeeded" ? resultArtifacts(request) : Object.freeze([]);
  const unsigned = Object.freeze({
    schemaVersion: EXECUTION_RESULT_SCHEMA_VERSION,
    jobId: request.jobId,
    attempt: request.attempt,
    sourceSha256: request.sourceSha256,
    status,
    exitCode: status === "succeeded" ? 0 : null,
    stdout: status === "succeeded" ? "analysis complete\n" : "",
    stderr: "",
    outputTruncated: false,
    durationMs: 20,
    artifacts,
  });
  return validateExecutionResult({ ...unsigned, resultDigest: contractDigest(unsigned) }, request);
}

function fakeWorker({
  cgroupReady = true,
  requiresAggregateCgroupContainment = true,
  testOnlyBypassConfigured = false,
  delayMs = 20,
} = {}) {
  return Object.freeze({
    capabilities: async () => capability({
      aggregateCgroupVerified: cgroupReady,
      requiresAggregateCgroupContainment,
      testOnlyBypassConfigured,
    }),
    async execute(request, { signal } = {}) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, delayMs);
        signal?.addEventListener?.("abort", () => {
          clearTimeout(timer);
          resolve();
        }, { once: true });
      });
      return terminalResult(request, signal?.aborted ? "cancelled" : "succeeded");
    },
  });
}

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => {
    resolve = resolvePromise;
  });
  return Object.freeze({ promise, resolve });
}

function delayed(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function withTimeout(promise, label, ms = 2_000) {
  let timer = null;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function waitFor(predicate, label, { timeoutMs = 1_000, intervalMs = 10 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() <= deadline) {
    try {
      if (await predicate()) return;
    } catch (error) {
      lastError = error;
    }
    await delayed(intervalMs);
  }
  const error = new Error(`${label} did not become true`);
  if (lastError) error.cause = lastError;
  throw error;
}

function rpcForManager(manager, mutate = null, calls = []) {
  return async (pathname, body) => {
    calls.push(Object.freeze({ pathname, body }));
    let response;
    if (pathname === EXECUTION_WORKER_RPC_PATHS.capabilities) response = await manager.capabilities();
    else if (pathname === EXECUTION_WORKER_RPC_PATHS.jobsStart) response = await manager.start(body);
    else if (pathname === EXECUTION_WORKER_RPC_PATHS.jobsStatus) response = manager.status(body);
    else if (pathname === EXECUTION_WORKER_RPC_PATHS.jobsEvents) response = manager.events(body);
    else if (pathname === EXECUTION_WORKER_RPC_PATHS.jobsCancel) response = manager.cancel(body);
    else if (pathname === EXECUTION_WORKER_RPC_PATHS.artifactsList) response = manager.listArtifacts(body);
    else if (pathname === EXECUTION_WORKER_RPC_PATHS.artifactsGet) response = manager.getArtifact(body);
    else throw new Error("unexpected path");
    const envelope = {
      schemaVersion: EXECUTION_WORKER_API_SCHEMA_VERSION,
      response,
    };
    return mutate ? mutate(pathname, structuredClone(envelope)) : envelope;
  };
}

function scope() {
  return Object.freeze({
    principalId: PRINCIPAL_ID,
    browserSessionId: BROWSER_SESSION_ID,
    threadId: THREAD_ID,
    runId: RUN_ID,
  });
}

async function successfulExecution() {
  const calls = [];
  const manager = createExecutionJobManager({ worker: fakeWorker() });
  const client = createTestOnlyExecutionWorkerClient(rpcForManager(manager, null, calls));
  const coordinator = createTestOnlyIntegrationAnalysisCoordinator(client, { pollMs: 25 });
  assert.equal(coordinator.attestation.distinctRunScopedInvocationOrdinals, true);
  assert.equal(
    coordinator.attestation.maximumInvocationOrdinal,
    INTEGRATION_ANALYSIS_MAX_INVOCATION_ORDINAL
  );
  const readiness = await coordinator.readiness();
  assert.equal(readiness.ready, true);
  assert.equal(readiness.publicActivationReady, true);
  assert.equal(readiness.cgroupPolicyDigest, CGROUP_DIGEST);
  assert.match(readiness.digest, /^[a-f0-9]{64}$/u);
  const seenArtifacts = [];
  const request = {
    source: "emit_plot('Computed trend', 'line', ['A', 'B', 'C'], [{'name':'Result','data':[1,4,9]}])",
    stdin: "",
    timeoutMs: 1_000,
  };
  const result = await coordinator.execute(scope(), request, {
    onArtifact(artifact) {
      seenArtifacts.push(artifact);
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.toolName, INTEGRATION_ANALYSIS_TOOL_NAME);
  assert.equal(result.status, "succeeded");
  assert.deepEqual(result.artifacts.map(({ kind }) => kind), ["plot", "table", "markdown"]);
  assert.deepEqual(seenArtifacts, result.artifacts);
  const projected = projectCoreEvent(
    "artifact.available",
    { artifact: seenArtifacts[0] },
    { runId: RUN_ID, createdAt: "2026-08-24T00:00:00.000Z" }
  );
  assert.equal(projected.type, "artifact.created");
  assert.deepEqual(projected.payload.artifact, seenArtifacts[0]);
  assert.equal(projectCoreEvent(
    "artifact.available",
    { artifact: { ...seenArtifacts[2], spec: { schemaVersion: "1", markdown: "[secret](file:///etc/passwd)" } } },
    { runId: RUN_ID, createdAt: "2026-08-24T00:00:00.000Z" }
  ), null);
  assert.equal(result.stdout, "analysis complete\n");
  assert(calls.some(({ pathname }) => pathname === EXECUTION_WORKER_RPC_PATHS.jobsEvents));
  assert.equal(calls.filter(({ pathname }) => pathname === EXECUTION_WORKER_RPC_PATHS.artifactsGet).length, 3);
  const start = calls.find(({ pathname }) => pathname === EXECUTION_WORKER_RPC_PATHS.jobsStart).body;
  assert.deepEqual(Object.keys(start).sort(), [
    "attempt",
    "jobId",
    "language",
    "schemaVersion",
    "source",
    "sourceSha256",
    "stdin",
    "timeoutMs",
  ]);
  assert.equal(JSON.stringify(start).includes("token"), false);
  assert.equal(JSON.stringify(start).includes("url"), false);
  const replayed = await coordinator.execute(scope(), request);
  assert.deepEqual(replayed, result);
  const starts = calls.filter(({ pathname }) => pathname === EXECUTION_WORKER_RPC_PATHS.jobsStart);
  assert.equal(starts.length, 2);
  assert.deepEqual(starts[1].body, starts[0].body);
  const secondInvocation = await coordinator.execute(scope(), request, { invocationOrdinal: 2 });
  assert.equal(secondInvocation.ok, true);
  const distinctStarts = calls.filter(({ pathname }) => pathname === EXECUTION_WORKER_RPC_PATHS.jobsStart);
  assert.equal(distinctStarts.length, 3);
  assert.equal(distinctStarts[2].body.source, distinctStarts[0].body.source);
  assert.equal(distinctStarts[2].body.attempt, 1);
  assert.notEqual(distinctStarts[2].body.jobId, distinctStarts[0].body.jobId);
  assert.notDeepEqual(
    secondInvocation.artifacts.map(({ id }) => id),
    result.artifacts.map(({ id }) => id)
  );
  const secondReplay = await coordinator.execute(scope(), request, { invocationOrdinal: 2 });
  assert.deepEqual(secondReplay, secondInvocation);
  const replayStarts = calls.filter(({ pathname }) => pathname === EXECUTION_WORKER_RPC_PATHS.jobsStart);
  assert.equal(replayStarts.length, 4);
  assert.deepEqual(replayStarts[3].body, replayStarts[2].body);
  await assert.rejects(
    coordinator.execute(scope(), request, { invocationOrdinal: 0 }),
    (error) => error?.code === "EXECUTION_REQUEST_INVALID" && error?.status === 400
  );
  await assert.rejects(
    coordinator.execute(scope(), request, {
      invocationOrdinal: INTEGRATION_ANALYSIS_MAX_INVOCATION_ORDINAL + 1,
    }),
    (error) => error?.code === "EXECUTION_REQUEST_INVALID" && error?.status === 400
  );
  coordinator.close();
}

async function publicActivationGates() {
  for (const worker of [
    fakeWorker({ cgroupReady: false }),
    fakeWorker({ requiresAggregateCgroupContainment: false }),
    fakeWorker({ testOnlyBypassConfigured: true }),
  ]) {
    const manager = createExecutionJobManager({ worker });
    const client = createTestOnlyExecutionWorkerClient(rpcForManager(manager));
    const coordinator = createTestOnlyIntegrationAnalysisCoordinator(client, { pollMs: 25 });
    await assert.rejects(
      coordinator.execute(scope(), { source: "print(1)" }),
      (error) => error?.code === "EXECUTION_NOT_READY" && /unavailable/i.test(error.message)
    );
    coordinator.close();
  }
}

async function rejectsCallerTransportFields() {
  const manager = createExecutionJobManager({ worker: fakeWorker() });
  const client = createTestOnlyExecutionWorkerClient(rpcForManager(manager));
  const coordinator = createTestOnlyIntegrationAnalysisCoordinator(client, { pollMs: 25 });
  await assert.rejects(
    coordinator.execute(scope(), {
      source: "print(1)",
      workerUrl: "https://attacker.invalid",
    }),
    (error) => error?.code === "EXECUTION_REQUEST_INVALID"
  );
  await assert.rejects(
    coordinator.execute({ ...scope(), token: "x".repeat(40) }, { source: "print(1)" }),
    (error) => error?.code === "EXECUTION_REQUEST_INVALID"
  );
  await assert.rejects(() => createSystemdExecutionWorkerClient({ endpoint: "http://attacker.invalid" }), {
    code: "EXECUTION_CREDENTIAL_SOURCE_FORBIDDEN",
  });
  await assert.rejects(() => loadExecutionWorkerSystemdCredential("/tmp/token"), {
    code: "EXECUTION_CREDENTIAL_SOURCE_FORBIDDEN",
  });
  coordinator.close();
}

function credentialMetadataAcceptsSystemdOwnership() {
  const base = {
    directory: {
      kind: "directory",
      uid: 1201,
      gid: 1202,
      mode: 0o700,
      nlink: 2,
      size: 80,
      isDirectory: true,
      isFile: false,
      isSymbolicLink: false,
    },
    credential: {
      kind: "credential",
      uid: 1201,
      gid: 1202,
      mode: 0o400,
      nlink: 1,
      size: 64,
      isDirectory: false,
      isFile: true,
      isSymbolicLink: false,
    },
  };
  assert.equal(validateExecutionWorkerSystemdCredentialMetadata(base, {
    effectiveUid: 1201,
    effectiveGid: 1202,
    mountReadOnly: true,
  }), true);
  assert.equal(validateExecutionWorkerSystemdCredentialMetadata({
    directory: { ...base.directory, uid: 0, gid: 0, mode: 0o550 },
    credential: { ...base.credential, uid: 0, gid: 0, mode: 0o440 },
  }, {
    effectiveUid: 1201,
    effectiveGid: 1202,
    mountReadOnly: true,
  }), true);
  assert.throws(() => validateExecutionWorkerSystemdCredentialMetadata(base, {
    effectiveUid: 1201,
    effectiveGid: 1202,
    mountReadOnly: false,
  }), { code: "EXECUTION_CREDENTIAL_INVALID" });
  assert.throws(() => validateExecutionWorkerSystemdCredentialMetadata({
    ...base,
    credential: { ...base.credential, uid: 9999 },
  }, {
    effectiveUid: 1201,
    effectiveGid: 1202,
    mountReadOnly: true,
  }), { code: "EXECUTION_CREDENTIAL_INVALID" });
}

async function rejectsArtifactTamper() {
  const manager = createExecutionJobManager({ worker: fakeWorker() });
  const rpc = rpcForManager(manager, (pathname, envelope) => {
    if (pathname === EXECUTION_WORKER_RPC_PATHS.artifactsGet) {
      envelope.response.artifact.spec.markdown = "tampered";
    }
    return envelope;
  });
  const coordinator = createTestOnlyIntegrationAnalysisCoordinator(createTestOnlyExecutionWorkerClient(rpc), { pollMs: 25 });
  await assert.rejects(
    coordinator.execute(scope(), { source: "print(1)", timeoutMs: 1_000 }),
    (error) => error?.code === "EXECUTION_PROTOCOL_INVALID"
  );
  coordinator.close();
}

async function rejectsEventTamper() {
  const manager = createExecutionJobManager({ worker: fakeWorker({ delayMs: 75 }) });
  let tampered = false;
  const rpc = rpcForManager(manager, (pathname, envelope) => {
    if (pathname === EXECUTION_WORKER_RPC_PATHS.jobsEvents && envelope.response.events.length && !tampered) {
      envelope.response.events[0].eventHash = "0".repeat(64);
      tampered = true;
    }
    return envelope;
  });
  const coordinator = createTestOnlyIntegrationAnalysisCoordinator(createTestOnlyExecutionWorkerClient(rpc), { pollMs: 25 });
  await assert.rejects(
    coordinator.execute(scope(), { source: "print(1)", timeoutMs: 1_000 }),
    (error) => error?.code === "EXECUTION_PROTOCOL_INVALID"
  );
  coordinator.close();
}

async function cancellationPropagates() {
  const calls = [];
  const manager = createExecutionJobManager({ worker: fakeWorker({ delayMs: 500 }) });
  const coordinator = createTestOnlyIntegrationAnalysisCoordinator(
    createTestOnlyExecutionWorkerClient(rpcForManager(manager, null, calls)),
    { pollMs: 25 }
  );
  const controller = new AbortController();
  const promise = coordinator.execute(scope(), { source: "print(1)", timeoutMs: 1_000 }, { signal: controller.signal });
  setTimeout(() => controller.abort(new Error("test cancellation")), 40).unref?.();
  await assert.rejects(promise, (error) => error?.code === "EXECUTION_CANCELLED");
  assert(calls.some(({ pathname }) => pathname === EXECUTION_WORKER_RPC_PATHS.jobsCancel));
  coordinator.close();
}

async function awaitsProgressDeliveryAndPropagatesRejections() {
  const calls = [];
  const workerCompletion = deferred();
  const firstProgressRelease = deferred();
  const secondProgressRelease = deferred();
  const firstProgressEntered = deferred();
  const secondProgressEntered = deferred();
  const controlledWorker = Object.freeze({
    capabilities: async () => capability(),
    async execute(request, { signal } = {}) {
      await Promise.race([
        workerCompletion.promise,
        new Promise((resolve) => signal?.addEventListener?.("abort", resolve, { once: true })),
      ]);
      return terminalResult(request, signal?.aborted ? "cancelled" : "succeeded");
    },
  });
  const manager = createExecutionJobManager({ worker: controlledWorker });
  const coordinator = createTestOnlyIntegrationAnalysisCoordinator(
    createTestOnlyExecutionWorkerClient(rpcForManager(manager, null, calls)),
    { pollMs: 25 }
  );
  let progressCount = 0;
  const pending = coordinator.execute(scope(), { source: "print(1)", timeoutMs: 1_000 }, {
    async onProgress(progress) {
      progressCount += 1;
      if (progressCount === 1) {
        firstProgressEntered.resolve(progress.state);
        await firstProgressRelease.promise;
      } else if (progressCount === 2) {
        secondProgressEntered.resolve(progress.state);
        await secondProgressRelease.promise;
      }
    },
  });
  try {
    assert.equal(await firstProgressEntered.promise, "running");
    assert.equal(calls.some(({ pathname }) => pathname === EXECUTION_WORKER_RPC_PATHS.jobsEvents), false);
    assert.equal(calls.some(({ pathname }) => pathname === EXECUTION_WORKER_RPC_PATHS.jobsStatus), false);

    firstProgressRelease.resolve();
    assert.equal(await secondProgressEntered.promise, "running");
    const pollCallsWhileSecondWriteIsPending = calls.filter(({ pathname }) =>
      pathname === EXECUTION_WORKER_RPC_PATHS.jobsEvents || pathname === EXECUTION_WORKER_RPC_PATHS.jobsStatus
    ).length;
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls.filter(({ pathname }) =>
      pathname === EXECUTION_WORKER_RPC_PATHS.jobsEvents || pathname === EXECUTION_WORKER_RPC_PATHS.jobsStatus
    ).length, pollCallsWhileSecondWriteIsPending);

    workerCompletion.resolve();
    secondProgressRelease.resolve();
    const result = await pending;
    assert.equal(result.status, "succeeded");
    assert(progressCount >= 3);
  } finally {
    workerCompletion.resolve();
    firstProgressRelease.resolve();
    secondProgressRelease.resolve();
    await pending.catch(() => {});
    coordinator.close();
  }

  const rejectionCalls = [];
  const rejectionManager = createExecutionJobManager({ worker: fakeWorker({ delayMs: 75 }) });
  const rejectingCoordinator = createTestOnlyIntegrationAnalysisCoordinator(
    createTestOnlyExecutionWorkerClient(rpcForManager(rejectionManager, null, rejectionCalls)),
    { pollMs: 25 }
  );
  const writeFailure = new Error("durable progress write failed");
  const unhandled = [];
  const onUnhandledRejection = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandledRejection);
  try {
    await assert.rejects(
      rejectingCoordinator.execute(scope(), { source: "print(2)", timeoutMs: 1_000 }, {
        async onProgress() {
          await Promise.resolve();
          throw writeFailure;
        },
      }),
      (error) => error?.code === "EXECUTION_UNAVAILABLE" && error?.cause === writeFailure
    );
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(unhandled, []);
    assert.equal(
      rejectionCalls.filter(({ pathname }) => pathname === EXECUTION_WORKER_RPC_PATHS.jobsCancel).length,
      1
    );
    assert.equal(
      rejectionCalls.some(({ pathname }) =>
        pathname === EXECUTION_WORKER_RPC_PATHS.jobsEvents || pathname === EXECUTION_WORKER_RPC_PATHS.jobsStatus
      ),
      false
    );
  } finally {
    process.off("unhandledRejection", onUnhandledRejection);
    rejectingCoordinator.close();
  }
}

async function routedLeasePinsCutover() {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "aginti-analysis-routed-worker-"));
  const nodeA = Object.freeze({
    nodeId: "node_analysis_workstation_01",
    bindingId: "binding_analysis_workstation_01",
    platform: "workstation",
    roles: Object.freeze(["execution"]),
  });
  const nodeB = Object.freeze({
    nodeId: "node_analysis_jetson_0001",
    bindingId: "binding_analysis_jetson_0001",
    platform: "jetson",
    roles: Object.freeze(["execution"]),
  });
  const callsA = [];
  const callsB = [];
  const workerStarted = deferred();
  const workerRelease = deferred();
  const pinnedWorker = Object.freeze({
    capabilities: async () => capability(),
    async execute(request, { signal } = {}) {
      workerStarted.resolve();
      let onAbort;
      try {
        if (!signal?.aborted) await Promise.race([
          workerRelease.promise,
          new Promise((resolve) => {
            onAbort = resolve;
            signal?.addEventListener("abort", onAbort, { once: true });
          }),
        ]);
      } finally {
        if (onAbort) signal?.removeEventListener("abort", onAbort);
      }
      return terminalResult(request, signal?.aborted ? "cancelled" : "succeeded");
    },
  });
  const clientA = createTestOnlyExecutionWorkerClient(rpcForManager(
    createExecutionJobManager({ worker: pinnedWorker }),
    null,
    callsA
  ));
  const clientB = createTestOnlyExecutionWorkerClient(rpcForManager(
    createExecutionJobManager({ worker: fakeWorker({ delayMs: 20 }) }),
    null,
    callsB
  ));
  const [capabilitiesA, capabilitiesB] = await Promise.all([
    clientA.capabilities(),
    clientB.capabilities(),
  ]);
  const capabilityDigests = new Map([
    [nodeA.nodeId, capabilitiesA.capabilityDigest],
    [nodeB.nodeId, capabilitiesB.capabilityDigest],
  ]);
  let randomCounter = 0;
  const now = () => new Date("2026-09-02T09:00:00.000Z");
  const directory = await createIntegrationWorkerDirectory({
    rootDir,
    now,
    randomHex(bytes) {
      randomCounter += 1;
      return randomCounter.toString(16).padStart(bytes * 2, "0");
    },
    async probe(candidate) {
      const observedAt = now();
      return createWorkerAdmission(candidate, {
        transport: "lazyedge-private-http-v1",
        releaseId: "analysis-worker-r1",
        releaseDigest: contractDigest({ release: candidate.nodeId }),
        capabilitiesDigest: capabilityDigests.get(candidate.nodeId),
        canaryDigest: contractDigest({ canary: candidate.nodeId }),
        protocols: ["aginti-execution-worker-v1"],
        observedAt: observedAt.toISOString(),
        expiresAt: new Date(observedAt.valueOf() + 5 * 60_000).toISOString(),
      });
    },
  });
  const bindingAuthority = createTestOnlyExecutionWorkerBindingAuthority([
    { bindingId: nodeA.bindingId, client: clientA },
    { bindingId: nodeB.bindingId, client: clientB },
  ]);
  const router = createIntegrationExecutionWorkerRouter({ directory, bindingAuthority });
  const coordinator = createTestOnlyRoutedIntegrationAnalysisCoordinator(router, { pollMs: 25 });
  let first = null, firstSettled = false;

  try {
    assert.equal(coordinator.attestation.callerSelectableBinding, false);
    assert.equal(coordinator.attestation.fixedWorkerClientDigest, null);
    assert.match(coordinator.attestation.workerRouterDigest, /^[a-f0-9]{64}$/u);
    await assert.rejects(
      coordinator.readiness(),
      (error) => error?.code === "WORKER_ASSIGNMENT_UNAVAILABLE"
    );
    const cancelledReadiness = new AbortController();
    cancelledReadiness.abort();
    await assert.rejects(
      coordinator.readiness({ signal: cancelledReadiness.signal }),
      (error) => error?.code === "EXECUTION_CANCELLED"
    );
    assert.throws(
      () => createIntegrationExecutionWorkerRouter({
        directory,
        bindingAuthority,
        endpoint: "http://attacker.invalid",
      }),
      (error) => error?.code === "EXECUTION_ROUTER_INVALID"
    );
    await directory.enroll(nodeA);
    await directory.switchRole("execution", nodeA.nodeId, { expectedGeneration: 0 });

    const firstProgress = deferred();
    first = coordinator.execute(scope(), { source: "print('pinned-a')", timeoutMs: 10_000 }, {
      onProgress(progress) {
        if (progress.state === "running") firstProgress.resolve();
      },
    });
    first.then(() => { firstSettled = true; }, () => { firstSettled = true; });
    await withTimeout(firstProgress.promise, "pinned execution progress", 10_000);
    await withTimeout(workerStarted.promise, "pinned worker start", 10_000);
    await directory.enroll(nodeB);
    await directory.switchRole("execution", nodeB.nodeId, { expectedGeneration: 1 });
    assert.equal((await directory.resolve("execution")).nodeId, nodeB.nodeId);
    // Reproduce observation latency beyond the old 300ms fake-work lifetime.
    // The explicit worker gate, not elapsed time, owns execution completion.
    await delayed(350);
    assert.equal(firstSettled, false, "the leased operation must still be in flight");
    const activeLease = (await directory.status()).leases[0];
    assert.ok(activeLease, "the active worker remains pinned until explicit completion");
    assert.equal(activeLease.nodeId, nodeA.nodeId);
    await assert.rejects(
      directory.finalizeRole("execution", { expectedGeneration: 2 }),
      (error) => error?.code === "WORKER_DRAIN_INCOMPLETE"
    );

    workerRelease.resolve();
    assert.equal((await withTimeout(first, "pinned execution completion", 10_000)).status, "succeeded");
    assert.equal((await directory.status()).leases.length, 0);
    await directory.finalizeRole("execution", { expectedGeneration: 2 });
    assert.equal(
      callsA.filter(({ pathname }) => pathname === EXECUTION_WORKER_RPC_PATHS.jobsStart).length,
      1
    );
    assert.equal(
      callsB.filter(({ pathname }) => pathname === EXECUTION_WORKER_RPC_PATHS.jobsStart).length,
      0
    );

    const second = await coordinator.execute(
      scope(),
      { source: "print('routed-b')", timeoutMs: 1_000 },
      { invocationOrdinal: 2 }
    );
    assert.equal(second.status, "succeeded");
    assert.equal(
      callsB.filter(({ pathname }) => pathname === EXECUTION_WORKER_RPC_PATHS.jobsStart).length,
      1
    );

    capabilityDigests.set(nodeB.nodeId, "9".repeat(64));
    await directory.renew(nodeB.nodeId);
    await assert.rejects(
      coordinator.execute(
        scope(),
        { source: "print('capability-mismatch')", timeoutMs: 1_000 },
        { invocationOrdinal: 3 }
      ),
      (error) => error?.code === "EXECUTION_BINDING_DIVERGED"
    );
    assert.equal((await directory.status()).leases.length, 0);
  } finally {
    workerRelease.resolve();
    try {
      if (first) await withTimeout(first.catch(() => {}), "pinned execution cleanup", 10_000);
    } finally {
      coordinator.close();
      await fs.rm(rootDir, { recursive: true, force: true });
    }
  }
}

async function routedLeaseHeartbeatRenewsPinnedNodeAcrossSwitch() {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "aginti-analysis-routed-heartbeat-"));
  const nodeA = Object.freeze({
    nodeId: "node_analysis_heartbeat_0001",
    bindingId: "binding_analysis_heartbeat_0001",
    platform: "workstation",
    roles: Object.freeze(["execution"]),
  });
  const nodeB = Object.freeze({
    nodeId: "node_analysis_heartbeat_0002",
    bindingId: "binding_analysis_heartbeat_0002",
    platform: "jetson",
    roles: Object.freeze(["execution"]),
  });
  const workerStarted = deferred();
  const workerRelease = deferred();
  const workerA = Object.freeze({
    capabilities: async () => capability(),
    async execute(request, { signal } = {}) {
      workerStarted.resolve();
      await Promise.race([
        workerRelease.promise,
        new Promise((resolve) => signal?.addEventListener?.("abort", resolve, { once: true })),
      ]);
      return terminalResult(request, signal?.aborted ? "cancelled" : "succeeded");
    },
  });
  const clientA = createTestOnlyExecutionWorkerClient(rpcForManager(
    createExecutionJobManager({ worker: workerA })
  ));
  const clientB = createTestOnlyExecutionWorkerClient(rpcForManager(
    createExecutionJobManager({ worker: fakeWorker({ delayMs: 20 }) })
  ));
  const [capabilitiesA, capabilitiesB] = await Promise.all([
    clientA.capabilities(),
    clientB.capabilities(),
  ]);
  const capabilityDigests = new Map([
    [nodeA.nodeId, capabilitiesA.capabilityDigest],
    [nodeB.nodeId, capabilitiesB.capabilityDigest],
  ]);
  const baseMs = Date.parse("2026-09-02T12:00:00.000Z");
  let clockMs = baseMs;
  let randomCounter = 0;
  const probeCalls = [];
  const now = () => new Date(clockMs);
  const directory = await createIntegrationWorkerDirectory({
    rootDir,
    now,
    randomHex(bytes) {
      randomCounter += 1;
      return randomCounter.toString(16).padStart(bytes * 2, "0");
    },
    async probe(candidate) {
      probeCalls.push(Object.freeze({ nodeId: candidate.nodeId, at: now().toISOString() }));
      const observedAt = now();
      return createWorkerAdmission(candidate, {
        transport: "lazyedge-private-http-v1",
        releaseId: "analysis-worker-r1",
        releaseDigest: contractDigest({ release: candidate.nodeId }),
        capabilitiesDigest: capabilityDigests.get(candidate.nodeId),
        canaryDigest: contractDigest({ canary: candidate.nodeId }),
        protocols: ["aginti-execution-worker-v1"],
        observedAt: observedAt.toISOString(),
        expiresAt: new Date(observedAt.valueOf() + 5 * 60_000).toISOString(),
      });
    },
  });
  const bindingAuthority = createTestOnlyExecutionWorkerBindingAuthority([
    { bindingId: nodeA.bindingId, client: clientA },
    { bindingId: nodeB.bindingId, client: clientB },
  ]);
  const router = createIntegrationExecutionWorkerRouter({
    directory,
    bindingAuthority,
    leaseHeartbeatMs: 25,
    leaseReleaseDrainMs: 100,
  });
  const coordinator = createTestOnlyRoutedIntegrationAnalysisCoordinator(router, { pollMs: 25 });

  async function waitForPinnedLease(offsetMs) {
    clockMs = baseMs + offsetMs;
    await waitFor(async () => {
      const status = await directory.status();
      const lease = status.leases.find((item) => item.nodeId === nodeA.nodeId);
      return lease && Date.parse(lease.expiresAt) >= clockMs + INTEGRATION_EXECUTION_WORKER_LEASE_TTL_MS;
    }, `pinned lease renewal at ${offsetMs}ms`, { timeoutMs: 2_000 });
  }

  try {
    await directory.enroll(nodeA);
    await directory.enroll(nodeB);
    await directory.switchRole("execution", nodeA.nodeId, { expectedGeneration: 0 });
    const first = coordinator.execute(scope(), { source: "print('pinned-a-heartbeat')", timeoutMs: 1_000 });
    await withTimeout(workerStarted.promise, "worker A started");
    await directory.switchRole("execution", nodeB.nodeId, { expectedGeneration: 1 });
    assert.equal((await directory.resolve("execution")).nodeId, nodeB.nodeId);

    await waitForPinnedLease(45_000);
    assert.equal((await directory.status()).leases[0].nodeId, nodeA.nodeId);
    await assert.rejects(
      directory.finalizeRole("execution", { expectedGeneration: 2 }),
      (error) => error?.code === "WORKER_DRAIN_INCOMPLETE"
    );
    await waitForPinnedLease(90_000);
    await waitForPinnedLease(135_000);
    await waitForPinnedLease(180_000);
    await waitForPinnedLease(225_000);
    const oldNodeProbeCount = probeCalls.filter((call) => call.nodeId === nodeA.nodeId).length;
    await waitForPinnedLease(260_000);
    assert(
      probeCalls.filter((call) => call.nodeId === nodeA.nodeId).length > oldNodeProbeCount,
      "lease renewal should refresh the leased old node admission near the five-minute horizon"
    );
    assert.equal((await directory.resolve("execution")).nodeId, nodeB.nodeId);
    assert.equal((await directory.status()).leases[0].nodeId, nodeA.nodeId);
    await assert.rejects(
      directory.finalizeRole("execution", { expectedGeneration: 2 }),
      (error) => error?.code === "WORKER_DRAIN_INCOMPLETE"
    );

    workerRelease.resolve();
    assert.equal((await withTimeout(first, "long routed operation")).status, "succeeded");
    assert.equal((await directory.status()).leases.length, 0);
    await directory.finalizeRole("execution", { expectedGeneration: 2 });
    const probeCountAfterRelease = probeCalls.length;
    await delayed(75);
    assert.equal(probeCalls.length, probeCountAfterRelease);
  } finally {
    workerRelease.resolve();
    await coordinator.close?.();
    await fs.rm(rootDir, { recursive: true, force: true });
  }
}

async function routedLeaseFailureCleanupPreservesPinUntilOperationSettles() {
  async function runCase({ delayedSettlement }) {
    const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "aginti-analysis-routed-failure-"));
    const nodeA = Object.freeze({
      nodeId: delayedSettlement ? "node_route_failure_delay01" : "node_route_failure_stuck01",
      bindingId: delayedSettlement ? "binding_route_failure_delay01" : "binding_route_failure_stuck01",
      platform: "workstation",
      roles: Object.freeze(["execution"]),
    });
    const nodeB = Object.freeze({
      nodeId: delayedSettlement ? "node_route_failure_delay02" : "node_route_failure_stuck02",
      bindingId: delayedSettlement ? "binding_route_failure_delay02" : "binding_route_failure_stuck02",
      platform: "jetson",
      roles: Object.freeze(["execution"]),
    });
    const clientA = createTestOnlyExecutionWorkerClient(rpcForManager(
      createExecutionJobManager({ worker: fakeWorker({ delayMs: 20 }) })
    ));
    const clientB = createTestOnlyExecutionWorkerClient(rpcForManager(
      createExecutionJobManager({ worker: fakeWorker({ delayMs: 20 }) })
    ));
    const [capabilitiesA, capabilitiesB] = await Promise.all([
      clientA.capabilities(),
      clientB.capabilities(),
    ]);
    const capabilityDigests = new Map([
      [nodeA.nodeId, capabilitiesA.capabilityDigest],
      [nodeB.nodeId, capabilitiesB.capabilityDigest],
    ]);
    const baseMs = Date.parse("2026-09-02T13:00:00.000Z");
    let clockMs = baseMs;
    let randomCounter = 0;
    let probeFails = false;
    const now = () => new Date(clockMs);
    const directory = await createIntegrationWorkerDirectory({
      rootDir,
      now,
      randomHex(bytes) {
        randomCounter += 1;
        return randomCounter.toString(16).padStart(bytes * 2, "0");
      },
      async probe(candidate) {
        if (probeFails) throw new Error("admission probe unavailable");
        const observedAt = now();
        return createWorkerAdmission(candidate, {
          transport: "lazyedge-private-http-v1",
          releaseId: "analysis-worker-r1",
          releaseDigest: contractDigest({ release: candidate.nodeId }),
          capabilitiesDigest: capabilityDigests.get(candidate.nodeId),
          canaryDigest: contractDigest({ canary: candidate.nodeId }),
          protocols: ["aginti-execution-worker-v1"],
          observedAt: observedAt.toISOString(),
          expiresAt: new Date(observedAt.valueOf() + 80_000).toISOString(),
        });
      },
    });
    const bindingAuthority = createTestOnlyExecutionWorkerBindingAuthority([
      { bindingId: nodeA.bindingId, client: clientA },
      { bindingId: nodeB.bindingId, client: clientB },
    ]);
    const router = createIntegrationExecutionWorkerRouter({
      directory,
      bindingAuthority,
      leaseHeartbeatMs: 25,
      leaseReleaseDrainMs: delayedSettlement ? 500 : 50,
    });
    const owner = "2".repeat(64);
    const operationStarted = deferred();
    const operationAborted = deferred();
    const operationSettle = deferred();
    const operationSettled = deferred();
    let routed = null;

    try {
      await directory.enroll(nodeA);
      await directory.enroll(nodeB);
      await directory.switchRole("execution", nodeA.nodeId, { expectedGeneration: 0 });
      routed = router.withClient(owner, async (_client, _route, _capabilities, routeContext) => {
        operationStarted.resolve();
        routeContext.signal.addEventListener("abort", () => operationAborted.resolve(), { once: true });
        await operationAborted.promise;
        await operationSettle.promise;
        operationSettled.resolve();
        throw routeContext.signal.reason || new Error("route interrupted");
      });
      // The drain can finish while the test is reading the lease. Observe the
      // rejection now and check the original promise in assert.rejects below.
      routed.catch(() => {});
      await withTimeout(operationStarted.promise, "route operation started");
      await directory.switchRole("execution", nodeB.nodeId, { expectedGeneration: 1 });
      probeFails = true;
      clockMs = baseMs + 30_000;
      await withTimeout(operationAborted.promise, "route heartbeat abort");
      assert.equal((await directory.status()).leases[0].nodeId, nodeA.nodeId);

      if (delayedSettlement) {
        await delayed(50);
        assert.equal((await directory.status()).leases[0].nodeId, nodeA.nodeId);
        operationSettle.resolve();
        await assert.rejects(
          withTimeout(routed, "delayed routed failure"),
          (error) => error?.code === "WORKER_PROBE_UNAVAILABLE"
        );
        assert.equal((await directory.status()).leases.length, 0);
        await directory.finalizeRole("execution", { expectedGeneration: 2 });
      } else {
        await assert.rejects(
          withTimeout(routed, "uncooperative routed failure"),
          (error) => error?.code === "WORKER_PROBE_UNAVAILABLE"
        );
        assert.equal((await directory.status()).leases[0].nodeId, nodeA.nodeId);
        await assert.rejects(
          directory.finalizeRole("execution", { expectedGeneration: 2 }),
          (error) => error?.code === "WORKER_DRAIN_INCOMPLETE"
        );
        operationSettle.resolve();
        await withTimeout(operationSettled.promise, "uncooperative operation cleanup");
        await delayed(75);
        assert.equal((await directory.status()).leases[0].nodeId, nodeA.nodeId);
        clockMs = baseMs + 91_000;
        await directory.finalizeRole("execution", { expectedGeneration: 2 });
      }
    } finally {
      operationSettle.resolve();
      await routed?.catch(() => {});
      router.close();
      await fs.rm(rootDir, { recursive: true, force: true });
    }
  }

  await runCase({ delayedSettlement: true });
  await runCase({ delayedSettlement: false });
}

await successfulExecution();
await publicActivationGates();
await rejectsCallerTransportFields();
credentialMetadataAcceptsSystemdOwnership();
await rejectsArtifactTamper();
await rejectsEventTamper();
await cancellationPropagates();
await awaitsProgressDeliveryAndPropagatesRejections();
await routedLeasePinsCutover();
await routedLeaseHeartbeatRenewsPinnedNodeAcrossSwitch();
await routedLeaseFailureCleanupPreservesPinUntilOperationSettles();

console.log("integration analysis coordinator smoke passed");
