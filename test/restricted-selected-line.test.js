import assert from "node:assert/strict";
import test from "node:test";
import { selectLine } from "@lazyingart/agintiflow/restricted-application/selected-line";
import { selectLine as exampleSelectLine } from "../examples/restricted-line-edit/selected-line.mjs";
import "../examples/restricted-line-edit/check.mjs";

test("the public export and editor example use the same selection helper", () => {
  assert.equal(selectLine, exampleSelectLine);
  const current = { owner: "writer", id: "note", revision: 1, text: "Before\u0085🌙\u2029After" };
  const selection = selectLine(current, 2);
  const replacement = "🌱".repeat(255) + "\u00a0";
  assert.equal(selection.literal(current, replacement).preview(current), "Before\u0085" + replacement + "\u2029After");
  for (const invalid of [replacement + "x", "\u00a0\ufeff", "\ud800", "\udc00"]) {
    assert.throws(() => selection.literal(current, invalid), /single-line change/);
  }
});
