# Design

## Context

See proposal.md for the motivation; the delta specs define the behavior.

- **Human-only paths today.** Each one refuses an agent on its first line:
  - `ValidationService.decide` (`src/server/plans/validation/ValidationService.ts`, 487 lines);
  - `PlanService.approve` (`src/server/plans/PlanService.ts`, 499 lines);
  - `ExecutionService.start` and `preview` (`src/server/plans/execution/ExecutionService.ts`).

  The two service files are at the 500-line limit, so new logic goes into
  new modules.
- **The Lead role.** `leadOf(plans, planId)` (`src/server/plans/decisions/decisionScope.ts`)
  reads `leadGroup` from the current approved revision. `decision_ask`
  compares it with `session.groupId`. `plan-lead-task-publication` uses the
  same lookup for its Lead right.
- **Validation decisions.** `plan_validation_decisions` records `actor_kind`
  but no session. Readiness (`validationReadiness`, `carriedConditionsOf` in
  `src/shared/planValidation.ts`) checks only that a decision exists for a
  target (`targeted`, `answered`, `accepted`). The spec already says a later
  decision on the same target supersedes the earlier one, but no decision
  kind can undo one.
- **Readers of a revision's records.** Seven call sites read
  `store.assessments(planId, revision)` and
  `store.decisions(planId, revision)`:
  - `validationRun.ts` (readiness);
  - `validationDetail.ts`;
  - `ValidationService` (target checks, standing, dry run, approval standing);
  - `planComposition.ts:265` (carried conditions for landing and
    supervision).
- **Report warnings.** The report's own warnings come from three checks:
  same-capability overlap, `change-claimed-elsewhere`, and `profiles-known`
  for a profile that is not shared (`validationChecks.ts`). The strategy
  impact check is an error, which only the owner's impact decision clears.
- **Revision rows.** `plan_revisions` has no base column. Its hash covers
  `{content, pin}` only, so a new column changes no hash.
- **Event actors.** `recordExecutionEvent` takes an actor of `human` or
  `system`. `PlanActor` already has an agent form.
- **Migrations.** The newest is 22 (`team-approval-defaults`) in
  `src/server/dbSafety/migrations.ts`.
- **The morning summary.** `planSummaryRows` and `planSummaryItems`
  (`src/server/team/planAttention.ts`) already carry the `leadRevisions`
  bucket from `plan-lead-task-publication`.

## Goals / Non-Goals

**Goals:**
- One pure delegation module in `src/shared/` (normalization, the
  operational diff, the domain rules), so the client can preview it later.
- One server authority check shared by the three Lead paths.
- One chain-aware reader of a revision's records, used by every reader in
  the list above.
- No change for a plan without `delegate`: its hashes, readiness, and
  refusals are unchanged.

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
  It returns `{ lead, delegate }` from the current approved revision, or
  null. All three Lead paths read it at call time, and nothing caches a
  grant.

*Alternatives.* A per-plan switch set by a human command outside content was
rejected, because it would not be pinned to what the owner approved. A
group-file flag was rejected for the same reason.

### D2 — Domains on assessment items

The `plan_assess` input takes `domain: 'product' | 'delivery'` on each
question, finding, and condition. It is stored inside `payload_json`, so no
migration is needed. The pure `itemDomain(row, index?)` returns `product`
when the value is missing or unknown.

Report warnings come from the report's own checks. `warningDomain(key)`
returns `delivery` for a check warning and the finding's domain for
`finding:<id>`. The owner's form gets the same field.

### D3 — Newest decision wins, and `revoke`

The new kind is `revoke`: owner-only, with a rationale, aimed at a target that
has a current decision.

- **One derivation.** `currentDecision(decisions, target)` is the newest
  decision on a target in store order (`created_at`, then rowid). A target
  is decided when that decision exists and is not a `revoke`.
- **No other path.** `answered`, `accepted`, `targeted`, the alignment rule,
  and `validationCarried` all go through this one function. This covers the
  hazard "several readers disagreeing on derived state".
- **What a revoke reaches.** A revoke changes reports only through
  revalidation. Landing and supervision read decisions live, so revoking an
  acceptance-condition resolution holds the change again at once.

### D4 — Inheritance

- **Submission.** `PlanService.submit` evaluates `inheritanceOf(approved,
  candidate)` from the new pure `planDelegation.ts` inside its transaction
  and writes `plan_revisions.inherits_from` (migration 23).
- **The rule.** A candidate inherits when all three hold:
  - the current approved revision `A` delegates `operationalRevisions`;
  - the pins are equal (both null, or the same strategy id, revision, and
    hash);
  - `operationalDiff(A.content, N.content)` is empty.
- **Dedupe.** The existing hash dedupe runs first and is unchanged.
- **One reader.** `ValidationStore.records(planId, revision)` returns
  `{ assessments, decisions }` across the chain: `N`, then
  `inherits_from(N)`, and so on. The chain ends because `inherits_from < N`.
  Every reader listed in Context moves to it, and the decision target check
  accepts targets anywhere in the chain.
- **Hashing.** The validation input hash's record ids cover the whole chain,
  so a decision on an inherited revision makes the inheriting revision's
  report out of date too.
- **Ordering.** The newest assessment is chosen by `created_at` across the
  chain, so an assessment written on `N` replaces an inherited one.

*Why record it.* Deriving the base at read time from "the current approved
revision" breaks once `N` is itself approved: the base would become `N`, the
inputs would change, and the report would go out of date at Start.

*Alternative.* Copying rows into `N` was rejected. It duplicates authorship
and needs a copy at a moment approval has not reached yet.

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

The new module `src/server/plans/validation/leadDecisions.ts` checks the
following, in this order:
1. Resolve the caller's team and session.
2. Find the plan in the team, else not found.
3. The plan is `open`.
4. `delegationOf` names the caller's group and delegates
   `deliveryDecisions`.
5. The kind is `answer`, `accept-warning`, or `resolve-condition`.
6. The target revision is `in_review` or the current approved revision.
7. The target resolves in the chain, using the existing target check.
8. The item's domain is `delivery`.
9. The author is not in the Lead group: a human author or no author passes,
   an agent author's `session.groupId` must differ, and an unknown session
   is refused.
10. The target's current decision is not the owner's (a decision or a
    revoke).
11. The rationale is not blank.

The decision is written through the existing `decide` transaction with
`actor_kind = 'agent'` and `actor_session` (migration 23). `decide` gains an
internal entry for this. Its human check stays first for every other caller.
Replay by command id is unchanged.

`plan_assess` refuses an alignment assessment from a Lead-group session while
`delegationOf` delegates `deliveryDecisions`.

### D7 — Operational publication (`plan_publish_operational`)

The new module `src/server/plans/delegation/operationalPublication.ts` checks:
- the plan is found and `open`;
- `delegationOf` names the caller's group and delegates
  `operationalRevisions`;
- the rationale is not blank;
- the revision `inherits_from` the current approved revision. Otherwise the
  refusal names each `operationalDiff` violation against the current
  approved revision, or names the superseded base.

It then calls `PlanService.approve` through a new internal agent-authority
entry with the human's payload and preconditions. The `approved` event
records the agent actor, and its payload records the rationale. Replay by
command id is unchanged.

### D8 — Lead Start (`plan_start`)

`ExecutionService.start` and `preview` take an `ExecutionCaller` of
`{ kind: 'lead', sessionId }`. The tool handler resolves the team from the
session. Before the pre-reads, `delegationOf` must name the caller's group
and delegate `start`. After that the Start path is the human's, with every
precondition. `recordExecutionEvent` gains an agent actor.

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
- the decider of every current decision, and the inherited source revision
  of inherited rows;
- **Revoke** on any current decision.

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
reviewer session. `*` means don't care. Drive the G, L, P, and S rows through
the production tool handlers over the composed services
(`composePlanServices`), never a hand-built harness (hazard M1). Every
refusal row asserts that nothing was written, with the same tool error
envelope as the first refusal row of its table (hazard "refusals missing the
success envelope").

**Delegation read (G).** Approved revision `A`, in-review revision `N`:

| id | A.leadGroup | A.delegate | N.delegate | caller | outcome |
|---|---|---|---|---|---|
| G1 | lead | all three | * | L | each Lead path is past authority |
| G2 | lead | none | all three | L | every Lead path refused: no delegation |
| G3 | none | — | * | L | refused: no Lead role |
| G4 | change-leads | all three | * | L | refused: not the Lead role |
| G5 | — (no approved) | — | all three | L | refused: no delegation |

Structure check S-rows: `delegate` with no `leadGroup` is refused at save.
`{start: false}` normalizes to absent, and the hash equals the hash without
the field.

**Lead decisions (L).** The plan is open, `A` delegates `deliveryDecisions`,
the target is `N`, and the rationale is given unless stated otherwise:

| id | kind | item | domain | author | current decision | outcome |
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
| L10 | resolve-condition | V's condition | delivery | V | owner resolved | refused: owner decided |
| L11 | resolve-condition | V's condition | delivery | V | owner revoked | refused: owner decided |
| L12 | resolve-condition | V's condition | delivery | V | L2 resolved | recorded (supersedes) |
| L13 | alignment-exception / authorize-exploration / revoke | * | * | * | * | refused: owner kind |
| L14 | resolve-condition, blank rationale | V's condition | delivery | V | none | refused: rationale |
| L15 | any, target on superseded revision | * | delivery | V | none | refused: revision |
| L16 | any, plan completed | * | delivery | V | none | refused naming `completed` |
| L17 | resolve-condition, caller in `senior-devs` | V's condition | delivery | V | none | refused: not the Lead role |
| L18 | L1 resent, same command id | — | — | — | — | replay, one row |
| L19 | L1, another team's plan id | — | — | — | — | not found |
| L20 | alignment assessment by L | — | — | — | — | refused (delegating plan) |
| L21 | alignment assessment by L, A without deliveryDecisions | — | — | — | — | recorded (unchanged) |

**Newest decision wins (R)**, pure over decision sequences on one target:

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

**Readers agree (C)**. On H6's chain, with V's delivery start condition on
`A0` resolved by L on `N`:
- C1: `N`'s report counts the condition resolved.
- C2: after `N` is approved, Start's `start-conditions-resolved` passes.
- C3: the landing and supervision carried conditions equal C1's.
- C4: `plan_validation_get` lists A0's row with its source revision.

**Operational publication (P)**:

| id | situation | outcome |
|---|---|---|
| P1 | L publishes N (H1), report current and ready | N approved, A superseded, event actor L with rationale |
| P2 | the human approved A' after N's submission | refused naming the superseded base |
| P3 | N inherits nothing (O20) | refused naming `goal`, `extraChecks`, `landing` |
| P4 | caller V | refused: not the Lead role |
| P5 | N's report out of date | refused `validation-current` |
| P6 | blank rationale | refused: rationale |
| P7 | wrong content hash | refused `hash-matches` |
| P8 | P1 resent | replay, one event |
| P9 | plan cancelled | refused `plan-open` |
| P10 | the human approves N (H1) from the view | approved as today, actor human |

**Lead Start (S)**:

| id | situation | outcome |
|---|---|---|
| S1 | A delegates start, preconditions pass | execution exists, `execution-started` actor L |
| S2 | A without start | refused: no delegation, no pre-reads run |
| S3 | caller V | refused: not the Lead role |
| S4 | `roles-routable` and `validation-current` fail | refused naming both |
| S5 | S1 resent | the same execution |
| S6 | revision not current | refused `revision-current` |
| S7 | human Start | unchanged |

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
- **Q2 (newest wins).**
  - Generator: random sequences of decide and revoke on 1–3 targets.
  - Reference: a fold model.
  - Checks: `validationReadiness` and `carriedConditionsOf` agree with the
    model and with each other.
  - Seed `0xde1e2`, `propertyCases(200)`.
- **Q3 (rights isolation).**
  - Generator: random tuples over caller group, delegation, plan lifecycle,
    kind, domain, author, current decision, and rationale.
  - Reference: a row is recorded exactly when the L-table predicate holds.
  - Seam: the production tool over composed services.
  - Includes an always-allow mutant as a negative control.
  - Seed `0xde1e3`, `propertyCases(128)`.

## Risks / Trade-offs

- **[A mis-tagged product item is decided by the Lead.]**
  - The author rule keeps the tagger and the decider apart.
  - Every Lead decision is in the summary with its session.
  - The owner revokes, and a revoked target stays the owner's (L11).
- **[The Lead erases conditions with a fresh assessment.]** A delegating
  plan's Lead group can't record alignment (L20). Another non-Lead agent
  still can, as today. That is the existing trust model for assessors and
  is out of scope.
- **[Inheritance carries a judgement into a revision it no longer fits.]**
  It applies only when product fields, acceptance, landing, and the pin are
  identical. Any doubt means a new assessment on `N`, whose newer row
  replaces the inherited one.
- **[A Lead Start races a human hold.]** Holds are checked by the Start
  preconditions as today. Stop stays with the owner.
- **[Spec text elsewhere still says "only the human".]** The delta modifies
  every requirement that names the rule. Task 5.3 greps the docs and the
  prompt for the old wording.

## Migration Plan

Migration 23 (`plan-lead-delegation`) adds two columns:
- `plan_revisions.inherits_from INTEGER NULL`;
- `plan_validation_decisions.actor_session TEXT NULL`.

There is no backfill: existing rows read as not inheriting and as decided by
the human. The migration renumbers if another lands first.

Rollback is a code revert. The columns are ignored by older code, and
delegations in content are dropped on normalization by older code.
Inheriting revisions approved by the Lead stay approved, but older code would
read their readiness without inherited records, so an older build would
report such a revision Out of date at Start. That is a safe failure.

## Implementation contract

### Acceptance

- A1: Rows G1–G5 and the structure checks hold through `plan_save_draft` and each Lead tool.
- A2: Rows L1–L21 hold through `plan_validation_decide` and `plan_assess` over composed services, with every refusal writing nothing.
- A3: Rows R1–R8 hold. R1–R6 are pure. R7 runs through the owner's decision action. R8 runs through landing and supervision over a real store.
- A4: Rows O1–O20 hold over `operationalDiff`, and H1–H7 through `plan_submit_for_review`.
- A5: Rows C1–C4 hold through validation, Start, and the landing reader on one chain.
- A6: Rows P1–P10 hold through `plan_publish_operational` and the human approve action. Rows S1–S7 hold through `plan_start` and the human Start.
- A7: Rows Y1–Y4 hold over `planSummaryRows`, and the Team page summary renders `leadPlanActions` with plan links.
- A8: The Plans view shows the delegation, item domains, deciders, inherited sources, and an owner Revoke control that records a `revoke`.
- A9: The plan note and the docs named in D10 state the rights and limits, and no text still says that no agent tool approves, decides, or starts without the delegation exception.

### Invariants

- I1: A plan without `delegate` behaves exactly as before: same hashes, readiness, refusals, and tools' results.
- I2: Delegation is read only from the current approved revision, at call time.
- I3: Every reader of a revision's assessments and decisions goes through the one chain-aware store reader and the one newest-decision function.
- I4: Exceptions, exploration authorizations, revokes, strategy impact dispositions, Stop, Retry, Apply, holds, pause, promotion, and plan close stay human-only.
- I5: The Lead's approval and Start run every precondition the human's do.

### Scope

- src/shared/plans.ts
- src/shared/planChecks.ts
- src/shared/planDelegation.ts
- src/shared/planValidation.ts
- src/shared/planMessages.ts
- src/shared/teamWorkspace.ts
- src/server/plans/**
- src/server/dbSafety/migrations.ts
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
  - M-c: use existence instead of the newest decision, killed by R5;
  - M-d: read only the revision's own records in the landing reader, killed by C3;
  - M-e: accept a removed `dependsOn` edge, killed by O9;
  - M-f: read the delegation from the target revision, killed by G2;
  - M-g: skip preconditions on the Lead Start, killed by S4.
- V4: `openspec validate plan-lead-delegation --strict` exits 0.
- V5: The Plans e2e spec shows a Lead-decided condition with its session, and the owner's Revoke turns it unresolved.

### Excluded

- X1: Kawai resolving conditions automatically from plan or change state.
- X2: Delegating Stop, Retry, Apply, holds, pause, promotion, plan close, or strategy impact decisions.
- X3: A group-file right for any of the three switches.
- X4: Changing who may record alignment assessments on plans without `deliveryDecisions`.
