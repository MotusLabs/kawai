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
`held?: { newestId: string; startId: string; epoch: string }`.
`chat-snapshot` gains `resume?: { afterId: string }`. When `resume` is
present, `events` holds only the projected events after `afterId`, and
`historyStartId` and `historyHasOlder` describe the recomputed window.
Every other field (pending requests, activity, rosters, notices, usage,
held messages, `throughSequence`) is complete and authoritative, as today.
An older server ignores `held`; an older client never sends it.

**Expansion stays on `historyFrom` (mixed versions).** The client keeps
sending `historyFrom` exactly as it does at the base
(`chatAttachment.ts:103-113`): on a reconnect of a still-held subscription,
and on a first attach only when `historyExpanded`. `held` is added beside
it and never replaces it, and it carries no expansion flag: the presence of
`historyFrom` is the one statement of expansion, so the server never infers
expansion from `held`. The server computes the window exactly as at the
base (`ChatConnections.ts:716`: `fromId = historyFrom` when present) and
only then decides between a resume and that window in full. So a full
snapshot is always the base's snapshot for the same attach, and an older
server that ignores `held` still widens to the loaded history through
`historyFrom` (table M). A reopen therefore never loses earlier history the
user loaded, whatever the server version.

**When the client sends `held`.** Only on a first attach of this connection
(a reopen after a real detach, `chatAttachment.ts`'s non-reconnect branch)
when it still holds a non-empty transcript of that chat from this page load
with a known `historyEpoch` (a transcript built by an older server's
snapshot has none and sends no `held`). `held.newestId` is the last raw id
it holds, `held.startId` its `historyStartId`, and `held.epoch` the held
generation. The reconnect branch sends no `held` and is unchanged.

**Server decision** (`resumeDecision`, pure, beside `historyWindow`). Let
`S` be the start index of the window computed as above, in memo + live, and
`h₀`, `h₁` the indexes of `held.startId` and `held.newestId`. It resumes
only when the epoch equals the current `historyEpoch`, both ids are found
with `h₀ ≤ h₁`, `h₀ ≤ S ≤ h₁`, and no `tool_result` at an index `≥ S` has its
`tool_call` at an index in `[h₀, S)`. It then sends the projected events
after `h₁`. In every other case it sends the full window; it never guesses
an index. `S = h₁ + 1` is a full snapshot: the new window shares no event
with the held one, so a resume would only re-send it under another name.
Endpoint presence alone proves nothing: a replay after a release or
restart can rewrite an interior row while both held endpoints keep their
ids, and only the epoch detects it. Table R is the complete rule.

The straddling-pair condition is new since the original design.
`bounded-chat-snapshot` lets the window start between a call and its result
in a later turn ("A late tool result never widens the window"); a full
attach then shows the result alone, marked "call not loaded". The base
client keeps the call and result events apart and pairs them only at
render, so whether a trim keeps the standalone result depends on how
`applyResume` removes the call. Rather than pin that to the store's
internals, the server falls back (R11); a full snapshot is correct either
way.

**The budget of a resume.** Without `historyFrom`, `S` is the budgeted
start and `S ≤ h₁`, so the delta is a suffix of the budgeted window and is
within the 500-event and 512 KiB budget with the same projection; a tail
that would exceed the budget moves `S` past `h₁` (R6). With `historyFrom`
the window is widened as at the base: `historyWindow` applies the budget
and then moves the start back to the part holding `fromId`
(`historyWindow.ts:196-205`), so a widened window is not budgeted. An
expanded reopen resumes only when `S = h₀` (if the budgeted start is newer
than `h₀`, the widening gives `S = h₀`; if older, `S < h₀` and R5 sends the
full window), and its delta, every event after `h₁`, is likewise not
budgeted. It is never larger than the full widened snapshot the base sends
for the same reopen (R12).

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

An empty delta does not mean an unchanged transcript. A shown transcript
never slides, so live events appended while it was shown can move the
recomputed start `S` past `h₀` with nothing new after `h₁`. The resume then
carries `events: []` and a later `historyStartId`, and step 2 trims the
held entries before it (R8b, A5); only when `S = h₀` as well is the
transcript unchanged (R8a).

If `afterId` is not the client's newest raw id, or `historyStartId` is not
in `rawOrder` after the fold, the client discards the resume and
re-attaches without `held`, still sending `historyFrom` when expanded
(table A). Either failure site is correct for a mismatched held
transcript, and the oracles accept either. Because the window never cuts
inside a merged entry or a same-turn call/result pair, and R11 covers the
cross-turn pair, the trim never splits an entry.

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

Release is conservative: it never discards the only readable copy of a
transcript or its payloads. A memo is a release candidate only when the
archived chat has no driver, no load in flight, an empty `liveEvents`, and
no retryable Codex mark (table L). An archived stop emits its policy notice
and other driver events into `liveEvents` without writing them to the
transcript, and `archive()` keeps `liveEvents`, so a chat archived during
this process run is normally kept. In practice D4 releases archived chats
opened after a restart, such as the 527 MB lead transcript that prompted
it. A retryable memo exists because its last replay failed and is kept too.

**Verified replay is the release precondition.** Eligibility alone does not
prove that the source can still be read: a loaded memo outlives a
transcript or rollout that is later deleted, truncated or made unreadable,
and the base keeps serving reopen, search and tool payloads from the memo
in that state (`ChatSessionManager.ts:1711,1741`), while a cold replay of
it yields only an unavailable notice (`transcriptReplay.ts`,
`codexRollout.ts`). So when the timer fires on a candidate, the manager
replays the source transiently (the search path: no memo write, no cwd
catch-up, no driver) and releases only when that replay reports success
and its events equal the memo's, event by event (ids and serialized
content). After the await it re-checks table L, so an attach, a load or a
live event that arrived during the verification keeps the memo. A replay
that fails, finds no source, or differs keeps the memo whole and leaves it
unarmed until the next arming event (a later watched-to-unwatched
transition or memo population), so an unreadable source is not replayed
every ten minutes (L10-L12). The verification costs one replay per release,
the same as the next open would have paid.

**A source lost after a release.** Verification proves the source at the
release moment; nothing keeps a transcript readable afterwards, exactly as
for an archived chat never opened since a restart. If it becomes
unreadable later, the released chat reads as any cold chat with a missing
source does at the base: reopen shows the replay's unavailable notice,
search reports the chat unreadable, and a withheld payload answers 404,
shown as "Full output unavailable" (L13). The spec's equality promise is
stated for a readable source.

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

`S` is the start index of the window the server would send in full for
this attach (budgeted, or widened by `historyFrom`). `h₀` and `h₁` are the
held start and newest indexes in memo + live. "Straddling pair" means a
`tool_result` at an index `≥ S` whose `tool_call` lies in `[h₀, S)`.

| id | `held` | epoch | `h₁` found | `h₀` found | relation | Result |
|---|---|---|---|---|---|---|
| R1 | absent | * | * | * | * | full snapshot |
| R2 | present | mismatched or absent | * | * | * | full snapshot |
| R3 | present | current | no | * | * | full snapshot |
| R4 | present | current | yes | no | * | full snapshot |
| R5 | present | current | yes | yes | `S < h₀` (boundary case `S = h₀ − 1`) | full snapshot |
| R6 | present | current | yes | yes | `S > h₁` (boundary case `S = h₁ + 1`: the new window shares no held event) | full snapshot |
| R7 | present | current | yes | yes | `h₀ ≤ S ≤ h₁`, no straddling pair, events after `h₁` exist | resume: events after `h₁`, `historyStartId` = event at `S` |
| R7a | present | current | yes | yes | R7 at the lower boundary `S = h₀` | resume; no held entry trimmed |
| R7b | present | current | yes | yes | R7 at the upper boundary `S = h₁` | resume; every held entry before `h₁` trimmed |
| R8a | present | current | yes | yes | `S = h₀`, nothing after `h₁` | resume with `events: []`; transcript unchanged |
| R8b | present | current | yes | yes | `h₀ < S ≤ h₁`, nothing after `h₁` (the held view grew while shown) | resume with `events: []` and the later `historyStartId`; the client trims before `S` |
| R9 | present, `historyFrom` = `held.startId` | current | yes | yes | widened window, `S = h₀` | R7a; the delta is every event after `h₁`, unbudgeted |
| R10 | interior rewrite: memo replaced by release, retry or restart; both held endpoint ids survive | stale | yes | yes | * | full snapshot (R2's decisive case) |
| R11 | present | current | yes | yes | `h₀ ≤ S ≤ h₁` and a straddling pair | full snapshot |
| R12 | present, `historyFrom` = `held.startId` | current | yes | yes | widened window, `S = h₀`, 600 events after `h₁` | resume with all 600 events, equal to the suffix of the base's widened full snapshot after `h₁` |

Unreachable: `h₁ < h₀` (treated as R5), and an epoch match over a rewritten
range (the epoch changes whenever the memo is replaced, so R10's ids can
only co-occur with a stale epoch). Without `historyFrom`, the delta of
every resume row lies within the 500-event and 512 KiB budget because it is
a suffix of the budgeted window. The plain reconnect `historyFrom` lower
bound, older than the budgeted start, widens without fallback; it is
asserted beside R and never routed through `resumeDecision`.

### A — client resume apply (`applyResume`)

| id | `afterId` = client newest | new start in `rawOrder` after fold | Result |
|---|---|---|---|
| A1 | yes | yes | append delta, trim before start, drop trimmed ids from `seen`, set `throughSequence` after the fold |
| A2 | yes | no | discard; re-attach without `held` (with `historyFrom` when expanded) |
| A3 | no | * | discard; re-attach without `held` (with `historyFrom` when expanded) |
| A4 | `resume` absent | * | replace transcript (the base's snapshot) |
| A5 | yes, empty delta | yes, later than the held start | nothing appended; entries before the new start trimmed, as A1 |

### M — mixed versions (client, server)

| id | client | server | user had loaded earlier history | Attach sent | Result |
|---|---|---|---|---|---|
| M1 | new | old (ignores `held`) | yes | `historyFrom` + `held` | the base's widened full snapshot from `historyFrom`, no `resume`, no `historyEpoch`; the client replaces (A4) and keeps every entry it had loaded |
| M2 | new | old | no | `held` only | the base's recent-window full snapshot, as before this change |
| M3 | old | new | yes | `historyFrom` only | the base's widened full snapshot (R1), plus `historyEpoch` the old client ignores |
| M4 | old | new | no | plain | the base's recent-window full snapshot (R1) |
| M5 | new | new, after M1 | * | no `held` (the transcript built by an old server has no epoch) | full snapshot (R1) |

### L — memo release (timer fire and re-check)

| id | archived | watched | driver present | load in flight | `liveEvents` | retryable | idle ≥ 10 min | Result |
|---|---|---|---|---|---|---|---|---|
| L1 | no | * | * | * | * | * | * | keep; no timer |
| L2 | yes | yes | * | * | * | * | * | keep; timer cancelled |
| L3 | yes | no | yes | * | * | * | * | keep; re-armed |
| L4 | yes | no | no | yes | * | * | * | keep; re-armed |
| L5 | yes | no | no | no | * | * | no | keep (timer not due) |
| L6 | yes | no | no | no | empty | no | yes | verification replay succeeds and equals the memo: release memo, live events, retryable mark |
| L7 | yes | no | no | no | non-empty | no | yes | keep; unreplayable overlay |
| L8 | yes | no | no | no | * | yes | yes | keep; retryable memo |
| L9 | yes | no | no | no | empty | no | timer armed at memo population (attach cancelled before subscription) | eligible; its fire re-enters the table by deadline |
| L10 | yes | no | no | no | empty | no | yes, but the transcript or rollout was deleted or made unreadable after the memo loaded | verification replay fails: keep the memo, unarmed; reopen, search and the withheld payload are served from it unchanged |
| L11 | yes | no | no | no | empty | no | yes, replay succeeds but differs from the memo (a rewritten or truncated source) | keep the memo, unarmed |
| L12 | yes | no → yes during the verification replay | no | no | empty | no | yes | the post-await re-check sees the watcher: keep |
| L13 | yes | no | no | no | empty | no | released (L6), then the source becomes unreadable | reopen shows the unavailable notice, search reports the chat unreadable, the withheld payload answers 404 ("Full output unavailable"), as for any cold chat at the base |

A driver on an archived chat exists only while archive's stop is in
progress (L3).

### Properties

- **P2 — resume equals full attach.** For a generated history, a held
  window, an optional earlier page (sent as `historyFrom` on the reopen),
  live events appended while the held view was shown, and 0–200 events
  appended while away, folding the full snapshot gives the same entries
  (ids, kinds, text, markers) as `applyResume(held transcript, resume
  snapshot)` whenever R chose resume. R never chooses resume over a
  replaced memo (R10), a straddling late result (R11), or `S` outside
  `[h₀, h₁]` (R5, R6). The generator mixes text runs, same-turn and
  cross-turn tool call/result pairs, unmatched cancelled calls, gaps of
  0–50 h, units over the budget, and cases that land on each boundary of
  R5–R8b. The seams are `resumeDecision` and `applyChatEvents`/`applyResume`.
  Seed `0x5eed`, 500 declared cases under `propertyCases`.

### Production wiring

- **OW1.** `ChatConnections` over a real `ChatSessionManager` with a
  fixture transcript: a second attach with `held` receives a `resume`
  snapshot whose events are the projected events after `held.newestId`; an
  expanded reopen with `historyFrom` and `held` resumes from `held.startId`
  (R9); the same attach without `held` (an older client, M3) and with
  `held` ignored (the old-server path, M1, simulated by a handler that drops
  `held`) both receive the base's widened full snapshot; and a plain
  reconnect with a `historyFrom` older than the budgeted start widens as at
  the base. Mutants: the attach handler drops `held`; the epoch check is
  skipped; the client stops sending `historyFrom` beside `held` (M1 loses
  the loaded history).
- **OW3.** Through `ChatConnections` and the manager with a hand-advanced
  scheduler: an archived chat detached for 10 minutes is observably
  released (the memo is gone, and the next attach replays equal entries
  under a new `historyEpoch`); a cancelled attach whose `loadHistory`
  completes after the detach leaves a timed memo that the same clock
  releases; and a chat whose fixture transcript is deleted after its memo
  loaded is not released when the timer fires (L10), so reopen, search and
  a withheld payload still return the memo's content. Mutants:
  `noteWatched` never called; population never arms the timer; eviction
  skipped while reporting success; the verification replay skipped (L10
  then shows the unavailable notice).

## Risks / Trade-offs

- **Remount cost stays.** Resume removes the transfer, not the React mount
  on reselect; the budget bounds that mount at 500 events.
- **An expanded resume is not budgeted.** Like the base's widened reopen,
  its delta can exceed 500 events and 512 KiB (R12); it is never larger
  than the full snapshot the base sends for the same reopen.
- **Merge predicate drift.** A trim relies on the window never cutting
  inside a merged entry. `continuesEntry` is the single definition both
  sides import, and P2 catches drift.
- **Rare late-result fallback.** R11 sends a full snapshot whenever the new
  start separates a held call from its result. This costs one full window
  in an uncommon case.
- **Release costs one verification replay.** The fire replays the source
  once to prove it still reproduces the memo; the 527 MB transcript took
  about 4 s off the event loop when measured for the original proposal.
- **Release then restore.** A restore right after a release pays one
  replay, the same cost as the first open after a restart.
- **Some archived memos stay resident.** A memo with live events, a
  retryable mark, or a source that no longer replays to it is never
  released; its heap cost remains until restore, kill, or restart.
- **A source lost after release is lost.** D4 proves the source only at
  release; afterwards the chat depends on its transcript as any cold chat
  does (L13).

## Migration Plan

All wire additions are optional fields; no schema or stored data changes.
Mixed client and server versions fall back to the base's full snapshots,
and expansion keeps travelling as `historyFrom`, so no combination loses
loaded history (table M). Rollback means reverting the change.

## Open Questions

None.

## Implementation contract

### Acceptance

- A1: `chat-attach` accepts an optional `held` (`newestId`, `startId`,
  `epoch`); `chat-snapshot` and `chat-history-page` replies carry
  `historyEpoch`; `chat-snapshot` carries `resume` with `afterId` when it
  resumes. Every combination of old and new client and server behaves as
  table M rows M1–M5 state.
- A2: The manager mints a new `historyEpoch` on memo population, retryable
  Codex replacement, replay after release, and process restart, and never
  on a `liveEvents` append.
- A3: The server computes the window as at the base (with `fromId` from
  `historyFrom` when present), then `resumeDecision` implements table R
  rows R1–R12 exactly; a resume sends the projected events after
  `held.newestId` with the recomputed `historyStartId` and
  `historyHasOlder`, a fallback sends the base's full snapshot, and every
  non-event field stays whole.
- A4: The client keeps sending `historyFrom` exactly as at the base, and
  adds `held` only on a non-reconnect attach of a chat it still holds from
  this page load with a known `historyEpoch`.
- A5: `ChatTranscript` keeps `rawOrder`, `entryOrigin` and `historyEpoch`
  through folds, snapshots and page prepends; `applyResume` implements
  table A rows A1–A5, and a discarded resume re-attaches without `held`
  and with `historyFrom` when expanded.
- A6: `ChatConnections` reports subscriber transitions through
  `noteWatched` on attach, detach and connection close.
- A7: The manager arms, cancels and fires one release timer per archived
  chat as D4 states, including on memo population for an unwatched archived
  chat, and implements table L rows L1–L13 with a ten-minute deadline.
- A8: A release happens only after a transient verification replay of the
  source succeeds and equals the memo event by event, followed by a
  re-check of table L after the await; otherwise the memo is kept and left
  unarmed until the next arming event.
- A9: Every scenario of the change's `chat-sessions` delta has a test
  annotated with its `// @covers:` name.
- A10: `docs/architecture/chat.md`, `AGENTS.md` and `docs/recovery-matrix.md`
  describe the held resume, its full-snapshot fallback, the verified memo
  release and the behaviour of a source lost after release.

### Invariants

- I1: After a resume, the client's entries equal those of a full attach at
  the same moment (P2).
- I2: A reopen never loses earlier history the user loaded, whatever the
  server or client version (table M).
- I3: A release never discards the only readable copy of an archived
  transcript or its payloads: it needs no driver, no load in flight, empty
  `liveEvents`, no retryable mark, and a verified replay equal to the memo.
- I4: A shown chat's reconnect, the budgeted window, payload withholding,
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

- V1: Tables R (R1–R12), A (A1–A5) and M (M1–M5) are committed verbatim as
  table-driven tests; removing the epoch check, either range bound, the
  straddling-pair check, the empty-delta trim, or the `historyFrom` sent
  beside `held` each fails a row.
- V2: P2 runs under `propertyCases` with seed `0x5eed` and 500 declared
  cases; it fails when the trim goes by entry id instead of `entryOrigin`,
  when resume is allowed over a replaced memo, when R11 is removed, and
  when the upper bound is relaxed to `S ≤ h₁ + 1`.
- V3: OW1 runs through `ChatConnections` and a real manager and fails when
  the attach handler drops `held`, the epoch check is skipped, or the
  client stops sending `historyFrom` beside `held`.
- V4: A store test through the real `chatHistoryPages` prepend loads a page,
  resumes a reopen, then loads the next page with no skipped or duplicated
  entry and the page's first raw id as `held.startId`.
- V5: Table L (L1–L13) is committed verbatim, and OW3 with a hand-advanced
  scheduler fails when `noteWatched` is never called, when population never
  arms the timer, when eviction is skipped, or when the verification replay
  is skipped (L10).
- V6: `bun run check` passes on the clean committed tree, and
  `openspec validate fast-chat-switching --strict` passes.

### Excluded

- X1: The history budget, compression, payload withholding, the full-output
  route, live-batch caps, backpressure close and heartbeat liveness, all of
  which landed (Context).
- X2: Releasing memos of live chats, new durable storage for live-only
  entries or for sources lost after a release, and any change to the
  reconnect `historyFrom` path.
- X3: Tail-reading transcripts, list virtualization, and nested worker
  transcripts.
