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
  wherever the move put it (M1 and its ruling). `teamAuditStore.rekey` lets the
  moved view's presentation win when its Audit tab was on screen at the move
  and it owes an acknowledge; a request whose dialog the merge does not keep
  becomes a background wait that disables the openers, touches no dialog on
  success and shows its refusal as the view alert (M2).
- The task store has no production caller of `close` (only its own
  definition); views are created by `open` and leave only through `rekey`.
  This design does not change `close`.
- `reconnected(teamKey)` empties `pending` and is called only by the mounted
  `TeamTasksView` (`TeamTasksView.tsx:173-177`). The task store is not in
  `releaseStrandedWaits` (`protocol/connectionWaits.ts`); its create-and-assign
  dispatch effect re-sends the assign leg as soon as `busy` falls
  (`TeamTasksView.tsx:229-241`), so releasing on a disconnect would send while
  disconnected.
- Task detail actions go through one `act(action, message, command?)`
  (`TeamTaskDetail.tsx:153-161`; Today's copy `TodayDetailControls.tsx:80-86`).
  Every child section gets `disabled` (connected and nothing pending) and
  `act`. The pending values they send today are shared across controls:
  `accept`, `recheck`, `handoff`, `release`, `decide-dispute`, `notify`,
  `publish` (direction editor, handoff publish and handoff decline) and
  `draft` (save, rebase, discard, handoff load). None reads a label.
- The server answers every human task action with `team-task-result`
  carrying the request's `requestId` (`src/server/team/taskConnections.ts:117-130`,
  including the unknown-team refusal). No server change is needed.
- `TeamTaskDetail` keys its body by `[teamPath, selectedTaskId]` (`:114-116`),
  so a key move remounts the body and drops its local state (assign form,
  Reassign choice, note draft), at base too.
- Active changes: only team-pending-feedback touches these files; its table P
  row P2 covers the detail's Assign, status and note controls and the create
  buttons. This change adds requirements to the same capability and modifies
  none of that change's.

## Goals / Non-Goals

**Goals:**

- A key move onto an existing task view loses no wait and no replay key.
- One view's presentation (selection, detail, create form) is kept, chosen by
  what the human sees.
- Every requesting control in the six child sections reads "Working…" while
  its own request waits.

**Non-Goals:**

- No server, protocol or schema change.
- No task-store entry in `releaseStrandedWaits` (see Risks).
- No change to the detail body's local state across a key move.
- No new label wording: P2's "Working…" is reused.

## Decisions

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
- `commands` and `commandRequests` merge per D4.
- Requests sent from the form the merge does not keep become background waits
  (D3).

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
views need no field). At the merge, the not-kept form's request ids are added:
its `pending` entries with action `create`, `create-assign` or `assign:flow`,
and every `previewPending` id of the view whose presentation lost (its preview
was for its own form or detail).

- A detached request stays in `pending` or `previewPending`, so every task
  control stays disabled until its result.
- No control reads its label: `taskActionPending` skips detached ids.
- Its `team-task-result` deletes its pending and detached entries and nothing
  else on success; on refusal it also sets `error` (the view's alert). It never
  touches `draft`, `flow`, `selectedTaskId`, `detail`, `preview` or
  `assignResult`.
- A detached preview's answer deletes its `previewPending` and `detached`
  entries and changes nothing else.
- `reconnected` also empties `detached`.

### D4 — Command records keep their keys

`commandRequests` values grow from a slot to `{ slot, requestKey, payload }`,
written by `command()`. A record is *owed* while its request id is in
`pending`, *released* when its entry remains but the id left `pending` (a
reconnect), and *refused* when its result was a refusal (the entry is gone and
the slot's armed command stays).

- Merge, per slot: a slot in one view travels with its entries. When both hold
  it, the lead (`commands[slot]`) is M's if M's record is owed and K's is not,
  else K's. Every entry of both views travels, so an owed or released record
  stays reachable by its payload. A refused armed command that loses the lead is
  dropped (nothing committed; a refusal is presentation).
- `command(slot, payload)`: reuse the lead's key when its payload matches (as
  at base); else reuse the key of any entry with that slot and payload; else
  mint. A matched reuse becomes the lead and keeps every other entry. A mint
  (an unmatched payload) becomes the lead and drops the slot's released
  entries; owed entries stay. This is the M1 ruling (note 4e9f81fa) on the
  task store's single lead.
- Result for request r: its entry is deleted; on success the lead is deleted
  only when its key equals r's key.

### D5 — Routing after the move

No change. After the move no view remains under `from`, so `routed`
(`teamMessages.ts:29-32`) applies a reply naming `from` to `to` through the
alias, for `team-task-result`, previews, targets, capacity, details and
snapshots. A view later created under `from` takes its replies back, as the
alias rule already says for every store.

### D6 — Slice 2: per-control pending values

Each requesting control sends a pending value naming its action and the record
it acts on, and reads `taskActionPending(view, value)` through
`PendingButton` ("Working…", disabled, `aria-busy="true"`). `TaskAction` gains
the template forms below; the bare values these sections sent (`accept`,
`recheck`, `handoff`, `release`, `decide-dispute`, `notify`, `publish`,
`draft`) are no longer sent by them. The host passes the sections a
`working(value)` reader beside `disabled` and `act`. Nothing else changes in
`applyResult`: none of these values is an assign or create.

Table C, the controls (every row's request answers with `team-task-result`
echoing its `requestId`; no server change):

| Id | Section | Control | Request | Pending value |
|---|---|---|---|---|
| C1 | Results | Accept result confirm | `team-task-accept-result` | `accept:<resultId>` |
| C2 | Results | Recheck | `team-task-recheck` | `recheck:<resultId>` |
| C3 | Results | Send request review / QA / return for fixes | `team-task-handoff` (slot `handoff:<task>:<kind>`) | `handoff:<kind>:<resultId>` |
| C4 | Findings | Uphold F<n> | `team-task-decide-dispute` | `decide-dispute:<findingId>:uphold` |
| C5 | Findings | Reject F<n> | `team-task-decide-dispute` | `decide-dispute:<findingId>:reject` |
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
section collapse (note da4c2b34 rule 2): a value naming the result, finding,
handoff or task reads the label only on the control instance that sent it.
`TaskResultCard` renders the card and the controls its host passes; it sends
nothing itself.

Controls that send nothing (the Accept result, handoff and release openers,
Edit before publishing with a saved draft, which opens the replace question,
Rebase without a saved draft, Refresh to the stored draft, the history
toggles) keep today's behaviour.

### D7 — A confirmation waits with its request

Under note da4c2b34 rule 3, a confirmation holding its own input stays until
its result: the Accept confirm's Cancel (C1), the handoff form's Close (C3),
the release confirm's Cancel (C6) and the replace question's Keep my draft
(C11) are disabled while their own request waits. The data rules that close
them are unchanged (accepted result, landed handoff, released members, loaded
draft).

### D8 — Today's acceptance control

`AcceptanceControl` passes the same `working` reader to `TaskResultsSection`,
so C1–C3 read their labels on Today. It also calls `reconnected(teamPath)` on
the reconnect transition, as `TeamTasksView` does, so a request lost with the
connection does not hold its label on Today. It holds no create flow, so the
call cannot trigger a dispatch.

## Acceptance oracles

### RK — the merge (slice 1)

M is the moved view, K the existing one. "Shown" is `movedShown`. Each row is
asserted through `rekeyTeamViewsForTests` with the location store set, then the
store and the mounted controls.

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
| RK11 | not shown; both forms typed; M owes create c | — | create button reads "Create task", disabled; c detached |
| RK12 | as RK11 | result c ok | `pending` empty; K's draft, flow, selection and detail unchanged; no error |
| RK13 | as RK11 | result c refused E | E is the view error; K's draft, flow and selection unchanged |
| RK14 | not shown; M owes preview p | result for p | `previewPending` empty; K's preview and error unchanged |
| RK15 | M's slot `publish:T` released (reconnect) with key a, payload X; K has no slot | publish X again | request carries key a |
| RK16 | M's `publish:T` owed (key a, X); K's refused (key b, Y) | — | lead key a; publish Y again mints a new key |
| RK17 | M's `publish:T` released (a, X); K's owed (b, Y) | result for K ok, then publish X | request carries key a |
| RK18 | both released: M (a, X), K (b, Y) | publish X, then publish Y | keys a then b |
| RK19 | as RK18 | publish Z | new key; then publish X mints a new key (released records dropped) |
| RK20 | M owed (a, X); K released (b, Y) | publish Z, then result for a refused | Z's key new; a's entry gone; lead Z's |
| RK21 | lead K (b); non-lead M owed (a) | result for a ok | lead b kept |
| RK22 | M owes r; frame `team-task-result` names `from` | router delivers it | applied to the `to` view; r settled |
| RK23 | M owes r, detached c; reconnect with Tasks mounted | — | `pending` and `detached` empty; command entries kept |

Unreachable: a view under `from` with `open: false` (no production caller of
`close`; `open` always sets `open: true`); a request id in both views (client
ids).

### PS — the child section labels (slice 2)

Every row of table C is run against PS1–PS6 as a table-driven test through the
mounted `TeamTaskDetail` (and C1–C3 through `AcceptanceControl`); PS7–PS11 run
on the rows named.

| Id | State | Observable result |
|---|---|---|
| PS1 | the row's own request waits | its control reads "Working…", disabled, `aria-busy="true"` |
| PS2 | another row's request in the same section waits | the control reads its plain label, disabled, no `aria-busy` |
| PS3 | a request from another section or the detail's Assign waits | plain label, disabled |
| PS4 | the same action on another record waits (C2 on another result, C4 on another finding, C7 on another revision) | plain label, disabled |
| PS5 | the result arrives ok | plain label, enabled when the data still offers it |
| PS6 | the result arrives refused | plain label, enabled; the refusal is the view's alert as today |
| PS7 | C7 waits; Publications collapsed and expanded before the result (also C1 with Results) | "Working…" again |
| PS8 | C13 waits; the selection moves to another task and back before the result | the other task's Save draft is disabled without the label; back on the first, "Working…" |
| PS9 | C1 waits on Today; reconnect | plain label, enabled |
| PS10 | a detached request waits (RK11) | no control reads "Working…" |
| PS11 | C1, C3, C6 or C11 waits | its Cancel, Close or Keep my draft is disabled; enabled after the result if still shown |

### Properties

- **P1 waits survive a merge.** For two generated views (0–4 pending ids with
  random actions, 0–2 preview ids, 0–3 slots each with an armed command in
  owed, released or refused state and random payloads from a pool of three),
  a random `movedShown`, and a random order of results for all ids: after the
  merge, `pending` and `previewPending` are the unions; the controls stay
  disabled until the last result; and for every owed or released record,
  `command(slot, payload)` before any unmatched arm returns that record's key.
  Seed 0x7a5c, 200 cases through `propertyCases`, generators in the test file,
  no new dependency.
- **P2 a detached result changes no form.** Same generator, restricted to
  merges that detach at least one id: applying any result (ok or refused) for
  a detached id leaves `draft`, `flow`, `selectedTaskId`, `detail`, `preview`
  and `assignResult` deep-equal to before. Seed 0x7a5d, 200 cases.

### Production wiring

- W1: RK7, RK11–RK13 and RK15 run through the real `rekeyTeamViewsForTests`
  with `useTeamLocationStore` set, with `TeamTasksView` mounted under the new
  key, asserting rendered buttons and the outbound `team-task-create` and
  `team-task-publish` frames' `requestKey`, not only the store.
- W2: RK22 runs through `handleTeamMessage`, not a store call.
- W3: the browser spec `tests/e2e/task-detail-pending.spec.ts` holds the
  server's `team-task-result` through `page.routeWebSocket`, as
  `team-pending-feedback.spec.ts` does, for C1 (Accept confirm reads
  "Working…" with Recheck disabled, then the confirm closes on the result),
  C7 (Notify reads "Working…", again after collapsing and expanding
  Publications) and C13 (Save draft reads "Working…" with both Publish buttons
  disabled without the label). It runs with the fixture webServer in a
  disposable checkout and database on a spare port, never against a live
  server.

## Risks / Trade-offs

- [The not-kept form is dropped] → Its typed text and a committed
  create-and-assign flow's Retry assignment are lost when both views hold a
  typed form. Only the form the human was not looking at is dropped, and its
  requests still settle (D3). A committed task stays listed and can be
  assigned from its detail.
- [The task store still has no disconnect release] → A view not mounted at a
  reconnect keeps its waits until its next result. Adding it to
  `releaseStrandedWaits` would let the dispatch effect send while
  disconnected; it needs its own design. Proposed as follow-up, not in scope.
- [The detail body remounts on a key move] → The Reassign confirm's and Retry
  assignment's local request is lost, so their label does not return after a
  move; their store wait still disables the controls. As at base.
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
- A2: While any task request waits, every other task control in the six sections is disabled with its plain label and no aria-busy, including the same action on another record (PS2–PS4); a detached request lights no control (PS10).
- A3: The correlated team-task-result ends the label: success or refusal leaves the control with its plain label, enabled when the data still offers it, and a refusal shows as the view's alert as today (PS5, PS6).
- A4: The sending control reads "Working…" again whenever it renders before its result: after its section collapses and expands, and after the selection moves away and back (PS7, PS8).
- A5: The Accept confirm's Cancel, the handoff form's Close, the release confirm's Cancel and the replace question's Keep my draft are disabled while their own request waits (D7, PS11).
- A6: On Today, the acceptance control shows C1–C3's labels and releases the task view's waits on a reconnect (D8, PS9).
- A7: No server, protocol or client message type changes; the bare values accept, recheck, handoff, release, decide-dispute, notify, publish and draft are no longer sent by the six sections.
### Invariants
- I1: Only the control whose pending value equals a waiting request's value, and is not detached, reads "Working…".
- I2: No control in the six sections is enabled while any task request of its view waits.
### Scope
- `src/client/stores/teamTaskStore.ts`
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
- V1: `src/client/__tests__/taskSectionPending.test.tsx` runs table C against PS1–PS6 as a table through the mounted TeamTaskDetail, and PS7, PS8, PS10 and PS11 on their named rows, covering A1–A5, I1 and I2.
- V2: `src/client/__tests__/todayControls.test.tsx` covers A6 (PS9 and C1–C3 on Today).
- V3: `tests/e2e/task-detail-pending.spec.ts` covers W3 in a real browser after `bun run build`, in a disposable checkout on a spare port.
- V4: the existing `taskResultsUi`, `taskFindingsUi`, `taskPublicationHandoff`, `teamTasks` and `teamTasksWorkflow` tests pass unchanged in what they assert.
- V5: `bun run check` passes on the clean committed tree, and `openspec validate task-detail-pending-feedback --strict` passes.
### Excluded
- X1: No server change; the existing requestId echo settles every row.
- X2: The detail's Assign, Reassign, Retry assignment, status and note controls and the create buttons keep team-pending-feedback row P2 as it is.
- X3: No task-store entry in releaseStrandedWaits.
```

## Implementation contract
### Acceptance
- A1: A rekey onto an existing task view keeps both views' pending and previewPending entries; every task control stays disabled until the last of them settles on its own team-task-result (RK3–RK6).
- A2: With the Tasks area shown under the old key at the move, the moved view's selection, detail, directory, preview, error, assignResult and create form are kept; otherwise the existing view's are, as at base (RK7, RK8).
- A3: An empty create form (draft equal to emptyDraft and no flow) never replaces a typed one: the other view's form is kept and its requests are not detached (RK9, RK10).
- A4: A request from the form the merge did not keep, and a preview of the view whose presentation lost, wait in the background: they keep controls disabled, light no label, and their result changes only their own wait, plus the view error on a refused task action (RK11–RK14).
- A5: commandRequests records each request's slot, requestKey and payload; a resend of an owed or released record's payload reuses its key wherever the merge put it, an unmatched payload mints a key and drops the slot's released records, and a success deletes the lead only when the keys match (RK15–RK21).
- A6: A team-task-result naming the old key after the move settles the request on the new key's view through the router (RK22), and reconnected empties pending and detached while keeping command records (RK23).
- A7: teamViewMigration reads the Team location before rewriting it and passes whether the Tasks area showed the old key to the task store's rekey.
### Invariants
- I1: No merge removes a wait whose result has not arrived, or a replay key whose outcome is unknown.
- I2: No result for a detached request changes draft, flow, selectedTaskId, detail, preview or assignResult.
- I3: A move onto no existing view, or with from equal to to, behaves exactly as at base.
### Scope
- `src/client/stores/teamTaskStore.ts`
- `src/client/stores/taskViewMerge.ts`
- `src/client/stores/teamViewMigration.ts`
- `src/client/__tests__/**`
- `docs/architecture/team-page.md`
- `docs/architecture/tasks.md`
### Verification
- V1: `src/client/__tests__/teamTaskRekey.test.ts` runs table RK as a table, covering A1–A6, I1 and I3.
- V2: `src/client/__tests__/teamTaskRekeyProperty.test.ts` runs P1 (seed 0x7a5c) and P2 (seed 0x7a5d) at 200 declared cases through propertyCases, covering I1 and I2.
- V3: `src/client/__tests__/teamTaskRekeyMounted.test.tsx` covers W1 and W2 through rekeyTeamViewsForTests and handleTeamMessage with TeamTasksView mounted, asserting rendered buttons and outbound requestKey values, covering A2, A4, A5 and A7.
- V4: the existing teamTasks, teamTasksWorkflow, teamKeyAliases and teamCommandRekey tests pass unchanged in what they assert.
- V5: `bun run check` passes on the clean committed tree, and `openspec validate task-detail-pending-feedback --strict` passes.
### Excluded
- X1: No task-store entry in releaseStrandedWaits; a disconnect release needs its own design (Risks).
- X2: The task store's close keeps its definition; it has no production caller.
- X3: The detail body's local state (assign form, Reassign choice, note draft) still remounts on a key move.
- X4: Slice 2's per-control pending values and labels.
