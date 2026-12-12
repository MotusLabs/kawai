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
  "Reading an archived chat changes nothing"). The tool-payload route reads
  archived chats through `getToolOutput` (`ChatSessionManager.ts:1742`).
  User conversation search does not cover archived chats at all: main
  `chat-session-search` excludes them, and `activeRecords()`
  (`ChatSessionManager.ts:1678-1681`) drops them before the search walker
  calls `searchableEvents`.
- **Replay sources.** A Claude replay reads one file, the newest
  `<sdkSessionId>.jsonl` that `findTranscriptPathAsync` resolves under the
  Claude projects directory; a Codex replay reads one file, the record's
  rollout path. Both stream it through `readLines` (`lineReader.ts:60-65`),
  which reads an open descriptor to its end even after the path is
  unlinked (probe (c), L14). A chat that never started has no source and
  replays as empty.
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
  resulting transcript identical to the full snapshot for the same attach,
  with the same `historyFrom` (D2).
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
`h₀`, `h₁` the indexes of `held.startId` and `held.newestId`. A *straddling
pair* is a `tool_result` at an index `≥ S` whose `tool_call` lies in
`[h₀, S)`. The decision runs these checks in order, and the first that
applies decides; table R has exactly one row per outcome, so every attach
input matches exactly one row:

1. No `held`: the full window (R1).
2. The epoch is missing or differs from the current `historyEpoch`: the
   full window (R2; R10 is its decisive case).
3. `held.newestId` or `held.startId` is not found: the full window (R3,
   R4).
4. `S < h₀` or `S > h₁`: the full window (R5, R6). `S = h₁ + 1` belongs
   here: the new window shares no event with the held one, so a resume
   would only re-send it under another name.
5. A straddling pair exists, whether or not any event follows `h₁`: the
   full window (R11).
6. Otherwise resume: send the projected events after `h₁` (R7a, R7, R7b,
   R8a, R8b; every resume row states "no straddling pair"). The resume
   rows split only by what the resume carries, never by whether it is
   taken; R9, R12 and R14 are named cases of R7a.

It never guesses an index. Endpoint presence alone proves nothing: a replay
after a release or restart can rewrite an interior row while both held
endpoints keep their ids, and only the epoch detects it. P2 asserts that
exactly one row of table R matches each generated input.

The straddling-pair check is new since the original design.
`bounded-chat-snapshot` lets the window start between a call and its result
in a later turn ("A late tool result never widens the window"); a full
attach then shows the result alone, marked "call not loaded". The base
client keeps the call and result events apart and pairs them only at
render, so whether a trim keeps the standalone result depends on how
`applyResume` removes the call. Rather than pin that to the store's
internals, the server falls back (R11); a full snapshot is correct either
way. Probe (a) below shows the case at the base with nothing after `h₁`,
which is why the check precedes every resume row, the empty-delta rows
included (R13).

**The size of a resume.** A resume's events are exactly the suffix after
`h₁` of the full window the server would send for the same attach, with
the same projection. So a resume is never larger than that full snapshot:
whenever the full window is within 500 events and 512 KiB, the resume is
too. The converse does not hold. A resume can fit while its full window
does not, as in R15 (a 501-event full window whose 500-event suffix fits),
and the server resumes there rather than falling back. A resume exceeds the
budget only when its full window does, and the base admits a full window
over the budget only in two cases, which a resume inherits rather than
inventing a fallback:

- **`historyFrom` widening.** `historyWindow` applies the budget and then
  moves the start back to the part holding `fromId`
  (`historyWindow.ts:196-205`), so a widened window is not budgeted. An
  expanded reopen resumes only when `S = h₀` (if the budgeted start is
  newer than `h₀`, the widening gives `S = h₀`; if older, `S < h₀` and R5
  sends the full window), and its delta is every event after `h₁` (R9,
  R12).
- **One oversized part.** Main keeps a single part that alone exceeds the
  budget whole ("The history window has a size budget"; "A page may carry
  one oversized part"). When that part is the window and starts at or
  after `h₀`, the resume carries its suffix after `h₁`, which is over the
  event cap when that suffix alone exceeds it (probe (b), R14) and within
  it otherwise (probe (d), R15).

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
transcript unchanged (R8a). Both rows require no straddling pair; with one,
check 5 sends the full window instead (R11, R13).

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

Release is conservative: as of its final path check (step 3 below), it
never discards the only readable copy of a transcript or its payloads. A memo is a release candidate only when the
archived chat has no driver, no load in flight, an empty `liveEvents`, and
no retryable Codex mark (table L). An archived stop emits its policy notice
and other driver events into `liveEvents` without writing them to the
transcript, and `archive()` keeps `liveEvents`, so a chat archived during
this process run is normally kept. In practice D4 releases archived chats
opened after a restart, such as the 527 MB lead transcript that prompted
it. A retryable memo exists because its last replay failed and is kept too.

**Invariant L-source: verified replay through an unchanged path, as of
the final path check.** A memo is discarded only when either (a) the chat
has a source and, at step 3 below, the source path still names the
unchanged file whose replay equalled the memo, so the transcript is
readable and unchanged as of the final path check before the synchronous
release; or (b) the chat never started (no source, empty memo, L19) and
table L eligibility holds. A chat with a source whose file is missing or
unreadable keeps its memo (L10). For a chat with a source, eligibility
alone proves nothing about the source: a loaded memo outlives a transcript or
rollout that is later deleted, truncated, rewritten or made unreadable, and
the base keeps serving reopen and tool payloads from the memo in that state
(`ChatSessionManager.ts:1711,1741`), while a cold replay of it yields only
an unavailable notice (`transcriptReplay.ts:724-729`,
`codexRollout.ts:182-185`). A successful replay is not enough either: it
reads through the descriptor it opened, so a path unlinked or replaced
mid-replay still replays in full (probe (c)). When the timer fires on a
candidate that has a source, the manager therefore runs, for the one file
the replay reads:

1. Resolve the source path as a cold open would (`findTranscriptPathAsync`
   for Claude, the record's rollout path for Codex) and read its identity
   by path: device, inode, size, modification time and change time
   (`ctime`).
2. Replay it transiently (the search reader's path: no memo write, no cwd
   catch-up, no driver) and compare the result with the memo, event by
   event (ids and serialized content).
3. Resolve the path again and read its identity by path again.

Any `ENOENT` or other error, a failed or non-equal replay, a different
resolved path, or any identity field that differs between steps 1 and 3
keeps the memo whole and leaves it unarmed until the next arming event (a
later watched-to-unwatched transition or memo population), so an
unreadable source is not replayed every ten minutes. Step 3 is the last
await: the table L re-check and the eviction then run synchronously in the
same callback, so nothing the server does can interleave between the proof
and the release, and an attach, load or live event that arrived during
verification keeps the memo (L12).

The guarantee stops at step 3's observation. Step 3 reads the path's
identity before its continuation runs, so another process can delete or
rewrite the file after that observation and before the synchronous
eviction; the reviewer's base probe saw `await stat(path)` return the
original identity after a separate process had already unlinked the path.
No user-space check closes that window. A change racing it reads exactly
like one just after release (L13 or L17), an outcome this design already
accepts, so it adds no new state; row L18 pins it. Source protection
spanning the observation and the eviction (a hard link or a held copy) is
rejected: it adds file management for a window of one continuation. A chat with no source (never started) has an
empty memo that replays as empty with no file to check, and is released on
eligibility alone. Steps 1–3 cover every file a replay reads today; a
future replay that reads more than one file must apply them to each, or
the chat stays ineligible. The implementation exposes one deterministic
seam between steps 2 and 3, so tests unlink, rename over, or rewrite the
file after a successful replay (L14–L16). The verification costs one replay
per release, the same as the next open would have paid.

**Invariant L-post: after a release, equality holds while the source is
unchanged since step 3.** The release proves the file as of step 3; nothing
keeps it as it was afterwards, exactly as for an archived chat never opened
since a restart. While the source path still names that unchanged file, a
reopen shows the same entries and a withheld payload serves the same body
as before the release. Once it changes, the released chat reads as any cold
chat does at the base: a missing or unreadable source reopens as the
replay's unavailable notice and a withheld payload answers 404, shown as
"Full output unavailable" (L13); a rewritten source shows the rewritten
content (L17).

**Search is out of D4's reach.** User conversation search excludes archived
chats (Context), so a release changes nothing a user can search, and D4
promises nothing about search. Only the internal reader is asserted:
`searchableEvents` on a released chat yields the replayed events and never
repopulates the memo, as it does for any cold chat.

After a release the next `loadHistory` replays the transcript and mints a
new `historyEpoch`, so a held client's resume falls back to a full snapshot
(R2, R10) even when the replay kept every id. The tool-payload route needs
no change: with no memo it already replays transiently and never
repopulates it. Codex chats replay from the rollout under the same rule.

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
`tool_result` at an index `≥ S` whose `tool_call` lies in `[h₀, S)`. "Tail"
means at least one event after `h₁`.

The rows partition every input: each column is checked in the order of the
decision steps, a row applies only when every earlier column passed, and the
resume rows (R7a–R8b) split the remaining inputs by the position of `S` and
by whether a tail exists. Every resume row has no straddling pair.

| id | step | `held` | epoch | ids found | position of `S` | straddling pair | tail | Result |
|---|---|---|---|---|---|---|---|---|
| R1 | 1 | absent | * | * | * | * | * | full snapshot |
| R2 | 2 | present | missing or not current | * | * | * | * | full snapshot |
| R3 | 3 | present | current | `held.newestId` not found | * | * | * | full snapshot |
| R4 | 3 | present | current | `held.newestId` found, `held.startId` not found | * | * | * | full snapshot |
| R5 | 4 | present | current | both | `S < h₀` | * | * | full snapshot |
| R6 | 4 | present | current | both | `S > h₁` | * | * | full snapshot |
| R11 | 5 | present | current | both | `h₀ ≤ S ≤ h₁` | yes | * | full snapshot |
| R7a | 6 | present | current | both | `S = h₀` | no | yes | resume: the full window's events after `h₁`; nothing trimmed |
| R7 | 6 | present | current | both | `h₀ < S < h₁` | no | yes | resume: the full window's events after `h₁`, `historyStartId` = event at `S`; the client trims before `S` |
| R7b | 6 | present | current | both | `h₀ < S = h₁` | no | yes | resume as R7; every held entry before `h₁` is trimmed |
| R8a | 6 | present | current | both | `S = h₀` | no | no | resume with `events: []`; transcript unchanged |
| R8b | 6 | present | current | both | `h₀ < S ≤ h₁` (the held view grew while shown) | no | no | resume with `events: []` and the later `historyStartId`; the client trims before `S` |

Named cases. Each is an input committed as its own test case, and each
falls in exactly one row above:

| id | Input | Row | Expected |
|---|---|---|---|
| R5′ | boundary `S = h₀ − 1` | R5 | full snapshot |
| R6′ | boundary `S = h₁ + 1` (the new window shares no held event) | R6 | full snapshot |
| R9 | expanded reopen: `historyFrom` = `held.startId`, widened window with `S = h₀`, a tail | R7a | resume with every event after `h₁`, unbudgeted like the widened window |
| R10 | interior rewrite: memo replaced by release, retry or restart, both held endpoint ids survive | R2 | full snapshot (the stale epoch decides) |
| R16 | probe (e), the expanded reopen: 600 single-event turns; held `e0..e549` (`h₀ = e0`, `h₁ = e549`); the plain window would start at `e100` with 500 events; `historyFrom = e0` | R7a | resume with the 50 events `e550..e599`; nothing trimmed, so `e0` stays; equal to the base's widened full snapshot (start `e0`, 600 events), not the plain window. Base output: plain start `e100`, 500 events; `historyFrom = e0` start `e0`, 600 events; resume tail 50 (`e550`..`e599`), `hasOlder` false |
| R12 | as R9 with 600 events after `h₁` | R7a | resume with all 600 events, equal to the suffix after `h₁` of the base's widened full snapshot |
| R13 | probe (a): 502 single-event turns; held `h₀ = 0`, `h₁ = 501`; the call at 0 and its result at 500 in a later turn; no tail; no `historyFrom` | R11 | full snapshot. Base output: `S = 2`, a 500-event window holding the result `e500` but not its call `e0`, nothing after `h₁` |
| R14 | probe (b): one turn of 502 `assistant_delta` events of one message (one part, no quiet point); held `h₀ = h₁ = 0`; no `historyFrom` | R7a | resume with 501 events, the full window's suffix after `h₁`, over the event cap as that window is. Base output: `S = 0`, a 502-event window, `hasOlder` false |
| R15 | probe (d), the 501/500 boundary: one turn of 501 `assistant_delta` events of one message; held `h₀ = h₁ = 0`; no `historyFrom` | R7a | resume with 500 events, which fit the budget although the 501-event full window does not; never a fallback for the full window's size. Base output: `S = 0`, a 501-event window over the 500 cap, a 500-event suffix of 55,893 serialized bytes, `hasOlder` false |

Unreachable: `h₁ < h₀` (the client's newest is never older than its start;
it would fall in R5 or R6), an epoch match over a rewritten range (the
epoch changes whenever the memo is replaced, so R10's ids can only
co-occur with a stale epoch), and `S > h₀` under `historyFrom` = `h₀` (the
widening moves the start to `h₀` itself or earlier). A resume is within
500 events and 512 KiB whenever the full window is, not conversely (R15);
it exceeds the budget only in the two base exceptions, the widening (R9,
R12) and the single oversized part (R14).
The plain reconnect `historyFrom` lower bound, older than the budgeted
start, widens without fallback; it is asserted beside R and never routed
through `resumeDecision`.

The probes ran at the base (7fe23b2c) under Bun 1.4.5 from a scratch
directory outside the repository, importing `historyWindow` and
`readLines` from the checkout: (a), (b), (d) and (e) as above, and (c)
under L14.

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

Eligibility when the timer fires:

| id | archived | watched | driver present | load in flight | `liveEvents` | retryable | idle ≥ 10 min | Result |
|---|---|---|---|---|---|---|---|---|
| L1 | no | * | * | * | * | * | * | keep; no timer |
| L2 | yes | yes | * | * | * | * | * | keep; timer cancelled |
| L3 | yes | no | yes | * | * | * | * | keep; re-armed |
| L4 | yes | no | no | yes | * | * | * | keep; re-armed |
| L5 | yes | no | no | no | * | * | no | keep (timer not due) |
| L6 | yes | no | no | no | empty | no | yes | candidate: run verification steps 1–3 (none for a chat with no source, L19); release memo, live events and retryable mark only when they all pass (L10–L16 are the failures) |
| L7 | yes | no | no | no | non-empty | no | yes | keep; unreplayable overlay |
| L8 | yes | no | no | no | * | yes | yes | keep; retryable memo |
| L9 | yes | no | no | no | empty | no | timer armed at memo population (attach cancelled before subscription) | eligible; its fire re-enters the table by deadline |

Verification of an L6 candidate (D4 steps 1–3 for a chat with a source;
L19, a chat with no source, skips them and is released). Each failure keeps
the memo whole, unarmed, and reopen and the withheld payload keep serving it
unchanged. L14–L16 run through the deterministic seam between steps 2 and
3:

| id | Source during verification | Step that fails | Result |
|---|---|---|---|
| L10 | the chat has a source (a Claude `sdkSessionId`, or a Codex rollout path or `sdkSessionId`), and its file was deleted or made unreadable after the memo loaded, before step 1 | step 1 (`ENOENT` or error) | keep |
| L19 | the chat never started: no Claude `sdkSessionId`, or a Codex record with neither `sdkSessionId` nor rollout path, so its memo is the empty array the base sets (`ChatSessionManager.ts:1137-1141`, `:1159-1162`) | none: steps 1–3 are skipped, there is no file | release on eligibility alone; reopen replays as empty again |
| L11 | replays successfully but differs from the memo (rewritten or truncated earlier) | step 2 | keep |
| L12 | unchanged; a client attaches during the replay | the synchronous table L re-check after step 3 sees the watcher | keep |
| L14 | probe (c): the path is unlinked after the replay opened it; the replay reads its descriptor to the end and equals the memo | step 3 (`ENOENT`) | keep. Base output: all 2,000 lines read through the descriptor after the unlink at line 0 (2,001 line callbacks, the last for the empty tail), then reopening by path gives `ENOENT` |
| L15 | replaced by rename (a new inode at the same path) after step 1 | step 3 (inode differs) | keep |
| L16 | appended to or rewritten in place after step 1, including a same-size rewrite whose modification time is restored with `utimes` | step 3 (size, modification time or change time differs) | keep |

After a release (L6 with every step passing):

| id | Source afterwards | Result |
|---|---|---|
| L13 | becomes missing or unreadable | reopen shows the replay's unavailable notice and a withheld payload answers 404 ("Full output unavailable"), as for any cold chat at the base |
| L17 | is rewritten with different content | reopen and the payload show the rewritten source, as for any cold chat at the base |
| L18 | is deleted or rewritten by another process after step 3's observation and before the synchronous eviction (driven by a step 3 identity read that returns the step 1 identity after the file changed, as the reviewer's probe observed) | released; reopen and the payload then read as L13 (deleted) or L17 (rewritten) |

A driver on an archived chat exists only while archive's stop is in
progress (L3).

### Properties

- **P2 — resume equals the full snapshot for the same attach.** For a generated history, a held
  window, an optional earlier page (sent as `historyFrom` on the reopen),
  live events appended while the held view was shown, and 0–200 events
  appended while away, folding the full snapshot gives the same entries
  (ids, kinds, text, markers) as `applyResume(held transcript, resume
  snapshot)` whenever R chose resume, and a resume's events are exactly
  the full window's suffix after `h₁`. Exactly one row of table R matches
  each generated input (the partition check). R never chooses resume over
  a replaced memo (R10), a straddling late result (R11, whether or not a
  tail exists), or `S` outside `[h₀, h₁]` (R5, R6). The generator mixes
  text runs, same-turn and cross-turn tool call/result pairs, unmatched
  cancelled calls, gaps of 0–50 h, units over the budget, single parts over
  the event cap, and cases that land on each boundary of R5–R8b. The seams are `resumeDecision` and `applyChatEvents`/`applyResume`.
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
  releases; and a chat is not released when the timer fires if its
  fixture transcript was deleted after its memo loaded (L10), was rewritten
  with different content before the fire and then left stable (L11), or
  is unlinked at the seam after a successful replay (L14), so reopen and a
  withheld payload still return the memo's content in each. Mutants:
  `noteWatched` never called; population never arms the timer; eviction
  skipped while reporting success; the verification replay skipped (L11
  then releases, since its stable file passes steps 1 and 3, and reopen
  shows the rewritten content); the path re-check skipped (L14 then
  releases, and reopen shows the unavailable notice).

## Risks / Trade-offs

- **Remount cost stays.** Resume removes the transfer, not the React mount
  on reselect; the budget bounds that mount at 500 events.
- **A resume can exceed the budget where the full window does.** A resume
  is the full window's suffix after `h₁`, so it is over 500 events or
  512 KiB only in the base's two exceptions: a widened `historyFrom` window
  (R12) and a single oversized part (R14). It is never larger than the full
  snapshot the base sends for the same reopen.
- **Merge predicate drift.** A trim relies on the window never cutting
  inside a merged entry. `continuesEntry` is the single definition both
  sides import, and P2 catches drift.
- **Rare late-result fallback.** R11 sends a full snapshot whenever the new
  start separates a held call from its result. This costs one full window
  in an uncommon case.
- **Release costs one verification replay.** For a chat with a source
  (a never-started chat has none to replay, L19), the fire replays the source
  once to prove it still reproduces the memo; the 527 MB transcript took
  about 4 s off the event loop when measured for the original proposal.
- **Release then restore.** A restore right after a release pays one
  replay, the same cost as the first open after a restart.
- **Some archived memos stay resident.** A memo with live events, a
  retryable mark, or a source that no longer replays to it is never
  released; its heap cost remains until restore, kill, or restart.
- **A source changed after release is read as changed.** D4 proves the
  source only as of its final path check (step 3); a change racing that
  check reads the same as one after release (L18), and afterwards the chat depends on its
  transcript as any cold chat does (L13, L17). Keeping a private copy
  would need durable storage, which this change excludes.
- **File identity, not content hashing, closes the gap.** Device, inode,
  size, modification time and change time catch an unlink, a rename over
  the path, an append, and an in-place rewrite. The change time moves on
  every write or metadata change and cannot be set back from user space, so
  a same-size rewrite that restores the modification time with `utimes` is
  still seen; only a system clock set backwards across the write could
  hide one, which the release does not defend against.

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
  rows R1–R11 (R7a, R7, R7b, R8a, R8b as the resume rows) exactly, one row
  per input, including named cases R5′, R6′, R9, R10 and R12–R16; a resume
  sends exactly the full window's projected events after `held.newestId`
  with the recomputed `historyStartId` and `historyHasOlder`, a fallback
  sends the base's full snapshot, and every non-event field stays whole.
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
  chat, and implements table L rows L1–L19 with a ten-minute deadline.
- A8: A memo is discarded only when table L eligibility holds and either
  (a) the chat has a source and D4's steps 1–3 pass for every file the
  replay reads: the path's identity (device, inode, size, modification
  time, change time) read before the replay, a transient replay equal to
  the memo event by event, and the same resolved path with the same
  identity read again as the last await; or (b) the chat never started
  (no source, empty memo, L19), so steps 1–3 are skipped. The table L
  re-check and the eviction then run synchronously. A chat with a source
  whose file is missing or unreadable keeps its memo (L10), and any other
  failure of steps 1–3 keeps it too, unarmed until the next arming event.
- A9: Every scenario of the change's `chat-sessions` delta has a test
  annotated with its `// @covers:` name.
- A10: `docs/architecture/chat.md`, `AGENTS.md` and `docs/recovery-matrix.md`
  describe the held resume, its full-snapshot fallback, the verified memo
  release and the behaviour of a source lost after release.

### Invariants

- I1: After a resume, the client's entries equal those of the full
  snapshot for the same attach, with the same `historyFrom`, at the same
  moment (P2).
- I2: A reopen never loses earlier history the user loaded, whatever the
  server or client version (table M).
- I3: A release never discards the only readable copy of an archived
  transcript or its payloads as of the final path check: at step 3 the
  source path still names the unchanged file whose replay equalled the
  memo, and a change racing that check reads as one just after release
  (L-source, L18).
- I4: After a release, reopen and the payload route show the pre-release
  content while the source is unchanged since the final path check, and read as any cold chat once it
  changes (L-post).
- I5: A shown chat's reconnect, the budgeted window, payload withholding,
  user conversation search (which excludes archived chats) and the
  tool-payload route behave as at the base.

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

- V1: Tables R (R1–R11 with named cases R5′, R6′, R9, R10, R12–R16), A
  (A1–A5) and M (M1–M5) are committed verbatim as table-driven tests, with
  R13–R16 built from the base probes (a), (b), (d) and (e); a fallback
  for a full window over the budget fails R15; removing
  the epoch check, either range bound, the straddling-pair check (or
  moving it after the empty-tail rows), the empty-delta trim, or the
  `historyFrom` sent beside `held` each fails a row.
- V2: P2 runs under `propertyCases` with seed `0x5eed` and 500 declared
  cases; it fails when the trim goes by entry id instead of `entryOrigin`,
  when resume is allowed over a replaced memo, when R11 is removed, when
  the upper bound is relaxed to `S ≤ h₁ + 1`, and when a resume is capped
  below the full window's suffix; its partition check fails when two rows
  of table R match one input.
- V3: OW1 runs through `ChatConnections` and a real manager and fails when
  the attach handler drops `held`, the epoch check is skipped, or the
  client stops sending `historyFrom` beside `held`.
- V4: A store test through the real `chatHistoryPages` prepend loads a page,
  resumes a reopen, then loads the next page with no skipped or duplicated
  entry and the page's first raw id as `held.startId`.
- V5: Table L (L1–L19) is committed verbatim, L14 built from the
  reviewer's base probe (c), L14–L16 driven through the seam between
  steps 2 and 3, and L18 through a step 3 identity read that returns the
  step 1 identity after the file changed; OW3 with a hand-advanced
  scheduler fails when `noteWatched` is never called, when population
  never arms the timer, when eviction is skipped, when the verification
  replay is skipped (L11), or when the path re-check is skipped (L14).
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
