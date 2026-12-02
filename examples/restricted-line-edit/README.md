# Preview an edit to one selected line

Use this Node 22 example when an app user selects one line in an editor. The app supplies an authenticated record, its revision and the displayed line number. The user can send the replacement text directly or ask the configured provider for a suggestion. Both paths preserve every character outside that occurrence, including duplicate lines and the original line endings.

The example uses the published `@lazyingart/agintiflow/restricted-application` and `/contract` exports. Copy `selected-line.mjs` into a consuming project with an exact compatible SDK version. The examples were checked against `0.20.469-integration.0`.

```js
import { selectLine } from "./selected-line.mjs";

// loadForEditor belongs to the app. It enforces account access and returns
// exactly {owner, id, revision, text}. selectedNumber is one-based.
const selected = selectLine(await loadForEditor(), selectedNumber);
const edit = selected.literal(await loadForEditor(), confirmedReplacementText);
showPreview(edit.preview(await loadForEditor()));
```

The literal operation accepts an explicitly confirmed replacement field, including its exact punctuation. A prompt that happens to contain quotation marks does not supply this field.

For a creative suggestion, use the same selection and the app's approved provider. Only the instruction and selected line enter the model's user message. The SDK gets an empty tool catalog.

```js
const edit = await selected.propose({
  current: await loadForEditor(),
  instruction: "Make this line a little warmer.",
  provider: appTextProvider,
  signal: request.signal,
});
showPreview(edit.preview(await loadForEditor()));
```

The default is one model turn. For a measurable constraint such as length or a required phrase, supply a read-only `reviewLine(text)` that returns `{decision:"accept"}` or `{decision:"revise",feedback:"…"}`. Include that constraint in the user instruction before the first turn. Set `allowOneRevision: true` only when the app authorizes and budgets a second submission. A second content rejection yields `PROPOSAL_REJECTED`. A transport error cannot initiate a content correction. The app decides whether to offer another provider as a separate action.

Keep selection and account identity on the server. The helper checks identity, revision and the full text digest again when producing the preview. Commit through the app's own atomic revision check after reloading the selection; a preview does not reserve the record. The app also owns shared concurrency limits, request receipts, cancellation and billing. One fresh runner per request cannot implement a service-wide concurrency limit. Keep a shared bounded transport and drain it on shutdown.

Run the offline controls from the repository root:

```sh
node --test examples/restricted-line-edit/check.mjs
```

The tests cover duplicate occurrences, mixed line endings, unchanged metadata at the host boundary, stale edits, read-only proposal review, one optional correction and an interrupted provider. The two example modes need no shell, filesystem or rendering tools.
