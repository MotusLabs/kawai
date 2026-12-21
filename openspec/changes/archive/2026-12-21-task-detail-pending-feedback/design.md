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

- A key move onto an existing task view loses no wait, and no command or
  kept-flow replay key whose outcome is unknown; the flow of the form not
  kept is discarded (slice-1 X4).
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

- a leg of the current flow: its request id, leg kind (`create` or
  `assign`), the flow's key and the payload sent under it;
- a command entry: slot, key, payload and `seq` (D4);
- a bound confirmation: a Results confirmation whose request was sent, with its
  input and request id (D10);
- a detail assign's own outcome: `assignResult` and the preview it clears.

Presentation is everything else the human sees and has not sent: the
selection, the detail, the create form's unsent text and an unsent
confirmation's input.

1. Request-bound state travels with its request through a merge, except a
   flow the merge drops (the form not kept): that flow is discarded and only
   its unsettled requests' waits travel (D1, D5; r2 scope decision, lead note
   51455d04).
2. Apart from rule 1's exception, a merge, an arm or a result replaces it
   only once its outcome is known, or once a drop released it and a new
   intent does not match it.
3. Presentation follows the winner W (D2).
4. A result writes only what its own request owns, plus the view error on a
   refusal. A detached request (D3) owns only its wait and its command entry,
   if it has one (D4).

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
- The form not kept loses its `draft` and its `flow`: the flow is discarded
  with its key and payloads (D5). Its sent legs whose results have not
  arrived stay as background waits (D3).
- `commands` and `commandRequests` merge per D4.
- The losing presentation's form requests (the dropped flow's legs, its
  detail assigns and its previews) become background waits (D3). Its other
  requests (notes, statuses, publications, notifications) stay ordinary waits
  that settle on their result.
- Slice 2's `resultForms` (D10) merge per task and per confirmation (accepting,
  handoff) by O1. Binding is judged per side, before the union, against that
  side's own `pending` with detached ids excluded (D9). A bound entry wins
  whatever W is. When both views' entries are bound, W's wins and the other's
  request joins `detached`. When neither is bound, W's entry wins. The losing
  entry is dropped, as a not-kept form's draft is. After the merge, the guard
  reads only non-detached ids, so a losing detached wait never freezes the
  winner's input.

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

- every request of the discarded flow (D1) still awaiting its result (its
  create and `assign:flow` legs);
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
  entries and updates its command entry (D4), if it has one. On refusal it
  sets `error` (the view's alert). It never touches `draft`, `flow`,
  `selectedTaskId`, `detail`, `preview` or `assignResult`; a detached create
  leg's success sets no `taskId` on the kept flow (base `:363-365` would).
- Nothing of the discarded flow is sent again, by a Create press or the
  dispatch effect, also after a reconnect: the dispatch effect reads only the
  current flow, and a Create press weighs only the current flow (D5).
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

### D5 — Flow ownership and the single-flow key rules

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
  and its command entry (D3).
- **Retirement per leg.** A success for a leg deletes every entry of the same
  leg kind in the current flow, released aliases included: once the server
  has recorded the leg under the key, no entry may replay it. A refusal
  deletes only its own entry, so a released alias of the same leg stays and
  still replays the key (RK44).
- **A dropped flow is discarded (r2, lead note 51455d04).** The merge keeps
  no record of the flow of the form it does not keep (D1): its key, legs and
  payloads go with it. Its sent requests stay owed as background waits (D3),
  each result settling only its own wait, plus the view error on a refused
  task action. Nothing of it is sent again, by a Create press or the
  dispatch effect, also after a reconnect. A dropped create-and-assign whose
  create succeeds therefore leaves its task created and unassigned (listed,
  assignable from its detail): no hidden form sends its assign leg (RK40).
- **Rule R (re-arming weighs only the current flow).** A Create press
  consults the current flow alone; no other flow, record or key is an input.
  As base `TeamTasksView.tsx:207-211`: the press keeps the current flow and
  its key when its `mode` equals the press's mode, it has no `taskId`, and
  its `sentCreatePayload` is absent or equals the press's payload (a
  refused, lost or unsent create); otherwise `armFlow(teamKey, mode)` arms a
  new key, and the replaced flow goes, as base's re-arm drops the old key.
  The create leg is then sent under the current flow's key. `armFlow` and
  the create form's re-arm stay as base. The single-flow rules this design
  keeps refine R without adding an input:
  - *Committed create.* A current flow whose create committed (`taskId`) is
    never sent a create again: while its mode is create-and-assign the form
    offers only Retry assignment (`TeamTasksView.tsx:339-341`), and the
    dispatch effect sends its assign leg (K14).
  - *Retirement per leg* (above): a leg that succeeded under the key is
    never sent again under it.
  - *The assign leg replays `sentPayload`* (below).
  So the kept form's Create carries the kept flow's key or a new one, never
  a dropped flow's key (RK35).
- **The assign leg replays its own payload.** Once a flow has `sentPayload`,
  every send of its assign leg under `requestKey` carries `sentPayload`, not
  the form's current target, worker and instruction. The dispatch effect
  reads `flow.sentPayload ?? <the form's fields>`, which matches base's
  `flowSendAssign`: "re-sends under the same key carry the same payload". A
  current flow whose create committed and whose assign outcome is unknown
  thus replays the original assignment, even when the human edited the worker
  or instruction after the first send (RK41). A changed payload under the key would
  be refused, and a new key could dispatch a second instruction. The edit
  applies only once the outcome is known: after a refusal, Retry assignment
  re-keys a changed payload, as base `retryAssign` does; after a success, the
  human reassigns from the task detail.
- **Invariant K (key reuse).** Base reuse, plus one rule: a key is never sent
  again for a leg that succeeded under it. The merge adds no reuse rule: a
  dropped flow's key is never sent again, a Create weighs only the current
  flow (rule R), and command entries keep their keys (D4). Table K lists every
  transition (journal notes d325c117, 523b601d and 6159ce84; advisory
  880aa884).

#### Table K — key action per leg

TTV is `TeamTasksView.tsx` and TS is `teamTaskStore.ts`, both at 8a2bc877.
"Lost" means the result never arrived (a drop); it does not mean the server
committed the send. The Inputs column names what decides the key. A Create
press's only input is the current flow (its `mode`, `taskId` and
`sentCreatePayload`) and the press's mode and payload, under rule R (D5); no
row reads another flow. A row with no Create press names its mechanism (the
dispatch effect, `retryAssign`, the detail body's key, or D4's `command()`
choice). Ids K6, K9, K10a/b, K12 and K16a/b were removed with detached-flow
adoption (r2); K5 is the dropped-flow row.

| Id | Leg | Prior outcome | Payload | Inputs | Key action |
|---|---|---|---|---|---|
| K1 | create | none (no current flow) | — | Create press: rule R | new key (TTV:209-210) |
| K2 | create | refused | same | Create press: rule R (no `taskId`, payload equal) | the current flow's key: a refusal keeps the flow (TS:344-348; RK47) |
| K3 | create | refused or lost | changed | Create press: rule R (payload differs) | new key (TTV:207-210) |
| K4 | create | lost | same | Create press: rule R (no `taskId`, payload equal) | the current flow's key; the outgoing frame carries the key and the sent payload (TTV:170-173; RK44) |
| K5 | any leg of a flow the merge dropped | any | — | none: the flow is discarded (D1, D5) | its unsettled legs stay background waits (D3); nothing of it is sent again, by a Create press or the dispatch effect, also on reconnect; the kept form's Create carries the kept flow's key or a new one, never the dropped key (RK35, RK40) |
| K7 | create (mode create) | success | — | the next Create press: rule R (no current flow) | flow cleared (TS:353-366); the next Create mints, as base |
| K8 | create-and-assign create | success | — | committed create (D5) | never resent: the form offers only Retry assignment (TTV:339-341) until the assign leg settles |
| K11 | assign | first send after the create commits | — | dispatch effect over the current flow | reuse the flow key (TTV:231-241; RK46) |
| K13 | assign | lost | sentPayload | dispatch effect over the current flow | reuse once connected, carrying sentPayload (D6; RK34) |
| K14 | assign | lost, create committed | form edited after the first send | committed create (D5); dispatch effect | no create is sent; the resend reuses the key carrying sentPayload, never the edit (note 26afb9f6; RK41) |
| K15 | assign | success | — | the next Create press: rule R (no current flow) | never resent: the flow is cleared (TS:353-356) |
| K17 | Retry assignment | refused | same | `retryAssign` over the current flow | reuse (TS:258-273; RK45) |
| K18 | Retry assignment | refused | changed | `retryAssign` over the current flow | new key, as base re-keys a changed assignment after a refusal (TS:258-273; RK43) |
| K19 | detail Assign, Retry, Reassign | any | — | the detail body's key | as base: the key lives in the body's form, reused for the same payload (`TeamTaskDetail.tsx:193`), lost on remount (X2) |
| K20 | command slot | none | — | D4 choice 3 | new key (TS:231-244) |
| K21 | command slot | lost | matches an owed or released entry | D4 choice 1 | reuse the highest-`seq` such entry (D4; RK15, RK17, RK28) |
| K22 | command slot | lost | matches no entry and not the lead | D4 choice 3 | new key; released entries dropped (RK19) |
| K23 | command slot | refused lead | same | D4 choice 1, else 2 | an unknown entry with that payload first (RK30), else the lead's key (TS:333-340; RK31) |
| K24 | command slot | refused lead | changed | D4 choice 1, else 3 | an unknown entry with that payload if any, else new key (D4) |
| K25 | command slot | success of key b | — | D4 choice 1 after retirement | b retired from every entry; the remaining entries are judged again, so a matching press reuses key a (D4; RK27, RK29) |
| K26 | command slot | merge | — | none (no press) | entries travel with their keys; no new reuse (D4; RK16-RK21) |

### D6 — The disconnect release

The task store gains `dropPending()`, called from `releaseStrandedWaits` on
every status change away from connected: in every view, mounted or not,
`pending`, `previewPending` and `detached` are emptied. The current flow
keeps its key and `legs` (now released), and command entries stay
(released), so resends replay. A flow the merge dropped is already gone
(D5), so the release sends nothing of it. `reconnected` stays as it is.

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
it sent cannot change. The input is frozen; no second copy is kept.

Binding is derived, never stored. A sent input is *bound* exactly while the
view's `pending` holds a non-detached request whose value is its control's own
pending value from table C (`accept:<resultId>`, `handoff:<kind>:<resultId>`,
`release:<taskId>`, and so on). C1's value takes its `resultId` from the
entry. C3's handoff entry stores its `resultId` with its kind, so a card for
another result never inherits that binding (PS23). Bound means:

- the inputs render disabled;
- their change handlers ignore changes. The `resultForms` setters refuse input
  edits on a bound entry (C1's reason; C3's kind, request and instructions),
  and component-state fields guard their `onChange` while bound (C6's release
  fields; the decline reason beside C12; the dispute rationale beside C4/C5;
  the direction editor's fields beside C13–C17).

Anything that removes the request from `pending` unbinds the input: its
result, success or refusal, and the drop that empties `pending` (D6; base
`reconnected`, `teamTaskStore.ts:304-308`). S covers every input beside a
control that reads "Working…". *Rejected:* a separate `sentInput`, which would
need two inputs, a display rule, and a restore rule on refusal.

#### Table B — binding transitions

| Id | Event | Binding | Edit |
|---|---|---|---|
| B1 | send (C1, C3, C4/C5, C6, C12, C13–C17) | bound | refused (PS19, PS21) |
| B2 | success | unbound (the pending entry is deleted); the data rules close the confirmation (D10) | — |
| B3 | refusal | unbound | accepted (PS22) |
| B4 | drop | unbound at once (D6) | still disabled by base connection gating while disconnected (`TaskResultsSection.tsx:56-57,69`, `TaskReleaseDialog.tsx:69`) |
| B5 | drop, then reconnect, action still offered | unbound | accepted, shown and stored (PS9) |
| B6 | reconnect detail snapshot | — | accepted or landed data closes the form; data still offering the action leaves the fields editable (PS24). A dropped socket's reply never arrives (`useWebSocket.ts:243-244,282-290`) |
| B7 | team-key move, one side bound | judged per side, excluding detached ids; the bound entry wins and stays bound | refused (PS16, PS20) |
| B8 | move, both sides bound | W's entry kept and bound; the other's request detached and its entry dropped; the guard reads non-detached ids only | refused until W's request settles (PS17) |
| B9 | move, neither bound | W's entry, unbound | accepted (PS18) |
| B10 | collapse and expand | unchanged, so bound | refused (PS13, PS15) |
| B11 | unmount (Today item collapse, selection move, Today and Tasks switch) | `resultForms` and `pending` unchanged, so bound on remount | refused (PS14, PS8) |
| B12 | Cancel or Close while bound | — | disabled (D9; PS11) |

### D10 — Confirmations survive a collapse

Two mechanisms, by where the section renders:

- **Results (rendered in the task detail and on Today).** Its two
  confirmations move from component state to the task store, per task:
  `resultForms?: Record<taskId, { accepting: { resultId, reason } | null;
  handoff: { resultId, kind, request, openedOver } | null }>`, with setters
  the section calls. The handoff form renders only on the card whose id is
  the entry's `resultId`, when that result is not superseded (base
  `TaskResultsSection.tsx:104` rendered its one form on every unsuperseded
  card). A handoff opener keeps the entry only when it names the opener's
  result and kind; otherwise it replaces the entry with a fresh one,
  `{ resultId, kind, request: emptyRoleRequest(roleFor(kind)), openedOver }`,
  for its own result (base `:100-101` kept any entry of the same kind). The
  openers are disabled while any request of the view waits
  (`TeamTaskDetail.tsx:149`, `TodayDetailControls.tsx:89`), so an opener
  never replaces a bound entry. No request id is stored: an entry is bound while its
  control's pending value waits (D9, Table B). The data rules still close the
  confirmation, and a refusal leaves it open and unbound. A bound entry wins a
  team-key merge over the other view's entry for the same task (D1), so the
  reason shown beside "Working…" is the reason that was sent. Collapsing the Results section, collapsing Today's item, or moving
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
then the store and the mounted controls; rows RK24–RK47 come from the
spec-verification findings F1–F4 and F9 (their finding is named). Under r2
(lead note 51455d04) RK35, RK39, RK40, RK41 and RK43 are rewritten, and
RK36, RK42 and RK48–RK51 are removed with detached-flow adoption.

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
| RK11 | not shown; both forms typed; M owes create c | — | create button reads "Create task", disabled; c detached; M's flow discarded (no flow holds M's key) |
| RK12 | as RK11 | result c ok | `pending` empty; K's draft, flow, selection and detail unchanged; no error; no frame is sent |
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
| RK23 | M owes r, detached c, preview p | connection drops | `pending`, `previewPending` and `detached` empty in every view; the current flow and command entries kept |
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
| RK35 (F4, r2) | not shown; both forms typed; M's create c (payload X, key a) detached, M's flow discarded; the connection drops (c lost) and returns. Case 1: K's form has no flow. Case 2: K's flow (key k) sent create X and was refused | the human types X into the kept form and presses Create | no frame carries key a, also on the reconnect; one outbound `team-task-create` with X: a new key in case 1, key k in case 2 (rule R, K5) |
| RK37 (F1) | not shown; K (the winner) owes its own detail Assign a for task A; M owes a note | result a ok | `assignResult` names a; `preview` cleared; K's draft and flow unchanged; a not detached |
| RK38 (F1) | shown; M (the winner) owes detail Assign a; K owes detail Assign b (detached) | result b ok, then result a ok | after b: `assignResult` and `preview` unchanged; after a: `assignResult` names a |
| RK39 (F9, r2) | one view, no move; create-and-assign flow, key a: create r1 lost to a drop (released); after the reconnect the human resends the unchanged create as r2 under a | result r2 ok (task T) | `flow.legs` holds no create entry (r1's alias retired with r2); `flow.taskId` is T; the dispatch effect sends one `team-task-assign` under a; no later `team-task-create` frame carries a (retirement per leg, K8) |
| RK40 (F9, r2) | not shown; both forms typed; M's create-and-assign create c (key a) detached, M's flow discarded; K's flow typed and armed | result c ok (task T); then the connection drops and returns | no `team-task-assign` frame, also after the reconnect; T is listed, unassigned; K's flow has no `taskId` and its draft is unchanged (D3, K5) |
| RK41 (F9, r2) | one view, no move; committed create-and-assign flow (key a, task T) sent assign s1 (group G, worker w1, instruction I); the human then edits the worker to w2 and the instruction to I2; the connection drops (s1 lost) and returns | the dispatch effect runs | no `team-task-create` frame; the Create buttons are absent and Retry assignment is shown (TTV:339-341); one `team-task-assign` frame: key a, task T, G, w1, I (never w2 or I2) (K14) |
| RK43 (F9, r2) | as RK41 | the replayed assign is refused E, then the human presses Retry assignment with w2 and I2 | E is the view error; the retry's `team-task-assign` carries a new key with w2 and I2 (base re-key after a refusal, K18) |
| RK44 (F9) | one flow, key a: create r1 released, create r2 owed | result r2 refused E, then the human creates X again | r1's entry kept after the refusal; the outbound create carries key a |
| RK45 (F9) | one view, no move; committed create-and-assign flow (key a, task T); assign s1 (G, w1, I) refused E | the human presses Retry assignment with unchanged fields | the retry's `team-task-assign` carries key a with G, w1, I (K(c)) |
| RK46 (F9) | one view, no move; create-and-assign flow, key a; create c ok (task T) | the dispatch effect runs | exactly one `team-task-assign` frame: key a, task T, the form's target, worker and instruction (K(b)) |
| RK47 (F9) | one view, no move; create c (payload X, key a) refused E | the human presses Create again with X unchanged | outbound `team-task-create` carries key a and X (K2) |
| RK52 (F13) | not shown; both forms typed; M's create-and-assign create c (key a, task T) committed and M's assign s1 (G, w1, I) was sent; while s1's reply is held the human edits M's worker to w2; then the move (M's flow discarded, s1 detached); s1's reply is lost to a drop and the connection returns | the dispatch effect runs, and the view stays mounted afterwards | zero `team-task-assign` frames carrying key a, at the reconnect or later; K's flow and draft unchanged (K5) |

Unreachable: a view under `from` with `open: false` (no production caller of
`close`; `open` always sets `open: true`); a request id in both views (client
ids); two keys with the same `seq` (one counter).

### PS — the child section labels (slice 2)

Every row of table C is run against PS1–PS6 as a table-driven test through the
mounted `TeamTaskDetail` (and C1–C3 through `AcceptanceControl`); the other
rows run on the controls they name. PS12–PS24 come from findings F5, F6 and
F10; PS16–PS18 and PS20 run through `rekeyTeamViewsForTests` with Today
mounted. PS19–PS22 edit through `fireEvent.change`, which React delivers even
to a disabled field. Each of PS19–PS24 cites, in brackets, the base line
(at 8a2bc877) or design rule that renders each element it asserts: TRS is
`TaskResultsSection.tsx`, TRD `TaskReleaseDialog.tsx`, TTD
`TeamTaskDetail.tsx`, TDC `today/TodayDetailControls.tsx`, TTV
`TeamTasksView.tsx`, TS `teamTaskStore.ts`.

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
| PS9 | C1 sent with reason X on Today; the connection drops and returns, and the reconnect snapshot still offers Accept on that result | plain label, enabled; `fireEvent.change` sets the reason to Z: the field shows Z and the store holds Z (B5) |
| PS10 | a detached request waits (RK11) | no control reads "Working…" |
| PS11 | C1, C3, C6 or C11 waits | its Cancel, Close or Keep my draft is disabled; enabled after the result if still shown |
| PS12 (F5) | task A's Uphold F1 waits; the selection moves to task B, which has its own disputed F1 | B's Uphold F1 and Reject F1 read their plain labels, disabled |
| PS13 (F6) | C1 sent with reason R; Results collapsed and expanded before the result | the Accept confirmation is shown with R and its confirm reads "Working…" |
| PS14 (F6) | as PS13, on Today: the item collapsed and expanded | the same confirmation with R, confirm "Working…" |
| PS15 (F6) | C6 sent with instructions I; Release collapsed and expanded; also a typed dispute rationale with Findings collapsed and expanded | the release confirmation shows I with its confirm "Working…"; the rationale is kept |
| PS16 (F10) | the destination key holds an unsent Accept confirmation on result R with reason Y; under the old key on Today, Accept R is sent with reason X and the item collapsed; the team key moves (Tasks not shown) and the item is expanded before the reply | the confirmation shows X; its confirm reads "Working…", disabled; Cancel disabled; Y is not shown |
| PS17 (F10) | as PS16, but both views' Accept confirmations on R are bound: X sent by the old key's view M, Y (request W) by the destination's view K, which wins (Tasks not shown, D2) | Y's confirmation with its confirm "Working…" [C1 through PendingButton, D8; the bound winner's entry kept, B8]; X's request is detached and lights no control [D3, I1]. Then W is refused E while X's request stays held: E is the view alert [TS:348 sets `error`; TDC:90 renders it]; the reason field is enabled [W left `pending`, B3; TRS:56-57]; `fireEvent.change` sets it to Z: the field shows Z and the stored entry holds Z, before X settles [the setter accepts an unbound entry, D9; binding reads non-detached ids only, B8]; the confirm reads its plain label, disabled while X waits [TDC:89 counts every pending id, D3]. X's result then changes no confirmation: the entry still holds Z [D3] |
| PS18 (F10) | as PS16, but neither confirmation was sent | the winner's (Y's) confirmation, enabled, plain labels |
| PS19 (F10) | C1 sent with reason X; while it waits, `fireEvent.change` sets the reason field to Z | the field is disabled [bound, D9 "Bound means"; TRS:56-57] and shows X [its value is the entry's reason, D10; the setter refuses, D9]; the stored `resultForms` entry holds X [D9 setters]; the confirm reads "Working…" [C1 through PendingButton, D8; TRS:59-60] |
| PS20 (F10) | PS16 (rekey, expand), then while the request waits `fireEvent.change` sets the reason to Z | the field shows X [the bound entry won the merge, B7 and D10; the setter refuses, D9; TRS:56-57 rendered by TDC:88]; the stored entry holds X [D9 setters] |
| PS21 (F10) | C3 sent with kind and instructions H, and separately C6 sent with release fields R; while each waits, `fireEvent.change` edits every field | the handoff fields still show H [TRS:69 renders the entry's request, D10; bound, D9] and the store holds H [D9 setters refuse C3's kind, request and instructions]; the release fields still show R [TRD:69 `onChange={setRequest}`, guarded while bound, D9] |
| PS22 (F10) | C1 sent with X, refused E; then `fireEvent.change` sets the reason to Z | the field is enabled [unbound once its request leaves `pending`, B3; TRS:57 `disabled={!connected}`] and shows Z [TRS:57's field, its value now the entry's reason, D10]; the store holds Z [the setter accepts an unbound entry, D9]; the binding is cleared [derived, D9]; E is the view alert [TS:348; TTV:255 in Tasks, TDC:90 on Today] |
| PS23 (F10) | C3 sent for result R1 (kind review, instructions H); a new result R2 becomes outstanding (R1 superseded) before the reply | while R1's request waits: R2's card shows no handoff form [the form renders on the entry's `resultId` only, D10; base TRS:104 would show it]; R2's Review opener reads its plain label, disabled, no `aria-busy` [TRS:99 `disabled={disabled}`; TTD:149]; the stored entry still names R1 with H and stays bound [D9, Table B]. Then R1's request is refused E and the human presses R2's Review: R2's card shows a fresh handoff form with empty, editable fields and the stored entry names R2 [the opener replaces an entry for another result, D10; TRS:69 `disabled={!connected}`] |
| PS24 (F10) | C1 sent with X; the connection drops and returns; the reconnect detail snapshot shows R accepted | the confirmation closes [the accepted data rule: TRS:103 renders it only while `acceptedAt === null`; D10 clears the entry]; no edit is pending [`pending` emptied by the drop, D6; B6] and Accept result reads its plain label, disabled [TRS:90 `disabled={disabled || result.acceptedAt !== null}`] |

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
  keep or drop its form, Create presses with matching and changed create and
  assign payloads). Once a leg's success is applied, no later outbound frame
  repeats that leg under its key. Every outbound assign under a key carries
  the payload first sent under it. Once a merge drops the flow, no later
  outbound frame carries its key.

### Production wiring

- W1: RK7, RK11–RK13, RK15, RK24–RK25, RK35, RK37, RK40, RK41, RK43–RK47
  and RK52
  run with `TeamTasksView` mounted (under the new key, through the real
  `rekeyTeamViewsForTests` with `useTeamLocationStore` set, for the rows that
  move the key), asserting rendered buttons and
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

- [The not-kept form's text and flow are dropped] → Only the form the human
  was not looking at loses its draft and flow; its requests still settle
  (D3). Its keys are not kept (r2, lead note 51455d04): when a drop lost a
  dropped create's result and the human recreates the same fields, a second
  task can result, listed and cancellable (slice-1 X4). Base drops the moved
  view with every key today, so no case is worse than base.
- [A dropped create-and-assign completes only its create] → The task is
  created and listed unassigned; the human assigns it from its detail. No
  hidden form dispatches on its own.
- [An edited create-and-assign replays the original assignment] → When its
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
Slice 2's contract is the fenced block here, as published on slice 2's task at
r3: the Lead narrowed I3's team-key clause to the Results confirmations and
added X4 at r2, and widened V4 at r3. It parses with `parseContract` as
written.

```markdown
## Implementation contract
### Acceptance
- A1: Each row C1–C17 of design.md table C sends its request under the pending value the row names, and while that request waits its control renders through PendingButton reading "Working…", disabled, with aria-busy="true" (PS1).
- A2: While any task request waits, every other task control in the six sections is disabled with its plain label and no aria-busy, including the same action on another record and an equal finding id on another task (PS2–PS4, PS12); a detached request lights no control (PS10).
- A3: The correlated team-task-result ends the label: success or refusal leaves the control with its plain label, enabled when the data still offers it, and a refusal shows as the view's alert as today (PS5, PS6).
- A4: The sending control reads "Working…" again whenever it renders before its result: after its section collapses and expands, and after the selection moves away and back (PS7, PS8).
- A5: The Accept confirm's Cancel, the handoff form's Close, the release confirm's Cancel and the replace question's Keep my draft are disabled while their own request waits (D9, PS11).
- A6: The Results confirmations (Accept with its reason, the handoff form with its request) live in the task store per task and survive a Results collapse, a Today item collapse and a move between Today and Tasks; Findings, Release, Publications and Direction keep their children mounted and hidden while collapsed, so their inputs and confirmations survive (D10, PS13–PS15). A sent confirmation is bound to its request and wins a team-key merge whatever the winner; with both bound the winner's wins and the other's request is detached; a losing unsent entry is dropped (D1, PS16–PS18).
- A7: On Today, the acceptance control shows C1–C3's labels from the same pending entries and resultForms as Tasks, and its waits release on a dropped connection (D11, PS9).
- A8: No server, protocol or client message type changes; the bare values accept, recheck, handoff, release, decide-dispute, notify, publish and draft are no longer sent by the six sections.
- A9: While a control's own request waits, the input it sent is frozen: its fields render disabled, the resultForms setters refuse edits on a bound entry and component-state fields guard their onChange, and a refusal unbinds and re-enables editing (D9 invariant S, PS19–PS22). Binding is derived from the view's non-detached pending values, judged per side before a merge; any removal from pending (result, drop, reconnect) unbinds, and C3's entry stores its resultId (Table B, PS9, PS23, PS24).
### Invariants
- I1: Only the control whose pending value equals a waiting request's value, and is not detached, reads "Working…".
- I2: No control in the six sections is enabled while any task request of its view waits.
- I3: An open confirmation's input is never discarded by a collapse or a move between Today and Tasks; only Cancel, Close or its closing data rule clears it. While a control's own request waits in the view's non-detached pending, the input it sent cannot change, shown or stored, through any edit or collapse, nor, for the Results confirmations C1 and C3, through a team-key merge; once it leaves pending, the input is editable again (invariant S, Table B).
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
- V1: `src/client/__tests__/taskSectionPending.test.tsx` runs table C against PS1–PS6 as a table through the mounted TeamTaskDetail, and PS7, PS8, PS10–PS13 and PS15 on their named rows, covering A1–A6, A9, I1–I3, plus PS19, PS21–PS23 through fireEvent.change; PS16–PS18 and PS20 run in `src/client/__tests__/todayControls.test.tsx` through rekeyTeamViewsForTests.
- V2: `src/client/__tests__/todayControls.test.tsx` covers A7, PS9 (with the edit after reconnect), PS14, PS16–PS18, PS20 and PS24 (C1–C3 on Today, the confirmation across an item collapse and a team-key merge, the frozen reason after the merge, and the release on a dropped connection).
- V3: `tests/e2e/task-detail-pending.spec.ts` covers W4 in a real browser after `bun run build`, in a disposable checkout on a spare port.
- V4: the existing `taskResultsUi`, `taskFindingsUi`, `taskPublicationHandoff`, `teamTasks` and `teamTasksWorkflow` tests pass, changed only to read visible nodes in collapsed sections. Any existing test, in this list or not (for example slice 1's `teamTaskRekeyMounted`), may also change an assertion that names a bare pending value this change stops sending (A8) to the table C value its row names, such as `decide-dispute` to `decide-dispute:t1:F1:reject`; nothing else in those assertions changes.
- V5: `bun run check` passes on the clean committed tree, and `openspec validate task-detail-pending-feedback --strict` passes.
### Excluded
- X1: No server change; the existing requestId echo settles every row.
- X2: The detail's Assign, Reassign, Retry assignment, status and note controls and the create buttons keep team-pending-feedback row P2 as it is.
- X3: Revision history, Messages and the other sections without command inputs keep unmounting while collapsed.
- X4: Component-state inputs (the dispute rationale beside C4/C5, C6's release fields, the decline reason beside C12, the direction editor's fields beside C13–C17) stay frozen while mounted and bound and survive a collapse (D9, D10). A remount of the task detail, by a selection move or a team-key move, re-reads them from data, as slice 1's X2 keeps for the detail body's local state; the pending label still returns (PS8). Only the Results confirmations C1 and C3 live in the task store and survive a team-key merge (D1, D10).
```

## Implementation contract
### Acceptance
- A1: A rekey onto an existing task view keeps both views' pending and previewPending entries; every task control stays disabled until the last task-action wait settles on its own team-task-result (RK3–RK6).
- A2: With the Tasks area shown under the old key at the move, the moved view's selection, detail, directory, preview, error, assignResult and create form are kept; otherwise the existing view's are, as at base; an empty form never replaces a typed one (RK7–RK10).
- A3: Requests the kept presentation did not send (the dropped flow's legs, the losing presentation's detail assigns and previews) wait in the background: no label, and their result changes only their own wait and record, plus the view error on a refused task action; the winner's own requests are never detached (RK11–RK14, RK24, RK25, RK37).
- A4: Each result writes only what its own request owns (design O1): a leg of the current flow writes draft, flow, preview and the selection a create opens; a non-detached detail assign sets assignResult and clears preview on success and sets the error on refusal, never writing draft or flow or setting assignFailed, in a merged view or a single one; a detached request writes only its wait and record, plus the view error on refusal (RK24–RK26, RK37, RK38).
- A5: commandRequests records each request's slot, requestKey, payload and seq; command() picks the highest-seq owed or released key with the slot and payload, else a matching lead, else mints (dropping the slot's released entries); a success deletes every entry with its key and the lead when the keys match (RK15–RK21, RK27–RK31).
- A6: The current flow records each leg by request id and kind; a leg's success retires every entry of that kind and a refusal only its own, so a released alias still replays; a flow the merge drops is discarded: its unsettled legs stay background waits and nothing of it is sent again, by a Create press or the dispatch effect, also on reconnect; a Create press weighs only the current flow under design rule R (base TTV:207-211), so the kept form's Create carries the kept flow's key or a new one, never a dropped key; a committed create is never sent again; every assign send under a key carries the payload first sent under it; each transition follows design Table K (RK35, RK40, RK41, RK43–RK47).
- A7: releaseStrandedWaits calls the task store's dropPending, which empties pending, previewPending and detached in every view, mounted or not, keeping flows and command entries; the dispatch effect sends no assign leg while disconnected and sends it under the flow key once connected (RK23, RK32–RK34).
- A8: A team-task-result naming the old key after the move settles the request on the new key's view through the router (RK22), and teamViewMigration reads the Team location before rewriting it and passes whether the Tasks area showed the old key.
### Invariants
- I1: No merge, result or release removes a wait whose result has not arrived and no connection drop has released, or a command entry's or the kept flow's replay key whose outcome is unknown, except an unmatched arm superseding released keys; the flow of the form the merge does not keep is discarded (X4).
- I2: A result writes only state its own request owns, plus the view error on refusal: no result outside the current flow's legs writes draft or flow, and a detached result writes none of draft, flow, selectedTaskId, detail, preview or assignResult.
- I3: Key reuse is base plus one rule (design invariant K, Table K): a key is never sent again for a command or flow leg that succeeded under it. Within the current flow, unchanged refused or lost creates, unchanged refused retries and the mounted form's first assign reuse its key (rule R); a dropped flow's key is never sent again; the merge adds no reuse rule.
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
- X4: No Create adopts the key of a flow the merge drops (lead note 51455d04): when a drop lost a dropped create's result, a Create of the same fields uses the kept flow's key or a new one, so a second task can result, as when base drops the moved view today. Command entries keep their cross-view replay (D4), because a slot belongs to a task and action.
