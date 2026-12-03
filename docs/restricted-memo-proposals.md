# Propose a checklist append

A notes app can use `@lazyingart/agintiflow/restricted-application/memo-proposal` to turn a request like “Add blue cups to the picnic list, keep the rest” into a reviewable change. The app supplies an authenticated search for each request and decides whether to save the proposal.

```js
import { createRestrictedMemoService } from "@lazyingart/agintiflow/restricted-application/memo-proposal";

const service = createRestrictedMemoService({ provider, timeoutMs: 10_000 });
const proposal = await service.run({ text }, {
  selectedMemoId, memoSearch: searchForThisAccount, signal,
});
```

Create one service per worker. Supply an explicit text provider implementing the restricted SDK's `complete` method. The DeepSeek HTTP client's `provider` supports `deepseek-flash` and `deepseek-v4-pro`. Each turn accepts at most two provider calls, one read and 512 output tokens per call. The total deadline is at most ten seconds. Two turns may overlap. Pending work that ignores cancellation occupies its slot until it settles.

The host supplies `selectedMemoId` from the user's selection and binds `memoSearch({ query }, { callId, signal })` to the authenticated account. Return `{ matches, hasMore }` with at most one complete memo. The memo snapshot has `id`, `revision`, `title`, `content`, `kind`, `status`, `tags`, `due_at` and `items`. Each item has `id`, `text` and `completed`. IDs are lowercase UUIDs and revisions are positive safe integers.

The response has `reply` and `changes`. An empty change list can carry a clarification. A proposed append needs a unique, selected open memo read in this turn, its exact revision, an item quoted from the request and space within the 32-item limit. The returned snapshot retains existing items in order. Its proposed item has `id: null` and `completed: false`. Before writing, the app checks consent, ownership and the current revision, assigns a new item ID, and applies its own idempotency rules. A timeout or ambiguous provider failure ends the call without automatic retry.

An accepted append fits two independent 16 KiB limits in UTF-8 JSON. One covers the returned proposal, including its reply. The other covers the next search page, `{ matches: [memo], hasMore: false }`, assuming the host preserves all fields, assigns the new item a fresh canonical 36-character UUID, and increments the revision by exactly one. Both limits include JSON escaping and punctuation. A page of exactly 16,384 bytes fits. A memo at `Number.MAX_SAFE_INTEGER` can still be read for clarification, but cannot receive an append. The proposal carries the original revision and a null item ID until the host commits it. If the host changes other fields, it must check the size of the resulting page.

For Linux process-isolation qualification, run `bash scripts/qualify-restricted-memo-service.sh` from the installed package with Node 22, bubblewrap and user namespaces available. This uses fictional accounts, a mock provider and a private network namespace. A production host separately configures its worker, provider access and spending limits.

## Append to an attached checklist

When the user attaches a particular checklist, resolve that attachment under the signed-in account and check its revision. The attached-memo service can turn a request such as “Paper plates—sorry, blue cups. Keep the rest” into a proposal in one provider call. It gives the provider the title and the user's request. The checklist body, tags, IDs, revision and existing items stay with the host unless the user includes them in their request.

```js
import { createRestrictedAttachedMemoService } from "@lazyingart/agintiflow/restricted-application/memo-proposal";

// Construct once per worker. Supply the trusted, text-only provider explicitly.
const service = createRestrictedAttachedMemoService({ provider, timeoutMs: 10_000 });
const proposal = await service.run({ text }, {
  selectedMemoId: attachment.id,
  selectedMemoRevision: attachment.revision,
  memo: authorizedMemoSnapshot,
  signal,
});
```

Supply the complete snapshot using the same fields as a search result above. Both selection fields come from the authenticated attachment. A stale revision, different ID, malformed row or full checklist fails validation before provider dispatch. This profile exposes zero tools and accepts a clarification or one quoted item for an open checklist. Requests that need research or inspection of other notes belong on the app's ordinary route.

The returned `changes` use the same revision-bound proposal and byte limits as search. Before applying a change, the app obtains confirmation and checks ownership, consent and the original revision in its write transaction. Show a saved status only after that transaction succeeds. Reopening the note then uses the app-issued item ID and new revision.

Titles, tags and checklist items must survive both JavaScript and Python edge trimming byte for byte. This includes the Unicode next-line character (U+0085) and ASCII separators U+001C through U+001F. Both proposal profiles preserve interior whitespace.
