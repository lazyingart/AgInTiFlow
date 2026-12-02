import assert from "node:assert/strict";
import test from "node:test";
import { selectLine } from "./selected-line.mjs";
import { ask, draft, source, reviewMeter } from "./fixture.mjs";

const { propose } = selectLine(source, 5);
const line = "晚风轻拂一盏灯";
function stub(reply) {
  let count = 0;
  return {
    count: () => count,
    provider: {
      supportsImages: false,
      complete(request) {
        count++;
        assert.deepEqual(Array.from(request.tools), []);
        assert.equal(request.messages.length, 2);
        const user = JSON.parse(request.messages[1].content[0].text);
        assert.deepEqual(user, { selected: "远处一盏灯", instruction: ask });
        const bytes = JSON.stringify(request);
        for (const secret of [
          source.owner,
          source.id,
          draft.caption,
          draft.key,
          "[Verse]",
          "[Chorus]",
          "岸边慢慢起了雾",
        ]) {
          assert.ok(!bytes.includes(secret));
        }
        return { type: "final", value: reply };
      },
    },
  };
}
test("only the selected occurrence changes; mixed newlines and absence of final newline survive", async () => {
  const s = stub({ replacement: line });
  const preview = await propose({ current: source, instruction: ask, provider: s.provider });
  assert.equal(preview.preview(source), "[Verse]\r\n远处一盏灯\r\n岸边慢慢起了雾\n[Chorus]\r\n" + line);
  assert.equal(preview.expectedRevision, 7);
  assert.equal(s.count(), 1);
});
for (const [field, delta] of Object.entries({
  owner: { owner: "synthetic-author-B" },
  id: { id: "synthetic-draft-B" },
  revision: { revision: 8 },
  unselected: { text: source.text.replace("[Verse]", "[Verse 1]") },
  selected: { text: source.text + "。" },
})) {
  test("changed " + field + " before dispatch consumes no provider turn", async () => {
    const s = stub({ replacement: line });
    await assert.rejects(
      propose({ current: { ...source, ...delta }, instruction: ask, provider: s.provider }),
      /Selection changed/,
    );
    assert.equal(s.count(), 0);
  });
  test("changed " + field + " during dispatch cannot receive the candidate", async () => {
    const s = stub({ replacement: line });
    let latest = source;
    const provider = {
      supportsImages: false,
      async complete(req, ctx) {
        const value = await s.provider.complete(req, ctx);
        latest = { ...source, ...delta };
        return value;
      },
    };
    const preview = await propose({ current: source, instruction: ask, provider });
    assert.throws(() => preview.preview(latest), /Selection changed/);
    assert.equal(s.count(), 1);
  });
}
for (const [name, reply] of [
  ["whole draft", { brief: draft, message: "Done" }],
  ["extra field", { replacement: line, bpm: 140 }],
  ["CRLF", { replacement: line + "\r\n新副歌" }],
  ["Unicode separator", { replacement: line + "\u2028新副歌" }],
  ["NEL", { replacement: line + "\u0085新副歌" }],
  ["blank", { replacement: "  " }],
  ["unchanged", { replacement: "远处一盏灯" }],
  ["oversized", { replacement: "风".repeat(257) }],
]) {
  test(name + " is rejected without retry", async () => {
    const s = stub(reply);
    await assert.rejects(
      propose({ current: source, instruction: ask, provider: s.provider }),
      (e) => e.code === "OUTPUT_INVALID" || e.message === "No valid single-line change",
    );
    assert.equal(s.count(), 1);
  });
}
test("a cancelled request does not start a provider turn", async () => {
  const s = stub({ replacement: line });
  await assert.rejects(
    propose({ current: source, instruction: ask, provider: s.provider, signal: AbortSignal.abort() }),
    (e) => e.code === "CANCELLED",
  );
  assert.equal(s.count(), 0);
});
test("another editor can preserve duplicate English dialogue and trailing CRLF", async () => {
  const current = { ...source, text: "I see.\r\nI see.\r\n" };
  const edit = selectLine(current, 1);
  const result = await edit.propose({
    current,
    instruction: "Make just this reply a little warmer.",
    provider: {
      supportsImages: false,
      complete: () => ({ type: "final", value: { replacement: "I hear you." } }),
    },
  });
  assert.equal(result.preview(current), "I hear you.\r\nI see.\r\n");
  assert.throws(() => selectLine(current, 3));
  assert.throws(() => selectLine(current, 0));
});
test("a user-confirmed literal preserves exact Unicode and punctuation with zero model work", () => {
  const edit = selectLine(source, 5).literal(source, "风把月光送回家");
  assert.equal(edit.preview(source), source.text.slice(0, -"远处一盏灯".length) + "风把月光送回家");
  assert.deepEqual(edit.usage, { steps: 0, toolCalls: 0 });
  const current = { ...source, text: "x\r\nx\r\n" };
  const literal = selectLine(current, 1).literal(current, "Cafe\u0301 – 🌙");
  assert.equal(literal.preview(current), "Cafe\u0301 – 🌙\r\nx\r\n");
});
test("literal preview refuses a stale source, owner mismatch and additional lines", () => {
  const edit = selectLine(source, 5);
  assert.throws(() => edit.literal({ ...source, revision: 8 }, line), /Selection changed/);
  assert.throws(() => edit.literal(source, line + "\n"), /single-line change/);
  const pending = edit.literal(source, line);
  assert.throws(() => pending.preview({ ...source, owner: "other" }), /Selection changed/);
});
test("host snapshot is detached; malformed records cannot run additional getters", () => {
  const moving = { ...source };
  const selection = selectLine(moving, 5);
  moving.id = "another-draft";
  assert.throws(() => selection.literal(moving, line), /Selection changed/);
  let reads = 0;
  const accessor = {
    ...source,
    get text() {
      reads++;
      return source.text;
    },
  };
  assert.throws(() => selection.literal(accessor, line));
  assert.equal(reads, 0);
});
for (const [name, allowOneRevision, proposals, accepted, calls] of [
  ["review only", false, ["远处一盏灯，晚风"], false, 1],
  ["correct on first turn", true, [line], true, 1],
  ["one bounded correction", true, ["远处一盏灯，晚风", line], true, 2],
  ["two bad proposals", true, ["远处一盏灯，晚风", "晚风，远处一盏灯"], false, 2],
]) {
  test(name, async () => {
    let turns = 0;
    const provider = {
      supportsImages: false,
      complete(req) {
        assert.equal(req.tools.length, 0);
        if (turns === 1) {
          assert.equal(req.messages.length, 4);
          assert.ok(JSON.stringify(req.messages).includes(proposals[0]));
          assert.ok(JSON.stringify(req.messages).includes("不要标点"));
        }
        return { type: "final", value: { replacement: proposals[turns++] } };
      },
    };
    const result = propose({
      current: source,
      instruction: ask,
      provider,
      reviewLine: reviewMeter,
      allowOneRevision,
    });
    if (accepted) {
      const edit = await result;
      assert.equal(edit.replacement, line);
      assert.equal(edit.usage.proposalRevisions, calls - 1);
    } else await assert.rejects(result, (e) => e.code === "PROPOSAL_REJECTED");
    assert.equal(turns, calls);
  });
}
test("no content correction without a defined reviewer; ambiguous provider outcome is never revised", async () => {
  await assert.rejects(
    propose({ current: source, instruction: ask, provider: stub({}).provider, allowOneRevision: true }),
    /Invalid review policy/,
  );
  let calls = 0;
  await assert.rejects(
    propose({
      current: source,
      instruction: ask,
      reviewLine: reviewMeter,
      allowOneRevision: true,
      provider: {
        supportsImages: false,
        complete() {
          calls++;
          throw new Error("lost reply");
        },
      },
    }),
    (e) => e.code === "PROVIDER_FAILED",
  );
  assert.equal(calls, 1);
});
