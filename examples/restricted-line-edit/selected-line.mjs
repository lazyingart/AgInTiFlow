// Consumer example. The authenticated editor owns the document, selection and final save.
import { createHash } from "node:crypto";
import { createRestrictedApplicationRunner } from "@lazyingart/agintiflow/restricted-application";
import { dataFields } from "@lazyingart/agintiflow/restricted-application/contract";

const hash = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const MAX_SOURCE_UNITS = 65536;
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
    source.text.length > MAX_SOURCE_UNITS ||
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
    if (text.length - selected.length + replacement.length > MAX_SOURCE_UNITS)
      throw new Error("Edited document exceeds the source limit");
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
    acceptanceCriteria,
    exactCodePoints,
    allowOneRevision = false,
  }) {
    check(current);
    if (typeof instruction !== "string" || instruction.length > 2048 || !instruction.isWellFormed() ||
        !instruction.trim() || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u.test(instruction) ||
        Array.from(instruction).length > 1024)
      throw new Error("Supply a bounded edit instruction");
    if (
      (reviewLine !== undefined && typeof reviewLine !== "function") ||
      (acceptanceCriteria !== undefined && (!reviewLine || !oneLine(acceptanceCriteria))) ||
      (exactCodePoints !== undefined &&
        (!Number.isSafeInteger(exactCodePoints) || exactCodePoints < 1 || exactCodePoints > 32)) ||
      typeof allowOneRevision !== "boolean" ||
      (allowOneRevision && !reviewLine)
    )
      throw new Error("Invalid review policy");
    // Numbered fields make every position observable. The provider may emit keys
    // in any order. The editor assembles only a complete, locally validated set.
    const positions = exactCodePoints === undefined ? null :
      Array.from({ length: exactCodePoints }, (_, index) => "c" + (index + 1));
    const outputSchema = positions ? {
      type: "object",
      additionalProperties: false,
      required: positions,
      properties: Object.fromEntries(positions.map(name => [name, { type: "string", minLength: 1, maxLength: 1 }])),
    } : schema;
    function replacementFrom(proposal) {
      if (!positions) return proposal.replacement;
      const units = positions.map(name => proposal[name]);
      if (!units.every(unit => unit.isWellFormed())) throw new Error("Invalid character in proposal");
      return units.join("");
    }
    const runner = createRestrictedApplicationRunner({
      provider,
      tools: [],
      outputSchema,
      instructions:
        "Edit only the supplied line as the user requests. Preserve the language unless the user asks otherwise. " +
        (positions
          ? `Return the replacement in reading order, one Unicode code point in each field c1 through c${exactCodePoints}. Include every position.`
          : "Return a JSON object with the sole field replacement containing one line.") +
        (acceptanceCriteria === undefined ? "" : " The editor checks the replacement against acceptanceCriteria. Apply those criteria to the first proposal."),
      ...(reviewLine && {
        proposalReview: {
          readOnly: true,
          evaluate(proposal) {
            const replacement = replacementFrom(proposal);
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
        maxOutputTokens: positions ? Math.max(128, 32 + 12 * exactCodePoints) : 128,
      },
    });
    const result = await runner.run(
      { input: [{ type: "text", text: JSON.stringify({ selected, instruction, acceptanceCriteria }) }] },
      signal ? { signal } : {},
    );
    return candidate(replacementFrom(result.proposal), result.usage);
  }

  // Use literal only with text supplied in an explicit replacement field or
  // confirmed by the user. Quotation marks in arbitrary prose do not select it.
  function literal(current, replacement) {
    check(current);
    return candidate(replacement, Object.freeze({ steps: 0, toolCalls: 0 }));
  }
  return Object.freeze({ propose, literal });
}
