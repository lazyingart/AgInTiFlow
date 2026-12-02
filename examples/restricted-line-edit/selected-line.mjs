// Consumer example. The authenticated editor owns the document, selection and final save.
import { createHash } from "node:crypto";
import { createRestrictedApplicationRunner } from "@lazyingart/agintiflow/restricted-application";
import { dataFields } from "@lazyingart/agintiflow/restricted-application/contract";

const hash = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const oneLine = (text) =>
  typeof text === "string" &&
  text.isWellFormed() &&
  !!text.trim() &&
  !/[\p{Cc}\u2028\u2029]/u.test(text) &&
  Array.from(text).length <= 256;
const schema = {
  type: "object",
  additionalProperties: false,
  required: ["replacement"],
  properties: { replacement: { type: "string", minLength: 1, maxLength: 256 } },
};

function checkedSource(record) {
  const source = dataFields(record, ["owner", "id", "revision", "text"]);
  if (
    typeof source.owner !== "string" ||
    !source.owner ||
    typeof source.id !== "string" ||
    !source.id ||
    !Number.isSafeInteger(source.revision) ||
    source.revision < 1 ||
    typeof source.text !== "string" ||
    source.text.length > 65536 ||
    !source.text.isWellFormed()
  ) {
    throw new Error("Source unavailable");
  }
  return source;
}

// Build this closure from the selection the editor actually displayed. Restore a
// selection after restart only from an authenticated, revision-bound host record.
export function selectLine(source, number) {
  const { owner, id, revision, text } = checkedSource(source);
  if (!Number.isSafeInteger(number) || number < 1) throw new Error("Select one line");
  const lines = text.split(/(\r\n|[\n\r\u0085\u2028\u2029])/u);
  const i = (number - 1) * 2;
  const selected = lines[i];
  if (!oneLine(selected)) throw new Error("Select one bounded, nonempty line");
  const start = lines.slice(0, i).join("").length;
  const end = start + selected.length;
  const digest = hash(text);
  function check(current) {
    const latest = checkedSource(current);
    if (
      latest.owner !== owner ||
      latest.id !== id ||
      latest.revision !== revision ||
      hash(latest.text) !== digest
    )
      throw new Error("Selection changed");
    return latest.text;
  }

  function candidate(replacement, usage) {
    if (!oneLine(replacement) || replacement === selected)
      throw new Error("No valid single-line change");
    return Object.freeze({
      replacement,
      expectedRevision: revision,
      sourceDigest: digest,
      usage,
      // A save additionally requires the app's atomic revision check.
      preview(latest) {
        const currentText = check(latest);
        return currentText.slice(0, start) + replacement + currentText.slice(end);
      },
    });
  }

  async function propose({
    current,
    instruction,
    provider,
    signal,
    reviewLine,
    allowOneRevision = false,
  }) {
    check(current);
    if (typeof instruction !== "string" || !instruction.trim() || Array.from(instruction).length > 1024)
      throw new Error("Supply a bounded edit instruction");
    if (
      (reviewLine !== undefined && typeof reviewLine !== "function") ||
      typeof allowOneRevision !== "boolean" ||
      (allowOneRevision && !reviewLine)
    )
      throw new Error("Invalid review policy");
    const runner = createRestrictedApplicationRunner({
      provider,
      tools: [],
      outputSchema: schema,
      instructions:
        "Edit only the supplied line as the user requests. Return a JSON object with the sole field replacement containing one line. Preserve the language unless the user asks otherwise.",
      ...(reviewLine && {
        proposalReview: {
          readOnly: true,
          evaluate({ replacement }) {
            if (!oneLine(replacement) || replacement === selected)
              return {
                decision: "revise",
                feedback: "Return one changed line with no surrounding explanation or line break.",
              };
            return reviewLine(replacement);
          },
        },
      }),
      limits: {
        maxSteps: allowOneRevision ? 2 : 1,
        maxToolCalls: 1,
        timeoutMs: 12000,
        maxConcurrency: 1,
        maxOutputTokens: 128,
      },
    });
    const result = await runner.run(
      { input: [{ type: "text", text: JSON.stringify({ selected, instruction }) }] },
      signal ? { signal } : {},
    );
    return candidate(result.proposal.replacement, result.usage);
  }

  // Use literal only with text supplied in an explicit replacement field or
  // confirmed by the user. Quotation marks in arbitrary prose do not select it.
  function literal(current, replacement) {
    check(current);
    return candidate(replacement, Object.freeze({ steps: 0, toolCalls: 0 }));
  }
  return Object.freeze({ propose, literal });
}
