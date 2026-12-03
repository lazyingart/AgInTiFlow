import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

// Distribution qualification deliberately resolves the public dependency graph
// online. Repository npm ci and an offline cache do not prove consumer installs.
const root = fileURLToPath(new URL("../", import.meta.url));
const manifest = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8"));
assert.equal(manifest.name, "@lazyingart/agintiflow");
assert.ok(process.env.npm_execpath, "Invoke through npm run pack:verify-runtime.");
const npmCli = process.env.npm_execpath;
const cache = process.env.npm_config_cache || path.join(os.homedir(), ".npm");
// Consumer tests include real persisted child runtimes. Bound concurrency rather
// than letting CPU count decide, and allow the complete set on small CI hosts.
const testConcurrency = 2;
// Sequential batches keep each watchdog bounded on cold two-core runners.
const batchTimeoutMs = 600_000;
const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "aginti-package-runtime-"));
const env = {
  PATH: process.env.PATH, ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
  HOME: temporary, XDG_CONFIG_HOME: path.join(temporary, "config"),
  NPM_CONFIG_USERCONFIG: path.join(temporary, "npmrc"), NPM_CONFIG_REGISTRY: "https://registry.npmjs.org",
  npm_config_cache: cache, PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: "1",
  AGINTIFLOW_HOME: path.join(temporary, "agent-home"),
  AGINTIFLOW_NO_AUTO_UPDATE: "1", AGINTIFLOW_NO_WEB_AUTO_START: "1", LANG: "C.UTF-8",
};
function run(command, args, cwd, timeout = 120000) {
  const result = spawnSync(command, args, { cwd, env, encoding: "utf8", timeout, maxBuffer: 16 * 1024 * 1024 });
  if (result.error || result.status !== 0) {
    // Retain the last completed cases on timeout instead of replacing all
    // progress with spawnSync's error. This environment contains no auth keys.
    if (result.stdout) process.stderr.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
  }
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr || result.stdout || "Package runtime command failed.");
  return result.stdout;
}
const npm = (args, cwd) => run(process.execPath, [npmCli, ...args], cwd);
let receipt;
try {
  await fs.writeFile(env.NPM_CONFIG_USERCONFIG, "", { mode: 0o600 });
  const [packed] = JSON.parse(npm(["pack", "--json", "--pack-destination", temporary], root));
  const prefix = path.join(temporary, "prefix");
  npm(["install", "--global", "--prefix", prefix, "--ignore-scripts", "--prefer-online", "--no-audit", "--no-fund",
    path.join(temporary, packed.filename)], temporary);
  const installed = path.join(prefix, ...(process.platform === "win32" ? ["node_modules"] : ["lib", "node_modules"]), manifest.name);
  const actual = JSON.parse(await fs.readFile(path.join(installed, "package.json"), "utf8"));
  assert.equal(actual.version, manifest.version);
  for (const name of ["aginti", "aginti-cli"]) {
    const version = run(process.execPath, [path.join(installed, actual.bin[name]), "--version"], temporary, 15000).trim();
    assert.equal(version, manifest.version);
  }
  const consumerStarted = performance.now();
  const consumerFiles = ["test/package-runtime-dependencies.test.js", "test/package-runtime-verifier.test.js", "test/model-http-boundary.test.js", "test/model-response-budget.test.js", "test/model-response-runtime.test.js", "test/text-tool-turn.test.js", "test/native-text-tool-turn.test.js", "test/native-tool-json.test.js", "test/native-tool-json-runtime.test.js", "test/publish-status-intent.test.js", "test/remote-image-input.test.js", "test/native-session-run-lock.test.js",
    "test/text-artifact-contract.test.js", "test/scoped-discovery-recovery.test.js", "test/native-text-artifact-contract.test.js",
    "test/native-command-recovery.test.js", "test/native-command-recovery-runtime.test.js",
    "test/native-turn-boundary.test.js", "test/native-turn-runtime.test.js", "test/inbox-dispatch-fence.test.js", "test/inbox-lock-liveness.test.js", "test/inbox-lock-queue-continuity.test.js", "test/native-tool-checkpoint-runtime.test.js", "test/native-completion-delivery-runtime.test.js", "test/native-precompletion-cancellation.test.js", "test/native-interruption-durability.test.js", "test/file-creation-intent.test.js", "test/cli-startup-input.test.js", "test/file-checksum.test.js", "test/file-checksum-runtime.test.js", "test/preserved-input-intent.test.js", "test/preserved-mutation-target.test.js",
    "test/japanese-file-preservation.test.js",
    "test/preservation-output-role.test.js", "test/native-preservation-output.test.js",
    "test/explicit-command-preamble.test.js", "test/native-command-preamble.test.js",
    "test/command-mutation-observation.test.js", "test/native-command-observation.test.js",
    "test/task-document-read-role.test.js", "test/native-task-document-role.test.js",
    "test/cli-run-resume-runtime.test.js", "test/native-openai-responses.test.js",
    "test/long-job-metadata.test.js",
    "test/long-job-status-publication.test.js",
    "test/deferred-job-handoff.test.js", "test/native-background-handoff-runtime.test.js",
    "test/long-job-context-receipt.test.js", "test/native-long-job-checkpoint-runtime.test.js",
    "test/native-host-command.test.js", "test/native-shell-cancellation-runtime.test.js",
    "test/native-shell-outcome.test.js", "test/native-command-observer-process.test.js",
    "test/advisory-invocation.test.js", "test/advisory-invocation-runtime.test.js", "test/tool-wrappers-lifecycle.test.js", "test/advisory-mutation-intent.test.js", "test/requested-program-recovery.test.js",
    "test/workspace-patch-line-endings.test.js", "test/native-patch-line-endings.test.js",
    "test/workspace-file-publication.test.js", "test/workspace-file-publication-runtime.test.js",
    "test/workspace-read-authority.test.js", "test/native-read-window-runtime.test.js",
    "test/project-instruction-boundary.test.js", "test/native-project-instructions-runtime.test.js",
    "test/workspace-path-policy.test.js", "test/native-workspace-scope-runtime.test.js",
    "test/workspace-cancellation.test.js", "test/native-workspace-cancellation.test.js",
    "test/native-tool-context.test.js", "test/native-tool-context-runtime.test.js",
    "test/stale-source-recovery.test.js", "test/native-stale-source-runtime.test.js",
    "test/workspace-source-metadata.test.js", "test/native-patch-artifact-evidence.test.js", "test/native-move-metadata.test.js",
    "test/artifact-validation-context.test.js", "test/artifact-validation-runtime.test.js",
    "test/prepatch-source-boundary.test.js", "test/prepatch-source-runtime.test.js",
    "test/synchronous-source-read.test.js", "test/document-producer-source.test.js", "test/document-source-cancellation-runtime.test.js",
    "test/diagnostic-command-outcomes.test.js", "test/diagnostic-command-outcomes-runtime.test.js",
    "test/readonly-answer-planning.test.js", "test/readonly-answer-planning-runtime.test.js",
    "test/saved-result-lookup.test.js", "test/saved-result-lookup-runtime.test.js",
    "test/scs-json-budget.test.js",
    "test/scs-historical-observations.test.js",
    "test/acceptance-continuation.test.js", "test/acceptance-continuation-runtime.test.js",
    "test/failed-test-source-boundary.test.js", "test/failed-test-source-runtime.test.js", "test/pending-file-creation-phase.test.js",
    "test/writer-source-read-boundary.test.js", "test/writer-source-read-runtime.test.js",
    "test/project-cache-authority.test.js",
    "test/project-map-shape.test.js",
    "test/readonly-sed-inspection.test.js", "test/source-alias-preservation.test.js",
    "test/readonly-awk-validation.test.js", "test/readonly-awk-runtime.test.js",
    "test/partial-patch-recovery.test.js", "test/partial-patch-runtime.test.js",
    "test/workspace-delete-preimage.test.js", "test/native-delete-preimage-runtime.test.js",
    "test/retained-execution-context.test.js",
    "test/verification-input-freshness.test.js",
    "test/quoted-credential-boundary.test.js", "test/native-quoted-credential-runtime.test.js",
    "test/public-page-connection.test.js", "test/make-intent-evidence.test.js", "test/research-source-address.test.js",
    "test/catalog-lookup-runtime.test.js",
    "test/restricted-native-history.test.js", "test/restricted-proposal-review.test.js", "test/restricted-source-revocation.test.js",
    "test/restricted-deepseek-http.test.js",
    "test/restricted-flash-alias.test.js",
    "test/restricted-memo-service.test.mjs",
    "test/restricted-callback-result.test.js",
    "test/restricted-json-byte-budget.test.js",
    "test/empty-file-intent.test.js",
    "test/derived-copy-evidence.test.js",
    "test/copy-file-evidence.test.js",
    "test/restricted-startup-isolation.test.js",
    "test/restricted-selection-profile.test.js",
    "test/read-request-gate.test.js",
    "test/directory-lock-release.test.js",
    "test/restricted-cancellation-observation.test.js",
    "test/restricted-native-call-identity.test.js",
    "test/restricted-selected-line.test.js",
    "test/restricted-native-failure-classification.test.js",
    "test/restricted-native-finalizer.test.js",
    "test/scs-proof-budget.test.js", "test/output-clause-boundary.test.js",
    "test/model-terminal-quota.test.js",
    "test/safe-chat-completion.test.js", "test/restricted-provider-conformance.test.js",
    "test/native-checkpoint-continuation.test.js",
    "test/current-task-window.test.js",
    "test/saved-text-edit-readback.test.js",
    "test/hosted-tool-disclosure.test.js",
    "test/native-current-task-selection.test.js",
    "test/continuation-edit-intent.test.js",
    "test/artifact-instruction-boundary.test.js",
    "test/named-transform-obligations.test.js",
    "test/dependency-security-boundaries.test.js", "test/worker-commit-recovery.test.js",
    "test/integration-analysis-scheduling.test.js", "test/integration-idempotency-admission.test.js"];
  // Node can omit a missing explicit test path when other paths match. Prove
  // the required cohort is actually present before spawning its test runner.
  for (const name of consumerFiles) assert.ok((await fs.lstat(path.join(installed, name))).isFile(), `Required packaged test is absent: ${name}`);
  assert.equal(new Set(consumerFiles).size, consumerFiles.length, "Duplicate packaged test path");
  const batches = [[], []];
  for (const [index, name] of consumerFiles.toSorted().entries()) batches[index % batches.length].push(name);
  const consumerBatches = [];
  for (const files of batches) {
    const start = performance.now();
    const log = run(process.execPath, ["--experimental-test-module-mocks", "--test", "--test-reporter=tap",
      `--test-concurrency=${testConcurrency}`, ...files], installed, batchTimeoutMs);
    const counts = new Map();
    for (const [, key, value] of log.matchAll(/^# (tests|pass|fail|cancelled|skipped|todo) (\d+)\r?$/gm)) {
      assert.ok(!counts.has(key), `Duplicate TAP summary: ${key}`);
      counts.set(key, Number(value));
    }
    const tests = counts.get("tests");
    assert.ok(Number.isSafeInteger(tests) && tests > 0, "Missing or empty consumer batch");
    assert.equal(counts.get("pass"), tests, "Every consumer case must pass");
    for (const key of ["fail", "cancelled", "skipped", "todo"]) assert.equal(counts.get(key), 0, key);
    consumerBatches.push({ files: files.length, tests, durationMs: Math.round(performance.now() - start) });
    console.error(`Verified packaged batch ${consumerBatches.length}/${batches.length} (${files.length} files, ${tests} cases)`);
  }
  const consumerTests = consumerBatches.reduce((total, batch) => total + batch.tests, 0);
  assert.equal(consumerTests, 3989, "Required packaged consumer case count");
  receipt = { version: manifest.version, files: packed.files.length, onlineDependencyResolution: true,
    preferOnline: true, installScriptsDisabled: true, consumerTests, testConcurrency,
    consumerTimeoutMs: batches.length * batchTimeoutMs, batchTimeoutMs, consumerBatches,
    passedTests: consumerTests, cancelledTests: 0, skippedTests: 0,
    consumerDurationMs: Math.round(performance.now() - consumerStarted), failures: 0, cliVersionsVerified: true };
} finally {
  await fs.rm(temporary, { recursive: true, force: true });
}
await assert.rejects(fs.stat(temporary), { code: "ENOENT" });
console.log(JSON.stringify({ ...receipt, temporaryPrefixRemoved: true }));
