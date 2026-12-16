# Design

## Context

See proposal.md for the motivation; the delta specs define the behavior.
Line numbers below are at `origin/master` 0c8fbc1a.

- **Human-only paths today.** Each one refuses an agent on its first line:
  - `ValidationService.decide` (`src/server/plans/validation/ValidationService.ts`, 487 lines);
  - `PlanService.approve` (`src/server/plans/PlanService.ts`, 499 lines);
  - `ExecutionService.start` and `preview` (`src/server/plans/execution/ExecutionService.ts`, 434 lines).

  The first two files are at the 500-line limit, so new logic goes into
  new modules.
- **Replay comes first on every command path.** `decide` runs one
  transaction that looks up `decisionByCommand(planId, commandId)` and
  compares `{revision, kind, target, text, scope}` before it checks the
  target (`ValidationService.ts:128–145`). `approve` and Start go through
  `runPlanCommand` (`src/server/plans/planCommands.ts:73–81`), whose
  transaction replays by `eventByCommand` before the body runs. Approval's
  compared payload is `{command, revision, contentHash,
  expectedApprovedRevision}` (`PlanService.ts:275`), and Start's is
  `{command, revision, contentHash}` (`PlanService.ts:488–489`). Neither
  holds the actor or a rationale. Start awaits `gather` and
  `prepareStanding` before its transaction (`ExecutionService.ts:108–111`),
  and `revision-current` checks the requested revision against the current
  approved one only at commit (`startPreconditions.ts:87–95`). A replayed
  Start returns `priorExecution`: the newest execution whose seq-1
  revision row matches the revision and hash (`ExecutionService.ts:150–154`,
  `:215–223`; `executionsOf` is newest first, `executionStore.ts:129–130`).
  Start writes that seq-1 row with `commandId: null`
  (`ExecutionService.ts:138–142`). `one-execution` excludes only a running
  execution (`startPreconditions.ts:119–124`), so a stopped execution's
  revision can start again.
- **Standing targets.** `validationTarget` refuses a decision on a revision
  that is not `in_review` or `approved` (`validationAssess.ts:50–60`), while
  landing and supervision keep reading a running execution's revision until
  Apply moves it (`planComposition.ts:262–269`).
- **The Lead role.** `leadOf(plans, planId)` (`src/server/plans/decisions/decisionScope.ts:36`)
  reads `leadGroup` from the current approved revision. `decision_ask`
  compares it with `session.groupId`, and `plan-lead-task-publication` uses
  the same lookup for its Lead right.
- **Validation decisions.** `plan_validation_decisions` records
  `actor_kind`, always `'human'` (`validationStore.ts` `insertDecision`),
  and no session. Readiness (`validationReadiness`, `carriedConditionsOf`
  in `src/shared/planValidation.ts`) checks only that a decision exists for
  a target (`targeted`, `answered`, `accepted`). The spec already says a
  later decision on the same target supersedes the earlier one, but no
  decision kind can undo one.
- **Ordering.** `ValidationStore.assessments` and `decisions` return one
  revision's rows `ORDER BY created_at, rowid`. The pure readers sort by
  `created_at` with a stable sort and rely on that input order to break
  ties (`planValidation.ts:302–306`, `:345–349`). Both tables are rowid
  tables and append-only, so rowid follows insertion order.
- **Readers of a revision's records.** `store.assessments` and
  `store.decisions` are called at these sites:
  - `ValidationService.ts:172` (decision target check, assessments only),
    `:266–267` (`validationGet`), `:325–326` (`validate`), and `:477–478`
    (`standing`, the approval and Start `validation-current` input);
  - `validationDetail.ts:51–52`;
  - `planComposition.ts:265–266` (`conditionsOf`, which keeps only
    unresolved `acceptance` conditions for landing and supervision,
    `:267–269`).

  The dry run (`dryRunScope`, `ValidationService.ts:369–397`) passes
  `assessments: []` and `decisions: []`. The main spec says a dry run is
  computed "as if the draft were submitted".
- **Submission dedupe.** `PlanService.submit` returns an existing
  standing revision with the same hash before inserting
  (`PlanService.ts:247–249`).
- **Report warnings.** The report's own warnings come from three checks:
  same-capability overlap, `change-claimed-elsewhere`, and `profiles-known`
  for a profile that is not shared (`validationChecks.ts`). The strategy
  impact check is an error, which only the owner's impact decision clears.
- **Revision rows.** `plan_revisions` has no base column. Its hash covers
  `{content, pin}` only, so a new column changes no hash.
- **Event actors.** `recordExecutionEvent` takes an actor of `human` or
  `system` (`PlanService.ts:341`). `PlanActor` already has an agent form.
- **Migrations.** The registry ends at version 36
  (`provider-cooldown-recovery`, `providerCooldownRecoveryMigration.ts:6`);
  23 is `task-contracts` (`taskContractSchema.ts:23`). `checkMigrations`
  refuses a non-dense registry before any write
  (`migrations.ts:220–224`), and `migrateSchema` refuses a database newer
  than the build, naming the newest good pre-migration backup
  (`migrations.ts:301–315`).
- **The morning summary.** `planSummaryRows` and `planSummaryItems`
  (`src/server/team/planAttention.ts`) already carry the `leadRevisions`
  bucket from `plan-lead-task-publication`.
- **Specs that say "only the human".** `plans` ("A plan is a durable,
  team-scoped record": "only approver"; "Agents read and propose plans"),
  `plan-approval` ("Only the human approves", "Approval binds an exact
  revision and content hash", "Approval is idempotent by command id"),
  `plan-alignment` ("Alignment is assessed against the pinned strategy"),
  `plan-validation` (questions and decisions, the input hash, dry runs,
  tools), `plan-execution` ("Only the human starts an execution"), and the
  active `resolve-carried-conditions` delta's scenario "Agents cannot
  resolve a start or acceptance condition".

## Goals / Non-Goals

**Goals:**
- One pure delegation module in `src/shared/` (normalization, the
  operational diff, the domain rules, the effective decision), so the
  client can preview it later.
- Authority inputs that are immutable content or read at commit (AU), so
  no pre-read can grant a Lead write.
- One chain-aware reader of a revision's records, used by every reader in
  the list above and by the dry run.
- No change for a plan without `delegate`: its hashes, readiness, replay
  payloads, and refusals are unchanged, apart from the two exceptions in I1.

**Non-Goals:**
- Delegation before the first approval: the first revision always needs the
  human.
- Stop, Retry, Apply, holds, pause, promotion, plan close, and strategy
  impact dispositions by the Lead.
- Kawai resolving conditions by itself, for example "plan X completed".
  That is a possible later change. Here a person or the Lead judges the
  evidence.
- A group-file right. Delegation lives in approved content, as the owner
  chose.
- Re-tagging stored items. A domain is fixed at creation. A wrong tag is
  corrected by the owner's revoke plus a new item.

## Owner choices still open

The Lead agrees with each; the owner has not ruled:
1. D4: inheritance recorded by a migration (`plan_revisions.inherits_from`).
2. D6: no Lead-group alignment assessments on a delegating plan, under any
   switch (widened in fix round 1 from `deliveryDecisions` only, F2).
3. D5: added `dependsOn` edges count as operational.
4. No delegation before the first approval.
5. New in fix round 1: a Lead write is refused when the owner decided the
   same target anywhere in the revision's inheritance family (D3), not only
   on the revision itself or its ancestors.
6. New in fix round 1: a resend of a settled Lead command replays its
   recorded outcome even after the delegation, the revision, or the owner's
   decision has changed since (D6–D8), as the human's commands do today.
7. New in fix round 2, narrowed in round 3: the owner may decide and
   revoke on a superseded revision while a running execution reads it, when
   that revision's content delegates or its view holds a Lead decision (OR,
   D3). Plans that never delegated keep the base refusal; extending OR to
   every plan is a possible follow-up.

## Decisions

### D1 — `delegate` in plan content

`PlanContent.delegate?: { deliveryDecisions?: true; operationalRevisions?: true; start?: true }`.

- **Normalization.** Normalization keeps only `true` switches. It omits the
  field when none is on, never writing `{}` or `false`, so earlier revisions
  keep their canonical form and hash. This is the rule `leadGroup` and
  `fixes` follow.
- **Structure.** `planStructureErrors` refuses a `delegate` without a
  `leadGroup` and names it.
- **The single reader.** `delegationOf(plans, planId)` sits beside `leadOf`.
  It returns `{ revision, lead, delegate }` from the current approved
  revision, or null. Nothing caches a grant.

**Invariant AU (authority inputs).** Every input to a Lead write's authority
is either the immutable content of a named revision or read inside the
committing transaction, by the new check or by a base in-transaction check.
A check before the pre-reads is advisory: it only saves work. A grant counts
only while its revision is the plan's current approved revision at commit.

| Path | Input | Source at commit |
|---|---|---|
| decide (D6) | the grant | `delegationOf`, read in `decide`'s transaction (new; L24) |
| decide | plan open, target revision standing | `validationTarget` in the same transaction (base, `ValidationService.ts:137`) |
| decide | owner decisions in the family, the effective decision | read in the same transaction (new; L22, L23) |
| assess (D6) | the grant | `delegationOf`, read in the assessment transaction (new; L20d) |
| publish (D7) | the grant | the content of `inherits_from(N)`, immutable |
| publish | that base is still current | base `approved-revision-unchanged` with `expectedApprovedRevision = inherits_from(N)` (`planPreconditions.ts:99–102`, a strict equality; tests `planPreconditions.test.ts` › `approved-revision-unchanged fails alone for a stale expectation`, `planApproval.test.ts` › `the partial unique index refuses a second approval the stale check missed`; new P11) |
| publish | N in review, plan open | base `revision-in-review`, `plan-open` |
| Start (D8) | the grant | the requested revision's content, immutable |
| Start | the requested revision is current, plan open | base `revision-current`, `plan-open` in Start's transaction (`startPreconditions.ts:81–95`; test `startPreconditions.test.ts` › `revision-current: missing, stale hash, and not the approved revision`) |

*Alternatives.* A per-plan switch set by a human command outside content was
rejected, because it would not be pinned to what the owner approved. A
group-file flag was rejected for the same reason.

### D2 — Domains on assessment items

The `plan_assess` input takes `domain: 'product' | 'delivery'` on each
question, finding, and condition. It is stored inside `payload_json`, so no
column is needed. The pure `itemDomain(row, index?)` returns `product`
when the value is missing or unknown.

Report warnings come from the report's own checks. `warningDomain(key)`
returns `delivery` for a check warning and the finding's domain for
`finding:<id>`. The owner's form gets the same field.

### D3 — Owner precedence, and `revoke`

**Invariant OP (owner precedence).** For every revision `R` and target `T`,
no decision by the Lead role outranks an owner decision on `T` that `R`
reads, whatever its recency. Only a newer owner decision changes an owner
decision.

Definitions:
- `chain(R)` is `R`, `inherits_from(R)`, and so on (D4).
- The view `V(R)` is every assessment and decision recorded on a revision
  of `chain(R)`, in the total order of D4.
- `family(W)` is `chain(W)` plus every revision whose chain contains `W`.
  For any `X` whose view reads a decision written on `W`, `chain(X)` lies
  inside `family(W)`, because a chain is linear: its members above `W`
  inherit from `W`, and those below are `W`'s ancestors.

Two rules follow from OP, and nothing else decides a target:
- **Effective decision (reader).** `effectiveDecision(view, T)` is the
  newest owner decision on `T` in the view when one exists, else the newest
  Lead decision on `T`, else none. A target is decided when its effective
  decision exists and is not a `revoke`. `answered`, `accepted`,
  `targeted`, the alignment rule, and `validationCarried` all go through
  this one function, which covers the hazard "several readers disagreeing
  on derived state". Within one actor class the newest wins, as the spec
  already says.
- **Authorization (writer).** A Lead decision on `T` written on `W` is
  refused when any owner decision on `T` (any kind, `revoke` included) is
  recorded on a revision of `family(W)`. With the reader rule alone, such a
  row could not change any view. The refusal keeps the record honest, so a
  Lead row never sits after an owner decision it cannot override.

**`revoke`.** The new kind is owner-only, with a rationale, and aimed at a
target whose effective decision in the revision's view exists and is not a
`revoke`.

**Where a decision acts.** A decision written on `W` reaches the views that
read `W`: `W` and every revision inheriting from it.

**Invariant OR (owner reach).** Whatever the Lead role did to a running
execution's revision `R`, the owner can still decide on `R`. The Lead can
touch `R` in two ways only, by the grant sources of D1's AU table:
- it supersedes `R` by publishing an operational revision, which needs
  `R`'s own content to delegate (`R` is the inherited base);
- it decides a target that `V(R)` reads, which leaves a Lead decision in
  `V(R)`. Such a decision may sit on an `R` whose content does not delegate:
  the Lead decided on `R` while `R` was in review under a delegating
  current revision.

So the allowance applies exactly when `R`'s content carries any `delegate`
switch or `V(R)` holds a Lead decision. Then an owner decision (any kind,
`revoke` included) may target a superseded `R` that is the current
revision of a running execution of the plan, the revision landing and
supervision read until Apply moves it. `validationTarget` gains this
owner-only allowance, read in the decision's transaction. Otherwise the
base standing-target refusal holds, so a plan that never delegated is
unchanged (I1, R12d). This predicate is the Lead's "the running revision's
content delegates" widened by the second way, which that predicate alone
misses (R12c). The Lead keeps the standing guard (D6 step 4), so a Lead
publication can't leave a running execution's Lead resolution beyond the
owner's reach (R12).

**What a revoke reaches.** A revoke changes reports only through
revalidation. Landing and supervision read decisions live, so revoking an
acceptance-condition resolution holds the change again at once.

### D4 — Inheritance

- **Submission.** `PlanService.submit` evaluates `inheritanceOf(approved,
  candidate, pin)` from the new pure `planDelegation.ts` inside its
  transaction and writes `plan_revisions.inherits_from` (the migration
  below).
- **The rule.** A candidate inherits from the current approved revision
  `A` when all three hold:
  - `A` delegates `operationalRevisions`;
  - the pins are equal (both null, or the same strategy id, revision, and
    hash);
  - `operationalDiff(A.content, N.content)` is empty.
- **Dedupe.** The existing hash dedupe runs first and is unchanged: a
  deduped submission returns the standing revision with its recorded
  `inherits_from`.
- **One reader with a total order.** `ValidationStore.records(planId,
  revision)` returns `{ assessments, decisions }` for `chain(revision)`
  from one query per table, `WHERE plan_id = ? AND revision IN (<chain>)
  ORDER BY created_at, rowid`. That is a total order across the chain:
  equal timestamps fall back to insertion order whatever revision a row
  belongs to. The pure readers keep their stable sort, so the input order
  decides ties. Concatenating per-revision lists is not allowed. The chain
  ends because `inherits_from < revision`.
- **Every reader.** Every site listed in Context moves to `records`,
  including `conditionsOf` in `planComposition.ts`. The dry run reads
  the view submission would give (D4a). The decision target check accepts targets
  anywhere in the chain.
- **Hashing.** The validation input hash's record ids cover the whole view,
  so a decision or assessment recorded on an ancestor after a descendant's
  report makes that report out of date.
- **Effective assessment.** The newest alignment assessment of the view in
  this order is effective, so an assessment written on `N` after an
  inherited one replaces it, and a later assessment on a still-approved
  ancestor replaces `N`'s older one.

*Why record it.* Deriving the base at read time from "the current approved
revision" breaks once `N` is itself approved: the base would become `N`, the
inputs would change, and the report would go out of date at Start.

*Alternative.* Copying rows into `N` was rejected. It duplicates authorship
and needs a copy at a moment approval has not reached yet.

### D4a — Dry runs read what validating the submission would read

**Invariant DR.** A dry run reads the same records that validating its
submission would read.
- When the draft's hash equals a standing revision `S` (the dedupe path,
  `PlanService.ts:247–249`), submission returns `S`, so the dry run reads
  `V(S)`: `S`'s own assessments and decisions and its inherited ones.
- Otherwise submission creates a revision with no records of its own, so
  the dry run reads `V(base)` for the predicted base
  `inheritanceOf(current approved, draft, pin)`, with the pin the dry run
  already computes, or no records when there is no base.

A plan without `delegate` never inherits, so a fresh draft's dry run keeps
empty records. A deduped draft's dry run now reads `S`'s own records, on
every plan (I1's one exception, W5). A dry run still never stores a
revision, a report, or an event, and never satisfies a gate.

### D5 — The operational diff

`operationalDiff(base, next): string[]` is pure and SDK-independent. It
compares normalized content and returns violation names in this fixed
order:

| Part | Rule | Violation name |
|---|---|---|
| goal, successCriteria, nonGoals, approach, alignment | equal | the field name |
| change list | same names in the same order | `changes` |
| per change: acceptance, fixes | equal | `changes[<name>].acceptance`, `changes[<name>].fixes` |
| per change: dependsOn | `next` contains every edge of `base` | `changes[<name>].dependsOn` |
| per change: extraChecks | every base check present by name, with equal description and command; new names free; order free | `changes[<name>].extraChecks` |
| per change: group, reviewGroup, guidance | free | — |
| acceptanceRules | equal | `acceptanceRules` |
| plan extraChecks | as for per-change checks | `extraChecks` |
| landing, leadGroup, delegate | equal | the field name |
| roles, plan reviewGroup | free | — |

The pin is compared outside content (D4) and adds `pin`.

Added `dependsOn` edges are operational because they only tighten order: they
are how the Lead clears a conflict error. Save still refuses cycles.

### D6 — Lead decisions (`plan_validation_decide`)

The new module `src/server/plans/validation/leadDecisions.ts` handles the
tool in three phases.

**Identity (before the transaction).** Resolve the caller's team and
session, find the plan in the team (else not found), and require a
non-blank command id.

**Replay (first in the transaction).** Look up `decisionByCommand(plan,
commandId)`. The compared payload is the human's `{revision, kind, target,
text, scope}` plus `actor: {kind: 'agent', sessionId}`. Human decisions keep
their payload without `actor`, which compares as null, so a human's
command id reused by the Lead, or the Lead's reused by the human or by
another Lead session, is refused naming `actor`. A match returns the
recorded decision with `replayed: true` and the target's current effective
decision, and writes nothing, even if the delegation, the revision, or the
owner's decision has changed since.

**Authority and target (same transaction, fresh writes only)**, in order:
1. The plan is `open`.
2. `delegationOf` names the caller's group and delegates
   `deliveryDecisions`.
3. The kind is `answer`, `accept-warning`, or `resolve-condition`.
4. The target revision is `in_review` or the current approved revision
   (the standing guard; the owner's allowance of D3 does not apply).
5. The target resolves in the chain, using the existing target check.
6. The item's domain is `delivery`.
7. The author is not in the Lead group: a human author or no author passes,
   an agent author's `session.groupId` must differ, and an unknown session
   is refused.
8. No owner decision on the target in `family(target revision)` (D3).
9. The rationale is not blank.

The row is written through `decide`'s insert with `actor_kind = 'agent'`
and `actor_session`. `decide` keeps its human check first for every other
caller.

**Lead-group alignment assessments.** `plan_assess` refuses an alignment
assessment from a session of the Lead group while the current approved
revision carries any `delegate` switch. The check runs in the assessment's
existing transaction, beside the existing alignment checks. Every grant
lets the Lead act on the result of an assessment: deciding conditions,
publishing a revision whose readiness the assessment sets, or starting past
`start-conditions-resolved`. So no grant lets the decider write the
assessment. Questions and warning findings from the Lead group stay allowed.

### D7 — Operational publication (`plan_publish_operational`)

The new module `src/server/plans/delegation/operationalPublication.ts`
reaches `PlanService.approve` through a new internal agent-authority entry
that shares its transaction.

- **Identity.** Team, session, plan in team, and a non-blank command id.
- **Grant (fresh writes; immutable inputs).** The rationale is not blank,
  `N.inherits_from` is set, and the content of that base revision names the
  caller's group as `leadGroup` and delegates `operationalRevisions`. When
  `N` inherits nothing, the refusal names each `operationalDiff` violation
  against the current approved revision. These inputs never change, so
  checking them before the pre-reads is enough. A recorded command id skips
  them and goes straight to the transaction.
- **Replay (first in the transaction, `runPlanCommand`).** The compared
  payload is `{command: 'approve', revision, contentHash,
  expectedApprovedRevision, rationale, actor: {kind: 'agent', sessionId}}`.
  `expectedApprovedRevision` is `N.inherits_from`. The human's approve
  payload is unchanged.
- **Currency (same transaction, base checks).** Every approval precondition
  runs as for the human. With `expectedApprovedRevision = N.inherits_from`,
  the base `approved-revision-unchanged` refuses at commit unless the base
  that holds the grant is still the current approved revision (AU, P2,
  P11). `revision-in-review` and `plan-open` cover the rest. The `approved`
  event records the agent actor, and its payload records the rationale.

### D8 — Lead Start (`plan_start`)

`ExecutionService.start` and `preview` take an `ExecutionCaller` of
`{ kind: 'lead', team, sessionId, groupId }`, built by the tool handler from
the session.

- **Grant (fresh writes; immutable input).** The requested revision's
  content must name the caller's group as `leadGroup` and delegate `start`.
  It is read from that revision, never from `delegationOf`, before the
  pre-reads; a refusal runs no pre-read. A recorded command id skips it.
- **Replay (first in the transaction).** Start's compared payload gains
  `actor: {kind: 'agent', sessionId}` for the Lead. The human's payload is
  unchanged.
- **Currency (same transaction, base checks).** `revision-current` and
  `plan-open` run in Start's transaction, so the grant counts only if its
  revision is current at commit (AU). No new check is added. Then every
  other Start precondition runs.

`recordExecutionEvent` gains an agent actor.

**Invariant SL (Start link).** A replayed Start recorded after this change
returns the execution its own command created, for the human and the Lead
alike. Start writes its command
id into the seq-1 row's `command_id`, which is null today and is not read by
Apply's `byCommand`, because a plan's command ids are unique across its
events. `priorExecution` selects the execution whose seq-1 `command_id`
equals the resent id. Only when no seq-1 row carries that id does it fall
back to the base lookup, restricted to seq-1 rows whose `command_id` is null
(executions started before this change). The link is a replay key, so the
change adds its recovery-matrix row (task 4.3, S5c).

SL holds only for Starts recorded after this change. A legacy Start's replay
applies the base lookup to legacy executions only: the newest execution at
its revision and hash whose seq-1 `command_id` is null. A linked execution is
therefore never another command's replay, even when it shares the legacy
Start's revision and hash (S5g). Among several legacy executions the result
is not the command's own when the same revision was started again before the
upgrade (S5f), as in the base. No backfill pairs events with executions: a replay
answers a lost reply, and a reply lost before an upgrade is not resent after
it. Refusing an ambiguous legacy replay would change base behavior further.

### D9 — Visibility and the summary

`leadPlanActionsSince(teamId, since)` reads three sources:
- validation decisions with `actor_kind = 'agent'`;
- `approved` events with an agent actor;
- `execution-started` events with an agent actor.

The result feeds a `leadPlanActions` bucket through the same path as
`leadRevisions`. Each item is labelled `Lead <session> <action> on "<plan>"`
and links to the plan.

The Plans view shows:
- the `delegate` switches in the plan detail and editor;
- each item's domain;
- the decider of every effective decision, and the source revision of
  inherited rows;
- **Revoke** on any effective decision that is not a revoke, including on
  the superseded revision a running execution reads (OR).

These sit in `PlanValidationSection.tsx` after `resolve-carried-conditions`
lands.

### D10 — Teaching

The plan note in `teamPrompt.ts` covers:
- the three rights, read from approved content;
- tagging items honestly;
- no alignment assessments from the Lead on delegating plans;
- `decision_ask` for product blockers;
- that Stop and Retry stay human-only.

`docs/architecture/plans.md` (validation, agent tools, approval bullets),
`plan-execution.md` (Start), and `team-page.md` (the bucket) follow.

## Acceptance oracles

`L` is a session of group `lead`. `L2` is another `lead` session. `V` is a
reviewer session. `*` means don't care. Drive the G, L, P, S, and W rows
through the production tool handlers over the composed services
(`composePlanServices`), never a hand-built harness (hazard M1). Every
refusal row asserts that nothing was written, with the same tool error
envelope as the first refusal row of its table (hazard "refusals missing the
success envelope"). Race rows hold a pre-read through an injected seam of
the composed service, commit the interleaved write, then resume.

**Delegation read (G).** Approved revision `A`, in-review revision `N`:

| id | A.leadGroup | A.delegate | N.delegate | caller | outcome |
|---|---|---|---|---|---|
| G1 | lead | all three | * | L | each Lead path is past authority |
| G2 | lead | none | all three | L | every Lead path refused: no delegation (Start names A) |
| G3 | none | — | * | L | refused: no Lead role |
| G4 | change-leads | all three | * | L | refused: not the Lead role |
| G5 | — (no approved) | — | all three | L | decide and publish refused: no delegation; Start (names N) refused: `revision-current` (D8); nothing written |

Structure check S-rows: `delegate` with no `leadGroup` is refused at save.
`{start: false}` normalizes to absent, and the hash equals the hash without
the field.

**Lead decisions (L).** The plan is open, `A` delegates `deliveryDecisions`,
the target is `N`, which inherits from `A`, and the rationale is given unless
stated otherwise:

| id | kind | item | domain | author | prior decisions | outcome |
|---|---|---|---|---|---|---|
| L1 | resolve-condition (start) | V's condition | delivery | V | none | recorded, actor L |
| L2 | accept-warning | overlap check warning | delivery (check) | none | none | recorded |
| L3 | answer | owner's question | delivery | human | none | recorded |
| L4 | resolve-condition (acceptance) on current approved A | V's condition | delivery | V | none | recorded |
| L5 | answer | V's question | product | V | none | refused naming `product` |
| L6 | answer | V's question | (missing) | V | none | refused naming `product` |
| L7 | accept-warning | L2's finding | delivery | L2 | none | refused: author rule |
| L8 | accept-warning | L's own finding | delivery | L | none | refused: author rule |
| L9 | accept-warning | finding by a deleted session | delivery | unknown | none | refused: author rule |
| L10 | resolve-condition | V's condition | delivery | V | owner resolved on N | refused: owner decided |
| L11 | resolve-condition | V's condition | delivery | V | owner revoked on N | refused: owner decided |
| L12 | resolve-condition | V's condition | delivery | V | L2 resolved | recorded (supersedes) |
| L13 | alignment-exception / authorize-exploration / revoke | * | * | * | * | refused: owner kind |
| L14 | resolve-condition, blank rationale | V's condition | delivery | V | none | refused: rationale |
| L15 | any, target on superseded revision | * | delivery | V | none | refused: revision |
| L16 | any, plan completed | * | delivery | V | none | refused naming `completed` |
| L17 | resolve-condition, caller in `senior-devs` | V's condition | delivery | V | none | refused: not the Lead role |
| L19 | L1, another team's plan id | — | — | — | — | not found |
| L22 | resolve-condition on A, fresh command id | A's V condition | delivery | V | L resolved on A, then owner revoked on N | refused: owner decided; N still reads the condition unresolved |
| L23 | resolve-condition on A | A's V condition | delivery | V | owner resolved on N | refused: owner decided; N's effective decision is the owner's |
| L24 | resolve-condition on N, race: the call is held at its team resolution (before the transaction), the human approves A2 without `deliveryDecisions`, resume | V's condition | delivery | V | none | refused: no delegation, no row |

L22 is the F1 sequence: the old text let D3's newest-wins read L's second
row as effective on `N`. L23 is its owner-decision variant.

**Replay of Lead decisions (LR).** Under L1's setup:

| id | situation | outcome |
|---|---|---|
| L18 | L1 resent, same id and payload | replay, one row |
| L18a | L1's reply lost, the owner revokes on N, L resends L1 | replay returns L1's row and the effective revoke, no row; N reads unresolved |
| L18b | L1's reply lost, the owner approves A2 without delegation, L resends L1 | replay, no row |
| L18c | L1's id resent with another rationale | refused naming `text` |
| L18d | L1's id resent by L2 | refused naming `actor` |
| L18e | L reuses the id of an owner decision with the owner's payload | refused naming `actor` |

**Lead assessments (LA).** `V`'s newest assessment on `A` is
`aligned-with-conditions` with an unresolved product start condition:

| id | A.delegate | caller | outcome |
|---|---|---|---|
| L20 | deliveryDecisions | L, `aligned` on N | refused, nothing written |
| L20a | start only | L, `aligned` on A | refused; a following Lead Start is refused `start-conditions-resolved` |
| L20b | operationalRevisions only | L, `aligned` on inheriting N | refused; N's report keeps the condition |
| L20c | all three | L, question and finding | recorded |
| L20d | none at the call; race: the assessment is held at its team resolution, the human approves A2 delegating `start`, resume | L, `aligned` on A2 | refused, nothing written |
| L21 | none | L, `aligned` | recorded (unchanged) |

L20a is the F2 sequence: the old text let the Lead append `aligned`,
revalidate, and Start.

**Effective decision (R)**, pure over decision sequences on one target and
one view:

| id | sequence | decided |
|---|---|---|
| R1 | — | no |
| R2 | owner accept | yes |
| R3 | L accept | yes |
| R4 | owner accept, owner revoke | no |
| R5 | L accept, owner revoke | no |
| R6 | owner accept, owner revoke, owner accept | yes |
| R7 | owner revoke on an undecided target | refused by the service, nothing written |
| R8 | R5 on an acceptance condition of a running change | the change is held on `condition` again without revalidation |
| R12 | an execution of A runs; L resolves its delivery acceptance condition on A; L publishes inheriting N, so A is superseded; the owner revokes on A from the Plans view's decision action | the revoke is recorded on A, and A's change is held on `condition` without Apply or revalidation |
| R12a | the owner decides on a superseded revision that no running execution reads | refused: revision, nothing written |
| R12b | L decides on R12's superseded A | refused: revision (the standing guard) |
| R12c | A delegates `deliveryDecisions`; L resolves an acceptance condition on in-review B, whose content has no `delegate`; the human approves and starts B, then approves C; the owner revokes on B | the revoke is recorded, and B's change is held on `condition` without Apply |
| R12d | no revision delegates; the human starts A with an unresolved acceptance condition and approves B without Apply; the owner resolves the condition on A | refused: revision, nothing written; A's change stays held |

R12d is the F13 sequence: the round-2 text let the owner's resolution through
on a plan without delegation and released the hold.
| R9 | owner revoke, then a newer L accept (written past the service) | no |
| R10 | owner accept on A, newer L2 accept on N, view of N | yes, effective decision is the owner's |
| R11 | L accept, L2 accept | yes, effective decision is L2's |

**Operational diff (O)**, pure, base `B`:

| id | edit | result |
|---|---|---|
| O1 | role profiles changed to `[]` | [] |
| O2 | role group added | [] |
| O3 | change group changed | [] |
| O4 | change reviewGroup set | [] |
| O5 | plan reviewGroup changed | [] |
| O6 | guidance changed | [] |
| O7 | dependsOn edge added | [] |
| O8 | plan check added; change check added | [] |
| O9 | dependsOn edge removed | `changes[x].dependsOn` |
| O10 | plan check removed | `extraChecks` |
| O11 | check command edited | `extraChecks` |
| O12 | goal edited | `goal` |
| O13 | change added | `changes` |
| O14 | changes reordered | `changes` |
| O15 | change acceptance edited | `changes[x].acceptance` |
| O16 | fixes edited | `changes[x].fixes` |
| O17 | landing changed | `landing` |
| O18 | leadGroup changed | `leadGroup` |
| O19 | delegate changed | `delegate` |
| O20 | goal, landing, and a removed check | `goal`, `extraChecks`, `landing` in table order |

**Inheritance (H)**, through `plan_submit_for_review`:

| id | current approved | pin | diff | inherits_from |
|---|---|---|---|---|
| H1 | A delegates operationalRevisions | equal | O1 | A |
| H2 | A without it | equal | O1 | none |
| H3 | A delegates | strategy moved since A | O1 | none |
| H4 | A delegates | equal | O12 | none |
| H5 | none | — | — | none |
| H6 | A delegates, A inherits from A0 | equal | O1 | A, and readiness reads N, A, and A0 |
| H7 | H1 submitted by the human | equal | O1 | A |

**Chain order (T)**, through validation, `plan_validation_get`, and
`conditionsOf` on H6's chain, with timestamps fixed by the test clock:

| id | rows at one `created_at` | effective |
|---|---|---|
| T1 | A's assessment `a` inserted, then N's assessment `n` with other carried conditions | `n`: the report, the detail, and the live conditions all name `n`'s conditions |
| T2 | N's `n` inserted, then a new assessment `a2` on still-approved A | `a2` in all three readers |
| T3 | the owner resolves `c1` on A, then revokes it on N, both at one `created_at`, the revoke inserted last; an execution of N runs | `c1` unresolved: N's report carries it unresolved, and landing holds the change on it |
| T3a | the owner resolves `c1` on A, revokes it on A, then resolves it again on N, the last two at one `created_at` | `c1` resolved: the report counts it resolved, and landing does not hold |
| T3b | L resolves `c1` on A, then L2 resolves it on N, at one `created_at` | `plan_validation_get` names L2 as `c1`'s decider |

T1 is the F9 sequence: concatenating N's rows, then A's, under the stable
sort picks `a`. T3 and T3a give the gate readers (readiness and landing)
tied inputs whose effective states differ, so a reader that breaks the tie
the other way changes the gate outcome. The old T3 resolved the condition
both ways and could not tell. T3b reads the winning actor where it is
shown, in the detail's decider (D9).

**Readers agree (C)**. On H6's chain, `V`'s assessment on `A0` is
`aligned-with-conditions` with a delivery `start` condition `c0` and a
delivery `acceptance` condition `c1`. L resolves `c0` on `N`:
- C1: `N`'s report counts `c0` resolved and carries `c1` unresolved.
- C2: after `N` is approved, Start's `start-conditions-resolved` passes.
- C3: after a Start of `N`, landing and supervision hold its change on
  `condition`, naming `c1`, and both list exactly C1's unresolved
  acceptance conditions.
- C3a: L resolves `c1` on `N`. Landing releases the change and the
  supervision wait clears, with no new report.
- C3b: the owner revokes that resolution on `N`. The change is held again.
- C4: `plan_validation_get` lists A0's rows with their source revision.
- C5: before `N`'s approval, with `N`'s report stored and current, the
  owner records a decision on `A`. `N`'s standing turns Out of date, naming
  assessments or decisions.

**Dry run (W)**, through `plan_validate` with `draft_id`:
- W1: H1's roles-only draft over `A`, whose only alignment assessment is
  `aligned`. The dry run's alignment passes. Submitting the unchanged draft
  and validating it gives the same readiness, alignment, and carried
  conditions. Neither the dry run nor its predicted base stores a
  revision, a report, or an event.
- W2: `A` is `aligned` and delegates `operationalRevisions`. The standing
  inheriting `N` carries a reviewer's unanswered mandatory question. A
  draft with `N`'s hash dry-runs as not ready, naming that question, the
  same as validating `N`, which is what submitting the draft returns.
  Neither stores anything.
- W3: H2's draft (no delegation). The dry run reports alignment not
  assessed, as on the base.
- W4: H4's goal-edited draft. The dry run reports not assessed.
- W5: a plan without `delegate`. A draft with the hash of standing `S`,
  which carries an unanswered mandatory question, dry-runs as not ready,
  naming it (I1's exception; the base returned no records).

W1 is the F8 sequence of round 1: the old dry run returned not assessed. W2
is round 2's: reading `V(S.inherits_from)` dropped `N`'s question and
reported ready.

**Operational publication (P)**:

| id | situation | outcome |
|---|---|---|
| P1 | L publishes N (H1), report current and ready | N approved, A superseded, event actor L with rationale |
| P2 | the human approved A' after N's submission | refused `approved-revision-unchanged`, naming the base |
| P3 | N inherits nothing (O20) | refused naming `goal`, `extraChecks`, `landing` |
| P4 | caller V | refused: not the Lead role |
| P5 | N's report out of date | refused `validation-current` |
| P6 | blank rationale | refused: rationale |
| P7 | wrong content hash | refused `hash-matches` |
| P8 | P1 resent after success, N now current | replay, one event |
| P8a | P1's id resent with another rationale | refused naming `rationale` |
| P8b | P1's id resent by L2 | refused naming `actor` |
| P8c | the human approves under P1's id with P1's revision, hash, and expected revision | refused naming `rationale` (the first field only the Lead's payload holds) |
| P8d | P1's reply lost, the human approves A2, L resends P1 | replay of P1's event, nothing written |
| P9 | plan cancelled | refused `plan-open` |
| P10 | the human approves N (H1) from the view | approved as today, actor human, payload without actor or rationale |
| P11 | race: the call is held in its approval pre-reads, the human approves A2 (still delegating), resume | refused `approved-revision-unchanged`, nothing written |
| P12 | V's `conflicting` assessment on inheriting N; the owner records an alignment exception, N is revalidated, L publishes N | after the exception N is still `in_review` with no approval event; the publication then approves N, event actor L |

P8 is the F4 sequence: the old text checked `inherits_from` against the
current approved revision before replay and refused.

**Lead Start (S)**:

| id | situation | outcome |
|---|---|---|
| S1 | A delegates start, preconditions pass | execution exists, `execution-started` actor L |
| S2 | A without start | refused: no delegation, no pre-reads run |
| S3 | caller V | refused: not the Lead role |
| S4 | `roles-routable` and `validation-current` fail | refused naming both |
| S5 | S1 resent | the same execution |
| S5a | S1's reply lost, the human approves a revision without `start`, L resends | the same execution, nothing written |
| S5b | S1's id resent by L2 | refused naming `actor` |
| S5c | L starts A with `k1` (E1), the reply is lost, the human stops E1, L starts A again with `k2` (E2), then resends `k1` | E1 is returned, nothing written |
| S5d | S5c with the human's Starts, all recorded after this change | E1 is returned, nothing written |
| S5e | an execution started before this change (seq-1 `command_id` null) and its Start resent | that execution, by the legacy lookup |
| S5f | before the upgrade, the human starts A with `k1` (E1), stops E1, and starts A with `k2` (E2); after it, `k1` is resent | E2, the newest legacy execution, as in the base; nothing written |
| S5g | before the upgrade, the human starts A with `k1` (E1) and stops E1; after it, A is started with `k2` (E2, linked); then `k1` is resent | E1: the linked E2 is not a legacy candidate; nothing written |
| S6 | revision not current | refused `revision-current` |
| S7 | human Start | unchanged, payload without actor |
| S8 | A delegates start, B is in review without it and ready; L starts naming B while A is current. The test arms a barrier in the pre-reads: if the call reaches it, the human approves B there and the call resumes | refused: no delegation, no execution or event |

S8 is the F3 sequence. The correct path reads the grant from B's content and
refuses before the barrier. A path that reads it from the current approved
revision (M-j) passes the grant check on A, reaches the barrier, and after
B's approval passes `revision-current`, so it starts B. S5c is the F10
sequence: the base lookup returns the newest execution at A's revision and
hash, E2. S5f is the F10 legacy sequence: the round-2 text promised E1,
which the null links cannot identify. S5g is the mixed-upgrade sequence: a
fallback over every execution at the revision and hash (M-q2) returns the
linked E2, while the legacy-only fallback returns E1.

**Migration (M)**:
- M1: the registry with the new migration passes `checkMigrations`, at
  the next free version (37 at base 0c8fbc1a).
- M2: a database seeded at version 36 upgrades. Its revisions read as not
  inheriting, and its decisions as the human's with no session.
- M3: a database at the new version, opened by a build of the base,
  refuses startup with the newer-database message naming the
  `pre-migration-<new version>` backup.

**Spec consistency (K)**, a check of the merged specs at task 5.3:
- K1: no requirement both permits and refuses one Lead operation. The
  modified `plans`, `plan-approval`, `plan-alignment`, `plan-validation`,
  and `plan-execution` requirements and the `resolve-carried-conditions`
  scenario each carry the scoped exception.
- K2: each exception traces to its tool oracle: approval to P1, P10, and
  P12 (an exception approves nothing, and a later delegated approval
  works), assessment to L20–L21, resolution to L1, L4, and C3a, Start to
  S1.

**Summary (Y)**, over `planSummaryRows` with real stores:
- Y1: L1, P1, and S1 inside the window are listed with L and plan links.
- Y2: owner decisions, human approvals, and human Starts are not listed.
- Y3: a Lead action 25 hours old is not listed.
- Y4: another team's Lead actions are not listed.

**Properties:**
- **Q1 (diff soundness).**
  - Generator: random content with 1–5 changes and edits recorded by kind.
    A sequence drawn only from O1–O8 kinds gives `[]`. Adding one forbidden
    kind gives exactly that kind's names.
  - Reference: the generator's recorded kinds, never the function's own
    output (hazard "a memo's parity oracle…").
  - Seed `mulberry32(0xde1e)`, `propertyCases(200)`, seam: the pure
    `operationalDiff`.
- **Q2 (owner precedence).**
  - Generator: random chains of 1–3 revisions and random sequences of
    owner and Lead decisions and owner revokes on 1–3 targets, spread over
    the chain, with random equal timestamps.
  - Reference: a fold model of OP over each view, in insertion order.
  - Checks: `validationReadiness` and `carriedConditionsOf` agree with the
    model and with each other for every revision's view.
  - Seed `0xde1e2`, `propertyCases(200)`.
- **Q3 (rights isolation).**
  - Generator: random tuples over caller group, delegation, plan lifecycle,
    kind, domain, author, owner decisions in the family, and rationale.
  - Reference: a row is recorded exactly when the L-table predicate holds.
  - Seam: the production tool over composed services.
  - Includes an always-allow mutant as a negative control.
  - Seed `0xde1e3`, `propertyCases(128)`.

## Risks / Trade-offs

- **[A mis-tagged product item is decided by the Lead.]**
  - The author rule keeps the tagger and the decider apart.
  - Every Lead decision is in the summary with its session.
  - The owner revokes, and a revoked target stays the owner's (L11, L22).
- **[The Lead erases conditions with a fresh assessment.]** A delegating
  plan's Lead group can't record alignment under any switch (L20–L20b).
  Another non-Lead agent still can, as today. That is the existing trust
  model for assessors and is out of scope. An assessment the Lead wrote
  before the delegation was approved stays: the owner approved the
  delegating revision with it in the report.
- **[A product-changing revision needs an outside assessor.]** On a
  delegating plan, a revision that does not inherit needs an alignment
  assessment from outside the Lead group (L20).
- **[Inheritance carries a judgement into a revision it no longer fits.]**
  It applies only when product fields, acceptance, landing, and the pin are
  identical. Any doubt means a new assessment on `N`, whose newer row
  replaces the inherited one.
- **[A Lead Start races a human hold or approval.]** Holds are checked by
  the Start preconditions as today. The grant comes from the requested
  revision's content, and `revision-current` holds that revision current at
  commit (AU, S8). Stop stays with the owner.
- **[A Lead publication strands a running execution's revision.]** The
  owner can still decide and revoke on the superseded revision a running
  execution reads (OR, R12).
- **[A replay outlives its authority.]** A settled Lead command replays its
  recorded outcome after the delegation changes (L18b, P8d, S5a). It writes
  nothing, and the effective state is read fresh.
- **[Spec text elsewhere still says "only the human".]** The delta
  modifies each requirement in Context's last bullet. The
  `resolve-carried-conditions` scenario is modified here too: `openspec
  validate --strict` passes, and archiving this change needs that change
  archived first, which the sequencing already requires. Task 5.3 greps
  the docs and the prompt for the old wording (K1).

## Migration Plan

One migration, `plan-lead-delegation`, at the next free registry version
when the code lands (37 at base 0c8fbc1a; `resolve-carried-conditions` adds
none). It adds two columns:
- `plan_revisions.inherits_from INTEGER NULL`;
- `plan_validation_decisions.actor_session TEXT NULL`.

There is no backfill: existing rows read as not inheriting and as decided by
the human. The migration takes the next free version if another lands
first, and its test seeds the version before it.

**Rollback.** A code-only revert does not run: the older build refuses a
database newer than itself at startup (M3). Rollback is the documented
restore (`docs/operations/database-backups.md`) of the
`pre-migration-<version>` backup the runner takes before this migration.
Every write after that backup is lost, in every table, not only the plan
tables. So a rollback after real use means restoring and then redoing the
owner's and the Lead's plan actions by hand.

## Implementation contract

### Acceptance

- A1: Rows G1–G5 and the structure checks hold through `plan_save_draft` and each Lead tool.
- A2: Rows L1–L24, LR (L18–L18e), and LA (L20–L21) hold through `plan_validation_decide` and `plan_assess` over composed services, with every refusal writing nothing.
- A3: Rows R1–R12d hold. R1–R6 and R9–R11 are pure. R7 runs through the owner's decision action. R8 runs through landing and supervision over a real store. R12–R12d run through the owner's decision action, `plan_validation_decide`, and landing over composed services.
- A4: Rows O1–O20 hold over `operationalDiff`, and H1–H7 through `plan_submit_for_review`.
- A5: Rows T1–T3b and C1–C5 hold through validation, the detail, Start, and the landing and supervision readers on one chain. Rows W1–W5 hold through the dry run.
- A6: Rows P1–P12 hold through `plan_publish_operational`, the owner's decision action, and the human approve action. Rows S1–S8 hold through `plan_start` and the human Start.
- A7: Rows Y1–Y4 hold over `planSummaryRows`, and the Team page summary renders `leadPlanActions` with plan links.
- A8: The Plans view shows the delegation, item domains, deciders, inherited sources, and an owner Revoke control that records a `revoke`.
- A9: The plan note and the docs named in D10 state the rights and limits, and K1–K2 hold.
- A10: Rows M1–M3 hold.

### Invariants

- I1: A plan without `delegate` behaves exactly as before: same hashes, readiness, replay payloads, refusals, and tool results. Two exceptions apply to every plan: a deduped draft's dry run reads the standing revision's records (D4a, W5), and a replayed Start recorded after this change returns the execution its command created (SL, S5d). A legacy Start's replay chooses among legacy executions only: as in the base when every candidate is legacy (S5f), and never a linked one (S5g).
- I2: Every authority input follows AU: a named revision's immutable content, or a read in the committing transaction. A grant counts only while its revision is current at commit.
- I3: Every reader of a revision's assessments and decisions goes through the one chain-aware store reader, in its total order, and the one effective-decision function.
- I4: OP holds: no Lead decision outranks an owner decision in any view. OR holds: the owner can decide on every running execution's revision that the Lead superseded or decided on.
- I5: Exceptions, exploration authorizations, revokes, strategy impact dispositions, Stop, Retry, Apply, holds, pause, promotion, and plan close stay human-only.
- I6: The Lead's approval and Start run every precondition the human's do, and replay precedes every mutable check.

### Scope

- src/shared/plans.ts
- src/shared/planChecks.ts
- src/shared/planDelegation.ts
- src/shared/planValidation.ts
- src/shared/planMessages.ts
- src/shared/teamWorkspace.ts
- src/server/plans/**
- src/server/dbSafety/migrations.ts
- src/server/dbSafety/planLeadDelegationMigration.ts
- src/server/team/planAttention.ts
- src/server/team/leadPlanActionRows.ts
- src/server/team/teamPrompt.ts
- src/server/team/workspace*.ts
- src/server/chat/ChatSessionManager.ts
- src/client/components/team/**
- src/client/stores/teamPlanStore.ts
- docs/architecture/plans.md
- docs/architecture/plan-execution.md
- docs/architecture/team-page.md
- docs/recovery-matrix.md
- src/server/__tests__/**
- src/shared/__tests__/**
- src/client/__tests__/**
- tests/e2e/**

### Verification

- V1: `bun run check` passes on the committed head.
- V2: Q1–Q3 pass under `bun run check --full-properties`.
- V3: Mutants killed:
  - M-a: skip the author rule, killed by L7;
  - M-b: treat a missing domain as delivery, killed by L6;
  - M-c: use existence instead of the effective decision, killed by R5;
  - M-d: read only the revision's own records in the landing reader, killed by C3;
  - M-e: accept a removed `dependsOn` edge, killed by O9;
  - M-f: a Lead decision reads the delegation from the target revision, killed by G2;
  - M-g: skip preconditions on the Lead Start, killed by S4;
  - M-h: concatenate per-revision lists instead of the chain order, killed by T1;
  - M-i: hash only the revision's own record ids, killed by C5;
- V4: `openspec validate plan-lead-delegation --strict` exits 0.
- V5: The Plans e2e spec shows a Lead-decided condition with its session, and the owner's Revoke turns it unresolved.
- V6: Mutants killed:
  - M-j: take the Start grant from the current approved revision (`delegationOf`) instead of the requested revision's content, killed by S8;
  - M-k: newest decision of any actor wins, killed by L22 and R9;
  - M-l: confine the owner-decision check to the chain, killed by L22;
  - M-m: refuse Lead assessments only under `deliveryDecisions`, killed by L20a;
  - M-n: run the authority check before replay, killed by P8;
  - M-o: dry run with empty records, killed by W1;
  - M-o2: a deduped dry run reads only `V(S.inherits_from)`, killed by W2;
  - M-p: equal timestamps break ties against insertion order, killed by T3 and T3a;
- V7: Mutants killed:
  - M-q: a replayed Start returns the newest execution at its revision and hash, killed by S5c;
  - M-q2: a legacy Start's fallback considers every execution at its revision and hash, linked ones included, killed by S5g;
  - M-r: the owner keeps the standing guard, killed by R12;
  - M-r2: the owner's allowance applies to every plan, killed by R12d;
  - M-r3: the allowance needs the running revision's own content to delegate, killed by R12c;
  - M-s: the Lead decision's grant read before the team resolution, killed by L24; the assessment's likewise, killed by L20d;
  - M-t: the publication's `expectedApprovedRevision` taken from the current approved revision at commit, killed by P11;
  - M-u: a revision whose view holds an owner decision refuses a Lead publication, killed by P12.

### Excluded

- X1: Kawai resolving conditions automatically from plan or change state.
- X2: Delegating Stop, Retry, Apply, holds, pause, promotion, plan close, or strategy impact decisions.
- X3: A group-file right for any of the three switches.
- X4: Changing who may record alignment assessments on plans without `delegate`.
- X5: Any recovery mechanism beyond the Start link (SL). The link is a replay key and adds its `docs/recovery-matrix.md` row, citing S5c. The decision and approval replays reuse existing keys.
