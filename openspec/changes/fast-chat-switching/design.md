# Design

## Context

This change originally carried five decisions. Three have landed through
other changes and are removed here; the decision ids D2 and D4 are kept so
earlier reviews and journal entries still point at the right text.

- **D1 — size budget on the history window: landed.** `bounded-chat-snapshot`
  built it (PR #520) and archived it with its specs
  (`openspec/changes/archive/2026-12-09-bounded-chat-snapshot/`, PR #531).
  `historyWindow` now applies `HISTORY_MAX_EVENTS = 500` and
  `HISTORY_MAX_BYTES = 512 * 1024` over the projected events, with quiet-part
  cuts and the shared `continuesEntry` predicate (PR #410). Main spec:
  "The history window has a size budget", "A late tool result never widens
  the window", and the budgeted "Attaching delivers the recent history
  window" and "Users load earlier history on request".
- **D3 — compression of large non-terminal messages: landed.**
  `slow-link-initial-load` built it (PR #522) and archived it
  (`openspec/changes/archive/2026-12-11-slow-link-initial-load/`, PR #550),
  including the compression half of the old probe 1.1. Main spec:
  `terminal-streaming` › "WebSocket compression applies to large
  non-terminal messages", under the `KAWAI_WS_DEFLATE` name from
  `rename-agentboard-to-kawai`.
- **D5 — large tool outputs stop stalling a live connection: landed.**
  `bounded-chat-snapshot` (PRs #520, #531) built tool-output elision, the
  full-output HTTP route, the 256 KiB live-batch cap, the close on a rejected
  send, and "any inbound message proves the connection alive", including
  the backpressure half of probe 1.1. `quiet-tool-rows` (PR #535, archived
  as `openspec/changes/archive/2026-12-09-quiet-tool-rows/`) then replaced the
  65,536-byte prefix with whole-or-withheld payloads over 2 KiB. Main spec:
  the elision, full-output, and live-batch requirements in `chat-sessions`,
  and `terminal-streaming` › "Outbound messages are never silently
  dropped" and "Any inbound message proves the connection alive".

What D2 and D4 build on, as of the base (origin/master 7fe23b2c):

- **Server memo.** `ChatSessionManager` keeps `snapshotHistory` (the replay
  memo), `liveEvents` (everything emitted since the memo was taken),
  `retryableHistory` (Codex memos whose replay failed) and `historyLoads`
  (in-flight loads). `loadHistory` populates the memo once; `captureHistory`
  is its synchronous guard. The memo is dropped only by kill, or replaced
  when a retryable Codex memo is retried while `liveEvents` is empty.
  `archive()` stops the driver and keeps the memo and `liveEvents`.
- **Snapshots and pages.** `getSnapshot(sessionId, { historyFrom })` and
  `getHistoryPage` pass memo + live through the budgeted `historyWindow`
  with the delivery projection (`projectHistoryEvent`: workspace context and
  payload withholding). Neither the snapshot nor the page reply carries any
  generation marker.
- **Cold reads.** `searchableEvents` and `getToolOutput` read a chat with no
  memo by transient replay and never populate the memo (main:
  "Reading an archived chat changes nothing").
- **Attach.** `ChatConnections` handles `chat-attach` by awaiting
  `loadHistory`, dropping the attach if a later attach or detach superseded
  it, subscribing the connection and sending the snapshot. `chat-detach`
  unsubscribes; `disconnect` removes a closed connection. Nothing tells the
  manager when a chat gains or loses its last subscriber.
- **Client.** `chatAttachment.ts` sends `historyFrom` on a reconnect of a
  still-held subscription, and on a first attach only when
  `historyExpanded`. Any other reopen is a plain `chat-attach`, and the
  `chat-snapshot` handler in `chatStore` replaces the transcript.
  `ChatTranscript` has `historyStartId`, `historyHasOlder` and
  `historyExpanded`, but no record of which raw events it holds; a merged
  assistant entry takes the later raw event's id.

So neither decision has started: there is no `held`, `historyEpoch`,
`resume`, `resumeDecision`, `applyResume`, `noteWatched` or release timer
anywhere in `src/`.

## Goals / Non-Goals

**Goals:**

- Send nothing a reopened chat already holds beyond the new tail, with the
  resulting transcript identical to a full attach (D2).
- Stop an archived chat from holding its replay in memory after nobody
  watches it, without losing anything a replay cannot reproduce (D4).

**Non-Goals:**

- Anything D1, D3 or D5 delivered (Context).
- Tail-reading transcripts on first open after a restart.
- List virtualization or `content-visibility`.
- Windowing nested worker transcripts.
- Releasing memos of live (non-archived) chats. Their memo is the base that
  `liveEvents` extends, and dropping it while a driver appends would need a
  re-read that duplicates turns.
- Changing the reconnect of a shown chat (`historyFrom`), which keeps every
  entry it showed.

## Decisions

### D2 — Reattaching a held chat resumes instead of replacing

**What it still changes at the base.** Every reopen of a chat the client
still holds re-sends the full budgeted window (up to 500 events and
512 KiB before compression) and the client replaces its transcript. D2
adds the held marker, the history generation, the server's resume
decision, the client's resume apply and the raw-event bookkeeping that
makes the trim exact.

**Wire (additive).** Every `chat-snapshot` and `chat-history-page` reply
gains `historyEpoch?: string`, an opaque token the manager mints whenever a
session's memo comes into being or is replaced: population by
`loadHistory` or `captureHistory`, a retryable Codex memo's replacement, a
replay after D4's release, and every process restart (the token carries a
per-process random prefix). Appends to `liveEvents` never change it: the
token names the immutable prefix the client may hold. `chat-attach` gains
`held?: { newestId: string; startId: string; epoch: string; expanded?: boolean }`.
`chat-snapshot` gains `resume?: { afterId: string }`. When `resume` is
present, `events` holds only the projected events after `afterId`, and
`historyStartId` and `historyHasOlder` describe the recomputed window.
Every other field (pending requests, activity, rosters, notices, usage,
held messages, `throughSequence`) is complete and authoritative, as today.
An older server ignores `held`; an older client never sends it.

**When the client sends `held`.** Only on a first attach of this connection
(a reopen after a real detach, `chatAttachment.ts`'s non-reconnect branch)
when it still holds a non-empty transcript of that chat from this page load
with a known `historyEpoch`. `held.newestId` is the last raw id it holds,
`held.startId` its `historyStartId`, `held.epoch` the held generation, and
`held.expanded` the transcript's own `historyExpanded`. The server never
infers expansion from the other fields. The reconnect branch keeps sending
`historyFrom` exactly as today.

**Server decision** (`resumeDecision`, pure, beside `historyWindow`). The
server computes the window it would send for a plain attach, or, with
`expanded: true`, the window with `fromId = held.startId` as `historyFrom`
does today. Let `S` be that window's start index in memo + live, and `h₀`,
`h₁` the indexes of `held.startId` and `held.newestId`. It resumes only when
the epoch equals the current `historyEpoch`, both ids are found with
`h₀ ≤ h₁`, `h₀ ≤ S ≤ h₁ + 1`, and no `tool_result` at an index `≥ S` has its
`tool_call` at an index in `[h₀, S)`. It then sends the projected events
after `h₁`. In every other case it sends a full snapshot; it never guesses
an index. Endpoint presence alone proves nothing: a replay after a release
or restart can rewrite an interior row while both held endpoints keep their
ids, and only the epoch detects it. Table R is the complete rule.

The last condition is new since the original design. `bounded-chat-snapshot`
lets the window start between a call and its result in a later turn ("A late
tool result never widens the window"); a full attach then shows the result
alone, marked "call not loaded", while the held transcript has already
folded it into the call's entry, which the trim would drop whole. Rather
than unfold entries on the client, the server falls back (R11).

Because `S ≤ h₁ + 1`, the delta is a suffix of the window the server would
send in full, so it is within the size budget and carries the same
projection. A delta that would exceed the budget implies `S > h₁ + 1` and a
full snapshot.

**Client tracking.** `ChatTranscript` gains:

- `rawOrder`: the applied raw event ids, oldest first.
- `entryOrigin`: each entry's first raw id.
- `historyEpoch`: the generation the server last issued for this transcript,
  taken from the snapshot that built it and refreshed by every
  `chat-history-page` reply.

`applyChatEvents` maintains the raw fields on fold and on snapshot replace.
The page prepend in `chatHistoryPages.ts` carries the page's raw order,
entry origins and `seen` marks into the held transcript, keeps the page's
first raw id as `historyStartId` (never a merged entry id) and never
advances the live `throughSequence`.

**Client apply** (`applyResume`, pure, in the transcript store):

1. Fold the delta with the held `throughSequence`, then take the snapshot's
   `throughSequence`; setting it first would skip the delta's live
   sequences.
2. Drop every entry whose origin precedes the new `historyStartId` in
   `rawOrder`, and remove those raw ids from `rawOrder` and `seen` so a
   later page can bring them back.
3. Replace pending requests and the other whole fields.

If `afterId` is not the client's newest raw id, or `historyStartId` is not
in `rawOrder` after the fold, the client discards the resume and
re-attaches without `held` (table A). Either failure site is correct for a
mismatched held transcript, and the oracles accept either. Because the
window never cuts inside a merged entry or a same-turn call/result pair, and
R11 covers the cross-turn pair, the trim never splits an entry.

**Effect.** After `applyResume` the transcript's entries equal what a full
attach would produce at that moment (P2). Reopening still slides the window
as "The history window moves only when a chat is opened" states. The remount
cost stays, bounded by the 500-event budget.

*Alternatives.* Keeping the subscription open while switching was rejected:
background chats would stream every event to every tab. A client-side cache
with no server agreement cannot detect a restart, a retry or a release.

### D4 — Eligible archived chats release their memo after 10 idle minutes

**What it still changes at the base.** An archived chat's memo, once loaded,
stays until kill or server restart. D4 adds subscriber tracking, a
per-chat release timer, the eligibility check and the release itself.

`ChatConnections` tells the manager when a chat's subscriber count moves
between zero and non-zero, through `noteWatched(sessionId, watched)`, from
attach (after the subscription is added), detach, and `disconnect`. The
manager arms one unref'd timer per archived chat when the chat becomes
unwatched, when it is archived while unwatched, and when a memo is
populated for an archived chat no one watches, so a `loadHistory` that
completes after its attach was cancelled never leaves an untimed memo. The
timer runs through an injectable scheduler (the existing
`ChatTimerScheduler` seam or an equivalent clock) so tests advance it by
hand. Its deadline is ten minutes from the moment the chat last became
unwatched-and-archived or the memo was populated. It is cancelled on watch,
restore and kill. When it fires, it re-checks table L rather than trusting
the deadline; on release it deletes the memo, `liveEvents` and the
retryable mark together.

Release is conservative: a memo is eligible only when exact replay is
provably safe, meaning the archived chat has no driver, no load in flight,
an empty `liveEvents`, and no retryable Codex mark. An archived stop emits
its policy notice and other driver events into `liveEvents` without writing
them to the transcript, and `archive()` keeps `liveEvents`, so a chat
archived during this process run is normally kept. In practice D4 releases
archived chats opened after a restart, such as the 527 MB lead transcript
that prompted it. A retryable memo exists because its last replay failed
and is kept too. This change adds no durable storage to make more memos
releasable.

After a release the next `loadHistory` replays the transcript and mints a
new `historyEpoch`, so a held client's resume falls back to a full snapshot
(R2, R10) even when the replay kept every id. Search and tool-payload reads
need no change: with no memo they already replay transiently and never
repopulate it. Codex chats replay from the rollout under the same rule.

*Alternatives.* Releasing every archived memo and losing live-only entries
was rejected. A size threshold was rejected because a small memo costs
little to keep and the eligibility rule already bounds the risk.

## Acceptance oracles

All tables are committed verbatim as table-driven tests next to the code
they cover. `*` means don't-care.

### R — server resume decision (`resumeDecision`)

`S` is the recomputed window start index. `h₀` and `h₁` are the held start
and newest indexes in memo + live.

| id | `held` | epoch | `h₁` found | `h₀` found | relation | Result |
|---|---|---|---|---|---|---|
| R1 | absent | * | * | * | * | full snapshot |
| R2 | present | mismatched or absent | * | * | * | full snapshot |
| R3 | present | current | no | * | * | full snapshot |
| R4 | present | current | yes | no | * | full snapshot |
| R5 | present | current | yes | yes | `S < h₀` | full snapshot |
| R6 | present | current | yes | yes | `S > h₁ + 1` | full snapshot |
| R7 | present | current | yes | yes | `h₀ ≤ S ≤ h₁ + 1`, no straddling pair | resume: events after `h₁`, `historyStartId` = event at `S` |
| R8 | present | current | yes | yes | R7 and nothing after `h₁` | resume with `events: []` |
| R9 | present, expanded | current | yes | yes | window computed with `fromId = held.startId` | R7 with `S = h₀` |
| R10 | interior rewrite: memo replaced by release, retry or restart; both held endpoint ids survive | stale | yes | yes | * | full snapshot (R2's decisive case) |
| R11 | present | current | yes | yes | `h₀ ≤ S ≤ h₁ + 1`, and a `tool_result` at index `≥ S` has its `tool_call` in `[h₀, S)` | full snapshot |

Unreachable: `h₁ < h₀` (treated as R5), and an epoch match over a rewritten
range (the epoch changes whenever the memo is replaced, so R10's ids can
only co-occur with a stale epoch). The plain reconnect `historyFrom` lower
bound, older than the budgeted start, widens without fallback; it is
asserted beside R and never routed through `resumeDecision`.

### A — client resume apply (`applyResume`)

| id | `afterId` = client newest | new start in `rawOrder` after fold | Result |
|---|---|---|---|
| A1 | yes | yes | append delta, trim before start, drop trimmed ids from `seen`, set `throughSequence` after the fold |
| A2 | yes | no | discard; re-attach without `held` |
| A3 | no | * | discard; re-attach without `held` |
| A4 | `resume` absent | * | replace transcript (today's snapshot) |

### L — memo release (timer fire and re-check)

| id | archived | watched | driver present | load in flight | `liveEvents` | retryable | idle ≥ 10 min | Result |
|---|---|---|---|---|---|---|---|---|
| L1 | no | * | * | * | * | * | * | keep; no timer |
| L2 | yes | yes | * | * | * | * | * | keep; timer cancelled |
| L3 | yes | no | yes | * | * | * | * | keep; re-armed |
| L4 | yes | no | no | yes | * | * | * | keep; re-armed |
| L5 | yes | no | no | no | * | * | no | keep (timer not due) |
| L6 | yes | no | no | no | empty | no | yes | release memo, live events, retryable mark |
| L7 | yes | no | no | no | non-empty | no | yes | keep; unreplayable overlay |
| L8 | yes | no | no | no | * | yes | yes | keep; retryable memo |
| L9 | yes | no | no | no | empty | no | timer armed at memo population (attach cancelled before subscription) | eligible; its fire re-enters the table by deadline |

A driver on an archived chat exists only while archive's stop is in
progress (L3).

### Properties

- **P2 — resume equals full attach.** For a generated history, a held
  window, an optional earlier page, and 0–200 appended live events, folding
  the full snapshot gives the same entries (ids, kinds, text, markers) as
  `applyResume(held transcript, resume snapshot)` whenever R chose resume.
  R never chooses resume over a replaced memo (R10) or a straddling late
  result (R11). The generator mixes text runs, same-turn and cross-turn
  tool call/result pairs, unmatched cancelled calls, gaps of 0–50 h, and
  units over the budget. The seams are `resumeDecision` and
  `applyChatEvents`/`applyResume`. Seed `0x5eed`, 500 declared cases under
  `propertyCases`.

### Production wiring

- **OW1.** `ChatConnections` over a real `ChatSessionManager` with a
  fixture transcript: a second attach with `held` receives a `resume`
  snapshot whose events are the projected events after `held.newestId`, and
  a plain reconnect with a `historyFrom` older than the budgeted start
  widens as today. Mutants: the attach handler drops `held`; the epoch check
  is skipped.
- **OW3.** Through `ChatConnections` and the manager with a hand-advanced
  scheduler: an archived chat detached for 10 minutes is observably
  released (the memo is gone, and the next attach replays equal entries
  under a new `historyEpoch`); a cancelled attach whose `loadHistory`
  completes after the detach leaves a timed memo that the same clock
  releases. Mutants: `noteWatched` never called; population never arms the
  timer; eviction skipped while reporting success.

## Risks / Trade-offs

- **Remount cost stays.** Resume removes the transfer, not the React mount
  on reselect; the budget bounds that mount at 500 events.
- **Merge predicate drift.** A trim relies on the window never cutting
  inside a merged entry. `continuesEntry` is the single definition both
  sides import, and P2 catches drift.
- **Rare late-result fallback.** R11 sends a full snapshot whenever the new
  start separates a held call from its result. This costs one full window
  in an uncommon case instead of a client-side unfold.
- **Release then restore.** A restore right after a release pays one
  replay, the same cost as the first open after a restart.
- **Some archived memos stay resident.** A memo with live events or a
  retryable mark is never released; its heap cost remains until restore,
  kill, or restart.

## Migration Plan

All wire additions are optional fields; no schema or stored data changes.
Mixed client and server versions fall back to full snapshots. Rollback
means reverting the change.

## Open Questions

None.

## Implementation contract

### Acceptance

- A1: `chat-attach` accepts an optional `held` (`newestId`, `startId`,
  `epoch`, optional `expanded`); `chat-snapshot` and `chat-history-page`
  replies carry `historyEpoch`; `chat-snapshot` carries `resume` with
  `afterId` when it resumes. Older peers interoperate through full
  snapshots.
- A2: The manager mints a new `historyEpoch` on memo population, retryable
  Codex replacement, replay after release, and process restart, and never
  on a `liveEvents` append.
- A3: `resumeDecision` implements table R rows R1–R11 exactly, and
  `getSnapshot` with `held` sends either the projected events after
  `held.newestId` with the recomputed `historyStartId` and
  `historyHasOlder`, or a full snapshot; every non-event field stays whole.
- A4: The client sends `held` only on a non-reconnect attach of a chat it
  still holds from this page load, with `expanded` taken from its own
  `historyExpanded`; the reconnect branch keeps sending `historyFrom`
  unchanged.
- A5: `ChatTranscript` keeps `rawOrder`, `entryOrigin` and `historyEpoch`
  through folds, snapshots and page prepends; `applyResume` implements
  table A rows A1–A4, and a discarded resume re-attaches without `held`.
- A6: `ChatConnections` reports subscriber transitions through
  `noteWatched` on attach, detach and connection close.
- A7: The manager arms, cancels and fires one release timer per archived
  chat as D4 states, including on memo population for an unwatched archived
  chat, and implements table L rows L1–L9 with a ten-minute deadline.
- A8: Every scenario of the change's `chat-sessions` delta has a test
  annotated with its `// @covers:` name.
- A9: `docs/architecture/chat.md`, `AGENTS.md` and `docs/recovery-matrix.md`
  describe the held resume, its full-snapshot fallback and the memo release.

### Invariants

- I1: After a resume, the client's entries equal those of a full attach at
  the same moment (P2).
- I2: A release never loses an entry: only memos with no driver, no load in
  flight, empty `liveEvents` and no retryable mark are released.
- I3: A shown chat's reconnect, the budgeted window, payload withholding,
  search and the tool-payload route behave as at the base.

### Scope

- `src/shared/types.ts`
- `src/shared/chat.ts`
- `src/server/chat/historyWindow.ts`
- `src/server/chat/historyResume.ts`
- `src/server/chat/memoRelease.ts`
- `src/server/chat/ChatSessionManager.ts`
- `src/server/chat/ChatConnections.ts`
- `src/client/stores/chatTranscript.ts`
- `src/client/stores/chatTranscriptResume.ts`
- `src/client/stores/chatStore.ts`
- `src/client/stores/chatAttachment.ts`
- `src/client/stores/chatHistoryPages.ts`
- `src/server/__tests__/historyResume*.test.ts`
- `src/server/__tests__/memoRelease*.test.ts`
- `src/server/__tests__/chatConnections*.test.ts`
- `src/server/__tests__/chatSessionManager*.test.ts`
- `src/client/__tests__/chatTranscript*.test.ts`
- `src/client/__tests__/chatAttachment*.test.ts`
- `src/client/__tests__/chatHistoryPages*.test.ts`
- `src/client/__tests__/chatStore*.test.ts`
- `docs/architecture/chat.md`
- `AGENTS.md`
- `docs/recovery-matrix.md`
- `openspec/changes/fast-chat-switching/**`

### Verification

- V1: Table R (R1–R11) and table A (A1–A4) are committed verbatim as
  table-driven tests; removing the epoch check, the range check or the
  straddling-pair check each fails a row.
- V2: P2 runs under `propertyCases` with seed `0x5eed` and 500 declared
  cases; it fails when the trim goes by entry id instead of `entryOrigin`,
  when resume is allowed over a replaced memo, and when R11 is removed.
- V3: OW1 runs through `ChatConnections` and a real manager and fails when
  the attach handler drops `held` or the epoch check is skipped.
- V4: A store test through the real `chatHistoryPages` prepend loads a page,
  resumes a reopen, then loads the next page with no skipped or duplicated
  entry and the page's first raw id as `held.startId`.
- V5: Table L (L1–L9) is committed verbatim, and OW3 with a hand-advanced
  scheduler fails when `noteWatched` is never called, when population never
  arms the timer, or when eviction is skipped.
- V6: `bun run check` passes on the clean committed tree, and
  `openspec validate fast-chat-switching --strict` passes.

### Excluded

- X1: The history budget, compression, payload withholding, the full-output
  route, live-batch caps, backpressure close and heartbeat liveness, all of
  which landed (Context).
- X2: Releasing memos of live chats, new durable storage for live-only
  entries, and any change to the reconnect `historyFrom` path.
- X3: Tail-reading transcripts, list virtualization, and nested worker
  transcripts.
