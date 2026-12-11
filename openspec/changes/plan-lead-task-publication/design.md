# Design

## Context

The proposal explains the motivation and the delta specs define the behavior.

- The ordinary `task_amend` handler calls `TaskService.amend`, which calls
  `TaskService.publish` (`src/server/team/TaskService.ts`). The agent check
  requires `taskOwner(task) === actor.sessionId`. Kawai-created tasks
  (`creator.kind === 'system'`) have no owner.
- `decisionScope.ts` already resolves plan work for decision cards. A task
  with `planId` belongs to that plan. A `plan_fix_tasks` row maps a fix or
  correction task to its plan. `cardScope` recognizes both sources.
  `taskScope` resolves disputes for plan-linked tasks. `leadOf(plans, planId)`
  reads `leadGroup` from the current approved revision for `decision_record`.
- `TaskStore.publish` already refuses a stale `baseRevision` inside its write
  transaction ("Stale: revision N was published since …"). The ordinary agent
  amendment has no base pin today. Prepared publication and human draft
  publication already have one.
- Contracts are parsed into `ImplementationContract` (five parts, clauses
  with ids and Scope as globs in `src/shared/implementationContract.ts`). An
  omitted contract carries the previous one forward. The task's separate
  acceptance text is stored per revision and normalized with `emptyToNull`.
- Revision rows (`team_task_revisions`) record `author_kind` and
  `author_session`. The morning summary's plan buckets come from
  `planSummaryRows` in `src/server/team/planAttention.ts`.
- The `handoff_id` form goes to `TaskHandoffService.publish`, which checks
  the owner or human before replay. Its transaction and the stale-handoff
  hook landed in `owner-publication-handoff` (D3 and D4). The review path in
  `decision-bound-task-publication` uses the same prepared publisher as the
  human. See the proposal's list of landed work.

## Goals / Non-Goals

**Goals:**
- One authority check and one pure bounds check on the ordinary production
  publish path, with table-driven tests for both.
- No migration. The bounds can be read from existing rows, and the summary
  bucket is derived.

**Non-Goals:**
- Authority to publish a prepared handoff with `task_amend { handoff_id }`,
  its decision-card equivalent, and handoff attention routing.
- Changing who is shown as the owner of a task, or making the Lead an owner.
  `taskOwner`, transfers, status rights, and dispute rights stay as they are.
- Human-created tasks, even with a plan link.
- The diagnosis wait after **Amend the contract**. It clears on the task's
  next revision through the existing re-evaluation path.
- Undo. The human corrects a Lead publication by publishing a new revision.

## Decisions

### D1 — Authority for ordinary amendments

`TaskService.publish` resolves authority before writing. Human and task
owner publications use their existing authority. For an ordinary agent
amendment by a caller other than the task owner, a new `leadAuthority` check
requires all of the following.

- Kawai created the task (`creator.kind === 'system'`).
- Its plan is identified by `task.planId` if present, otherwise by its
  `plan_fix_tasks` row.
- The plan belongs to the team and its lifecycle is `open`.
- `leadOf(plans, planId)` is present and equals the calling session's group.

Use the existing owner-or-human refusal for unauthorized callers. If an
otherwise qualified caller's plan is closed, name its lifecycle in the
refusal. Use a new `planOfTask` helper in `decisionScope.ts` for shared plan
identity and reuse `leadOf` (the hazard "several readers disagreeing on
derived state"). Preserve the linked-task eligibility of `taskScope`, the
execution revision pin of linked decision cards, and the broader fix or
correction lookup in `cardScope`. The production `SessionMailbox`
(`src/server/team/sessionMailbox.ts`) already provides `TaskService` with
its plan store and session lookup.

Prepared publication goes through its own owner-or-human check in
`TaskHandoffService.publish`. An ordinary Lead publication goes through
`TaskStore.publish` with the usual finding re-map, notices and revision fact.
The existing handoff hook marks a pending open handoff for the task stale in
that transaction, with the normal requester wakeup when routable.

*Alternatives.* Making the Lead the owner when the execution creates the
task was rejected. It would also hand over status, dispute, and transfer
rights, and freeze one session as owner while the Lead role is a group. A
group flag (`canPublishUnownedTasks`) was rejected because it is not tied to
the plan the human approved.

*Why the current approved revision.* `decision_record` uses it. An execution
running on an older revision still answers to the Lead the human approved
most recently, and the scenario "Lead role read at call time" pins this.

### D2 — Bounds for the revision

`leadBoundsViolations(base, next)` is pure and SDK-independent (in
`src/shared/`, so the client can preview it later). It compares:

| Part | Rule | Violation names |
|---|---|---|
| task acceptance | `emptyToNull(next) === base`, or omitted | `acceptance criteria` |
| Acceptance | same ids, same order, same text | each added, removed, edited or moved A id |
| Invariants | same ids, same order, same text | each added, removed, edited or moved I id |
| Excluded | same ids, same order, same text | each added, removed, edited or moved X id |
| Verification | every base V id present (text free, new ids free) | each removed V id |
| Scope | free | — |
| direction | free (non-blank, as today) | — |

A contract supplied for a base revision without one counts every supplied A,
I, and X clause as added. The canonical rendering and hash keep clause order,
so moving a frozen clause changes contract identity. Return violations in
part order (acceptance criteria, A, I, V, X). Within each part use the base's
clause order, then report additions in the new clause order.

The refusal names every violation and points to `task_request_publication`
for human review. It also explains that the original requester of an
eligible notifying handoff on a persisted plan-change task can use
`decision_ask` with `publication_handoff_id` when it routes to the plan
owner. Preparing a handoff requires the group's existing permission to
author directions. Fix and correction tasks use the ordinary handoff panel
because those tasks have no persisted plan-change link.

*Alternative.* A hash comparison per part is simpler but cannot name the
violating clause. Naming it saves a round trip.

### D3 — Pin the base inside the write

For a Lead publication, `publish` reads the current revision `r` and
checks D2 against `r`. It then calls `store.publish` with `baseRevision: r`,
so the store's in-transaction stale check refuses if anything landed
between the read and the write. Without the pin, a Lead whose full contract
was diffed against revision 3 could overwrite the human's revision 4 edit to
A1, and the bounds would be bypassed.

Use the existing base inputs for task owner, human, and prepared publications.
The Lead pin comes from the server's read of the current revision.

### D4 — Rationale required

The Lead path checks the rationale after authority and before bounds. A
blank rationale produces a refusal before anything is written. Human and
prepared publication continue to use their existing rationale checks.

### D5 — Summary bucket derived from revision rows

A new server read, `leadRevisionsSince(teamId, since)`, selects the team's
revision rows where `author_kind = 'agent'`, the task's
`creator_kind = 'system'`, and `created_at >= since`. The filter follows the
existing authorship rules for Kawai-created tasks.

- Creation records revision 1 with Kawai as author.
- Prepared publication on one of these tasks is authored by the human,
  including **Approve and publish** in Plans.
- Apply and pause Adapt write through `TaskStore.publish` with the human as
  author (`src/server/plans/revisionControl/applyWrites.ts` and
  `src/server/plans/revisionControl/pauseResolve.ts`).

Feed those durable rows into `planSummaryRows` and `planSummaryItems`. The
`leadRevisions` bucket passes through `ChatSessionManager`, `workspaceRead`
and `workspaceSummary` to `MorningSummary` and `TeamMorningSummary.tsx`.
Each item has the label `Lead published revision <n> of "<task title>"` and
links to the task (`link.kind: 'task'`). The task's revision history identifies
the publishing session.

*Alternative.* A stored `authority` column on revisions is more explicit,
but it needs a migration, and nothing else would read it today.

### D6 — Teaching

- The `task_amend` description and task guidance in `teamPrompt.ts` teach
  ordinary Lead authority and bounds, the required rationale, and review via
  `task_request_publication`. Keep the existing rule for the `handoff_id`
  form distinct.
- Document publication in `docs/architecture/tasks.md` and the bucket in
  `docs/architecture/team-page.md`.

## Acceptance oracles

Drive R1–R12 through the production `task_amend` handler and R13 through
the existing human publish action. Use a real `TaskService` and exercise the
`SessionMailbox` composition for at least R1 and R3 (hazard M1). Vary each
authority input (hazard "a key input no fixture varies"). `L` is a session of
group `lead`. `*` means don't care.

| id | creator | plan link | plan state | plan Lead role | caller group | owner | outcome |
|---|---|---|---|---|---|---|---|
| R1 | Kawai | change of P | open | lead | lead | none | next revision with L as author and Lead bounds applied |
| R2 | Kawai | fix or correction row of P | open | lead | lead | none | next revision with L as author |
| R3 | Kawai | change of P | open | lead | senior-devs | none | refused (owner-or-human text) |
| R4 | Kawai | change of P | open | none | lead | none | refused |
| R5 | Kawai | change of P | open | change-leads | lead | none | refused |
| R6 | Kawai | change of P | completed | lead | lead | none | refused naming `completed` |
| R7 | Kawai | change of P | cancelled | lead | lead | none | refused naming `cancelled` |
| R8 | human | change of P | open | lead | lead | none | refused |
| R9 | Kawai | none, no fix row | — | — | lead | none | refused |
| R10 | agent A | change of P | open | lead | lead (not A) | A | refused naming A (owner path) |
| R11 | agent L | * | * | * | lead | L | owner publishes a contract change beyond the Lead bounds without a rationale |
| R12 | Kawai | change of P | open | lead | lead, rationale blank | none | refused asking for a rationale |
| R13 | Kawai | change of P | open | * | human (UI) | none | human publishes a contract change beyond the Lead bounds |

The `team-tasks` requirement "Tasks have an owner" excludes owners on
Kawai-created and human-created tasks. Task creation refuses links to
another team's plan. R9 is a defensive fixture lacking a task link or fix
association. In R5 also exercise the transition from R1 by approving a plan
revision with a different Lead group and then calling as the original Lead.

Bounds table, through the same tool on an R1 task. The base contract is
`A1 A2 | I1 | s/** | V1 V2 | X1`, and the base acceptance text is `ok`.

| id | edit | outcome |
|---|---|---|
| B1 | direction only, no contract | published, contract hash unchanged |
| B2 | Scope adds `t/**` | published |
| B3 | Scope removes `s/**`, adds `u/**` | published |
| B4 | V2 text changed | published |
| B5 | V3 added | published |
| B6 | V2 removed | refused: `V2` |
| B7 | A1 text changed | refused: `A1` |
| B8 | A3 added | refused: `A3` |
| B9 | I1 removed | refused: `I1` |
| B10 | X2 added | refused: `X2` |
| B11 | X1 removed | refused: `X1` |
| B12 | A1 and A2 swapped | refused: `A1`, `A2` |
| B13 | acceptance text `ok2` | refused: `acceptance criteria` |
| B14 | acceptance text `  ok  ` | published (normalizes equal) |
| B15 | A1 edited, V2 removed, X2 added | refused: `A1`, `V2`, `X2` in that order |
| B16 | base has no contract and a valid contract is supplied | refused naming its added A, I and X ids |
| B17 | B2 with `notify: true`, holder D | published and D gets one notice from L |

Every refusal row also asserts:
- no new revision row and no notice row;
- no revision-published fact;
- the same tool error envelope as R3's refusal (hazard "refusals missing the
  success envelope").

Exercise B17 with an open handoff. `task_amend { handoff_id }` by L is
refused and leaves the handoff open. L's successful ordinary amendment
then makes the handoff stale through the existing hook. The stale event
names that revision, and the hook queues the normal requester wakeup when
routable. The revision has no published-handoff association.

Stale table:

| id | sequence | outcome |
|---|---|---|
| S1 | L checks against r3, then the human publishes r4 (A1 changed) before L's write | L is refused stale naming r4, whose A1 is intact |
| S2 | S1, then L retries with r4's A1 | published as r5 |
| S3 | owner publishes without a base, concurrently with another publish | unchanged behavior: no stale refusal |

S1 uses a deterministic seam between the bounds check and `store.publish`
to publish r4. The refusal leaves only the human revision and its side
effects.

Summary table (`planSummaryRows` over a real store):

| id | rows in window | `leadRevisions` lists |
|---|---|---|
| Y1 | L publishes r2 of Kawai task T | r2 of T |
| Y2 | human publishes r3 of T | nothing new |
| Y3 | owner L publishes r2 of its own task U | nothing (creator not Kawai) |
| Y4 | r2 of T 25 h ago | nothing (outside window) |
| Y5 | a handoff by L published by the human from the task or Plans | nothing (author human) |

Run Y1 across a store reopen and read the same window for another team as
well. The item persists for its team and links to T.

Properties:

- **P1 (bounds soundness).** For a random base contract, an edit sequence
  drawn only from the allowed kinds yields no violations. Adding any one
  forbidden edit yields a violation naming the edited clause or acceptance
  text.
  - Allowed kinds: direction change, Scope add or remove, V text edit, V add.
  - Forbidden kinds: A, I, or X add, remove, or edit; V remove; acceptance
    text change.
  - Generator: seeded PRNG (`mulberry32(0x1ead)`), 1–6 clauses per part.
    Clause text comes from a fixed alphabet that includes spaces and
    backticks.
  - Seam: the pure `leadBoundsViolations`.
  - Count: 200 cases (`propertyCases(200)`).
  - The reference is the edit kind recorded by the generator, never the
    function's own output (hazard "a memo's parity oracle whose reference is
    the memo's own check").
- **P2 (rights isolation).** For an in-bounds edit, the R-table's allowed
  callers (R1, R2, R11 and R13) publish. Variants that violate an authority
  input or the Lead rationale requirement leave no revision.
  - Generator: the same PRNG, seed `0x1ead2`.
  - Count: 64 (`propertyCases(64)`).
  - Seam: the production task tool and human publication action over a real
    store. The reference outcomes come from the R table.
  - Includes a negative control: an always-allow mutant must fail it.

## Risks / Trade-offs

- [A Lead rewrites a Verification clause into something vacuous] → The
  rationale is required, every Lead publication is listed in the summary
  with its author, and reviewers still judge the result against the
  Acceptance clauses, which the Lead cannot touch. The human can publish a
  correcting revision.
- [A Lead widens Scope far beyond the change] → Scope controls where the
  writer may edit, not what is accepted. Acceptance and Invariants stay
  fixed, and the reviewer judges scope creep against them.
- [Wrong Lead after a plan revision changes `leadGroup`] → The Lead is read
  at call time from the current approved revision (scenario "Lead role read
  at call time"). There is no cached grant.
- [The derived summary filter goes wrong if a future path lets an agent
  author a Kawai task's revision] → Y5 and D5's list name the current paths.
  A future authoring path would need to preserve the inference or record
  the publication authority explicitly.
  The design note in `docs/architecture/tasks.md` records this.

## Migration Plan

No schema change and no backfill. Rollback is a code revert. Revisions
published under the right stay valid revisions.

## Implementation contract

### Acceptance

- A1: Rows R1–R12 hold through the production `task_amend` handler, including R1 and R3 through production composition. R13 holds through the human publish action.
- A2: Rows B1–B17 hold through `task_amend`, with every refusal row asserting no revision, notice, or revision-published fact. The B17 handoff regression preserves the existing prepared-publication refusal and stale transition.
- A3: Rows S1–S3 hold, with S1 driven by a deterministic seam between the bounds check and the store write.
- A4: Rows Y1–Y5 hold over `planSummaryRows` with a real task store, and the Team page summary renders the `leadRevisions` bucket with task links.
- A5: The `task_amend` description, task guidance in the team prompt, and `docs/architecture/tasks.md` state the Lead right and its bounds. `docs/architecture/team-page.md` describes the Lead publications bucket.

### Invariants

- I1: Owner, human, and prepared publications retain their existing authority, base revision and rationale rules.
- I2: Agent publication requires task ownership or a qualifying Lead-role member making an ordinary amendment. Kawai creates initial revisions and cannot amend them.
- I3: Ordinary decision cards and Lead publication share the task-plan lookup and the current approved Lead lookup. Dispute and publication-bound cards retain their existing eligibility checks.
- I4: No schema migration is added.

### Scope

- src/server/team/**
- src/server/chat/ChatSessionManager.ts
- src/server/plans/decisions/decisionScope.ts
- src/shared/leadPublication.ts
- src/shared/teamWorkspace.ts
- src/client/components/team/**
- docs/architecture/tasks.md
- docs/architecture/team-page.md
- src/server/__tests__/**
- src/shared/__tests__/**
- src/client/__tests__/**
- tests/e2e/chat-team-workspace.spec.ts
- tests/e2e/support/workspaceSeed.ts

### Verification

- V1: `bun run check` passes on the committed head.
- V2: P1 and P2 pass under `bun run check --full-properties`.
- V3: Mutants killed: (M-a) drop the creator check, killed by R8; (M-b) skip the Verification-removal rule, killed by B6; (M-c) drop the base pin, killed by S1; (M-d) compare parts as sets ignoring order, killed by B12; (M-e) filter the summary by author kind only, killed by Y3.
- V4: `openspec validate plan-lead-task-publication --strict` exits 0.

### Excluded

- X1: Changes to prepared-publication authority, decision-bound approval, or handoff attention routing.
- X2: Any change to task ownership, transfer, status, or dispute rights.
- X3: Human-created tasks, with or without a plan link.
- X4: Plan approval, execution manifests, Stop/Retry, and result acceptance.
