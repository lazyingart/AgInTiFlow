import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import {
  createFileIntegrationIdempotencyStore,
  IDEMPOTENCY_REQUEST_HASH_ALGORITHM,
  IDEMPOTENCY_RESPONSE_ENVELOPE,
} from "../src/integration-idempotency-store.js";
import { contractDigest, INTEGRATION_RPC_PATHS } from "../src/integration-policy.js";

function request(letter) {
  return {
    principalId: "principal-synthetic-" + letter,
    browserSessionId: letter.repeat(64),
    pathname: INTEGRATION_RPC_PATHS.threadsCreate,
    idempotencyKey: "synthetic-create-thread-" + letter,
    requestHash: contractDigest({ title: letter }),
    requestHashAlgorithm: IDEMPOTENCY_REQUEST_HASH_ALGORITHM,
    responseEnvelope: IDEMPOTENCY_RESPONSE_ENVELOPE,
  };
}

const reply = title => ({ schemaVersion: "1", title });
const noDispatch = () => assert.fail("a completed key was dispatched again");

async function fixture(t, recordCap) {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "idempotency-admission-"));
  t.after(() => fs.rm(rootDir, { recursive: true, force: true }));
  const epoch = Date.parse("2026-01-01T00:00:00Z");
  return (elapsed, options = {}) => createFileIntegrationIdempotencyStore({
    rootDir, recordCap, retentionMs: 1000, pendingLeaseMs: 100,
    now: () => new Date(epoch + elapsed), ...options,
  });
}

test("a held replay retains its response through expiry while another session reclaims a separate slot", async t => {
  const open = await fixture(t, 2);
  const [a, b, expired] = ["a", "b", "c"].map(request);
  const seed = open(0);
  await seed.runMutation(a, () => reply("A"));
  await seed.runMutation(expired, () => reply("Expired"));
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const beforeExpiry = open(999, {
    async faultInjector({ phase }) {
      if (phase === "response-load-before-read") {
        entered.resolve();
        await release.promise;
      }
    },
  });
  const replay = beforeExpiry.runMutation(a, noDispatch);
  try {
    await entered.promise;
    const afterExpiry = open(1001);
    assert.deepEqual(await afterExpiry.runMutation(b, () => reply("B")), reply("B"));
    assert.equal(await afterExpiry.inspectRecord(expired), null);
    assert.equal((await afterExpiry.inspectRecord(a)).state, "completed");
    assert.deepEqual(await afterExpiry.runMutation(b, noDispatch), reply("B"));
  } finally {
    release.resolve();
    assert.deepEqual(await replay, reply("A"));
  }
});

test("two sessions competing for the last slot admit one handler and replay the winner at capacity", async t => {
  const open = await fixture(t, 1);
  const requests = ["a", "b"].map(request);
  let dispatches = 0;
  const results = await Promise.allSettled(requests.map(context => open(0).runMutation(context, () => {
    dispatches++;
    return reply(context.principalId);
  })));
  assert.equal(dispatches, 1);
  const winner = results.findIndex(result => result.status === "fulfilled");
  assert.ok(winner >= 0);
  assert.equal(results[1 - winner].reason.code, "IDEMPOTENCY_STORE_FULL");
  const reopened = open(0);
  assert.equal(await reopened.inspectRecord(requests[1 - winner]), null);
  assert.deepEqual(await reopened.runMutation(requests[winner], noDispatch), results[winner].value);
  await assert.rejects(reopened.runMutation({
    ...requests[winner], requestHash: contractDigest({ title: "changed" }),
  }, noDispatch), { code: "IDEMPOTENCY_CONFLICT" });
});

test("a dead claimant's receipt recovery keeps its index while a different session completes", async t => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "idempotency-recovery-"));
  t.after(() => fs.rm(rootDir, { recursive: true, force: true }));
  const a = request("a");
  const nowMs = Date.now();
  const moduleUrl = new URL("../src/integration-idempotency-store.js", import.meta.url).href;
  // Exit from the handler after the store has durably admitted dispatch and
  // released both claim locks. Use the real pid/start identity for recovery.
  await promisify(execFile)(process.execPath, ["--input-type=module", "-e", `
    import { createFileIntegrationIdempotencyStore } from ${JSON.stringify(moduleUrl)};
    const [rootDir, nowMs, request] = process.argv.slice(1);
    const store = createFileIntegrationIdempotencyStore({ rootDir, now: () => new Date(Number(nowMs)) });
    await store.runMutation(JSON.parse(request), () => process.exit(0));
  `, rootDir, String(nowMs), JSON.stringify(a)]);

  const recovering = Promise.withResolvers();
  const release = Promise.withResolvers();
  let recoveries = 0;
  const store = createFileIntegrationIdempotencyStore({
    rootDir, now: () => new Date(nowMs + 30_001), recordCap: 2,
    recoveryAuthority: {
      owner: "aginti", explicit: true, beforeDispatchRecovery: true,
      afterDispatchBeforeResultRecovery: true, afterResultBeforePublicResponseRecovery: true,
    },
    async recoverPending(record) {
      assert.equal(record.principalId, a.principalId);
      assert.equal(record.recoveryStage, "after-dispatch-before-result");
      recoveries++;
      recovering.resolve();
      await release.promise;
      return reply("A");
    },
  });
  const pending = store.runMutation(a, noDispatch);
  try {
    await recovering.promise;
    const b = request("b");
    assert.deepEqual(await store.runMutation(b, () => reply("B")), reply("B"));
    assert.deepEqual(await store.runMutation(b, noDispatch), reply("B"));
    await assert.rejects(store.runMutation(request("c"), noDispatch), { code: "IDEMPOTENCY_STORE_FULL" });
  } finally {
    release.resolve();
    assert.deepEqual(await pending, reply("A"));
  }
  assert.deepEqual(await store.runMutation(a, noDispatch), reply("A"));
  assert.equal(recoveries, 1);
});
