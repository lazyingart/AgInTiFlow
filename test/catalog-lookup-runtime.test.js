import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";
import { currentCrossrefWork, requestedCrossrefLookup, searchWeb } from "../src/web-search.js";

const exec = promisify(execFile);
const doi = "10.1234/observations";
const prompt = `I have this DOI, ${doi}. Can you look it up in Crossref and tell me the publication date? Return JSON.`;
const root = fileURLToPath(new URL("../", import.meta.url));

test("one explicit catalog request, independent of output format", () => {
  assert.equal(requestedCrossrefLookup(prompt), doi);
  assert.equal(requestedCrossrefLookup(`请在 Crossref 查询这个 DOI：${doi}。`), doi);
  assert.equal(requestedCrossrefLookup(`Crossref で次の DOI を調べてください：${doi}。`), doi);
  for (const source of [`Format the citation for ${doi}.`, `Do not look up ${doi} in Crossref.`,
    `How do I query Crossref for ${doi}?`, `Check Crossref for ${doi} and 10.1111/other.`,
    `Translate this sentence: "Look up ${doi} in Crossref."`,
    `Reuse our earlier Crossref card for ${doi}; no new search.`]) assert.equal(requestedCrossrefLookup(source), "", source);
});

test("only the exact work receipt in this request satisfies the lookup", async () => {
  const work = await searchWeb({ query: doi }, { webSearchFetchImpl: async () => Response.json({
    status: "ok", "message-type": "work", message: { DOI: doi, title: ["Record"] },
  }) });
  const event = { type: "tool.completed", data: work };
  assert.equal(currentCrossrefWork([event], doi)?.doi, doi);
  for (const change of [{ provider: "openalex" }, { status: 404 }, { results: [] }, { dryRun: true },
    { searchUrl: "https://api.crossref.org/works" }, { query: "other" }]) {
    assert.equal(currentCrossrefWork([{ ...event, data: { ...work, ...change } }], doi), null);
  }
  assert.equal(currentCrossrefWork([{ ...event, type: "tool.failed" }], doi), null);
  assert.equal(currentCrossrefWork([event, { type: "goal.updated" }], doi), null);
});

test("persisted CLI enforces lookup on text and finish; explicit reuse and fresh checks differ", async t => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "aginti-catalog-cli-"));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const workspace = path.join(tmp, "workspace");
  await mkdir(workspace);
  async function run(mode, goal = prompt, resume) {
    const args = ["--import", path.join(root, "test/fixtures/catalog-lookup-provider.mjs"),
      path.join(root, "bin/aginti-cli.js"), "run", "--json", "--no-auto-update", "--cwd", workspace,
      "--provider", "deepseek", "--model", "deepseek-v4-flash", "--routing", "manual", "--task-profile", "chatops",
      "--no-scs", "-s", "safe", "--sandbox-mode", "host", "--no-shell", "--no-file-tools", "--no-wrappers",
      "--no-mcp", "--no-auxiliary-tools", "--no-parallel-scouts", "--web-search", "--package-install-policy", "block",
      "--max-steps", "6", "--dynamic-steps", "off", ...(resume ? ["--resume", resume] : []), goal];
    const { stdout } = await exec(process.execPath, args, { cwd: workspace, timeout: 20000, maxBuffer: 1<<20, env: {
      HOME: tmp, LANG: "C.UTF-8", PATH: process.env.PATH, DEEPSEEK_API_KEY: "synthetic-only",
      AGINTIFLOW_HOME: path.join(tmp,"aginti"), AGINTIFLOW_HOUSEKEEPING: "0", AGINTIFLOW_NO_WEB_AUTO_START: "1", CATALOG_TEST_CASE: mode,
    } }).catch(error => { if (error.code === 1 && error.stdout) return error; throw error; });
    const value = JSON.parse(stdout);
    const ledger = await readFile(path.join(tmp,"aginti","sessions",value.sessionId,"events.jsonl"), "utf8");
    return { value, events: ledger.trim().split("\n").map(JSON.parse) };
  }
  for (const mode of ["finish", "content", "date-mismatch"]) {
    const { value, events } = await run(mode);
    assert.equal(value.reason, "catalog_lookup_unverified", JSON.stringify(value));
    assert.equal(value.goalStatus, "paused");
    assert.equal(events.some(e => e.type === "session.finished"), false);
    assert.doesNotMatch(value.result, /2100/);
  }
  const { value, events } = await run("repair");
  assert.equal(value.goalStatus, "completed");
  assert.equal(JSON.parse(value.result).papers[0].publicationDate, "2004-08");
  assert.equal(events.filter(e => e.type === "completion.catalog_lookup_unverified").length, 1);
  const reused = await run("reuse", "Give me the same saved citation again. Use what you already found.", value.sessionId);
  assert.equal(reused.value.goalStatus, "completed");
  assert.equal(reused.events.filter(e => e.type === "tool.completed" && e.data.toolName === "web_search").length, 1);
  const fresh = await run("finish", prompt, value.sessionId);
  assert.equal(fresh.value.reason, "catalog_lookup_unverified");
});
