# Proposal

## Why

Tasks Kawai creates for a plan have no agent owner, so publishing their
revisions requires the human. The plan's Lead role already decides plan work
through `decision_record` and still needs human publication for corrections
such as widening Scope or repairing a Verification clause.

## What Changes

- The plan's Lead role may publish a revision of a **Kawai-created plan task**
  with the ordinary `task_amend` form. That covers a task linked to a plan
  change or a plan's fix or correction task (`plan_fix_tasks`) on an open plan.
  The caller qualifies when its group is the `leadGroup` of the plan's current
  approved revision.
- The publication must stay inside fixed **Lead bounds**, checked clause by
  clause against the revision it replaces.
  - The task's acceptance criteria and the contract's Acceptance, Invariants
    and Excluded parts stay identical.
  - Scope may change freely.
  - Verification clauses may be added or have their text edited. Every
    existing Verification clause id is required.
  - The direction may change.
- A Lead publication needs a rationale.
- A publication outside the bounds is refused with every violation named and
  no write. The refusal points to the existing `task_request_publication`
  workflow for human review and explains when a plan-change handoff can also
  be reviewed through `decision_ask` with `publication_handoff_id`.
- A Lead publication pins its base revision. If anyone publishes between the
  check and the write, it is refused as stale, so a Lead can never overwrite a
  human's newer Acceptance or Invariant edit.
- The human sees Lead publications afterwards. The morning summary gains a
  durable bucket of task revisions the Lead role published, each linked to its
  task. The revision history already names the publishing agent. The human
  corrects one by publishing another revision.
- `task_amend`'s description and the team prompt teach the new right and its
  bounds.

## Already landed

- `owner-publication-handoff` (archived in `031ea781`) supplies prepared
  publication by the task owner or human, handoff attention and wait routing,
  and the transaction that marks an open handoff stale when another revision
  is published. Direct Lead amendments use ordinary publication, including
  that existing staleness rule.
- `decision-bound-task-publication` (archived in `4ffad70f`) supplies review
  and approval of an eligible handoff in Plans. It requires a persisted plan
  and change on the handoff's task. For unlinked fix and correction tasks,
  the human can review prepared edits in the task's Publication handoff panel.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `team-tasks`: who may amend a task's direction now includes the plan's Lead
  role, for Kawai-created plan tasks, within the Lead bounds.
- `task-revision-publication`: `task_amend` rights extend to the Lead role.
  This adds the Lead bounds, the base-revision pin, the required rationale,
  and the refusal that points to the handoff.
- `plan-supervision`: the morning summary's plan buckets add task revisions
  published by the Lead role.

## Impact

- Server publication uses `src/server/team/TaskService.ts`, a new pure bounds
  module `src/shared/leadPublication.ts`, and plan lookup shared with
  `src/server/plans/decisions/decisionScope.ts`. Update the descriptions in
  `src/server/team/taskTools.ts` and `src/server/team/teamPrompt.ts`.
- The summary adds a window query on `team_task_revisions` and passes it through
  `src/server/team/planAttention.ts`, the workspace summary and
  `src/shared/teamWorkspace.ts` to
  `src/client/components/team/TeamMorningSummary.tsx`.
- The bucket reads existing revision rows filtered by an agent author on a
  task that Kawai created.
- Architecture docs include `docs/architecture/tasks.md` and
  `docs/architecture/team-page.md`.
- Agents with a fixed tool catalog see the new `task_amend` description only
  in a fresh session. The right itself applies to every call.
