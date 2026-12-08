# Design

## Context

See proposal.md for the motivation. The facts below were read on master at
`fe5deeab`.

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
  length. `SummaryLabel` in `ChatMessages.tsx` prints the two "shortened"
  notes in the `<summary>` line.
- The collapsed handle is computed in the browser from the delivered input
  by `toolCallDetail` (`toolCallLabel.ts`), which also makes path handles
  relative to the session's current project path.
- A policy grant emits no `approval_request`: both runtimes record the card
  and resolve it (`claudeRuntime.ts`, `codexRuntime.ts`). The
  `request_resolved` event carries `decidedBy: 'policy'` and `tool`, and no
  tool call id. Both runtimes hold that id when they emit: the Claude card's
  `toolCallId` (an empty string when the runtime gave none) and the Codex
  card's `itemId`, which is the key the runtime stores the call's input
  under.
- `ChatMessages.tsx` draws a `request_resolved` with `decidedBy: 'policy'`
  as its own row, "Auto-approved <tool>".

## Goals / Non-Goals

**Goals:**

- One collapsed row per tool use, showing the tool, its handle, and the
  failure mark only.
- No trimmed payload anywhere: whole when small, loaded whole on expand
  when large.
- The auto-approved mark stays answerable per tool use.

**Non-Goals:**

- No change to the 2,048-byte limit, the history budget, the batch cap, or
  the HTTP route.
- No change to manual-session rows: the "Approval · …" row and the "Allowed
  by user" and "Denied by user" rows stay.
- No change to nested worker transcripts, which are not elided today.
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
usable handle, `handle: { text, path }`.

- `text` is the handle computed from the full stored input, cut with the
  existing `cutString` to 256 serialized bytes. This is the size a handle
  field could reach under the old per-string cut, so headers read as they
  do today.
- `path` is true when the handle came from a path field. The client makes
  such a handle relative to the session's current project path, as it does
  now. The server does not, because the project path follows the agent's
  working directory and the client already holds the current value.
- No `handle` is set when the tool is unknown or no field is usable; the
  row then reads the tool name alone.

The handle rules move from `src/client/components/chat/toolCallLabel.ts` to
`src/shared/toolCallHandle.ts` as
`toolCallHandle(tool, input): { text: string; path: boolean } | null`. The
client's `toolCallDetail(tool, input, projectPath)` stays as the caller's
entry point and becomes that function plus `relativeToProject`. For a call
with `inputElided`, the client uses the delivered `handle` instead of
computing one.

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
`AbortController` and the existing adoption rule (whole body, expected
length, still current; JSON that parses, for an input). What it shows
changes:

| State | Shown under the summary |
|---|---|
| delivered whole | the payload, at once, with no request |
| loading | "Loading output — N KB…" or "Loading input — N KB…" |
| complete | the whole payload |
| failed or wrong length | "Retry" and nothing of the body |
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

The expanded entry shows "Auto-approved" as its first line, with
`data-testid="auto-approved"`. The collapsed row shows nothing for it.

A grant with no `toolCallId` (stored history from before D4, or a Claude
card with no id) keeps today's standalone row. A grant whose call is not in
the loaded window draws nothing; the mark appears when the call is loaded.

*Alternative:* drop the per-call mark and rely on the header indicator and
the policy-change notices. Rejected: after a policy switch in mid-session,
the transcript could no longer say which calls a person approved.

## Risks / Trade-offs

- [Browser find-in-page no longer matches text in a large payload that was
  never opened] → Chat search reads stored history and still finds it, and
  the reveal opens the entry, which loads the payload.
- [Expanding a large payload while disconnected shows nothing] → Retry
  appears and works once the link is back. Small payloads are unaffected.
- [A grant cut from its call by the history window shows no mark until the
  call is loaded] → The window keeps same-turn tool pairs together, and a
  grant sits in its call's turn, so the case needs a cut inside one
  oversized turn. The header indicator still shows the policy.
- [A stale browser tab built before this change] → It shows an elided
  result as empty until expanded and an elided call as `null` with a bare
  tool name. Reloading fixes it; no data is wrong.
- [Two open changes edit the same requirements] → See Migration Plan.

## Migration Plan

No data migration: elision is a delivery projection and stored events are
untouched. The new `toolCallId` is optional, so stored resolutions keep
their standalone row.

This change's delta modifies three requirements that exist only in the
`bounded-chat-snapshot` delta. Either route works, and the Team Lead picks:

1. Fold this change into `bounded-chat-snapshot` before it archives: its
   delta, D2/D3 text, and oracle rows E2–E4, E7, E13, E22–E24 and E27 are
   replaced by the tables below.
2. Keep this change separate and archive it after `bounded-chat-snapshot`.
   The implementation updates the tests that pin the replaced rows in the
   same commits as the code.

Rollback is a revert of the implementation commits.

## Acceptance oracles

Sizes are serialized values (UTF-8 of `JSON.stringify`, quotes included for
a string). `totalBytes` is the UTF-8 length of the whole original output,
or of `JSON.stringify(input)`.

### T — delivery (`elideToolEvent`)

| # | Input | Expected |
|---|---|---|
| T1 | `tool_result`, output 2,046 ASCII characters (serialized 2,048) | unchanged, same object, no `outputElided` |
| T2 | `tool_result`, output 2,047 ASCII characters (serialized 2,049) | `output` is `''`; `outputElided.totalBytes` = 2,047; source object unchanged |
| T3 | `tool_result`, output 400 × U+0001 (serialized 2,402) | `output` is `''`; `outputElided.totalBytes` = 400 |
| T4 | `tool_result`, output 2,097,152 ASCII characters, delivered by snapshot, page and live `chat-events` | the same event on all three routes: `output` `''`, `outputElided.totalBytes` = 2,097,152 |
| T5 | `tool_call`, input `{ "command": <ASCII> }` serializing to exactly 2,048 bytes | unchanged, same object, no `inputElided`, no `handle` |
| T6 | `tool_call` `Write` `{ "file_path": "/p/a.txt", "content": 10,000 × "a" }` | `input` is `null`; `inputElided.totalBytes` = length of the original `JSON.stringify(input)`; `handle` = `{ text: "/p/a.txt", path: true }`; source unchanged |
| T7 | `tool_call` `Bash` `{ "command": 5,000 × "a" }` (no description) | `input` `null`; `handle.text` = 254 × `a` (serialized 256); `handle.path` false |
| T8 | `tool_call` `Bash` `{ "command": 1,000 × "€" }` (no description) | `handle.text` = 84 × `€` (serialized 254); decodes with no U+FFFD |
| T9 | `tool_call` to an unknown tool, input 300 keys of 20 bytes each | `input` `null`; `inputElided` set; no `handle` |
| T10 | `tool_call` `Read` with a blank `file_path` and a 10,000-character other field | `input` `null`; `inputElided` set; no `handle` |
| T11 | `approval_request` with a 2 MB input; `assistant_text` of 2 MB | unchanged, same object |
| T12 | `GET` the route for T2's result and T6's call through the real app and manager | `200`; body byte-identical to the stored output, and to `JSON.stringify(stored input)`; `Content-Length` = `totalBytes` |

### C — the expanded entry (`ToolResultCard`, fake `fetch`)

| # | Entry and response | Expected |
|---|---|---|
| C1 | result delivered whole (no `outputElided`), expanded | output shown; `fetch` not called |
| C2 | elided result of 10,000 bytes, expanded, response pending | "Loading output — 10 KB…"; no `<pre>` for the output |
| C3 | C2, then the whole body arrives | the body shown; the loading line gone |
| C4 | C2, then a body one byte short; separately a network error | "Retry"; no output `<pre>`; pressing Retry issues a second request |
| C5 | C2, then `404` | "Full output unavailable"; no output `<pre>` |
| C6 | elided call (T6), expanded, the full JSON arrives | pretty-printed full input shown; the summary reads `Write(a.txt)` before and after, with project path `/p` |
| C7 | elided call, body that is not JSON | "Retry"; no input `<pre>` |
| C8 | entry expanded with a pending call; an elided result event is then added | one request for the result's id starts with no toggle |
| C9 | collapsed entries for T2's result and T6's call | the `<summary>` text is exactly the label; it holds no "KB", no "shortened" |

### G — the auto-approved mark (`toolEntries`, `ChatMessages`)

| # | Events in order | Expected rows |
|---|---|---|
| G1 | `tool_call` id `a`; `request_resolved` policy `toolCallId: a` | one row; expanded shows "Auto-approved"; the summary does not |
| G2 | `request_resolved` policy `toolCallId: a`; `tool_call` id `a` | as G1 |
| G3 | `tool_call` id `a`; `request_resolved` policy with no `toolCallId`, `tool: Bash` | two rows: the call with no mark, and "Auto-approved Bash" |
| G4 | `request_resolved` policy `toolCallId: b`, no call `b` in the events | no row |
| G5 | `tool_call` id `a`; `request_resolved` `decidedBy: user`, outcome `allowed` | two rows: the call with no mark, and "Allowed by user" |
| G6 | `tool_call` ids `a` and `c`; `request_resolved` policy `toolCallId: a` | `a` marked, `c` not |

### R — the grant's id (runtime views)

| # | Resolution | Expected event |
|---|---|---|
| R1 | Claude, policy grant, card `toolCallId` `"toolu_1"` | `request_resolved` with `decidedBy: 'policy'`, `tool`, `toolCallId: "toolu_1"` |
| R2 | Claude, policy grant, card `toolCallId` `""` | no `toolCallId` key |
| R3 | Claude, resolved by the user | no `toolCallId` key |
| R4 | Codex, auto policy, card `itemId` `"item_1"` | `toolCallId: "item_1"` |
| R5 | Codex, auto policy, card `itemId` `""` | no `toolCallId` key |

Hazards consulted in `docs/oracle-hazards.md`: M1 (production wiring) is
answered by T4, T12 and V3, which run through the real manager and
connections rather than the pure functions alone.

## Implementation contract

### Acceptance

- A1: Table T rows T1–T12 hold; T4 and T12 run through the real
  `ChatSessionManager`, `ChatConnections` and route.
- A2: Table C rows C1–C9 hold in component tests over a fake `fetch`.
- A3: Table G rows G1–G6 hold, read from the rendered transcript.
- A4: Table R rows R1–R5 hold, read from the events each runtime emits.
- A5: `toolCallHandle` in `src/shared/` returns, for every case in
  `toolCallLabel.test.ts`, the text the client showed before this change,
  and `toolCallDetail` gives the same strings as before for delivered
  inputs.
- A6: The strings "Output shortened" and "Input shortened" appear nowhere
  under `src/`.
- A7: `tests/e2e/chat-auto-approve.spec.ts` passes with the mark read from
  the expanded tool entry, and asserts that no standalone auto-approved row
  exists for a grant that names its call.

### Invariants

- I1: No snapshot, history page, or live `chat-events` message carries any
  part of an output or input that is over the limit.
- I2: A payload at or under the limit is delivered byte-identical to the
  stored one, and expanding it makes no request.
- I3: The expanded entry never shows a partial payload: it shows the whole
  body or none of it.
- I4: Stored events, search results, and what the agent receives are
  unchanged.
- I5: A policy grant with no tool call id still draws its own row.
- I6: Approval requests are delivered whole.

### Scope

- `src/server/chat/toolOutputElision.ts`
- `src/server/chat/provider/claudeRuntime.ts`
- `src/server/chat/provider/claudeRuntimeViews.ts`
- `src/server/chat/provider/codexRuntime.ts`
- `src/shared/chat.ts`
- `src/shared/toolCallHandle.ts`
- `src/client/components/chat/**`
- `src/server/__tests__/**`
- `src/client/__tests__/**`
- `src/shared/__tests__/**`
- `tests/e2e/chat-auto-approve.spec.ts`
- `openspec/changes/bounded-chat-snapshot/**`
- `AGENTS.md`

### Verification

- V1: Tables T, C, G and R are committed verbatim as table-driven tests
  and pass.
- V2: The tests that pinned the replaced `bounded-chat-snapshot` rows (E2–
  E4, E7, E13, E22–E24, E27) are updated or removed in the commit that
  changes the behaviour, and no test asserts a prefix preview.
- V3: `bun run check` passes on the clean committed tree, and
  `bun run build` then `bun run test:e2e tests/e2e/chat-auto-approve.spec.ts`
  passes.

### Excluded

- X1: No change to manual-session rows or to approval search reveal.
- X2: No elision of nested worker transcripts.
- X3: No change to the limit, the window budget, the batch cap, or the
  route.
- X4: No cache of downloaded payloads.
