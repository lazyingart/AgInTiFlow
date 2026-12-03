import readline from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { Writable } from "node:stream";
import { stripVTControlCharacters } from "node:util";
import { connectPersonalApi, matchesModelFamily, resolveApiEndpoint } from "./personal-api.js";

export const apiHelp = "aginti api [codex|claude] [--status]  —  chat with your API key, or check the endpoint and its reported allowance. Type /exit to leave chat.";

async function question(label, hidden = false) {
  const sink = hidden ? new Writable({ write(_chunk, _encoding, done) { done(); } }) : stdout;
  const rl = readline.createInterface({ input: stdin, output: sink, terminal: true, historySize: 0 });
  const controller = new AbortController();
  rl.once("SIGINT", () => controller.abort());
  rl.once("close", () => controller.abort());
  try {
    if (hidden) stdout.write(label);
    return await rl.question(hidden ? "" : label, { signal: controller.signal });
  } finally {
    rl.close();
    if (hidden) { sink.end(); stdout.write("\n"); }
  }
}

function terminalText(value) {
  return stripVTControlCharacters(value).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, "");
}

function dollars(nanodollars) {
  const digits = String(nanodollars).padStart(10, "0");
  return "$" + digits.slice(0, -9) + "." + digits.slice(-9).replace(/0+$/u, "").padEnd(2, "0");
}

export async function personalApiCommand(argv, {
  ask = question,
  secret = label => question(label, true),
  print = value => stdout.write(value + "\n"),
  interactive = stdin.isTTY && stdout.isTTY,
  connect = connectPersonalApi,
} = {}) {
  if (argv.length === 1 && ["--help", "-h"].includes(argv[0])) { print(apiHelp); return; }
  const statusOnly = argv.at(-1) === "--status";
  const args = statusOnly ? argv.slice(0, -1) : argv;
  if (args.length > 1 || (args.length && !["codex", "claude"].includes(args[0]))) throw new Error(apiHelp);
  if (!interactive) throw new Error("Open an interactive terminal to enter an endpoint and its private key.");

  const family = args[0] || (await ask("Provider [codex / claude] (codex): ")).trim().toLowerCase() || "codex";
  const official = resolveApiEndpoint(family);
  const value = (await ask(`API URL [${official.baseURL}] (or type temp): `)).trim();
  let endpoint = resolveApiEndpoint(family, value);
  let protocol = "auto";
  if (!statusOnly && family === "codex" && !endpoint.official && !endpoint.gateway && !/\/(responses|chat\/completions)\/?$/u.test(value)) {
    protocol = (await ask("Format [responses / chat] (responses): ")).trim().toLowerCase() || "responses";
    if (!["responses", "chat"].includes(protocol)) throw new Error("Choose responses or chat.");
    if (protocol === "responses") protocol = "auto";
    endpoint = resolveApiEndpoint(family, value, protocol);
  }
  print(`Connecting to ${endpoint.baseURL}`);
  const apiKey = await secret("Key for this endpoint (hidden, session only): ");
  if (!apiKey) return;
  const connection = connect({ family, baseURL: value, apiKey, protocol });
  if (statusOnly) {
    const snapshot = await connection.status();
    if (endpoint.gateway) {
      print(`${snapshot.models[0]} · ${snapshot.status === "ready" ? "Ready" : "Generation on hold (" + snapshot.reason + ")"}`);
      if (snapshot.allowance) {
        const { day, daily, lifetime } = snapshot.allowance;
        for (const [label, period] of [[day + " UTC", daily], ["Lifetime", lifetime]]) {
          print(`${label} · ${dollars(period.remaining)} gateway allowance left of ${dollars(period.limit)} (${dollars(period.spent)} spent, ${dollars(period.reserved)} reserved)`);
        }
      } else print("Gateway allowance unavailable.");
    } else {
      print(`Model catalog reachable with this key · ${snapshot.models.length} compatible model IDs listed`);
      if (snapshot.models.length) print(snapshot.models.slice(0, 8).join(", "));
    }
    print("Provider balance unavailable.");
    return;
  }
  let discovery;
  try { discovery = await connection.discover(); }
  catch (error) {
    if (endpoint.gateway || endpoint.official || ![404, 405].includes(error.status)) throw error;
    print("This server does not list models. Enter its exact model ID.");
  }
  const models = discovery?.models ?? [];
  const label = family === "codex" ? "Codex" : "Claude";
  let suggested = models[0];
  if (endpoint.official && !models.length) throw new Error(`No compatible ${label} model is listed for this key.`);
  if (endpoint.official && !matchesModelFamily(family, suggested)) {
    print(`No ${label} model listed for this key. Choose an OpenAI text model explicitly to use it.`);
    suggested = undefined;
  }
  if (models.length) print(`${endpoint.official && !suggested ? "OpenAI" : label} · ${models.slice(0, 8).join(", ")}`);
  if (discovery?.status === "hold") {
    print(`Generation on hold (${discovery.reason}).`);
    return;
  }
  const model = endpoint.gateway ? models[0] : (await ask(`Model ID${suggested ? " [" + suggested + "]" : ""}: `)).trim() || suggested;
  if (!model || (models.length && !models.includes(model))) throw new Error("Select a model ID available on this endpoint.");
  print(`${model} · ${endpoint.gateway ? "Single-message API" : "Text chat"} · /exit to return`);
  while (true) {
    const prompt = await ask("You › ");
    if (!prompt.trim() || prompt.trim() === "/exit") return;
    const answer = await connection.send(model, prompt);
    print(terminalText(answer));
  }
}
