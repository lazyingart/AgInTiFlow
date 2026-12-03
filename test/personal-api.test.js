import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { connectPersonalApi, resolveApiEndpoint } from "../src/personal-api.js";
import { personalApiCommand } from "../src/personal-api-cli.js";

const key = "test-user-issued-credential";
function fixture(family, handle, options = {}) {
  const requests = [];
  const client = connectPersonalApi({ family, apiKey: key, ...options, fetchImpl: async (url, init) => {
    const req = new Request(url, init);
    requests.push({ url: new URL(url), method: req.method, headers: req.headers, redirect: req.redirect,
      body: req.method === "POST" ? await req.json() : null });
    const out = handle(requests.at(-1));
    return out instanceof Response ? out : Response.json(out);
  } });
  return { client, requests };
}
const reply = { object: "response", status: "completed", output: [{ type: "message", role: "assistant",
  content: [{ type: "output_text", text: "seven" }] }] };

test("official defaults, both pasted temp URLs, custom prefixes and full generation URLs", () => {
  assert.equal(resolveApiEndpoint("codex").baseURL, "https://api.openai.com/v1");
  assert.equal(resolveApiEndpoint("claude").baseURL, "https://api.anthropic.com/v1");
  for (const family of ["codex", "claude"]) {
    const e = resolveApiEndpoint(family, "temp");
    assert.equal(e.gateway, true);
    assert.deepEqual(resolveApiEndpoint(family, e.baseURL + e.operation), e);
  }
  assert.equal(resolveApiEndpoint("codex", "https://example.org/customer/v1/chat/completions").baseURL, "https://example.org/customer/v1");
  assert.equal(resolveApiEndpoint("claude", "http://[::1]:8123/v1/messages").operation, "/messages");
  for (const url of ["http://example.org", "https://host:password@example.org/v1", "https://x/v1?key=X",
    "https://x/#token", "https://x/a/../v1", "file:///tmp/key", "https://api.anthropic.com/v1",
    "https://codex-temp-api.lazying.art:8000", "https://codex-temp-api.lazying.art/untrusted",
    "https://claude-temp-api.lazying.art", "https://x/v1/messages"]) {
    assert.throws(() => resolveApiEndpoint("codex", url));
  }
});

test("OpenAI bearer, catalog freshness, exact two-turn conversation and no ambient settings", async () => {
  const { client, requests } = fixture("codex", r => r.method === "GET"
    ? { data: [{ id: "embedding", created: 800 }, { id: "codex-first", created: 10 }, { id: "codex-second", created: 20 }] } : reply);
  assert.deepEqual((await client.discover()).models.slice(0, 2), ["codex-second", "codex-first"]);
  assert.equal(await client.send("codex-second", "what time?"), "seven");
  await client.send("codex-second", "again?");
  assert.deepEqual(requests.map(r => r.url.href), ["/models", "/responses", "/responses"].map(s => "https://api.openai.com/v1" + s));
  assert.deepEqual(requests[2].body.input.map(m => m.content), ["what time?", "seven", "again?"]);
  assert.equal(requests[1].body.store, false);
  assert.ok(requests.every(r => r.headers.get("authorization") === "Bearer " + key && r.redirect === "error"));
  assert.ok(requests.every(r => !r.headers.has("x-api-key")));
  await client.send("other-model", "different");
  assert.equal(requests.at(-1).body.input.length, 1);
});

test("Anthropic official Messages uses its native version, key header and available models", async () => {
  const { client, requests } = fixture("claude", r => r.method === "GET"
    ? { data: [{ id: "claude-old", created_at: "2025-01-01" }, { id: "claude-new", created_at: "2026-01-01" }] }
    : { type: "message", role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "こんにちは" }] });
  assert.equal((await client.discover()).models[0], "claude-new");
  assert.equal(await client.send("claude-new", "hello"), "こんにちは");
  assert.deepEqual(requests[1].body, { model: "claude-new", messages: [{ role: "user", content: "hello" }], max_tokens: 2048 });
  assert.equal(requests[1].url.href, "https://api.anthropic.com/v1/messages");
  for (const req of requests) {
    assert.equal(req.headers.get("x-api-key"), key);
    assert.ok(req.headers.has("anthropic-version"));
    assert.equal(req.headers.has("authorization"), false);
  }
});

test("custom OpenAI Chat Completions uses chosen prefix and native content", async () => {
  const { client, requests } = fixture("codex", () => ({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: "yes" } }] }),
    { baseURL: "https://my.example/api/v3/chat/completions" });
  assert.equal(await client.send("project/model", "continue"), "yes");
  assert.equal(requests[0].url.href, "https://my.example/api/v3/chat/completions");
  assert.equal(requests[0].body.messages[0].content, "continue");
});

test("truncation, tool requests, failed generation and oversized response never become an answer", async () => {
  const bad = [
    ["codex", { ...reply, status: "incomplete" }],
    ["codex", { ...reply, output: [...reply.output, { type: "function_call" }] }],
    ["claude", { type: "message", role: "assistant", stop_reason: "max_tokens", content: [{ type: "text", text: "partial" }] }],
    ["claude", { type: "message", role: "assistant", stop_reason: "tool_use", content: [] }],
    ["codex", new Response('"' + "x".repeat(512 * 1024) + '"')],
  ];
  for (const [family, value] of bad) {
    const { client, requests } = fixture(family, () => value);
    await assert.rejects(client.send("m", "hi"));
    assert.equal(requests.length, 1);
  }
});

test("real fetch refuses cross-origin redirects with the credential; no retry or secret in errors", async t => {
  let leaked = 0, calls = 0;
  async function server(handler) {
    const s = http.createServer(handler); await new Promise(resolve => s.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise(resolve => s.close(resolve)));
    return "http://127.0.0.1:" + s.address().port;
  }
  const target = await server((_req, res) => { leaked++; res.end("{}"); });
  const source = await server((_req, res) => { calls++; res.writeHead(307, { Location: target + "/secret" }); res.end(); });
  const api = connectPersonalApi({ family: "claude", baseURL: source, apiKey: key });
  await assert.rejects(api.discover(), e => !e.message.includes(key));
  await assert.rejects(api.send("claude-test", "hello"), /may have been processed/);
  assert.equal(calls, 2); assert.equal(leaked, 0);
});

test("custom model manually entered when discovery unsupported; auth failure blocks sending", async () => {
  for (const status of [404, 401, 503]) {
    const { client, requests } = fixture("claude", r => r.method === "GET" ? new Response(null, { status }) :
      { type: "message", role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "ok" }] }, { baseURL: "https://my.example" });
    const input = ["https://my.example", "my-model", "hello", "/exit"], seen = [];
    const run = personalApiCommand(["claude"], { ask: () => input.shift(), secret: () => key, print: s => seen.push(s),
      interactive: true, connect: () => client });
    if (status === 404) { await run; assert.ok(seen.includes("ok")); }
    else { await assert.rejects(run); assert.equal(requests.length, 1); }
    assert.ok(!seen.join().includes(key));
  }
});

test("official picker lists only available family models while custom catalogs support local names", async () => {
  const catalog = { data: [{ id: "codex-retired", created: 200, shutdown_date: "2000-01-01" },
    { id: "text-embedding-model", created: 300 }, { id: "codex-live", created: 40 }] };
  const direct = fixture("codex", () => catalog).client;
  assert.deepEqual((await direct.discover()).models, ["codex-live"]);
  const custom = fixture("codex", () => ({ data: [{ id: "my-model" }] }), { baseURL: "https://my.example" }).client;
  assert.deepEqual((await custom.discover()).models, ["my-model"]);
});

test("an official key listing only general GPT models requires an explicit choice", async () => {
  const { client, requests } = fixture("codex", r => r.method === "GET" ? { data: [{ id: "gpt-6.2-sol" }] } : reply);
  for (const explicit of [false, true]) {
    const answers = ["", explicit ? "gpt-6.2-sol" : "", "hello", "/exit"];
    const run = personalApiCommand(["codex"], { interactive: true, connect: () => client, ask: () => answers.shift(),
      print: () => {}, secret: () => key });
    if (explicit) await run;
    else { await assert.rejects(run, /Select a model/); assert.equal(requests.length, 1); }
  }
  assert.deepEqual(requests.map(r => r.method), ["GET", "GET", "POST"]);
});

const period = { limit: 250000000, spent: 89250, reserved: 1000, remaining: 249909750 };
const usage = { route: "codex", model: "codex-fixture", status: "hold", reason: "downstream_eligibility_hold",
  provider_balance: null, local: { unit: "USD_nanodollars", utc_day: "2026-12-04", daily: period, lifetime: period } };

test("status reads the temp key's allowance at nanodollar precision even while generation is held", async () => {
  const { client, requests } = fixture("codex", () => usage, { baseURL: "temp" });
  const seen = [];
  await personalApiCommand(["codex", "--status"], { interactive: true, ask: () => "temp",
    secret: () => key, connect: () => client, print: line => seen.push(line) });
  assert.deepEqual(requests.map(r => [r.method, r.url.href, r.headers.get("authorization"), r.body]), [
    ["GET", "https://codex-temp-api.lazying.art/v1/usage", "Bearer " + key, null],
  ]);
  assert.ok(seen.some(line => line.includes("Generation on hold (downstream_eligibility_hold)")));
  assert.ok(seen.includes("2026-12-04 UTC · $0.24990975 gateway allowance left of $0.25 ($0.00008925 spent, $0.000001 reserved)"));
  assert.ok(seen.includes("Provider balance unavailable."));
  assert.ok(!seen.join().includes(key));
});

test("status rejects inconsistent meters, foreign health, unknown units and invalid dates", async () => {
  for (const change of [
    { route: "claude" }, { model: "line\nbreak" }, { provider_balance: 12 }, { local: null },
    { local: { ...usage.local, unit: "USD" } }, { local: { ...usage.local, utc_day: "2026-02-30" } },
    { local: { ...usage.local, daily: { ...period, remaining: period.limit } } },
    { local: { ...usage.local, daily: { ...period, spent: -1 } } },
    { local: { ...usage.local, daily: { ...period, limit: 2 ** 54 } } },
  ]) {
    const { client, requests } = fixture("codex", () => ({ ...usage, ...change }), { baseURL: "temp" });
    await assert.rejects(client.status(), /invalid or incomplete/);
    assert.deepEqual(requests.map(r => r.method), ["GET"]);
  }
  const denied = fixture("claude", () => new Response(null, { status: 401 }), { baseURL: "temp" });
  await assert.rejects(denied.client.status(), { status: 401 });
  assert.equal(denied.requests.length, 1);
});

test("official and private compatible endpoints receive only the catalog GET for status", async () => {
  for (const [family, url] of [["codex", ""], ["claude", "https://host.example/teams/one/v1"]]) {
    const { client, requests } = fixture(family, () => ({ data: [{ id: family + "-fixture" }] }), { baseURL: url });
    const seen = [];
    await personalApiCommand([family, "--status"], { interactive: true, ask: () => url,
      secret: () => key, connect: () => client, print: line => seen.push(line) });
    assert.deepEqual(requests.map(r => [r.method, r.url.href]), [["GET", client.endpoint.baseURL + "/models"]]);
    assert.ok(seen.includes(family + "-fixture")); assert.ok(seen.includes("Provider balance unavailable."));
    assert.ok(!seen.some(line => line.includes("gateway allowance")));
  }
});
