import { randomBytes } from "node:crypto";

const families = {
  codex: { official: "https://api.openai.com", temp: "https://codex-temp-api.lazying.art", path: "/responses" },
  claude: { official: "https://api.anthropic.com", temp: "https://claude-temp-api.lazying.art", path: "/messages" },
};
const validModel = id => typeof id === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/u.test(id);
const invalidResponse = () => new Error("The endpoint returned an invalid or incomplete response.");

export function resolveApiEndpoint(family, value = "", protocol = "auto") {
  if (!Object.hasOwn(families, family)) throw new Error("Choose codex or claude.");
  const spec = families[family];
  const input = value === "temp" ? spec.temp : value || spec.official;
  const invalid = () => new Error("Enter an HTTPS API base URL or generation URL, without credentials, query or fragment.");
  if (typeof input !== "string" || input.length > 2048 || /[\s\\?#%\x00-\x1f\x7f]/u.test(input) ||
      !/^https?:\/\/[^/@]+(?:\/|$)/iu.test(input) || /\/\.{1,2}(?:\/|$)/u.test(input)) throw invalid();
  let url;
  try { url = new URL(input); } catch { throw invalid(); }
  if (url.username || url.password || url.hostname.endsWith(".") ||
      (url.protocol !== "https:" && !["127.0.0.1", "[::1]"].includes(url.hostname))) throw invalid();
  let path = url.pathname.replace(/\/$/u, "");
  if (!/^(?:\/[A-Za-z0-9._~-]+)*$/u.test(path)) throw invalid();
  const suppliedPath = ["/chat/completions", "/responses", "/messages"].find(suffix => path.endsWith(suffix));
  if (suppliedPath) path = path.slice(0, -suppliedPath.length);
  const operation = protocol === "chat" ? "/chat/completions" : protocol === "auto" ? suppliedPath || spec.path : null;
  if (!operation || (suppliedPath && suppliedPath !== operation) ||
      ((family === "claude") !== (operation === "/messages"))) throw new Error("The endpoint protocol does not match the selected provider.");
  const reserved = Object.values(families).flatMap(s => [s.official, s.temp]);
  const knownOrigin = reserved.find(v => new URL(v).hostname === url.hostname);
  if (knownOrigin && (url.origin !== knownOrigin || ![spec.temp, spec.official].includes(url.origin) ||
      (path && path !== "/v1") || (url.origin === spec.temp && operation !== spec.path))) throw invalid();
  return Object.freeze({ family, origin: url.origin, baseURL: url.origin + (path || "/v1"), operation,
    gateway: url.origin === spec.temp, official: url.origin === spec.official });
}

async function boundedJson(response) {
  let bytes = 0;
  const chunks = [];
  if (!response.body) throw invalidResponse();
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > 512 * 1024) throw invalidResponse();
    chunks.push(chunk);
  }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw invalidResponse(); }
}

export function matchesModelFamily(family, id) {
  return (family === "codex" ? /(?:^|[-/])codex(?:[-/]|$)/i : /(?:^|\/)claude[-.]/i).test(id);
}

function listedModels(endpoint, catalog) {
  if (!Array.isArray(catalog?.data) || catalog.data.length > 4096) throw invalidResponse();
  // Compatible servers may expose arbitrary model IDs. Prefer the requested
  // family, then provider creation time. An undated list keeps provider order.
  const preferred = id => matchesModelFamily(endpoint.family, id);
  const alternative = id => endpoint.family === "codex" && /^gpt-\d/i.test(id) &&
    !/(?:audio|image|realtime|transcribe|tts|search|embedding)/i.test(id);
  function timestamp(item) {
    if (Number.isSafeInteger(item.created) && item.created >= 0) return item.created;
    return typeof item.created_at === "string" ? Date.parse(item.created_at) / 1000 || 0 : 0;
  }
  const today = new Date().toISOString().slice(0, 10);
  const entries = catalog.data.filter(item => validModel(item?.id) && (!endpoint.official || preferred(item.id) || alternative(item.id)) &&
    !["retired", "deprecated"].includes(item.lifecycle) &&
    !(typeof item.shutdown_date === "string" && item.shutdown_date <= today));
  entries.sort((a, b) => Number(preferred(b.id)) - Number(preferred(a.id)) || timestamp(b) - timestamp(a));
  return [...new Set(entries.map(item => item.id))];
}

function answerFrom(raw, operation) {
  let text;
  if (operation === "/chat/completions") {
    const choice = raw?.choices?.[0];
    if (choice?.finish_reason === "stop" && choice.message?.role === "assistant" &&
        !choice.message.tool_calls?.length && !choice.message.function_call) text = choice.message.content;
  } else if (operation === "/messages") {
    if (raw?.type === "message" && raw.role === "assistant" && ["end_turn", "stop_sequence"].includes(raw.stop_reason) &&
        Array.isArray(raw.content) && raw.content.every(p => p?.type === "text" && typeof p.text === "string")) {
      text = raw.content.map(p => p.text).join("\n");
    }
  } else if (raw?.object === "response" && raw.status === "completed" && !raw.error && Array.isArray(raw.output)) {
    const parts = [];
    for (const item of raw.output) {
      if (item?.type === "reasoning") continue;
      if (item?.type !== "message" || item.role !== "assistant" || (item.status && item.status !== "completed") ||
          !Array.isArray(item.content) || !item.content.every(p => p?.type === "output_text" && typeof p.text === "string")) throw invalidResponse();
      parts.push(...item.content.map(p => p.text));
    }
    text = parts.join("\n");
  }
  if (typeof text !== "string" || !text.trim()) throw invalidResponse();
  return text;
}

function gatewayHealth(report, family) {
  if (report?.route !== family || !validModel(report.model) || !["hold", "ready"].includes(report.status) ||
      (report.status === "ready" ? report.reason !== null : typeof report.reason !== "string" ||
        !/^[a-z][a-z0-9_]{0,79}$/u.test(report.reason))) throw invalidResponse();
  return { models: [report.model], status: report.status, reason: report.reason };
}

function gatewayAllowance(report, family) {
  if (report.provider_balance !== null) throw invalidResponse();
  if (family === "claude" && report.local === null) return null;
  const local = report.local;
  if (family !== "codex" || local?.unit !== "USD_nanodollars" ||
      typeof local.utc_day !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(local.utc_day) ||
      !Number.isFinite(Date.parse(local.utc_day)) ||
      new Date(local.utc_day).toISOString().slice(0, 10) !== local.utc_day) throw invalidResponse();
  function period(value) {
    const fields = ["spent", "reserved", "remaining", "limit"];
    if (!value || !fields.every(k => Number.isSafeInteger(value[k]) && value[k] >= 0) ||
        value.remaining !== Math.max(0, value.limit - value.spent - value.reserved)) throw invalidResponse();
    return Object.fromEntries(fields.map(k => [k, value[k]]));
  }
  return { day: local.utc_day, daily: period(local.daily), lifetime: period(local.lifetime) };
}

export function connectPersonalApi({ family, baseURL, apiKey, protocol, fetchImpl = fetch }) {
  const endpoint = resolveApiEndpoint(family, baseURL, protocol);
  if (typeof apiKey !== "string" || !/^[\x21-\x7e]{1,1024}$/u.test(apiKey)) throw new Error("Enter the key issued for this endpoint.");
  const headers = family === "claude" && !endpoint.gateway
    ? { "x-api-key": apiKey, "anthropic-version": endpoint.official ? "2026-10-21" : "2023-06-01" }
    : { Authorization: "Bearer " + apiKey };
  async function request(url, body, extra = {}) {
    let response;
    try {
      response = await fetchImpl(url, { method: body ? "POST" : "GET", redirect: "error", credentials: "omit",
        signal: AbortSignal.timeout(body ? 90000 : 15000),
        headers: { ...headers, ...extra, ...(body && { "Content-Type": "application/json" }) }, ...(body && { body }) });
      if (response.ok) return await boundedJson(response);
      await response.body?.cancel();
    } catch {
      throw new Error(body ? "No verified answer. The request may have been processed. Automatic retry is disabled."
        : "Could not read the selected endpoint.");
    }
    const status = response.status;
    throw Object.assign(new Error(`Endpoint returned HTTP ${status}.${body ? " No retry was sent." : ""}`), { status });
  }
  async function discover() {
    if (endpoint.gateway) return gatewayHealth(await request(endpoint.origin + "/healthz"), family);
    const models = listedModels(endpoint, await request(endpoint.baseURL + "/models"));
    return { models, status: "listed", reason: null };
  }
  async function status() {
    if (!endpoint.gateway) return discover();
    // The authenticated usage snapshot includes this route's health and the caller's allowance.
    const report = await request(endpoint.baseURL + "/usage");
    return { ...gatewayHealth(report, family), allowance: gatewayAllowance(report, family) };
  }
  // History is private to this connection and model; temp accepts only the current user message.
  let history = [], historyModel;
  async function send(model, prompt) {
    if (!validModel(model)) throw new Error("Enter a valid model ID.");
    if (typeof prompt !== "string" || !prompt.trim() || prompt.includes("\0") ||
        Buffer.byteLength(prompt) > (endpoint.gateway ? 2800 : 32768)) throw new Error("Message is empty or exceeds the endpoint limit.");
    const prior = !endpoint.gateway && model === historyModel ? history : [];
    const messages = [...prior, { role: "user", content: prompt }];
    const path = endpoint.operation;
    let payload = path === "/responses" ? { model, input: messages, store: false, max_output_tokens: 2048 } :
      path === "/messages" ? { model, messages, max_tokens: 2048 } : { model, messages, max_completion_tokens: 2048 };
    let extra;
    if (endpoint.gateway) {
      const health = await discover();
      if (health.status !== "ready") throw new Error(`Generation on hold (${health.reason}).`);
      if (model !== health.models[0]) throw new Error("Gateway model changed. Reconnect to select it.");
      payload = family === "codex" ? { model, input: prompt } : { model, messages };
      extra = { "Idempotency-Key": randomBytes(16).toString("hex") };
    }
    const body = JSON.stringify(payload);
    if (Buffer.byteLength(body) > (endpoint.gateway ? 4096 : 128 * 1024)) throw new Error("Conversation exceeds the endpoint limit. Open a new connection.");
    let text;
    try {
      text = answerFrom(await request(endpoint.baseURL + path, body, extra), path);
    } catch (error) {
      if (extra) throw Object.assign(new Error(`${error.message} Gateway request ID ${extra["Idempotency-Key"]}.`), { status: error.status });
      throw error;
    }
    if (!endpoint.gateway) {
      historyModel = model;
      history = [...messages, { role: "assistant", content: text }];
    }
    return text;
  }
  return Object.freeze({ endpoint, discover, status, send });
}
