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
