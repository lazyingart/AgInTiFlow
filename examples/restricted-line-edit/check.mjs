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

test("the first request carries the editor's public criteria separately from the author's words", async () => {
  const acceptanceCriteria = "Exactly seven Han characters, including 晚风, without punctuation or spaces.";
  let calls = 0;
  const result = await propose({
    current: source, instruction: ask, reviewLine: reviewMeter, acceptanceCriteria,
    provider: { supportsImages: false, complete(request) {
      calls++;
      const input = JSON.parse(request.messages[1].content[0].text);
      assert.deepEqual(input, { selected: "远处一盏灯", instruction: ask, acceptanceCriteria });
      assert.equal(request.tools.length, 0);
      for (const hidden of [source.id, source.owner, draft.caption, "岸边慢慢起了雾"])
        assert.ok(!JSON.stringify(request).includes(hidden));
      return { type: "final", value: { replacement: line } };
    } },
  });
  assert.equal(result.replacement, line);
  assert.equal(calls, 1);
});

test("stating a criterion cannot authorize an invalid preview or a second submission", async () => {
  let calls = 0;
  const provider = { supportsImages: false, complete() {
    calls++;
    return { type: "final", value: { replacement: "远处一盏灯，晚风" } };
  } };
  await assert.rejects(propose({ current: source, instruction: ask, reviewLine: reviewMeter,
    acceptanceCriteria: "No punctuation.", provider }), e => e.code === "PROPOSAL_REJECTED");
  assert.equal(calls, 1);
});

test("invalid public criteria fail before dispatch and a criterion requires a host reviewer", async () => {
  const s = stub({ replacement: line });
  for (const acceptanceCriteria of [null, {}, "", "  ", "bad\nrule", "\ud800", "字".repeat(257)]) {
    await assert.rejects(propose({ current: source, instruction: ask, reviewLine: reviewMeter,
      acceptanceCriteria, provider: s.provider }), /Invalid review policy/);
  }
  await assert.rejects(propose({ current: source, instruction: ask,
    acceptanceCriteria: "Fit the label.", provider: s.provider }), /Invalid review policy/);
  assert.equal(s.count(), 0);
});

function fixedProvider(value, inspect = () => {}) {
  let calls = 0;
  return {
    provider: { supportsImages: false, complete(request) {
      calls++;
      inspect(request);
      return { type: "final", value };
    } },
    count: () => calls,
  };
}

test("fixed-length proposals assemble numbered Unicode code points in order before review", async () => {
  const value = { c3: "休", c1: "🌙", c4: "息", c2: " " };
  const expected = "🌙 休息";
  let reviews = 0;
  const s = fixedProvider(value, ({ outputSchema }) => {
    assert.deepEqual(outputSchema.required, ["c1","c2","c3","c4"]);
    assert.equal(outputSchema.additionalProperties, false);
  });
  const edit = await propose({
    current: source, instruction: "Leave a little space.", provider: s.provider, exactCodePoints: 4,
    reviewLine(text) { reviews++; assert.equal(text, expected); return { decision: "accept" }; },
  });
  assert.equal(reviews, 1);
  assert.equal(s.count(), 1);
  assert.equal(edit.replacement, expected);
  assert.equal(edit.preview(source), source.text.slice(0, -5) + expected);
});

test("the largest supported fixed-length line includes positions 10 through 32 in numeric order", async () => {
  const chars = Array.from("abcdefghijklmnopqrstuvwxyz012345");
  const value = Object.fromEntries(chars.map((c, i) => ["c" + (i + 1), c]).reverse());
  const edit = await propose({ current: source, instruction: "Make a label.", exactCodePoints: 32,
    provider: fixedProvider(value).provider });
  assert.equal(edit.replacement, chars.join(""));
});

for (const [name, value] of Object.entries({
  missing: { c1: "松" }, extra: { c1: "松", c2: "风", c3: "来" }, flat: { replacement: "松风" },
  empty: { c1: "", c2: "松" }, multi: { c1: "雨后", c2: "灯" },
  newline: { c1: "松", c2: "\n" }, surrogateHalves: { c1: "\ud83d", c2: "\ude42" },
})) {
  test("invalid fixed-length output cannot yield a preview or redispatch: " + name, async () => {
    const s = fixedProvider(value);
    await assert.rejects(propose({ current: source, instruction: ask, exactCodePoints: 2, provider: s.provider }));
    assert.equal(s.count(), 1);
  });
}

test("invalid lengths reject before dispatch", async () => {
  const s = fixedProvider({ c1: "灯" });
  for (const exactCodePoints of [0,-1,33,"7",1.5,null,NaN]) {
    await assert.rejects(propose({ current: source, instruction: ask, exactCodePoints, provider: s.provider }),
      /Invalid review policy/);
  }
  assert.equal(s.count(), 0);
});

test("malformed instructions fail before dispatch; multiline directions and astral text are supported", async () => {
  const s = fixedProvider({ replacement: line });
  for (const instruction of ["x\ud800","a\0b","x\u009b","🌱".repeat(1025)]) {
    await assert.rejects(propose({ current: source, instruction, provider: s.provider }), /bounded edit instruction/);
  }
  assert.equal(s.count(), 0);
  for (const instruction of ["Line one\r\n\tLine two","🌱".repeat(1024)]) {
    const edit = await propose({ current: source, instruction, provider: s.provider });
    assert.equal(edit.replacement, line);
  }
  assert.equal(s.count(), 2);
});

test("a fixed-length line still has to pass the editor's content review", async () => {
  const s = fixedProvider({ c1: "春", c2: "雨" });
  await assert.rejects(propose({ current: source, instruction: ask, exactCodePoints: 2, provider: s.provider,
    acceptanceCriteria: "Include 晚风.", reviewLine: text => {
      assert.equal(text, "春雨");
      return { decision: "revise", feedback: "Include 晚风." };
    } }), error => error.code === "PROPOSAL_REJECTED");
  assert.equal(s.count(), 1);
});

test("literal and model proposals stay within the source size accepted on the next edit", async () => {
  const full = { ...source, text: "a\n" + "q".repeat(65534) };
  const selection = selectLine(full, 1);
  assert.throws(() => selection.literal(full, "🪴"), /exceeds the source limit/);
  const s = fixedProvider({ c1: "🪴" });
  await assert.rejects(selection.propose({ current: full, instruction: "Use a plant emoji.",
    exactCodePoints: 1, provider: s.provider }), /exceeds the source limit/);
  assert.equal(s.count(), 1);
  const shorter = { ...full, text: full.text.slice(0, -1) };
  const text = selectLine(shorter, 1).literal(shorter, "🪴").preview(shorter);
  assert.equal(text.length, 65536);
  const next = { ...shorter, revision: shorter.revision + 1, text };
  assert.equal(selectLine(next, 1).literal(next, "a").preview(next), shorter.text);
});
