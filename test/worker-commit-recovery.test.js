import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { INTEGRATION_ANALYSIS_PLANNER_SCHEMA_VERSION } from "../src/integration-analysis-planner.js";
import { createTestOnlyIntegrationAnalysisSessionService } from "../src/integration-analysis-session-service.js";
import { createTestOnlyIntegrationFileWorkerClient } from "../src/integration-file-worker-client.js";
import { FILE_WORKER_ROUTES } from "../src/integration-file-worker-contract.js";
import { TEST_BEARER_TOKEN } from "../scripts/fixtures/integration-document-worker-smoke-fixture.js";
import { errorResponse } from "../scripts/test-document-worker-fixture.js";
import { commitRequest, importRequest, issueRequest, pdf, scope, sha256 } from "./fixtures/acquired-paper.js";
import { createPaperHttpWorker } from "./fixtures/paper-worker.js";

const owner = { principalId: scope.principalId, browserSessionId: scope.browserSessionId };
const privateContent = "synthetic content belongs only on the file worker";
const manifest = { receiptDigest: "1".repeat(64), objects: [{ ref: "fobj_" + "a".repeat(43), index: 0, sha256: "2".repeat(64) }] };

function transport(fetchImpl) {
  return createTestOnlyIntegrationFileWorkerClient({
    endpoint: "http://127.0.0.1:18121", credential: TEST_BEARER_TOKEN, timeoutMs: 1000, fetchImpl,
  });
}

test("file client requires the worker's complete canonical error before assigning its status", async () => {
  const canonical = errorResponse(410, "ARTIFACT_CONTENT_GONE");
  const text = await canonical.text();
  for (const response of [
    new Response("<html>unmounted</html>", { status: 404 }),
    new Response(null, { status: 410 }),
    errorResponse(404, "INTERNAL_ERROR"),
    errorResponse(409, privateContent),
    errorResponse(410, "ARTIFACT_CONTENT_GONE", { "cache-control": "public" }),
    errorResponse(410, "ARTIFACT_CONTENT_GONE", { "content-length": "513" }),
    new Response(text.slice(0, -1), { status: 410, headers: canonical.headers }),
    new Response(text.trim(), { status: 410, headers: { ...Object.fromEntries(canonical.headers), "content-length": String(text.trim().length) } }),
  ]) {
    await assert.rejects(transport(() => response).commitArtifacts(scope, manifest), error => {
      assert.equal(error.status, 502);
      assert.equal(error.workerCode, "");
      assert.equal(error.cause, undefined);
      assert.ok(!error.message.includes(privateContent));
      return true;
    });
  }
  for (const [status, code] of [[404, "NOT_FOUND"], [410, "ARTIFACT_CONTENT_GONE"], [409, "IDEMPOTENCY_CONFLICT"]]) {
    await assert.rejects(transport(() => errorResponse(status, code)).commitArtifacts(scope, manifest),
      error => error.status === status && error.workerCode === code);
  }
});

for (const interruption of ["caller", "deadline"]) {
  test(`partial worker error honors ${interruption} during body read`, async () => {
    const readStarted = Promise.withResolvers();
    let cancelled = false;
    const stream = new ReadableStream({
      start(controller) { controller.enqueue(Uint8Array.of(123)); },
      pull() { readStarted.resolve(); },
      cancel() { cancelled = true; },
    }, { highWaterMark: 0 });
    const controller = new AbortController();
    const headers = errorResponse(410, "ARTIFACT_CONTENT_GONE").headers;
    const client = transport(() => new Response(stream, { status: 410, headers }));
    // Keep the event loop alive for the SDK's unref'ed request timer.
    const watchdog = setTimeout(() => controller.abort(new Error("test watchdog")), 5000);
    try {
      const rejected = assert.rejects(client.commitArtifacts(scope, manifest, { signal: controller.signal }), error => {
        assert.equal(error.workerCode, "");
        return interruption === "caller" ? error.status === 499 && error.cause === controller.signal.reason
          : !controller.signal.aborted && error.status === 503 && error.retryable;
      });
      await readStarted.promise;
      if (interruption === "caller") controller.abort(new Error("caller cancelled"));
      await rejected;
      assert.equal(cancelled, true);
    } finally { clearTimeout(watchdog); }
  });
}

for (const scenario of ["unreachable", "HTML 404", "unmounted worker route", "startup deadline", "tombstone", "idempotency conflict"]) {
  test(`pre-listen file commit reconciliation with ${scenario}`, async t => {
    let session;
    t.after(() => session?.close({ mode: "abort" }));
    const worker = await createPaperHttpWorker(t);
    const stateRoot = path.join(worker.parent, "analysis");
    let mode = "unreachable";
    const requests = [];
    const client = worker.client(async (url, init) => {
      if (new URL(url).pathname === FILE_WORKER_ROUTES.commit) {
        requests.push(JSON.parse(init.body));
        if (mode === "unreachable") throw Object.assign(new Error("transport unavailable"), { status: 410 });
        if (mode === "HTML 404") return new Response("<html>route unavailable</html>", { status: 404 });
        if (mode === "unmounted worker route") return fetch(new URL("/unmounted", url), { ...init, headers: {} });
        if (mode === "startup deadline") {
          return new Response(new ReadableStream({}), { status: 404, headers: errorResponse(404, "NOT_FOUND").headers });
        }
      }
      return fetch(url, init);
    });
    const analysisRunner = { async run(runScope, input, options) {
      let result = { schemaVersion: INTEGRATION_ANALYSIS_PLANNER_SCHEMA_VERSION,
        kind: "direct", toolCalls: 0, executionStatus: null, text: "Four.", artifacts: [] };
      if (input.prompt !== "What is two plus two?") {
        const bundle = await client.publish(runScope, { files: [
          { filename: "one.txt", content: privateContent, mime: "text/plain" },
          { filename: "two.md", content: "A second file.", mime: "text/markdown" },
        ] }, { signal: options.signal, authorizeRequest: options.onFilePublishIntent });
        for (const artifact of bundle.artifacts) await options.onArtifact(artifact);
        await options.onFileCommitIntent(bundle.artifacts);
        await client.commitArtifacts(runScope, { receiptDigest: bundle.receipt.digest, artifacts: bundle.artifacts }, { signal: options.signal });
        result = { ...result, kind: "analysis", toolCalls: 1, executionStatus: "succeeded", text: "Files ready.", artifacts: bundle.artifacts };
      }
      await options.onFinal(result);
      return result;
    } };
    const open = () => createTestOnlyIntegrationAnalysisSessionService({ analysisRunner, stateRoot, fileWorkerClient: client, fileWorkerEnabled: true });
    session = open();
    const thread = await session.createThread({ title: "File creation" }, owner);
    const started = await session.startRun({ threadId: thread.thread.id, input: { text: "Create two files." } }, owner);
    await session.waitForIdle();
    await session.close({ mode: "wait" });
    const [dir] = await fs.readdir(path.join(stateRoot, "scopes"));
    const read = async () => JSON.parse(await fs.readFile(path.join(stateRoot, "scopes", dir, "state.json"), "utf8")).state;
    const before = await read();
    assert.equal(before.runs[0].status, "running");
    assert.equal(before.artifacts.length, 2);
    assert.equal(before.documentCommitIntents[0].status, "pending");
    assert.ok(!JSON.stringify(before).includes(privateContent));
    const request = requests[0];
    mode = scenario;
    if (scenario === "tombstone") {
      const { runId, ...threadScope } = request.scope;
      const objects = request.objects.map(({ ref }) => ({ ref, runId, receiptDigest: request.receiptDigest }))
        .sort((a, b) => a.ref < b.ref ? -1 : 1);
      for (const phase of ["prepare", "commit"]) {
        await client.deleteObjects(threadScope, { phase, deletionId: "fdel_" + sha256("deletion"), objects });
      }
    } else if (scenario === "idempotency conflict") {
      // A distinct valid group already owns the same request ID in the worker ledger.
      const bytes = pdf(1000);
      const issue = issueRequest(bytes);
      const issued = await worker.fileStore.issueAcquiredPaper(issue);
      const group = await worker.fileStore.importAcquiredPaper(importRequest(issue, issued), bytes);
      await worker.fileStore.commit({ ...commitRequest(group), requestId: request.requestId });
    }
    session = open();
    const attempts = requests.length;
    if (scenario === "startup deadline") {
      await assert.rejects(session.recoverBeforeListen({ timeoutMs: 250 }), { code: "ANALYSIS_STARTUP_RECOVERY_TIMEOUT" });
      assert.deepEqual((await read()).documentCommitIntents, before.documentCommitIntents);
      mode = "unreachable";
    }
    const proof = await session.recoverBeforeListen({ timeoutMs: 5000 });
    assert.equal(requests.length - attempts, scenario === "startup deadline" ? 2 : 1);
    assert.equal(proof.nonterminalRunsObserved, 1);
    const after = await read();
    if (scenario === "tombstone" || scenario === "idempotency conflict") {
      assert.equal(after.runs[0].status, "failed");
      assert.equal(after.runs[0].error.code, "ANALYSIS_FILE_COMMIT_LOST");
      assert.deepEqual(after.documentCommitIntents, []);
      assert.deepEqual(after.artifacts, []);
      assert.equal(after.runs[0].events.filter(event => event.type === "run.failed").length, 1);
      assert.equal(proof.deferredOptionalDocumentRuns, 0);
    } else {
      assert.equal(proof.nonterminalRunsRecovered, 0);
      assert.equal(proof.nonterminalRunsRemaining, 1);
      assert.equal(proof.deferredOptionalDocumentRuns, 1);
      assert.equal(after.runs[0].status, "running");
      assert.deepEqual(after.documentCommitIntents, before.documentCommitIntents);
      assert.deepEqual(after.artifacts, before.artifacts);
      const ordinary = await session.createThread({ title: "Unrelated work" }, owner);
      const run = await session.startRun({ threadId: ordinary.thread.id, input: { text: "What is two plus two?" } }, owner);
      await session.waitForIdle();
      assert.equal((await session.getRunStatus({ runId: run.run.id }, owner)).run.status, "completed");
      mode = "restored";
      assert.equal((await session.getRunStatus({ runId: started.run.id }, owner)).run.status, "completed");
      const artifacts = (await session.listArtifacts({ runId: started.run.id }, owner)).artifacts;
      assert.deepEqual(artifacts.map(file => file.id), before.artifacts.map(file => file.id));
      const done = await read();
      assert.equal(done.documentCommitIntents[0].status, "committed");
      assert.equal(done.runs[0].events.filter(event => event.type === "artifact.created").length, 2);
      assert.equal(done.runs[0].events.filter(event => event.type === "run.completed").length, 1);
    }
    for (const replay of requests) assert.deepEqual(replay, request);
  });
}
