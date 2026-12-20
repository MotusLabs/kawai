# Design

## Context

Read at origin/master 8a2bc877.

- `src/client/stores/teamTaskStore.ts:211-218`: `rekey(from, to)` deletes
  the `from` view and keeps it only when no view exists under `to`. On a
  collision every field of the moved view is lost: `pending` (request id →
  action), `previewPending`, `commands` (armed publish, notify, handoff,
  release, handoff-publish and handoff-decline keys per slot, `:231-244`) with
  `commandRequests` (request id → slot), `flow` (the create-and-assign intent
  and its request key), `draft`, `assignResult`, the selection and the detail.
- `applyResult` (`:327-369`) applies every assign variant (`assign`,
  `assign:retry`, `assign:reassign`, `assign:flow`) to whatever `flow` the
  view holds: a success clears `draft` and `flow` and may move the selection,
  and a refusal sets `flow.assignFailed` (`:342-358`). A detail Assign while
  an unrelated create form is armed therefore writes that form, at base too.
- The create form sends its create leg under `flow.requestKey`
  (`TeamTasksView.tsx:207-217`), re-arming a fresh flow when the payload, the
  mode or a committed task differs; the dispatch effect sends the assign leg
  under the same key whenever `flow.taskId` is set, `assignFailed` is false
  and nothing is pending (`:229-241`), connected or not.
- `src/client/stores/teamViewMigration.ts:44-81` moves every team store on a
  discovery change. It aliases `from` → `to` first (`teamKeyAliases.ts`), so a
  reply naming the old `teamPath` routes to the new key once no view remains
  under the old one (`protocol/teamMessages.ts:29-32`, `:64-69`). The task
  store moves at `:55`, before the Team page location is rewritten at
  `:72-75`; the audit store reads the location before the rewrite (`:80`).
- Precedents (`docs/architecture/team-page.md`, "Team command feedback";
  task-63ed908b notes da4c2b34, 67faa6a0, 4e9f81fa): `metricsStore.rekey`
  (`:279-296`) keeps the existing view's data and adds the moved view's owed
  waits beside its own, and a command whose outcome is unknown keeps its id
  wherever the move put it (M1 and its ruling, with an unknown record chosen
  before a refused one of the same payload). `teamAuditStore.rekey` lets the
  moved view's presentation win when its Audit tab was on screen at the move;
  a request whose dialog the merge does not keep becomes a background wait
  that touches no dialog on success and shows its refusal as the view alert
  (M2).
- The task store has no production caller of `close` (only its own
  definition); views are created by `open` and leave only through `rekey`.
  This design does not change `close`.
- Release on a dropped connection: `reconnected(teamKey)` empties `pending`
  and runs only from a mounted `TeamTasksView` (`:173-177`); `previewPending`
  is never released, and the task store is not in `releaseStrandedWaits`
  (`protocol/connectionWaits.ts`). team-pending-feedback's requirement "A lost
  connection releases pending controls" (its delta spec, lines 88-93) applies
  to these controls whether or not a view is mounted.
- Preview gating at base: `previewPending` disables only the Preview buttons
  (`TeamTaskDetail.tsx:235`, the create form's Preview); every other control
  reads `pending` alone.
- Task detail actions go through one `act(action, message, command?)`
  (`TeamTaskDetail.tsx:153-161`); Today's `AcceptanceControl`
  (`TodayDetailControls.tsx:80-86`) calls the same store's `command` and
  `begin` on the same team key, so its requests share the view's waits. Every
  child section gets `disabled` and `act`. The pending values they send are
  shared across controls: `accept`, `recheck`, `handoff`, `release`,
  `decide-dispute`, `notify`, `publish` (direction editor, handoff publish and
  decline) and `draft` (save, rebase, discard, handoff load). None reads a
  label.
- Finding ids (`F<n>`) are numbered per task (`src/server/team/findingStore.ts:87-91`);
  result ids and handoff ids are global (`result-<uuid>`, `handoff-<uuid>`).
- A detail `Section` renders its children only while expanded
  (`TeamTaskDetail.tsx:82-91`), so collapsing unmounts their local state:
  the Accept confirmation and its reason, the handoff form, the release
  confirmation, the decline reason, the dispute rationale and the direction
  editor's text (`TaskResultsSection.tsx:31-36`, `TaskReleaseDialog.tsx:30-31`,
  `TaskFindingsSection.tsx:25`, `TaskPublicationHandoffPanel.tsx:31-32`,
  `TaskDirectionEditor.tsx:69-90`). Today mounts its acceptance control only
  while its item is expanded.
- The server answers every human task action with `team-task-result`
  carrying the request's `requestId` (`src/server/team/taskConnections.ts:117-130`,
  including the unknown-team refusal). A keyed notify replay sends nothing
  (`src/server/team/TaskService.ts:335-356`). No server change is needed.
- `TeamTaskDetail` keys its body by `[teamPath, selectedTaskId]` (`:114-116`),
  so a key move or a selection move remounts the body.
- Active changes: only team-pending-feedback touches these files; its table P
  row P2 covers the detail's Assign, status and note controls and the create
  buttons. This change adds requirements to the same capability and modifies
  none of that change's.

## Goals / Non-Goals

**Goals:**

- A key move onto an existing task view loses no wait and no replay key whose
  outcome is unknown.
- One view's presentation (selection, detail, create form) is kept, chosen by
  what the human sees, and no result of the other view writes it.
- The task store's waits release on a dropped connection, mounted or not, and
  no leg is sent while disconnected.
- Every requesting control in the six child sections reads "Working…" while
  its own request waits, and a confirmation keeps its input and its sending
  control across a collapse.

**Non-Goals:**

- No server, protocol or schema change.
- No change to the detail body's local state across a selection or key move
  (the body remounts, as at base).
- No new label wording: P2's "Working…" is reused.

## Decisions

### O1 — Request-bound state belongs to its request

Every rule below derives from one ownership invariant. Request-bound state is
state that a sent request will settle:

- a flow leg: its request id, leg kind (`create` or `assign`), the flow's key
  and the payload sent under it;
- a command entry: slot, key, payload and `seq` (D4);
- a bound confirmation: a Results confirmation whose request was sent, with its
  input and request id (D10);
- a detail assign's own outcome: `assignResult` and the preview it clears.

Presentation is everything else the human sees and has not sent: the
selection, the detail, the create form's unsent text and an unsent
confirmation's input.

1. Request-bound state travels with its request through a merge.
2. A merge, an arm or a result replaces it only once its outcome is known, or
   once a drop released it and a new intent does not match it.
3. Presentation follows the winner W (D2).
4. A result writes only what its own request owns, plus the view error on a
   refusal. A detached request (D3) owns only its wait and its record.

### D1 — Slice 1: the merge keeps every wait

`rekey(from, to, movedShown)` keeps base behaviour when `from === to`, when no
view exists under `from`, and when none exists under `to` (the view moves
whole). On a collision it builds one view from M (moved, `from`) and K (kept,
`to`):

- `pending` and `previewPending` are the union of both. Request ids are client
  ids, so the union never collides.
- The list data (`tasks`, `loading`, `targets`, `targetsLoading`, `capacity`)
  is K's. The reopen under `to` replaces it with the server's snapshot.
- The presentation winner W is M when `movedShown`, else K (D2). `selectedTaskId`,
  `detail`, `directory`, `preview`, `error` and `assignResult` are W's. A
  refusal the other view showed does not travel: it described data the merge
  drops, as in metrics.
- The create form (`draft` with `flow`) is W's, unless W's form is empty
  (`draft` equals `emptyDraft()` and `flow` is null), when the other view's
  form is kept. A form with typed text is never replaced by an empty one.
- The form not kept loses its `draft`; its `flow`, when it still holds a sent
  leg whose result has not arrived, joins `detachedFlows` (D5).
- `commands` and `commandRequests` merge per D4.
- The losing presentation's form requests (the dropped flow's legs, its
  detail assigns and its previews) become background waits (D3). Its other
  requests (notes, statuses, publications, notifications) stay ordinary waits
  that settle on their result.
- Slice 2's `resultForms` (D10) merge per task and per confirmation (accepting,
  handoff) by O1: an entry bound to a request still in the merged `pending`
  wins whatever W is. When both views' entries are bound, W's wins and the
  other's request joins `detached`. When neither is bound, W's entry wins.
  The losing unsent entry is dropped, as a not-kept form's draft is.

*Alternative rejected:* keep K whole and drop M's waits, as at base. That is
the defect.

### D2 — Which presentation wins

The migration reads the Team location before it rewrites it (moving the read
above the task store's rekey) and passes `movedShown = location.teamKey ===
from && location.tab === 'tasks'`. When the Tasks area showed the old key, the
rewrite keeps the URL's selection (`id`), so the moved view's selection,
detail and form must win or the store and the URL would disagree. Otherwise the
existing view stays, as at base.

The audit precedent also requires the moved view to owe a request. Tasks drops
that condition: the URL names the selection whether or not a request waits,
and the form holds typed text. Today's acceptance control re-selects its own
task under the new key through its effect (`TodayDetailControls.tsx:69`), so
Today needs no flag.

### D3 — Background waits

The view gains `detached?: Record<string, true>` (optional, so hand-built test
views need no field). At the merge it lists:

- every request of a flow that joined `detachedFlows` (its create and
  `assign:flow` legs still awaiting their result);
- every `pending` id of the losing presentation whose action is an assign
  variant (`assign`, `assign:retry`, `assign:reassign`): its detail form is
  gone with that presentation;
- every `previewPending` id of the losing presentation;
- (slice 2) the request of a bound confirmation that lost its collision (D1).

The winner's own requests are never detached: W's detail Assign keeps writing
`assignResult` and clearing the preview (D5).

Rules:

- A detached task action stays in `pending`, so every task control stays
  disabled until its result, as for any pending request.
- A detached preview stays in `previewPending` and, as at base, disables only
  the Preview buttons. Previews gate Preview alone; no other action reads
  `previewPending`.
- No control reads a detached request's label: `taskActionPending` skips
  detached ids.
- A detached result deletes its `pending` (or `previewPending`) and `detached`
  entries and updates its flow record (D5) or command record (D4). On refusal
  it sets `error` (the view's alert). It never touches `draft`, `flow`,
  `selectedTaskId`, `detail`, `preview` or `assignResult`.
- The disconnect release (D6) empties `detached` with the waits it lists.

### D4 — Command records keep their keys

`commandRequests` values grow from a slot to `{ slot, requestKey, payload,
seq }`, written by `command()`; `seq` comes from one module-level counter, so
it orders sends across both views of a merge. A key is *owed* while some entry
with that key has its request id in `pending`, *released* while it has
entries but none pending (a dropped connection), and *refused* when it has no
entry but is still the slot's armed command (its last result was a refusal).

- Merge, per slot: a slot in one view travels with its entries. When both hold
  it, the lead (`commands[slot]`) is M's if M's key is owed and K's is not,
  else K's. Every entry of both views travels. A refused armed command that
  loses the lead is dropped (nothing committed; a refusal is presentation).
- `command(slot, payload)` picks deterministically, keeping M1's precedence of
  an unknown outcome over a refusal:
  1. among owed or released keys whose entries carry this slot and payload,
     the one with the highest `seq`;
  2. else the lead, when its payload matches (a refused or never-answered
     lead, as at base);
  3. else a new key.
  The chosen key becomes the lead. Choices 1 and 2 keep every other entry
  (the ruling, note 4e9f81fa). Choice 3 (an unmatched payload) also drops the
  slot's released entries; owed entries stay.
- Result for request r with key k: r's entry is deleted. On success every
  other entry with key k is deleted too (its aliases: the server has recorded
  k, and a later press must not replay it), and the lead is deleted when its
  key is k. On refusal only r's entry goes.

### D5 — Flow ownership and detached flows

A flow records its legs per request: `flow.legs?: Record<requestId, 'create' |
'assign'>`. `begin` adds an entry for the actions `create` and `create-assign`
(leg `create`) and `assign:flow` (leg `assign`). A drop releases a leg's wait
but keeps its entry, so the flow keeps the leg's key for a replay. The create
leg's payload is `sentCreatePayload` and the assign leg's is `sentPayload`.
Both legs share `requestKey`; the server keys each leg separately and refuses
a reuse with another payload (task-assignment spec, "Creation and dispatch
are idempotent under a stable request identity").

- **Ownership (O1.4).** Only a result for a leg of the current flow writes
  the form (`draft`, `flow`, `preview`, the selection a create opens). A
  non-detached detail assign (`assign`, `assign:retry`, `assign:reassign`),
  in a merged or a single view, sets `assignResult` and clears `preview` on
  success and sets `error` on refusal, as base's branch for a view without a
  flow (`:358`). It never writes `draft` or `flow`, and its refusal never sets
  `flow.assignFailed`. This also fixes the base case of a detail Assign while
  an unrelated create form is armed. A detached request writes only its wait
  and record (D3).
- **Retirement per leg.** A success for a leg deletes every entry of the same
  leg kind in that flow record, released aliases included: once the server
  has recorded the leg under the key, no entry may replay it. A refusal
  deletes only its own entry.
- **Detached flows.** `detachedFlows?: TaskCreateFlow[]` holds flows the
  merge did not keep whose `legs` are not empty, each with its `requestKey`,
  `mode`, `taskId`, `sentCreatePayload` and `sentPayload`. A result updates
  the record per leg (a create success also sets `taskId`). The record leaves
  once its `legs` are empty after a result, because every leg's outcome is
  known. A detached create-and-assign whose create succeeds while no assign
  leg was sent therefore leaves its task created and unassigned (listed,
  assignable from its detail): no hidden form sends its assign leg.
- **Re-arming.** `armFlow(teamKey, mode, payload)` takes the create payload.
  A detached or current flow with the same `mode` and `sentCreatePayload`
  becomes the current flow, with its key. A current flow it replaces joins
  `detachedFlows` if its `legs` are not empty. Otherwise a new flow is minted,
  and detached flows holding no owed leg (released) are dropped, as base's
  re-mint drops the old key; detached flows still owed stay. The create form
  calls `armFlow` with its payload whenever its current flow does not already
  match, then sends the create leg only when the adopted flow has no `taskId`.
  So a resend of a dropped create's intent carries the original key and the
  server replays it. A record whose create succeeded holds only assign legs
  by then, and its create is never sent again.
- **The assign leg replays its own payload.** Once a flow has `sentPayload`,
  every send of its assign leg under `requestKey` carries `sentPayload`, not
  the form's current target, worker and instruction. The dispatch effect
  reads `flow.sentPayload ?? <the form's fields>`, which matches base's
  `flowSendAssign`: "re-sends under the same key carry the same payload". A
  record whose create committed and whose assign outcome is unknown thus
  replays the original assignment, even when the human re-entered the create
  with a changed worker or instruction. A changed payload under the key would
  be refused, and a new key could dispatch a second instruction. The edit
  applies only once the outcome is known: after a refusal, Retry assignment
  re-keys a changed payload, as base `retryAssign` does; after a success, the
  human reassigns from the task detail.
- **Invariant K (key reuse).** A key is never sent again for a leg that
  succeeded under it. The flow key goes out again only:
  - (a) to replay a leg whose outcome is unknown, with that leg's sent
    payload;
  - (b) for the first assign leg after its create committed, since base's two
    legs share `requestKey` (RK46);
  - (c) for Retry assignment with an unchanged payload after a refused assign,
    as base `retryAssign` does (`teamTaskStore.ts:258-272`, RK45).

  A changed payload after a refusal takes a new key (RK43). Command keys
  follow the same rule through D4: a success retires the key from every
  entry.

### D6 — The disconnect release

The task store gains `dropPending()`, called from `releaseStrandedWaits` on
every status change away from connected: in every view, mounted or not,
`pending`, `previewPending` and `detached` are emptied. Flows (current and
detached) keep their keys and `legs` (now released), and command entries
stay (released), so resends replay. `reconnected` stays as it is.

The dispatch effect (`TeamTasksView.tsx:229-241`) also requires `connected`
and lists it in its dependencies: the release makes `busy` fall while
disconnected, and the effect then sends nothing. Once connected again it
sends the assign leg under the flow's key, carrying `sentPayload` (D5). Today's acceptance control needs no
reconnect handling of its own.

### D7 — Routing after the move

No change. After the move no view remains under `from`, so `routed`
(`teamMessages.ts:29-32`) applies a reply naming `from` to `to` through the
alias, for `team-task-result`, previews, targets, capacity, details and
snapshots. A view later created under `from` takes its replies back, as the
alias rule already says for every store.

### D8 — Slice 2: per-control pending values

Each requesting control sends a pending value naming its action and the record
it acts on, and reads `taskActionPending(view, value)` through
`PendingButton` ("Working…", disabled, `aria-busy="true"`). `TaskAction` gains
the template forms below; the bare values these sections sent (`accept`,
`recheck`, `handoff`, `release`, `decide-dispute`, `notify`, `publish`,
`draft`) are no longer sent by them. The host passes the sections a
`working(value)` reader beside `disabled` and `act`. None of these values is
an assign or create, so D5's ownership rules do not apply to them.

Table C, the controls (every row's request answers with `team-task-result`
echoing its `requestId`; no server change):

| Id | Section | Control | Request | Pending value |
|---|---|---|---|---|
| C1 | Results | Accept result confirm | `team-task-accept-result` | `accept:<resultId>` |
| C2 | Results | Recheck | `team-task-recheck` | `recheck:<resultId>` |
| C3 | Results | Send request review / QA / return for fixes | `team-task-handoff` (slot `handoff:<task>:<kind>`) | `handoff:<kind>:<resultId>` |
| C4 | Findings | Uphold F<n> | `team-task-decide-dispute` | `decide-dispute:<taskId>:<findingId>:uphold` |
| C5 | Findings | Reject F<n> | `team-task-decide-dispute` | `decide-dispute:<taskId>:<findingId>:reject` |
| C6 | Release | Release and hand off | `team-task-release` (slot `release:<task>`) | `release:<taskId>` |
| C7 | Publications | Notify | `team-task-notify` (slot `notify:<task>:<rev>`) | `notify:<taskId>:<revision>:notify` |
| C8 | Publications | Retry notification | `team-task-notify` | `notify:<taskId>:<revision>:retry` |
| C9 | Publication handoff | Publish prepared revision / Publish and notify | `team-task-handoff-publish` | `handoff-publish:<handoffId>` |
| C10 | Publication handoff | Edit before publishing (no saved draft) | `team-task-handoff-load-draft` (`replace: false`) | `handoff-load:<handoffId>` |
| C11 | Publication handoff | Replace draft | `team-task-handoff-load-draft` (`replace: true`) | `handoff-replace:<handoffId>` |
| C12 | Publication handoff | Decline | `team-task-handoff-decline` | `handoff-decline:<handoffId>` |
| C13 | Direction editor | Save draft | `team-task-draft` `save` | `draft:save:<taskId>` |
| C14 | Direction editor | Publish revision N | `team-task-publish` `notify: false` | `publish:<taskId>:plain` |
| C15 | Direction editor | Publish and notify | `team-task-publish` `notify: true` | `publish:<taskId>:notify` |
| C16 | Direction editor | Rebase onto revision M (saved draft) | `team-task-draft` `rebase` | `draft:rebase:<taskId>` |
| C17 | Direction editor | Discard draft | `team-task-draft` `discard` | `draft:discard:<taskId>` |

Ids name the record because the pending entry outlives a selection move and a
collapse (note da4c2b34 rule 2): a value naming a global result or handoff id,
or the task id (with the finding id for C4 and C5, since finding numbers
repeat across tasks), reads the label only on the control instance that sent
it. `TaskResultCard` renders the card and the controls its host passes; it
sends nothing itself.

Controls that send nothing (the Accept result, handoff and release openers,
Edit before publishing with a saved draft, which opens the replace question,
Rebase without a saved draft, Refresh to the stored draft, the history
toggles) keep today's behaviour.

### D9 — A confirmation waits with its request

Under note da4c2b34 rule 3, a confirmation holding its own input stays until
its result: the Accept confirm's Cancel (C1), the handoff form's Close (C3),
the release confirm's Cancel (C6) and the replace question's Keep my draft
(C11) are disabled while their own request waits. The data rules that close
them are unchanged (accepted result, landed handoff, released members, loaded
draft).

**Invariant S (sent input).** While a control's own request waits, the input
it sent cannot change. The input is frozen; no second copy is kept:

- the inputs render disabled;
- their change handlers ignore changes. The `resultForms` setters refuse input
  edits on a bound entry (C1's reason; C3's kind, request and instructions),
  and component-state fields guard their `onChange` while their request waits
  (C6's release fields; the decline reason beside C12; the dispute rationale
  beside C4/C5; the direction editor's fields beside C13–C17);
- a refusal unbinds the entry and re-enables editing, so the edit applies.

S covers every input beside a control that reads "Working…". A frozen bound
entry is the one PS16 keeps through a team-key merge, so the reason shown
there is the reason sent. *Rejected:* a separate `sentInput`, which would need
two inputs, a display rule, and a restore rule on refusal.

### D10 — Confirmations survive a collapse

Two mechanisms, by where the section renders:

- **Results (rendered in the task detail and on Today).** Its two
  confirmations move from component state to the task store, per task:
  `resultForms?: Record<taskId, { accepting: { resultId, reason, requestId? }
  | null; handoff: { kind, request, openedOver, requestId? } | null }>`, with
  setters the section calls. Sending C1 or C3 binds its confirmation: the
  request id is stored on the entry, and O1 then treats the input as
  request-bound. The entry's result clears the binding; the data rules still
  close the confirmation, and a refusal leaves it open and unbound. A bound
  entry wins a team-key merge over the other view's entry for the same task
  (D1), so the reason shown beside "Working…" is the reason that was sent. Collapsing the Results section, collapsing Today's item, or moving
  between Today and Tasks no longer discards the open confirmation, its reason
  or instructions; whichever surface renders the task's Results shows the
  same confirmation with its sending control, reading "Working…" while C1 or
  C3 waits. Cancel and Close clear the entry; the existing data rules clear it
  too (accepted result, landed handoff). A selection move keeps the entry
  under its task.
- **Findings, Release, Publications and Direction (task detail only).** These
  `Section`s keep their children mounted while collapsed and hide them
  (`hidden`), so the dispute rationale, the release confirmation with its
  request, the decline reason and replace question, and the direction
  editor's text survive a collapse and expand. Other sections keep unmounting
  their children as today.

### D11 — Today's acceptance control

`AcceptanceControl` passes the same `working` reader to `TaskResultsSection`,
so C1–C3 read their labels on Today, from the same `pending` entries and
`resultForms` as the Tasks area. Its waits release through D6.

## Acceptance oracles

### RK — the merge and the waits (slice 1)

M is the moved view, K the existing one. "Shown" is `movedShown`. Rows RK1–RK23
are asserted through `rekeyTeamViewsForTests` with the location store set,
then the store and the mounted controls; rows RK24–RK44 come from the
spec-verification findings F1–F4 and F9 (their finding is named).

| Id | Before the move | Action after the move | Observable result |
|---|---|---|---|
| RK1 | no view under `to` | — | M under `to`, every field equal to M's (base) |
| RK2 | `from === to`, or no view under `from` | — | store unchanged |
| RK3 | M owes request r (`note`) | none | task controls disabled under `to` |
| RK4 | as RK3 | result r ok | r leaves `pending`; controls enabled |
| RK5 | M owes r, K owes k | result k | controls still disabled |
| RK6 | as RK5 | result k, then r | controls enabled after r, not before |
| RK7 | shown; M selects task A with typed draft; K selects B with another draft | — | selection A, A's detail, M's draft and flow |
| RK8 | not shown; as RK7 | — | selection B, K's draft and flow (base) |
| RK9 | shown; M's form empty; K has a typed draft | — | K's draft kept; selection M's |
| RK10 | not shown; K's form empty, M owes a create c from a typed form | — | M's draft and flow kept; c not detached; c's success clears the form and opens the task (base create rules) |
| RK11 | not shown; both forms typed; M owes create c | — | create button reads "Create task", disabled; c detached; M's flow in `detachedFlows` |
| RK12 | as RK11 | result c ok | `pending` empty; K's draft, flow, selection and detail unchanged; no error; M's flow record gone |
| RK13 | as RK11 | result c refused E | E is the view error; K's draft, flow and selection unchanged |
| RK14 | not shown; M owes preview p | result for p | `previewPending` empty; K's preview and error unchanged |
| RK15 | M's slot `publish:T` released (reconnect) with key a, payload X; K has no slot | publish X again | outbound request carries key a |
| RK16 | M's `publish:T` owed (key a, X); K's refused (key b, Y) | — | lead key a; publish Y again mints a new key |
| RK17 | M's `publish:T` released (a, X); K's owed (b, Y) | result for K ok, then publish X | outbound request carries key a |
| RK18 | both released: M (a, X), K (b, Y) | publish X, then publish Y | outbound keys a then b |
| RK19 | as RK18 | publish Z | new key; then publish X mints a new key (released entries dropped) |
| RK20 | M owed (a, X); K released (b, Y) | publish Z, then result for a refused | Z's key new; a's entry gone; lead Z's |
| RK21 | lead K (b); non-lead M owed (a) | result for a ok | lead b kept |
| RK22 | M owes r; frame `team-task-result` names `from` | router delivers it | applied to the `to` view; r settled |
| RK23 | M owes r, detached c, preview p | connection drops | `pending`, `previewPending` and `detached` empty in every view; flow records and command entries kept |
| RK24 (F1) | not shown; K has a typed, armed create flow; M owes detail Assign a for task A | result a ok | K's draft and flow unchanged; selection unchanged; a settled |
| RK25 (F1) | as RK24 | result a refused E | K's flow `assignFailed` unchanged (false); E is the view error |
| RK26 (F1) | one view, no move; typed armed create flow; detail Assign a for another task | result a ok | draft and flow unchanged; `assignResult` names a |
| RK27 (F2) | slot `notify:T:3`, Retry r1 under key a released; resend r2 under a | result r2 ok, then Retry again | r1's entry gone with r2's; the new Retry carries a new key |
| RK28 (F2) | M released (a, X, seq 1); K released (b, X, seq 2) | publish X | outbound key b; a's entry kept |
| RK29 (F2) | as RK28 | result for b ok, then publish X | outbound key a |
| RK30 (F2) | lead refused (b, X); a released entry (a, X) | publish X | outbound key a (unknown before refused) |
| RK31 (F2) | lead refused (b, X); no entry for X | publish X | outbound key b (as base) |
| RK32 (F3) | Today: Accept c1 sent; item collapsed (control unmounted) | connection drops and returns; item expanded | Accept result controls enabled, plain labels |
| RK33 (F3) | M owes preview p, merged (RK14); connection drops and returns | — | Preview enabled |
| RK34 (F3) | committed create-and-assign flow, assign leg owed | connection drops | no `team-task-assign` frame while disconnected; one frame with the flow's key after reconnecting |
| RK35 (F4) | not shown; both forms typed; M's create c (payload X, key a) detached; connection drops | the human types X into the kept form and creates | outbound `team-task-create` carries key a; the server's replay settles it |
| RK36 (F4) | as RK35 | the human creates a different payload Y | outbound key new; M's released flow dropped |
| RK37 (F1) | not shown; K (the winner) owes its own detail Assign a for task A; M owes a note | result a ok | `assignResult` names a; `preview` cleared; K's draft and flow unchanged; a not detached |
| RK38 (F1) | shown; M (the winner) owes detail Assign a; K owes detail Assign b (detached) | result b ok, then result a ok | after b: `assignResult` and `preview` unchanged; after a: `assignResult` names a |
| RK39 (F9) | not shown; M's form sent create r1 (payload X, key a); drop; resend X under a as r2; then the move while r2 is owed | result r2 ok; the human types X into the kept form and creates | after r2: no flow record holds key a; outbound `team-task-create` carries a new key |
| RK40 (F9) | as RK39 in create-and-assign mode | result r2 ok | no `team-task-assign` frame is sent; the task is listed, unassigned; no flow record holds key a |
| RK41 (F9) | not shown; M's committed create-and-assign flow (key a, task T) sent assign s1 (group G, worker w1, instruction I); drop; then the move | the human types X with G, w1, I into the kept form and presses Create and assign | no `team-task-create` frame; one `team-task-assign` frame: key a, task T, G, w1, I |
| RK42 (F9) | as RK41 | the human types X with worker w2 or instruction I2 and presses Create and assign | no `team-task-create` frame; one `team-task-assign` frame: key a, task T, G, w1, I (never w2 or I2) |
| RK43 (F9) | as RK42 | the replayed assign is refused E, then the human presses Retry assignment | E is the view error; the retry's `team-task-assign` carries a new key with w2 or I2 (base re-key after a refusal) |
| RK44 (F9) | one flow, key a: create r1 released, create r2 owed | result r2 refused E, then the human creates X again | r1's entry kept after the refusal; the outbound create carries key a |
| RK45 (F9) | one view, no move; committed create-and-assign flow (key a, task T); assign s1 (G, w1, I) refused E | the human presses Retry assignment with unchanged fields | the retry's `team-task-assign` carries key a with G, w1, I (K(c)) |
| RK46 (F9) | one view, no move; create-and-assign flow, key a; create c ok (task T) | the dispatch effect runs | exactly one `team-task-assign` frame: key a, task T, the form's target, worker and instruction (K(b)) |

Unreachable: a view under `from` with `open: false` (no production caller of
`close`; `open` always sets `open: true`); a request id in both views (client
ids); two keys with the same `seq` (one counter).

### PS — the child section labels (slice 2)

Every row of table C is run against PS1–PS6 as a table-driven test through the
mounted `TeamTaskDetail` (and C1–C3 through `AcceptanceControl`); the other
rows run on the controls they name. PS12–PS22 come from findings F5, F6 and
F10; PS16–PS18 and PS20 run through `rekeyTeamViewsForTests` with Today
mounted. PS19–PS22 edit through `fireEvent.change`, which React delivers even
to a disabled field.

| Id | State | Observable result |
|---|---|---|
| PS1 | the row's own request waits | its control reads "Working…", disabled, `aria-busy="true"` |
| PS2 | another row's request in the same section waits | the control reads its plain label, disabled, no `aria-busy` |
| PS3 | a request from another section or the detail's Assign waits | plain label, disabled |
| PS4 | the same action on another record waits (C2 on another result, C4 on another finding, C7 on another revision) | plain label, disabled |
| PS5 | the result arrives ok | plain label, enabled when the data still offers it |
| PS6 | the result arrives refused | plain label, enabled; the refusal is the view's alert as today |
| PS7 | C7 waits; Publications collapsed and expanded before the result | "Working…" again |
| PS8 | C13 waits; the selection moves to another task and back before the result | the other task's Save draft is disabled without the label; back on the first, "Working…" |
| PS9 | C1 waits on Today; the connection drops and returns | plain label, enabled |
| PS10 | a detached request waits (RK11) | no control reads "Working…" |
| PS11 | C1, C3, C6 or C11 waits | its Cancel, Close or Keep my draft is disabled; enabled after the result if still shown |
| PS12 (F5) | task A's Uphold F1 waits; the selection moves to task B, which has its own disputed F1 | B's Uphold F1 and Reject F1 read their plain labels, disabled |
| PS13 (F6) | C1 sent with reason R; Results collapsed and expanded before the result | the Accept confirmation is shown with R and its confirm reads "Working…" |
| PS14 (F6) | as PS13, on Today: the item collapsed and expanded | the same confirmation with R, confirm "Working…" |
| PS15 (F6) | C6 sent with instructions I; Release collapsed and expanded; also a typed dispute rationale with Findings collapsed and expanded | the release confirmation shows I with its confirm "Working…"; the rationale is kept |
| PS16 (F10) | the destination key holds an unsent Accept confirmation on result R with reason Y; under the old key on Today, Accept R is sent with reason X and the item collapsed; the team key moves (Tasks not shown) and the item is expanded before the reply | the confirmation shows X; its confirm reads "Working…", disabled; Cancel disabled; Y is not shown |
| PS17 (F10) | as PS16, but both views' Accept confirmations on R are bound (X sent by the old key's view, Y by the destination's) | Y's confirmation with "Working…" (the winner's); X's request is detached: its result changes no confirmation, and a refusal is the view alert |
| PS18 (F10) | as PS16, but neither confirmation was sent | the winner's (Y's) confirmation, enabled, plain labels |
| PS19 (F10) | C1 sent with reason X; while it waits, `fireEvent.change` sets the reason field to Z | the field is disabled and shows X; the stored `resultForms` entry holds X; the confirm reads "Working…" |
| PS20 (F10) | PS16 (rekey, expand), then while the request waits `fireEvent.change` sets the reason to Z | the field shows X; the stored entry holds X |
| PS21 (F10) | C3 sent with kind and instructions H, and separately C6 sent with release fields R; while each waits, `fireEvent.change` edits every field | the handoff fields still show H and the store holds H; the release fields still show R |
| PS22 (F10) | C1 sent with X, refused E; then `fireEvent.change` sets the reason to Z | the field is enabled and shows Z; the store holds Z; the binding is cleared; E is the view alert |

### Properties

- **P1 waits survive a merge.** For two generated views (0–4 pending ids with
  random actions, 0–2 preview ids, 0–3 slots each with an armed command whose
  key is owed, released or refused, entries with distinct `seq`, and payloads
  from a pool of three, so two keys may share a slot and payload), a random
  `movedShown`, and a random order of results for all ids: after the merge,
  `pending` and `previewPending` are the unions; the controls stay disabled
  until the last task-action result; and `command(slot, payload)` before any
  unmatched arm returns the key D4's order names (the highest-`seq` owed or
  released key with that slot and payload, else a matching lead), computed by
  an independent reference over the generated records. Seed 0x7a5c, 200 cases
  through `propertyCases`, generators in the test file, no new dependency.
- **P2 a detached result changes no form.** Same generator, restricted to
  merges that detach at least one id, with detail assigns included: applying
  any result (ok or refused) for a detached id leaves `draft`, `flow`,
  `selectedTaskId`, `detail`, `preview` and `assignResult` deep-equal to
  before. Seed 0x7a5d, 200 cases.
- **P3 a succeeded key never replays.** Over seeded sequences (seed 0x7a5e,
  200 cases) of sends, resends, results (ok, refused, lost by a drop), merges
  and arms on one slot: once a success for key k is applied, no later
  `command()` returns k. The same generator also drives one create-and-assign
  flow through create and assign legs (aliases by resend, drops, merges that
  detach it, arms with matching and changed create and assign payloads). Once
  a leg's success is applied, no later outbound frame repeats that leg under
  its key. Every outbound assign under a key carries the payload first sent
  under it.

### Production wiring

- W1: RK7, RK11–RK13, RK15, RK24–RK25, RK35, RK37 and RK39–RK46 run through the real
  `rekeyTeamViewsForTests` with `useTeamLocationStore` set, with
  `TeamTasksView` mounted under the new key, asserting rendered buttons and
  the outbound `team-task-create`, `team-task-assign`, `team-task-publish` and
  `team-task-notify` frames' keys and payloads, not only the store.
- W2: RK22 runs through `handleTeamMessage`, not a store call.
- W3: RK23, RK32 and RK34 run through `releaseStrandedWaits` with the
  connection status changes the app produces, with `TeamTasksView` mounted for
  RK34 and Today's item collapsed for RK32.
- W4: the browser spec `tests/e2e/task-detail-pending.spec.ts` holds the
  server's `team-task-result` through `page.routeWebSocket`, as
  `team-pending-feedback.spec.ts` does, for C1 (Accept confirm with a reason
  reads "Working…" with Recheck disabled; Results collapsed and expanded shows
  the confirmation with its reason and label; the confirm closes on the
  result), C7 (Notify reads "Working…", again after collapsing and expanding
  Publications) and C13 (Save draft reads "Working…" with both Publish buttons
  disabled without the label). It runs with the fixture webServer in a
  disposable checkout and database on a spare port, never against a live
  server.

## Risks / Trade-offs

- [The not-kept form's text is dropped] → Only the form the human was not
  looking at loses its draft; its sent legs keep their keys (D5), so the same
  intent resent replays, and its requests still settle (D3).
- [A detached create-and-assign completes only its create] → The task is
  created and listed unassigned; the human assigns it from its detail. No
  hidden form dispatches on its own.
- [A re-entered create-and-assign replays the original assignment] → When its
  create committed and its assign outcome is unknown, an edited worker or
  instruction is not sent under the old key (D5). The original is replayed
  first; the edit applies after a refusal (Retry assignment) or by
  reassigning. The alternative of sending a new key could dispatch a second
  instruction.
- [An unsent confirmation can lose its input in a merge] → Only when the
  other view's confirmation for the same task was sent (it is bound) or is
  the winner's. A dropped unsent reason is handled like a dropped draft.
- [Hidden sections stay mounted] → Findings, Release, Publications and
  Direction keep rendering while collapsed. Their content is small next to
  Revision history and Messages, which still unmount. Tests that count nodes
  in a collapsed section read visible nodes.
- [A moved request lights a matching control] → After a merge a pending value
  from the other view reads its label on the control that renders the same
  value (same record), as it does after a selection move today.

## Migration Plan

Client only. No stored data changes: the task store lives in memory. Rollback
is reverting the commits. Slice 1 lands before slice 2; both touch
`teamTaskStore.ts`.

## Slice 2 implementation contract

The `## Implementation contract` section below is slice 1's, the first task's.
Slice 2's contract is the fenced block here; the Lead publishes it on slice 2's
task. It parses with `parseContract` as written.

```markdown
## Implementation contract
### Acceptance
- A1: Each row C1–C17 of design.md table C sends its request under the pending value the row names, and while that request waits its control renders through PendingButton reading "Working…", disabled, with aria-busy="true" (PS1).
- A2: While any task request waits, every other task control in the six sections is disabled with its plain label and no aria-busy, including the same action on another record and an equal finding id on another task (PS2–PS4, PS12); a detached request lights no control (PS10).
- A3: The correlated team-task-result ends the label: success or refusal leaves the control with its plain label, enabled when the data still offers it, and a refusal shows as the view's alert as today (PS5, PS6).
- A4: The sending control reads "Working…" again whenever it renders before its result: after its section collapses and expands, and after the selection moves away and back (PS7, PS8).
- A5: The Accept confirm's Cancel, the handoff form's Close, the release confirm's Cancel and the replace question's Keep my draft are disabled while their own request waits (D9, PS11).
- A6: The Results confirmations (Accept with its reason, the handoff form with its request) live in the task store per task and survive a Results collapse, a Today item collapse and a move between Today and Tasks; Findings, Release, Publications and Direction keep their children mounted and hidden while collapsed, so their inputs and confirmations survive (D10, PS13–PS15). A sent confirmation is bound to its request and wins a team-key merge whatever the winner; with both bound the winner's wins and the other's request is detached; a losing unsent entry is dropped (D1, PS16–PS18). While a control's own request waits, the input it sent is frozen: its fields render disabled, the resultForms setters refuse edits on a bound entry and component-state fields guard their onChange, and a refusal unbinds and re-enables editing (D9 invariant S, PS19–PS22).
- A7: On Today, the acceptance control shows C1–C3's labels from the same pending entries and resultForms as Tasks, and its waits release on a dropped connection (D11, PS9).
- A8: No server, protocol or client message type changes; the bare values accept, recheck, handoff, release, decide-dispute, notify, publish and draft are no longer sent by the six sections.
### Invariants
- I1: Only the control whose pending value equals a waiting request's value, and is not detached, reads "Working…".
- I2: No control in the six sections is enabled while any task request of its view waits.
- I3: An open confirmation's input is never discarded by a collapse or a move between Today and Tasks; only Cancel, Close or its closing data rule clears it. While a control's own request waits, the input it sent cannot change, shown or stored, through any edit, collapse or team-key merge (invariant S).
### Scope
- `src/client/stores/teamTaskStore.ts`
- `src/client/stores/taskViewMerge.ts`
- `src/client/components/team/TeamTaskDetail.tsx`
- `src/client/components/team/TaskResultsSection.tsx`
- `src/client/components/team/TaskResultCard.tsx`
- `src/client/components/team/TaskFindingsSection.tsx`
- `src/client/components/team/TaskReleaseDialog.tsx`
- `src/client/components/team/TaskPublications.tsx`
- `src/client/components/team/TaskPublicationHandoffPanel.tsx`
- `src/client/components/team/TaskDirectionEditor.tsx`
- `src/client/components/team/today/TodayDetailControls.tsx`
- `src/client/__tests__/**`
- `tests/e2e/task-detail-pending.spec.ts`
- `tests/e2e/support/**`
- `docs/architecture/team-page.md`
- `docs/architecture/tasks.md`
### Verification
- V1: `src/client/__tests__/taskSectionPending.test.tsx` runs table C against PS1–PS6 as a table through the mounted TeamTaskDetail, and PS7, PS8, PS10–PS13 and PS15 on their named rows, covering A1–A6, I1–I3, plus PS19, PS21 and PS22 through fireEvent.change; PS16–PS18 and PS20 run in `src/client/__tests__/todayControls.test.tsx` through rekeyTeamViewsForTests.
- V2: `src/client/__tests__/todayControls.test.tsx` covers A7, PS14 and PS16–PS18 and PS20 (C1–C3 on Today, the confirmation across an item collapse and a team-key merge, the frozen reason after the merge, and the release on a dropped connection).
- V3: `tests/e2e/task-detail-pending.spec.ts` covers W4 in a real browser after `bun run build`, in a disposable checkout on a spare port.
- V4: the existing `taskResultsUi`, `taskFindingsUi`, `taskPublicationHandoff`, `teamTasks` and `teamTasksWorkflow` tests pass, changed only to read visible nodes in collapsed sections.
- V5: `bun run check` passes on the clean committed tree, and `openspec validate task-detail-pending-feedback --strict` passes.
### Excluded
- X1: No server change; the existing requestId echo settles every row.
- X2: The detail's Assign, Reassign, Retry assignment, status and note controls and the create buttons keep team-pending-feedback row P2 as it is.
- X3: Revision history, Messages and the other sections without command inputs keep unmounting while collapsed.
```

## Implementation contract
### Acceptance
- A1: A rekey onto an existing task view keeps both views' pending and previewPending entries; every task control stays disabled until the last task-action wait settles on its own team-task-result (RK3–RK6).
- A2: With the Tasks area shown under the old key at the move, the moved view's selection, detail, directory, preview, error, assignResult and create form are kept; otherwise the existing view's are, as at base; an empty form never replaces a typed one (RK7–RK10).
- A3: Requests the kept presentation did not send (the dropped flow's legs, the losing presentation's detail assigns and previews) wait in the background: no label, and their result changes only their own wait and record, plus the view error on a refused task action; the winner's own requests are never detached (RK11–RK14, RK24, RK25, RK37).
- A4: Each result writes only what its own request owns (design O1): a leg of the current flow writes draft, flow, preview and the selection a create opens; a non-detached detail assign sets assignResult and clears preview on success and sets the error on refusal, never writing draft or flow or setting assignFailed, in a merged view or a single one; a detached request writes only its wait and record, plus the view error on refusal (RK24–RK26, RK37, RK38).
- A5: commandRequests records each request's slot, requestKey, payload and seq; command() picks the highest-seq owed or released key with the slot and payload, else a matching lead, else mints (dropping the slot's released entries); a success deletes every entry with its key and the lead when the keys match (RK15–RK21, RK27–RK31).
- A6: A flow records each leg by request id and kind; a leg's success retires every entry of that kind in its record and a refusal only its own; a flow the merge drops keeps its key, legs and payloads in detachedFlows until every leg's outcome is known; armFlow with the same mode and create payload reuses that key, sending the create leg only when the create has not committed, and an unmatched arm drops only released detached flows; every assign send under a key carries the payload first sent under it; a committed create hands its key to the first assign leg, and Retry assignment after a refused assign resends the key with an unchanged payload and takes a new key for a changed one (RK35, RK36, RK39–RK46).
- A7: releaseStrandedWaits calls the task store's dropPending, which empties pending, previewPending and detached in every view, mounted or not, keeping flows and command entries; the dispatch effect sends no assign leg while disconnected and sends it under the flow key once connected (RK23, RK32–RK34).
- A8: A team-task-result naming the old key after the move settles the request on the new key's view through the router (RK22), and teamViewMigration reads the Team location before rewriting it and passes whether the Tasks area showed the old key.
### Invariants
- I1: No merge, result or release removes a wait whose result has not arrived and no connection drop has released, or a replay key whose outcome is unknown, except an unmatched arm superseding released keys.
- I2: A result writes only state its own request owns, plus the view error on refusal: no result outside the current flow's legs writes draft or flow, and a detached result writes none of draft, flow, selectedTaskId, detail, preview or assignResult.
- I3: A key is never sent again for a command or flow leg that succeeded under it (invariant K): once a success for command key k is applied, no command() returns k for that slot; a flow key goes out again only to replay a leg whose outcome is unknown with that leg's sent payload, for the first assign leg after its create committed, or for Retry assignment with an unchanged payload after a refused assign.
- I4: A move onto no existing view, or with from equal to to, behaves exactly as at base.
### Scope
- `src/client/stores/teamTaskStore.ts`
- `src/client/stores/taskViewMerge.ts`
- `src/client/stores/teamViewMigration.ts`
- `src/client/protocol/connectionWaits.ts`
- `src/client/components/team/TeamTasksView.tsx`
- `src/client/__tests__/**`
- `docs/architecture/team-page.md`
- `docs/architecture/tasks.md`
### Verification
- V1: `src/client/__tests__/teamTaskRekey.test.ts` runs table RK as a table, covering A1–A8 and I4.
- V2: `src/client/__tests__/teamTaskRekeyProperty.test.ts` runs P1 (seed 0x7a5c), P2 (seed 0x7a5d) and P3 (seed 0x7a5e) at 200 declared cases each through propertyCases, covering I1–I3.
- V3: `src/client/__tests__/teamTaskRekeyMounted.test.tsx` covers W1–W3 through rekeyTeamViewsForTests, handleTeamMessage and releaseStrandedWaits with TeamTasksView mounted, asserting rendered buttons and outbound keys, covering A2–A8.
- V4: the existing teamTasks, teamTasksWorkflow, teamKeyAliases and teamCommandRekey tests pass unchanged in what they assert.
- V5: `bun run check` passes on the clean committed tree, and `openspec validate task-detail-pending-feedback --strict` passes.
### Excluded
- X1: The task store's close keeps its definition; it has no production caller.
- X2: The detail body's local state (assign form, Reassign choice, note draft) still remounts on a selection or key move.
- X3: Slice 2's per-control pending values, labels and confirmation state.
