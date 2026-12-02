# Preview an edit to one selected line

Use this Node 22 example when an app user selects one line in an editor. The app supplies an authenticated record, its revision and the displayed line number. The user can send the replacement text directly or ask the configured provider for a suggestion. Both paths preserve every character outside that occurrence, including duplicate lines and the original line endings.

The example uses the published `@lazyingart/agintiflow/restricted-application` and `/contract` exports. Copy `selected-line.mjs` into a consuming project and pin the SDK version used by your tests.

```js
import { selectLine } from "./selected-line.mjs";

// loadForEditor belongs to the app. It enforces account access and returns
// exactly {owner, id, revision, text}. selectedNumber is one-based.
const selected = selectLine(await loadForEditor(), selectedNumber);
const edit = selected.literal(await loadForEditor(), confirmedReplacementText);
showPreview(edit.preview(await loadForEditor()));
```

The literal operation accepts an explicitly confirmed replacement field, including its exact punctuation. A prompt that happens to contain quotation marks does not supply this field.

The source and resulting preview each fit within 65,536 UTF-16 code units. If a replacement would exceed the limit, the editor receives an error and keeps the original draft.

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

The default is one model turn. If your editor checks a format, pass its public rule in `acceptanceCriteria` so the model sees it before writing. Supply a matching read-only `reviewLine` function. For example, a field with a 40-character headline limit can use:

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

Keep selection and account identity on the server. The helper checks identity, revision and the full text digest again when producing the preview. Commit through the app's own atomic revision check after reloading the selection; a preview does not reserve the record. The app also owns shared concurrency limits, request receipts, cancellation and billing. One fresh runner per request cannot implement a service-wide concurrency limit. Keep a shared bounded transport and drain it on shutdown.

Run the offline controls from the repository root:

```sh
node --test examples/restricted-line-edit/check.mjs
```

The tests cover duplicate occurrences, mixed line endings, unchanged metadata at the host boundary, stale edits, read-only proposal review, one optional correction and an interrupted provider. The two example modes need no shell, filesystem or rendering tools.
