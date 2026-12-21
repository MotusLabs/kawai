# Proposal

## Why

Two gaps remain in the task detail's command feedback after
team-pending-feedback (owner decisions 4 and 1 on parent task
task-f8f47477).

1. **A team-key move loses the task view's waits.** When workspace
   discovery first places a chat in a repository, its team views move from
   the path key to the main checkout's key. `teamTaskStore.rekey` drops the
   moved view whenever a view already exists under the new key, and its
   waits go with it: the pending requests, the dispatch previews, the armed
   publish, notify, handoff and release command keys with the requests sent
   under them, the create-and-assign flow with its request key, and the last
   assign result. A control then re-enables while its request is in flight,
   and a resend can mint a new key instead of replaying. The Metrics and
   audit stores already merge on such a move (team-pending-feedback slice 6);
   the task store is the remaining one.
2. **The task detail's child sections give no feedback.** Accept result,
   Recheck, the handoff and release sends, the dispute decisions, Notify and
   Retry notification, the publication handoff's Publish, Edit and Decline,
   and the direction editor's Save draft, Publish, Rebase and Discard all
   disable while any task request waits, but none reads a pending label. The
   detail's own Assign, status and note controls already do
   (team-pending-feedback D8, row P2).

## What Changes

- **Slice 1, the rekey merge.** A move onto an existing view merges the two
  views. Every wait of both views stays owed until its own result:
  - pending requests and previews;
  - the requests sent under armed command keys;
  - the key of a command whose outcome is unknown, which a resend of the same
    payload replays.

  Request-bound state (a command entry, a sent confirmation with its input,
  the kept flow's legs with its key and sent payload) belongs to its request,
  not to whichever view is shown. A key whose replay succeeded is retired, so a later
  press never replays it. A create-and-assign whose create committed replays
  only its unknown assign leg, with the payload it sent. The Tasks area shown under the moved key at the move decides whose
  selection, detail and create form are kept. A request that the kept
  presentation did not send (a dropped form's create, the other view's detail
  assign or preview) waits in the background: it disables the view's controls
  without a label, and its result settles only its wait. Only the form's own
  requests write the form; a detail Assign writes only its own result and
  preview, never the form, which also fixes it for a single view. The flow
  of the form the merge drops is discarded: its sent requests wait in the
  background until their results, and nothing of it is sent again, by a
  Create press or the dispatch effect, also after a reconnect. A Create
  press weighs only the kept form's flow, under the single-flow key rules.
  Excluded: when a drop lost a dropped create's result, a Create of the same
  fields uses the kept flow's key or a new one, so a second task can result,
  as when base drops the moved view today. Command keys keep their replay
  across the merge, because a slot belongs to a task and action. The task
  store's waits release on a dropped connection whether or not a view is
  mounted, and the create-and-assign leg waits for the connection before it
  is sent.
- **Slice 2, the child section labels.** Each control in the Results,
  Findings, Release, Publications, publication handoff and direction editor
  sections sends its request under its own pending value (its action and the
  record it acts on). It reads "Working…" with `aria-busy="true"` while that
  request waits, and settles on the correlated `team-task-result`. The other
  task controls disable without the label, as today. A confirmation keeps its
  input and its sending control across a collapse: the Results
  confirmations live in the task store per task, and the other four sections
  keep their content mounted while collapsed. A sent confirmation wins a
  team-key merge, so its reason stays beside its label. A confirmation's Cancel or
  Close waits with its request. Today's acceptance control shows the same
  labels and confirmations.
- No server or protocol change: every human task action already answers with
  a `team-task-result` echoing its `requestId`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `team-command-feedback`: two ADDED requirements, one for the task view's
  merge on a team-key move and one for the child sections' pending labels.
  The capability's main spec arrives when team-pending-feedback archives; this
  delta adds requirements and modifies none of that change's.

## Impact

- Client: `src/client/stores/teamTaskStore.ts` (the merge, background waits,
  per-request command records and flow legs, the disconnect release, Results
  confirmations), `src/client/stores/teamViewMigration.ts` (the shown-area
  flag), `src/client/protocol/connectionWaits.ts`, `TeamTasksView.tsx` (the
  dispatch leg's connection guard and its sent payload), the six child
  section components and their host `TeamTaskDetail.tsx`, and Today's
  `TodayDetailControls.tsx`.
- Tests: store and migration unit tests, the child sections' UI tests, and a
  new browser spec `tests/e2e/task-detail-pending.spec.ts`.
- Docs: `docs/architecture/team-page.md` ("Team command feedback") and the
  task view bullet in `docs/architecture/tasks.md`.
- No server, schema, protocol or dependency change.
