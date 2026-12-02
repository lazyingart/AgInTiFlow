# Preview an edit to one selected line

Use this Node 22 example when an app user selects one line in an editor. The app supplies an authenticated record, its revision and the displayed line number. The user can send the replacement text directly or ask the configured provider for a suggestion. Both paths preserve every character outside that occurrence, including duplicate lines and the original line endings.

Install `@lazyingart/agintiflow@0.20.474-integration.0` and import the named ESM export in Node.js 22 or later.

```js
import { selectLine } from "@lazyingart/agintiflow/restricted-application/selected-line";

// loadForEditor belongs to the app. It enforces account access and returns
// exactly {owner, id, revision, text}. selectedNumber is one-based.
const selected = selectLine(await loadForEditor(), selectedNumber);
const edit = selected.literal(await loadForEditor(), confirmedReplacementText);
showPreview(edit.preview(await loadForEditor()));
```

`selectLine(source, number)` returns a frozen selection with `literal(current, replacement)` and asynchronous `propose(options)` methods. Each source record has exactly four enumerable data fields. The app supplies nonempty string identifiers `owner` and `id`, a positive safe integer `revision`, and well-formed Unicode `text` up to 65,536 UTF-16 code units. Lines are numbered from one. CRLF is one separator, as are lone CR, LF, NEL, line separator and paragraph separator.

Selected lines and replacements each contain 1–256 Unicode code points and must contain text after JavaScript whitespace trimming. The helper preserves leading and trailing spaces. It rejects control characters, line breaks, unpaired surrogates and unchanged replacements. A successful candidate exposes `replacement`, `expectedRevision`, `sourceDigest` (hex SHA-256 of the full UTF-8 source), `usage` and `preview(latest)`. Literal and provider proposals both reject a change that would grow the document beyond 65,536 UTF-16 code units. The preview returns the full edited text after rechecking the source.

The literal operation accepts an explicitly confirmed replacement field, including its exact punctuation. A prompt that happens to contain quotation marks does not supply this field.

For a creative suggestion, use the same selection and the app's approved provider. The model receives the selected line, the user's instruction and any public acceptance criteria the editor supplies. The SDK gets an empty tool catalog.

```js
const edit = await selected.propose({
  current: await loadForEditor(),
  instruction: "Make this line a little warmer.",
  provider: appTextProvider,
  signal: request.signal,
});
showPreview(edit.preview(await loadForEditor()));
```

The `instruction` accepts 1–1,024 Unicode code points with nonblank content. Tabs, CR and LF can appear in multiline instructions. Other C0 controls, DEL, C1 controls and unpaired surrogates fail before provider dispatch. Each invocation has a 12-second deadline. The default is one model turn. If your editor checks a format, pass its public rule in `acceptanceCriteria` so the model sees it before writing. Supply a matching read-only `reviewLine` function. For example, a field with a 40-character headline limit can use:

```js
const headlinePolicy = {
  acceptanceCriteria: "Keep the headline to 40 Unicode code points or fewer.",
  reviewLine(text) {
    return Array.from(text).length <= 40
      ? { decision: "accept" }
      : { decision: "revise", feedback: "Shorten the headline to 40 code points." };
  },
};
```

Pass `...headlinePolicy` in the `propose` options. Criteria are optional and limited to one line of 256 Unicode code points. Keep private editorial notes in the host app. The local reviewer decides whether the proposal can be shown. A rejection yields `PROPOSAL_REJECTED` by default. Set `allowOneRevision: true` only when the app authorizes and budgets a second submission. A second rejection also ends the operation. Transport failures cannot initiate a content correction.

For a short field that requires an exact length, set `exactCodePoints` to an integer from 1 through 32. The provider fills one named position per Unicode code point. The SDK validates each position and the editor assembles them in reading order before applying any content review. Use this option only for a code-point limit. Accented letters written with combining marks and joined emoji may span several code points. The author can review wording in the preview before saving.

Keep selection and account identity on the server. The helper checks identity, revision and the full text digest again when producing the preview. Commit through the app's own atomic revision check after reloading the selection. Another writer can change the record between preview and save. The app also owns shared concurrency limits, request receipts, cancellation and billing. One fresh runner per request cannot implement a service-wide concurrency limit. Keep a shared bounded transport and drain it on shutdown.

Run the offline controls from the repository root:

```sh
node --test examples/restricted-line-edit/check.mjs
```

The tests cover duplicate occurrences, mixed line endings, unchanged metadata at the host boundary, stale edits, read-only proposal review, one optional correction and an interrupted provider. The two example modes need no shell, filesystem or rendering tools.
