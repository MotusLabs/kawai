# Proposal

## Why

Switching back to a chat with a long history re-sends and re-mounts its
whole recent window every time, and the owner reaches Kawai over a remote
link. Measured on 2026-10-26 against real transcripts: the busiest window
was 2,322 events and 2.9 MB, and the browser spent about 80–110 ms of React
work plus 80–100 ms of layout re-mounting it on the server host. Since then
`bounded-chat-snapshot` capped each window at 500 events and 512 KiB, and
`slow-link-initial-load` compressed large messages, so a switch now costs at
most one budgeted window. It still costs that whole window even when the
client already holds all of it and only a few events are new.

Separately, an archived chat keeps its replayed history in server memory
for the rest of the process's run once anyone opens it. One archived lead
transcript (527 MB) held about 1 GB of heap.

This change keeps only those two decisions of the original proposal. The
other three have landed elsewhere:

- **D1 (size budget on the history window)** landed in
  `bounded-chat-snapshot` (implementation PR #520, archived as
  `openspec/changes/archive/2026-12-09-bounded-chat-snapshot/` in PR #531);
  its shared merge predicate `continuesEntry` landed earlier in PR #410.
- **D3 (compression of large non-terminal messages by default)** landed in
  `slow-link-initial-load` (implementation PR #522, archived as
  `openspec/changes/archive/2026-12-11-slow-link-initial-load/` in PR #550),
  using the `KAWAI_WS_DEFLATE` name from `rename-agentboard-to-kawai`.
- **D5 (tool-output elision, the full-output HTTP route, capped live
  batches, close on backpressure, any inbound message proves life)** landed
  in `bounded-chat-snapshot` (PRs #520 and #531). `quiet-tool-rows` (PR #535,
  archived as `openspec/changes/archive/2026-12-09-quiet-tool-rows/`) then
  replaced its 65,536-byte output prefix with whole-or-withheld payloads.

## What Changes

- **Switching back sends only what changed (D2).** A client that still
  holds a chat's transcript from this page load names its newest and oldest
  held events and the opaque history generation the server issued with
  them, beside the `historyFrom` it already sends when the user had loaded
  earlier history. The server answers with only the newer events plus the
  window's new start only when that generation still matches its memo, the
  new window starts within the held range, and no held tool call before
  that start has its result at or after it; the client appends them and
  trims what fell out of the recomputed window, giving the entries of the
  full snapshot for the same attach (same `historyFrom`). Anything else is
  today's full snapshot, including a late tool result across the new
  start. A replaced, released or replayed memo (server restart, Codex
  retry, release) issues a new generation, so a held transcript whose
  proof is missing, stale or unverifiable falls back. Because expansion
  still travels as `historyFrom`, an older server keeps the loaded history
  too. The ordinary reconnect of a shown chat is unchanged, and reopening
  still slides the window.
- **Eligible archived chats release their loaded history (D4).** An archived
  chat that no client has subscribed to for 10 minutes drops its history
  memo when exact replay is safe: no driver, no load in flight, no live
  events, no retryable Codex mark, and, for a chat with a source, a
  verification replay of the source that reproduces the memo exactly, with the source file's identity (device,
  inode, size, mtime, ctime) unchanged from before that replay to a final
  path check just after it. A chat that never started has no source and an
  empty memo, and is released on eligibility alone. A memo that fails any
  of these is kept whole, so, as of that final path check, the only
  readable copy is never discarded; a delete or rewrite by another process
  after the check reads as one just after the release. The next open
  replays the transcript again; while the source stays unchanged since the
  final path check it shows the same content.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `chat-sessions`: attaching and loading earlier history each gain a
  scenario for a resumed reopen; new requirements for resuming a held
  transcript on reopen and for releasing an archived chat's loaded history.

## Impact

- Server: `src/server/chat/historyWindow.ts` or a new sibling file
  (`resumeDecision`), `ChatSessionManager.ts` (history generation, `held` in
  `getSnapshot`, memo release timer; new logic goes in new files because the
  manager is already over the file-size limit), `ChatConnections.ts`
  (`held` on `chat-attach`, `noteWatched` on attach, detach and close).
- Client: `stores/chatTranscript.ts` (raw order, entry origins, held
  generation), `stores/chatStore.ts` (resume snapshot),
  `stores/chatAttachment.ts` (`held` on a reopen), `stores/chatHistoryPages.ts`
  (a page prepend keeps the raw fields and refreshes the generation).
- Wire (additive): `chat-attach` gains an optional `held`; `chat-snapshot`
  and `chat-history-page` replies gain an optional `historyEpoch`;
  `chat-snapshot` gains an optional `resume`. Older clients send no `held`
  and receive full snapshots; older servers ignore `held`.
- Docs at implementation: the chat architecture bullets, `AGENTS.md`, and
  `docs/recovery-matrix.md` rows for the resume fallback and memo release.
- Out of scope: tail-reading transcripts on first open after a restart,
  list virtualization, windowing nested worker transcripts, and releasing
  memos of live (non-archived) chats.
