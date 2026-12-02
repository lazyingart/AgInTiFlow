import test from "node:test";
import assert from "node:assert/strict";
import { runSourceChecklist } from "../src/source-checklist.js";

test("one model selection produces exact source text in line order, including multilingual notes", async () => {
  let calls = 0;
  const run = await runSourceChecklist("草稿通过。\r\n\r\n印三份海报。\nReview the cover.", (sources, tool) => {
    calls++;
    assert.deepEqual(sources.map(x => x.line), [1, 3, 4]);
    assert.ok(Object.isFrozen(sources[0]));
    assert.equal(tool.name, "select_action_lines");
    return { lines: [4, 3] };
  });
  assert.equal(calls, 1);
  assert.deepEqual({ ...run.usage }, { steps: 2, toolCalls: 1 });
  assert.deepEqual(run.proposal.items.map(item => ({ ...item })), [{ line: 3, text: "印三份海报。" }, { line: 4, text: "Review the cover." }]);
});

test("a model cannot supply text, invent a line, select a blank line or repeat an item", async () => {
  for (const args of [{ lines: [1, 1] }, { lines: [2] }, { lines: [4] }, { lines: ["1"] },
                       { lines: [1], text: "invented" }, { lines: Array(25).fill(1) }]) {
    let calls = 0;
    await assert.rejects(runSourceChecklist("One\n\nThree", () => { calls++; return args; }));
    assert.equal(calls, 1);
  }
  const empty = await runSourceChecklist("It was sunny.", () => ({ lines: [] }));
  assert.deepEqual(empty.proposal.items, []);
});

test("input and cancellation gates precede transport; concurrent notes stay isolated", async () => {
  let calls = 0;
  const select = () => { calls++; return { lines: [1] }; };
  for (const input of [" ", "a\0b", "\ud800", "标".repeat(934), Array(65).fill("a").join("\n")]) {
    await assert.rejects(runSourceChecklist(input, select));
  }
  await assert.rejects(runSourceChecklist("One", select, { signal: AbortSignal.abort() }));
  assert.equal(calls, 0);
  const runs = await Promise.all(["First note", "第二个任务"].map(notes => runSourceChecklist(notes, select)));
  assert.deepEqual(runs.map(run => run.proposal.items[0].text), ["First note", "第二个任务"]);
});

test("a malformed synchronous transport result cannot run a then getter", async () => {
  let observed = false;
  const bad = Object.defineProperty({}, "then", { get() { observed = true; } });
  await assert.rejects(runSourceChecklist("Print the proof.", () => bad));
  assert.equal(observed, false);
});
