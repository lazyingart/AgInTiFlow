import { createRestrictedApplicationRunner } from "./restricted-application.js";
import { types } from "node:util";
import { assertNoCredentials, fail, jsonSnapshot } from "./restricted-application-contract.js";

const MAX_LINES = 64;
const MAX_ITEMS = 24;
const lineNumber = { type: "integer", minimum: 1, maximum: MAX_LINES };
const object = properties => ({
  type: "object", properties, required: Object.keys(properties), additionalProperties: false,
});
const selection = object({ lines: { type: "array", items: lineNumber, maxItems: MAX_ITEMS } });
const result = object({ items: { type: "array", maxItems: MAX_ITEMS, items: object({
  line: lineNumber, text: { type: "string", minLength: 1, maxLength: 2800 },
}) } });

// The host supplies an explicitly selected transport. The model can select
// line numbers. Only the read tool can supply text for the published artifact.
export async function runSourceChecklist(notes, select, options = {}) {
  if (typeof notes !== "string" || !notes.isWellFormed() || !notes.trim() ||
      Buffer.byteLength(notes) > 2800 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(notes)) fail("INVALID_INPUT");
  assertNoCredentials(notes);
  const lines = notes.split(/\r\n|[\n\r\u0085\u2028\u2029]/u);
  if (lines.length > MAX_LINES || typeof select !== "function" || types.isProxy(select)) fail("INVALID_INPUT");
  const sources = jsonSnapshot(lines.map((text, index) => ({ line: index + 1, text: text.trim() }))
    .filter(source => source.text));
  const byLine = new Map(sources.map(source => [source.line, source]));
  const runner = createRestrictedApplicationRunner({
    instructions: "Select actionable source lines and return their original text in source order.",
    provider: { supportsImages: false, async complete(request, { signal }) {
      const last = request.messages.at(-1);
      if (last.role === "tool") return { type: "final", value: last.value };
      // Exactly one transport submission. Finalization above consumes only
      // the observed read result and never initiates another provider call.
      const tool = request.tools[0];
      const returned = select(sources, tool, { signal });
      if (types.isProxy(returned)) fail("INVALID_SELECTION");
      const args = types.isPromise(returned) ? await returned : returned;
      return { type: "tool_calls", calls: [{ id: "selection", name: tool.name, arguments: jsonSnapshot(args) }] };
    } },
    tools: [{
      name: "select_action_lines", description: "Select the line numbers containing actionable tasks. Select each once, or return an empty list if none apply.",
      readOnly: true, inputSchema: selection, outputSchema: result,
      execute({ lines: selected }) {
        if (new Set(selected).size !== selected.length || selected.some(line => !byLine.has(line))) fail("INVALID_SELECTION");
        return { items: selected.toSorted((a, b) => a - b).map(line => byLine.get(line)) };
      },
    }],
    outputSchema: result,
    limits: { maxSteps: 2, maxToolCalls: 1, maxCallsPerStep: 1, maxConcurrency: 1, timeoutMs: 45_000 },
  });
  return runner.run({ input: [{ type: "text", text: "Build the checklist from this invocation’s notes." }] }, options);
}
