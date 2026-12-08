# Design

## Context

See proposal.md for the motivation. The facts below were read on master at
`734dd44c`.

- `bounded-chat-snapshot` (D2, D3) is implemented on master and its change
  is still open. `elideToolEvent` in `src/server/chat/toolOutputElision.ts`
  runs on all three delivery routes: `projectHistoryEvent` in
  `ChatSessionManager.ts` (snapshot and pages) and `ChatConnections.publish`
  (live). A result over 2,048 serialized bytes keeps a prefix; an input over
  2,048 bytes keeps its keys with each long string cut to 256 bytes.
- `GET /api/chat/sessions/:sessionId/tool-output/:eventId` serves the full
  stored output or input of any tool result or call, elided or not.
  `getToolOutput` replays stored history when the chat is not loaded, so an
  archived chat is served. It returns 404 only for an unknown session or
  event.
- `ToolResultCard.tsx` shows the delivered preview, downloads the whole body
  on expand, and replaces the preview only when the body has the expected
  byte length and, for an input, parses as JSON. It receives its `<summary>`
  already built: `ChatMessages.tsx` composes `SummaryLabel`, which prints
  the two "shortened" notes.
- `ChatMessages.tsx` draws a `Bash` or `Monitor` call through `ChatTaskRow`
  and an `Agent` or `Task` call through `ChatWorkerRow`, passing the plain
  card as `fallback`. When the session's roster holds an entry for the call
  id, the roster row replaces the card entirely, with its own summary
  (description, elapsed time or status, Stop) required by
  `chat-session-background-tasks` and `chat-session-workers`.
- The collapsed handle is computed in the browser from the delivered input
  by `toolCallDetail` (`toolCallLabel.ts`), which makes path handles
  relative to the session's current project path. It looks the tool up with
  `TOOL_DETAILS[tool]`, an ordinary object read, so a tool named
  `constructor` reaches `Object.prototype.constructor` and then throws on
  `spec.fields`.
- A policy grant emits no `approval_request`: both runtimes record the card
  and resolve it (`claudeRuntime.ts`, `codexRuntime.ts`). The
  `request_resolved` event carries `decidedBy: 'policy'` and `tool`, and no
  tool call id. Both runtimes hold that id when they emit: the Claude card's
  `toolCallId` (an empty string when the runtime gave none) and the Codex
  card's `itemId`, which equals the `toolCallId` of the Codex `tool_call`
  event (`packages/agent-runtime/src/codex/events.ts` uses `item.id`).
- `ChatMessages.tsx` draws a `request_resolved` with `decidedBy: 'policy'`
  as its own row, "Auto-approved <tool>", with `data-testid="auto-approved"`.
- Policy resolutions exist only in memory. `handleDriverEvent` appends them
  to `liveEvents`, which `getSnapshot` and history pages read beside the
  replayed transcript and which is dropped only when the session is killed
  or the server stops. Neither replay source writes one:
  `transcriptReplay.ts` synthesizes only cancelled resolutions for calls
  left unmatched, and `codex/codexRollout.ts` rebuilds calls and results
  with no resolutions. So today, after a server restart, a granted call
  replays with no "Auto-approved" row.
- The coverage guard (`scripts/lib/specCoverage.ts`, `requiredScenarios`)
  requires a `@covers` annotation for every scenario of an archived change
  dated on or after `since` that is still in the main specs.
- `fast-chat-switching`'s chat-sessions delta (lines 109–162) modifies the
  output elision requirement to a 65,536-byte prefix and the download
  requirement to keep that preview until the whole body arrives.

## Goals / Non-Goals

**Goals:**

- One collapsed row per tool use, showing the tool, its handle, and the
  failure mark only.
- No trimmed payload anywhere: whole when small, loaded whole on expand
  when large.
- The auto-approved mark stays answerable per tool use for as long as the
  server holds the grant.

**Non-Goals:**

- No change to the 2,048-byte limit, the history budget, the batch cap, or
  the HTTP route.
- No change to manual-session rows: the "Approval · …" row and the "Allowed
  by user" and "Denied by user" rows stay.
- No change to the summaries of background-task and worker roster rows.
- No change to nested worker transcripts, which are not elided today.
- No new storage of policy grants: a grant survives exactly as long as it
  does today.
- No caching of downloaded payloads across collapse.

## Decisions

### D1 — An over-limit output is delivered empty

`elideToolOutput` keeps its limit test and returns the event with
`output: ''` and `outputElided: { totalBytes }`. The prefix cut for outputs
is removed.

The field stays a string so the event type does not change. A client built
before this change reads an elided result as an empty preview and still
downloads the whole output on expand, which is its existing behaviour.

*Alternative:* delivering no result payload at all, including small ones,
and fetching every expand. Rejected by the owner's choice: small results
then cost a round trip, open slowly on a slow link, and cannot be read
while disconnected. The limit already bounds what the small ones cost.

### D2 — An over-limit input is delivered as a handle

`elideToolInput` keeps its limit test. Over the limit it returns the event
with `input: null`, `inputElided: { totalBytes }`, and, when the tool has a
usable handle, `handle: { text, path }`. The handle is the one piece of an
over-limit input that is delivered; invariant I1 names it as the exception.

The handle rules split in two layers (finding F3):

- `toolCallHandle(tool, input): { text: string; path: boolean } | null` in
  `src/shared/toolCallHandle.ts` returns the **raw** handle: the first
  usable field value on one line (line breaks replaced by spaces, trimmed),
  or the formatted text of `TaskUpdate` and `AskUserQuestion`. It never
  makes a path relative. `path` is true only when the value came from a
  path field (`Read`, `Write`, `Edit` `file_path`; `NotebookEdit`
  `notebook_path`; `EnterWorktree` `path`; `ExitPlanMode` `planFilePath`).
- The tool is looked up as an own property only
  (`Object.hasOwn(TOOL_HANDLES, tool)`), so `constructor`, `toString`,
  `__proto__` and any other inherited name are unknown tools and return
  `null` without throwing, on the server and in the browser.
- The client's `toolCallDetail(tool, input, projectPath)` stays the
  caller's entry point. It is `toolCallHandle` followed by
  `relativeToProject(text, projectPath)` when `path` is true. Its strings
  are unchanged for every case in `toolCallLabel.test.ts`, including the
  absolute `/repo/src/index.ts` without a project path and `src/index.ts`
  with `/repo`.
- On the server, `text` is `toolCallHandle(...).text` of the full stored
  input, cut with the existing `cutString` to 256 serialized bytes on a
  character boundary. The server never relativizes, because the project
  path follows the agent's working directory and the client holds the
  current value. For a call with `inputElided`, the client takes the
  delivered `handle` and applies `relativeToProject` when `path` is true;
  with no `handle` the row reads the tool name alone.

One behaviour changes on purpose: the old rule left an input over the limit
whole when no single string exceeded 256 bytes (oracle E24 of
`bounded-chat-snapshot`). Under this change every input over the limit is
withheld, so the rule is one size test.

*Alternative:* keep delivering the cut input and use it only to compute the
handle in the browser. It needs no shared module. Rejected: it keeps a
trimmed payload on the wire that the view must take care never to show, and
its size has no bound for inputs with many keys.

### D3 — The expanded entry shows whole payloads only

`ToolResultCard` keeps one download per elided payload with its own
`AbortController` and the existing adoption rule (whole body, expected byte
length, still current; JSON that parses, for an input). What it shows
changes:

| State | Shown under the summary |
|---|---|
| delivered whole | the payload, at once, with no request |
| loading | "Loading output — N KB…" or "Loading input — N KB…" |
| complete | the whole payload |
| failed, too short, too long, or not JSON | "Retry" and nothing of the body |
| 404 | "Full output unavailable" and nothing of the body |

N is `Math.ceil(totalBytes / 1024)`. The loading line is the only place a
size appears. A result that arrives while the entry is open mounts its
payload with `expanded` already true, so the download starts without a
toggle; the existing effect covers this and a test pins it.

`SummaryLabel` loses `shortenedBytes` and `inputShortenedBytes`. "Call not
loaded" on a standalone result row stays: that row has no target to show.

### D4 — A policy grant names its tool call

`request_resolved` gains an optional `toolCallId`. Both runtimes set it on a
resolution with `decidedBy: 'policy'` when they hold a non-empty id: the
Claude card's `toolCallId` (through `resolvedDraft`) and the Codex card's
`itemId`. It is never set to an empty string. A grant decided by the team
allow-list (`decidedBy: 'team'`) is not touched.

*Alternative:* joining in the browser through `approval_request`. Not
possible: a policy grant emits none.

### D5 — The tool entry absorbs its grant

`toolEntries` in `transcriptLayout.ts` removes every `request_resolved`
event that has `decidedBy: 'policy'` and a `toolCallId` from the row list
and records the id as granted. A tool call entry whose id is recorded gets
`autoApproved: true`. The pass does not depend on order, since the grant
can be delivered before or after its call.

The mark is the line "Auto-approved" with
`data-testid="tool-auto-approved"`, the first line of the expanded body of
whichever row draws the call (finding F2):

- the plain tool card (`ToolResultCard`), above the input;
- a background-task row (`ChatTaskRow`), above the task summary and tail;
- a worker row (`ChatWorkerRow`), above the worker summary and body.

`ChatMessages` passes `autoApproved` to all three. No row shows the mark in
its `<summary>`. The standalone row keeps `data-testid="auto-approved"`, so
a test can tell the two apart.

A grant with no `toolCallId` (from a runtime before D4, or a Claude card
with no id) keeps today's standalone row.

**The mark and the loaded history (finding F1, the Team Lead's invariant).**
The client shows a call's mark exactly when its loaded history holds both
the call and its id-bearing grant, in either order. `toolEntries` runs over
every event the client holds (attach window, every earlier page, every live
batch), so the rule is a property of the loaded set, not of arrival order:

- An id-bearing grant whose call is not loaded renders nothing, with no
  standalone row.
- When a `beforeId` page or a live batch brings in the missing half, the
  next render marks the call. Nothing else is needed: the client already
  re-runs `toolEntries` over the merged list.
- The window's cut rules do not change.

Emission order (conventional, not enforced). Nothing in this change
depends on it, because the client pass is order independent:

- Claude: the call comes from the assistant frame
  (`packages/agent-runtime/src/claude/frames.ts:138–140`, one `tool_call`
  per `tool_use` block). The grant comes from the CLI's `can_use_tool`
  request: `canUseTool` (`requests.ts:68–94`) emits the request with the
  native `toolUseID` at once, without waiting for or checking any assistant
  frame, and `settle` (`requests.ts:160–166`) emits the resolution, which
  `claudeRuntime.ts:437–446` maps through `resolvedDraft`. The CLI
  conventionally sends the assistant frame first, and
  `developmentFixture.ts:224–239` scripts that order, but the runtime does
  not enforce it.
- Codex: the call is emitted at `item/started`
  (`packages/agent-runtime/src/codex/events.ts:87–93`), where
  `codexRuntime.ts:505` records the item's input. The approval request
  conventionally follows. `codexRuntime.ts:454–475` takes the request's
  `itemId` and auto-grants even when the `itemInputs` lookup misses, so a
  grant can be emitted for an item whose call has not been seen.

What the window cuts do and do not give. The cut rules are unchanged, and
they do not guarantee that a call and its grant are delivered together:

- A part never starts while a `tool_call` is waiting for its
  `tool_result` (`partStarts`, `historyWindow.ts:132–141`), so a
  conventional call, grant, result sequence stays inside one part. It can
  still fall wholly outside the attach window, and a later page delivers
  the whole part.
- A grant emitted before its call is not protected: the attach window can
  hold the call while the grant falls in the older page, or the reverse.
- Either way the client marks the call once both are loaded.

G11 pins the client merge in both orders, by page and by live batch; G12
the conventional order beyond the attach window, through the real manager;
G13 a real page boundary through `historyWindow` for a conventional pair;
G14 the reversed order across a cut. G9 and G10 keep the in-window attach
and the restart.

**Lifetime.** No new storage. A grant is in `liveEvents` from the moment it
is resolved until the session is killed or the server stops; within that
time a snapshot or page carries it when the window reaches it. Every warm
promise therefore assumes no restart since the grant. After a
server restart the replayed transcript holds no policy resolution, so the
call shows no mark and no standalone row appears, which is what today's
standalone row already does. If a later change releases a session's live
events earlier (for example `fast-chat-switching`'s release of an archived
chat's loaded history), the mark goes with them, as today's row would.

*Alternative:* drop the per-call mark and rely on the header indicator and
the policy-change notices. Rejected: after a policy switch in mid-session,
the transcript could no longer say which calls a person approved.

*Alternative:* persist grants so a cold replay can mark them. Rejected by
the owner's decision: it adds storage for a mark that has never survived a
restart.

### D6 — Roster rows keep their own summary (finding F2)

The collapsed-entry rule of this change (label plus failure mark only)
applies to the plain tool card. A call drawn as a background-task or worker
row keeps that row's summary as `chat-session-background-tasks` and
`chat-session-workers` require (description, elapsed time or status, Stop).
Those rows never showed a size or shortened note, and they show no approval
note either; only their expanded body gains the mark.

### D7 — Live batches stay proven by delivered sizes (finding F5)

`bounded-chat-snapshot`'s burst oracle (E16b) used two hundred elided
results whose 2,048-byte previews made the 262,144-byte cap bind before the
128-event count. An empty elided result is about 164 bytes, so the same
burst now splits by count alone and no longer proves the byte cap. The
requirement "Live chat event batches are bounded in size" keeps its text;
its burst scenario is restated over results delivered whole at the limit,
which still make the byte cap bind, and a second scenario pins that an
elided burst splits by count with every result delivered empty (table B).
B1 proves splitting before the 128-event count. It does not tell envelope
sizing from array-only sizing, since both give the same sizes for its
fixture; E16 and E16a, which this change keeps as they are, prove the
envelope boundary (finding F10).

### D8 — The peer change's prefix requirement is superseded (finding F4)

`fast-chat-switching` modifies the output elision requirement to keep a
65,536-byte prefix and the download requirement to keep that preview on
expansion until the whole body arrives. The owner's decision for this
change (no trimmed payloads) supersedes both clauses. Resolution, as
decided by the Team Lead:

- This change takes precedence on its own: the prefix and the kept preview
  are superseded by an empty output and a whole-or-nothing expansion.
  Nothing in this change depends on an edit to `fast-chat-switching`'s
  delta, which is under an owner hold; editing it needs the owner's
  explicit docs-only release.
- This change does not change the limit. Its oracles are written for the
  2,048-byte limit in force on master. If a different limit is on master
  when the implementation starts, the implementation rescales the sizes of
  T1–T3, T5 and B1 to that limit and says so in its result.
- When this change lands, its result and its archive record state that it
  supersedes the 65,536-byte prefix behaviour of `fast-chat-switching`, so
  whoever later resumes or archives that change reconciles its delta with
  the main spec this change leaves.

## Risks / Trade-offs

- [Browser find-in-page no longer matches text in a large payload that was
  never opened] → Chat search reads stored history and still finds it, and
  the reveal opens the entry, which loads the payload.
- [Expanding a large payload while disconnected shows nothing] → Retry
  appears and works once the link is back. Small payloads are unaffected.
- [A grant separated from its call by the history window shows no mark
  until both are loaded] → Paging in, or a live batch delivering, the
  missing half marks the call (D5, G11–G14). The header indicator still
  shows the policy.
- [After a server restart no granted call is marked] → Unchanged from
  today, where the standalone row also disappears (D5, Lifetime).
- [A stale browser tab built before this change] → It shows an elided
  result as empty until expanded and an elided call as `null` with a bare
  tool name. Reloading fixes it; no data is wrong.
- [Two open changes edit the same requirements] → See Migration Plan and
  D8.

## Migration Plan

No data migration: elision is a delivery projection and stored events are
untouched. The new `toolCallId` is optional, so resolutions from an older
runtime keep their standalone row.

Order (finding F4, decided by the Team Lead):

1. This proposal lands as a docs pull request. No code changes.
2. `bounded-chat-snapshot` archives, with its code, tests and `@covers`
   annotations as they are on master. Its scenarios enter the main spec and
   stay covered. Its owner runs that archive, which waits on that change's
   owner-only task 6.2 (the phone-link measurement).
3. The implementation may start from master once step 1 lands, but its
   pull request merges only after step 2, and it lands as one pull request
   with its code, tests, `@covers` moves and this change's archive. Every
   commit on the branch passes the pre-commit hook, coverage guard included
   (the Team Lead's invariant for finding F4):
   - Earlier commits hold only work that leaves the old tests and
     annotations green: the handle rules (tasks 1), the grant id and the
     mark (tasks 4), and the browser test. Their new tests name this
     change's scenarios, which are valid while the change is active.
   - One combined commit, made once the branch contains step 2's archive,
     changes delivery and the expanded entry (D1–D3), rewrites the tests
     that pinned the replaced oracles, removes or moves the
     `bounded-chat-snapshot` annotations, syncs this change's delta into
     the main spec and moves the change to the archive (tasks 5.2). Two of
     `bounded-chat-snapshot`'s scenarios, "A large result opens as a
     preview" and "Non-ASCII output is cut on a character boundary", leave
     the main spec in that commit. Split any other way, a commit either
     leaves them in the main spec with no honest test, so the guard fails,
     or specifies behaviour its code does not have. Made before step 2, the
     archive would refuse the delta, whose modified requirements are not
     yet in the main spec.
4. Step 3's result and archive record note that this change supersedes
   `fast-chat-switching`'s prefix behaviour (D8). No step waits on an edit
   to that change.

Rollback is a revert of the implementation pull request, which restores the
code, the tests and the main spec together.

## Acceptance oracles

Sizes are serialized values (UTF-8 of `JSON.stringify`, quotes included for
a string). `totalBytes` is the UTF-8 length of the whole original output,
or of `JSON.stringify(input)`.

### T — delivery

T1–T3 and T5–T11, T13 run against `elideToolEvent`. T4 and T12 run through
the real bootstrap in `boundedChatProduction.test.ts`.

| # | Input | Expected |
|---|---|---|
| T1 | `tool_result`, output 2,046 ASCII characters (serialized 2,048) | unchanged, same object, no `outputElided` |
| T2 | `tool_result`, output 2,047 ASCII characters (serialized 2,049) | `output` is `''`; `outputElided.totalBytes` = 2,047; source object unchanged |
| T3 | `tool_result`, output 400 × U+0001 (serialized 2,402) | `output` is `''`; `outputElided.totalBytes` = 400 |
| T4 | a `tool_result` with 2,097,152 ASCII characters and a `Write` call as in T6, delivered by snapshot, `beforeId` page, and live `chat-events` on both the overflow and the flush send, through the real `ChatSessionManager`, `ChatConnections` and WebSocket | on every route the result has `output` `''` and `outputElided.totalBytes` = 2,097,152, the call has `input` `null` and T6's `handle`, and no message's UTF-8 holds 2,049 consecutive bytes of either payload |
| T5 | `tool_call`, input `{ "command": <ASCII> }` serializing to exactly 2,048 bytes | unchanged, same object, no `inputElided`, no `handle` |
| T6 | `tool_call` `Write` `{ "file_path": "/p/a.txt", "content": 10,000 × "a" }` | `input` is `null`; `inputElided.totalBytes` = length of the original `JSON.stringify(input)`; `handle` = `{ text: "/p/a.txt", path: true }` (raw, not relative); source unchanged |
| T7 | `tool_call` `Bash` `{ "command": 5,000 × "a" }` (no description) | `input` `null`; `handle.text` = 254 × `a` (serialized 256); `handle.path` false |
| T8 | `tool_call` `Bash` `{ "command": 1,000 × "€" }` (no description) | `handle.text` = 84 × `€` (serialized 254); decodes with no U+FFFD |
| T9 | `tool_call` to an unknown tool, input 300 keys of 20 bytes each | `input` `null`; `inputElided` set; no `handle` |
| T10 | `tool_call` `Read` with a blank `file_path` and a 10,000-character other field | `input` `null`; `inputElided` set; no `handle` |
| T11 | `approval_request` with a 2 MB input; `assistant_text` of 2 MB | unchanged, same object |
| T12 | `GET` the route for T2's result and T6's call through the real app and manager | `200`; body byte-identical to the stored output, and to `JSON.stringify(stored input)`; `Content-Type` `text/plain; charset=utf-8` and `application/json; charset=utf-8`; `Content-Length` = `totalBytes` |
| T13 | `tool_call` to each of `constructor`, `toString`, `__proto__`, `hasOwnProperty`, with a 3,000-byte input and separately a 20-byte input | no throw; the large one has `input` `null`, `inputElided`, no `handle`; the small one is unchanged |

### H — the handle rules (`toolCallHandle`, `toolCallDetail`)

| # | Call | Expected |
|---|---|---|
| H1 | every case of `toolCallLabel.test.ts` through `toolCallDetail` | the same string as before, with and without a project path; the file passes unchanged |
| H2 | `Read` `{ file_path: "/repo/src/index.ts" }` through `toolCallHandle` | `{ text: "/repo/src/index.ts", path: true }` |
| H3 | `EnterWorktree` `{ name: "/repo/docs" }`; `Bash` `{ command: "a\nb" }` | `{ text: "/repo/docs", path: false }`; `{ text: "a b", path: false }` |
| H4 | `toolCallHandle` and `toolCallDetail` for `constructor`, `toString`, `__proto__`, `hasOwnProperty` | `null`, no throw |

### C — the expanded entry (rendered through `ChatMessages`, fake `fetch`)

Every row renders the real transcript (`ChatMessages` with the events), so
the `<summary>` under test is the one the app composes.

| # | Entry and response | Expected |
|---|---|---|
| C1 | result and call delivered whole (no `outputElided`, no `inputElided`), expanded | input and output shown; `fetch` not called |
| C2 | elided result of 10,000 bytes, expanded, response pending | "Loading output — 10 KB…"; no `<pre>` for the output |
| C3 | C2, then the whole body arrives | the body shown; the loading line gone |
| C4 | C2, then separately: a body one byte short; a body one byte long; a network error | each: "Retry"; no output `<pre>`; pressing Retry issues a second request |
| C5 | C2, then `404` | "Full output unavailable"; no output `<pre>` |
| C6 | elided call (T6, delivered `handle`), project path `/p`, expanded, the full JSON arrives | the `<summary>` reads `Write(a.txt)` before and after; pretty-printed full input shown |
| C7 | elided call whose `inputElided.totalBytes` = N, a body of exactly N bytes that is not JSON | "Retry"; no input `<pre>` |
| C8 | entry expanded with a pending call; an elided result event is then added | one request for the result's id starts with no toggle |
| C9 | collapsed entries for T2's result and T6's call | each `<summary>` text is exactly the label (`Write(a.txt)`, `Tool(handle)`); it holds no "KB", no "shortened" |
| C10 | collapse and re-expand while the first request is pending, and the first then completes; separately, chat switch, detach and unmount while pending (E14) | the first request's signal is aborted and its late body discarded; after re-expand the loading line shows, never a preview; only the second body is adopted; switch, detach and unmount abort with no later state update |
| C11 | the WebSocket closes and reconnects, and a resume verification succeeds, while a download is pending (E15) | the same request continues; no second request; the loading line shows until the body is adopted |
| C12 | a snapshot delivers an elided result whose call is not loaded; then a `beforeId` page delivers the call (E20) | first: one standalone "Tool result" row marked "call not loaded", which loads on expand and shows no body before; after the page: one paired entry, no duplicate row, no marker |

### G — the auto-approved mark

G1–G8 and G11 render through `ChatMessages` and the client store; G9, G10,
G12 and G13 run through the real `ChatSessionManager`; G14 runs through the
real `historyWindow` and the client store. Every warm row assumes no server
restart since the grant.

| # | Events | Expected |
|---|---|---|
| G1 | `tool_call` id `a`; `request_resolved` policy `toolCallId: a` | one row; its expanded body starts with `tool-auto-approved`; its `<summary>` holds no "Auto-approved"; no `auto-approved` element |
| G2 | `request_resolved` policy `toolCallId: a`; `tool_call` id `a` | as G1 |
| G3 | `tool_call` id `a`; `request_resolved` policy with no `toolCallId`, `tool: Bash` | two rows: the call with no `tool-auto-approved`, and the `auto-approved` row "Auto-approved Bash" |
| G4 | `request_resolved` policy `toolCallId: b`, no call `b` in the events | no row |
| G5 | `tool_call` id `a`; `request_resolved` `decidedBy: user`, outcome `allowed` | two rows: the call with no mark, and "Allowed by user" |
| G6 | `tool_call` ids `a` and `c`; `request_resolved` policy `toolCallId: a` | `a` marked, `c` not |
| G7 | `Bash` `tool_call` `a` whose id is in the session's task roster; `request_resolved` policy `toolCallId: a` | one `chat-task-row`; its summary keeps the description and status; its expanded body starts with `tool-auto-approved`; no `auto-approved` element |
| G8 | `Agent` `tool_call` `w` whose id is in the worker roster; `request_resolved` policy `toolCallId: w` | one `chat-worker-row`; its summary keeps the description and status; its expanded body starts with `tool-auto-approved`; no `auto-approved` element |
| G9 | warm: a session's driver emits `tool_call` `a` and a policy `request_resolved` `toolCallId: a`; a second client then attaches | its `chat-snapshot` holds the resolution with `toolCallId: a`; rendering that snapshot marks `a` |
| G10 | cold: a fresh manager over the same session record, after the server stopped, replays a transcript that holds call `a` | the snapshot holds call `a` and no resolution with `decidedBy: 'policy'`; rendering it shows neither `tool-auto-approved` nor `auto-approved` |
| G11 | client store, a cut between the two: (a) a snapshot holds call `a` and not its grant, then a `beforeId` page delivers the grant; (b) a snapshot holds the grant and not call `a`, then a page delivers the call; (c) a snapshot holds call `a`, then a live `chat-events` batch delivers the grant | before the missing half arrives: no `tool-auto-approved` and no `auto-approved` element; after it: `a` marked, still one row for `a`, no `auto-approved` element |
| G12 | warm, conventional order, real manager: call `a`, its policy grant and result `a` in one turn, then more than 24 hours of newer turns in the same session, all in memory with no restart; a client attaches, then pages back until its loaded history holds `a` and its grant | before that: no `tool-auto-approved` and no `auto-approved` element for `a`; after it: `a` is marked, one row for `a` |
| G13 | warm, conventional order, real `historyWindow` and manager: one turn whose events are call `a`, grant `a`, ten small events, result `a`, then 500 newer `assistant_text` events of the same turn with distinct message ids (each its own quiet part); attach, then one `beforeId` page from the attach window's first id | the attach window holds the 500 newer events and none of `a`, its grant or result, with `hasOlder` true; the page ends with result `a`, holds call `a`, grant `a` and result `a` together, and the attach window's first event is the one right after result `a` (the page boundary); after the page, `a` is marked |
| G14 | reversed order across a cut, real `historyWindow` and the client store: one turn whose events are grant `a`, then call `a`, result `a`, then 498 newer single-event quiet parts; attach, then one `beforeId` page | the attach window starts at call `a` and holds no grant, and `a` shows no `tool-auto-approved` and no `auto-approved` element; the page holds grant `a`; after the page, `a` is marked and still one row |

### R — the grant's id (runtime views)

| # | Resolution | Expected event |
|---|---|---|
| R1 | Claude, policy grant, card `toolCallId` `"toolu_1"` | `request_resolved` with `decidedBy: 'policy'`, `tool`, `toolCallId: "toolu_1"` equal to the emitted `tool_call`'s `toolCallId` |
| R2 | Claude, policy grant, card `toolCallId` `""` | no `toolCallId` key |
| R3 | Claude, resolved by the user | no `toolCallId` key |
| R4 | Codex, auto policy, card `itemId` `"item_1"` | `toolCallId: "item_1"`, equal to the `tool_call` event's `toolCallId` for the same item |
| R5 | Codex, auto policy, card `itemId` `""` | no `toolCallId` key |

### B — live batches (`boundedChatBatches.test.ts`)

| # | Events | Expected |
|---|---|---|
| B1 | two hundred `tool_result`s of 2,046 ASCII characters each (delivered whole), published (a) within one flush tick and (b) after 125 small events | every message as sent is at most 262,144 bytes; in each of (a) and (b) some message ends before 128 events and before a turn boundary, and adding its next event would exceed 262,144 bytes; every event once and in order; each delivered result equals its source (replaces E16b). The batch sizes are pinned as literals the test computes from its fixture (about [120, 80] and [128, 120, 77]) |
| B2 | two hundred `tool_result`s of 2,000,000 × U+0001, published within one flush tick | messages of 128 and 72 events; each delivered result has `output` `''` and `outputElided.totalBytes` 2,000,000 |

Hazards consulted in `docs/oracle-hazards.md`: M1 (production wiring) is
answered by T4, T12, G9, G10, G12–G14 and V3, which run through the real manager and
connections rather than the pure functions alone.

## Implementation contract

### Acceptance

- A1: Table T rows T1–T13 hold; T4 and T12 run through the real
  `ChatSessionManager`, `ChatConnections`, WebSocket and route.
- A2: Table C rows C1–C12 hold through the rendered `ChatMessages`
  transcript over a fake `fetch`.
- A3: Table G rows G1–G8 and G11 hold, read from the rendered
  transcript; G9, G10, G12 and G13 hold through the real manager; G14
  holds through the real `historyWindow`.
- A4: Table R rows R1–R5 hold, read from the events each runtime emits.
- A5: Table H rows H1–H4 hold; `toolCallLabel.test.ts` passes unchanged.
- A6: Table B rows B1–B2 hold.
- A7: The strings "Output shortened" and "Input shortened" appear nowhere
  under `src/`.
- A8: `tests/e2e/chat-auto-approve.spec.ts` passes with the fixture
  enabled, reads the mark from the expanded tool entry, and asserts that no
  `auto-approved` row exists for a grant that names its call.

### Invariants

- I1: No snapshot, history page, or live `chat-events` message carries any
  part of an output over the limit, or any part of an input over the limit
  except its handle text of at most 256 serialized bytes.
- I2: A payload at or under the limit is delivered byte-identical to the
  stored one, and expanding it makes no request.
- I3: The expanded entry never shows a partial payload: it shows the whole
  body or none of it.
- I4: Stored events, search results, and what the agent receives are
  unchanged.
- I5: A policy grant with no tool call id still draws its own row.
- I6: Approval requests are delivered whole.
- I7: Background-task and worker roster rows keep their summaries.
- I8: A call shows the auto-approved mark exactly when the client's loaded
  history holds both the call and its id-bearing grant, in either order;
  an id-bearing grant without its call renders nothing.
- I9: The history window's cut rules are unchanged, and no grant is
  stored.

### Scope

- `src/server/chat/toolOutputElision.ts`
- `src/server/chat/provider/claudeRuntimeViews.ts`
- `src/server/chat/provider/claudeRuntime.ts`
- `src/server/chat/provider/codexRuntime.ts`
- `src/shared/chat.ts`
- `src/shared/toolCallHandle.ts`
- `src/client/components/chat/**`
- `src/server/__tests__/**`
- `src/client/__tests__/**`
- `src/shared/__tests__/**`
- `tests/e2e/chat-auto-approve.spec.ts`
- `docs/recovery-matrix.md`
- `AGENTS.md`
- `openspec/changes/quiet-tool-rows/**`
- `openspec/changes/archive/**`
- `openspec/specs/chat-sessions/spec.md`

### Verification

- V1: Tables T, H, C, G, R and B are committed verbatim as table-driven
  tests and pass.
- V2: Every test that pinned a replaced `bounded-chat-snapshot` oracle is
  rewritten or removed in the implementation pull request: the prefix
  assertions of E2–E4 and E7 (the test "E1–E4, E7–E8: …"), E13, E14, E15,
  E16b, E20, E22–E24, the elided attach and page of "E22, E25, E26
  wiring: …", the preview checks of "OW4, E6, E9: …", the live "E22, E25
  live: …" test, and E27. The rewritten E14, E15 and E20 checks keep
  their fault cases (C10–C12). No test asserts a prefix preview.
- V3: `bun run check` passes on the clean committed tree. In a disposable
  checkout with its own `HOME`, database and a spare port, `bun run build`
  then
  `NODE_ENV=development KAWAI_CHAT_FIXTURE=1 E2E_PORT=<port> bunx playwright test tests/e2e/chat-auto-approve.spec.ts --workers=1 --reporter=list`
  passes, and the list shows the auto-approve test as passed, not skipped.
  Never `bun run test:e2e` against the live server.
- V4: The `docs/recovery-matrix.md` row "Full tool output download is
  interrupted" states the new fallback (no part of the body; Retry or
  "Full output unavailable") and cites the rewritten test titles;
  `recoveryMatrix.test.ts` passes.
- V5: Every commit of the implementation branch passes the pre-commit
  hook, coverage guard included. The one commit that removes or moves the
  `bounded-chat-snapshot` annotations also syncs this change's delta into
  the main spec and moves the change to the archive; after it,
  `scripts/__tests__/specCoverageGuard.test.ts` passes with every scenario
  of this change's delta covered.

### Excluded

- X1: No change to manual-session rows or to approval search reveal.
- X2: No elision of nested worker transcripts.
- X3: No change to the limit, the window budget, the batch cap, or the
  route.
- X4: No cache of downloaded payloads.
- X5: No storage of policy grants.
- X6: Under `openspec/changes/archive/**` only this change's own archive
  directory is added, and `openspec/specs/chat-sessions/spec.md` changes
  only by syncing this change's delta; no other archive or main spec is
  edited.
