# Proposal

## Why

Plan starts stall on issues that are delivery facts, not product decisions.
A typical refused Start names three things:

- a stale report (`validation-current`: group files and artifacts changed);
- a factual start condition ("the base contains the Plan 07 artifacts and
  three HTML boards");
- role profiles that drifted from the group files (`roles-routable`).

The Lead can revalidate today. It cannot resolve the condition, fix the
roles without the owner approving a new revision, or Start: every validation
decision, every approval, and Start are human-only. So the owner is pulled
into each delivery fix, and the product decisions they do want to make sit
among them unmarked.

The owner's direction for this change (exploration on 2026-12-13): the Lead
runs validation and resolves delivery issues alone, and the owner is asked
about product scope.

## What Changes

- **Delegation in plan content.** Plan content gains an optional
  `delegate` field with three switches: `deliveryDecisions`,
  `operationalRevisions`, and `start`. It is absent by default, needs a
  `leadGroup`, and is read from the plan's current approved revision only, so
  the owner grants it by approving it. Content without it hashes as before.
- **Items say whether they are product or delivery.** `plan_assess` takes a
  `domain` (`product` or `delivery`) on each question, warning finding, and
  alignment condition. A missing domain reads as `product`. Warnings raised by
  the report's own checks (overlap, claimed elsewhere, profile not shared)
  count as delivery.
- **The Lead decides delivery items.** A new tool, `plan_validation_decide`,
  lets a session of the plan's Lead role answer delivery questions, accept
  delivery warnings, and resolve delivery conditions at any gate, each with a
  rationale. The author of the item must not be a session of the Lead group,
  and the target must not already carry an owner decision. Exceptions,
  exploration authorizations, and product items stay the owner's.
- **The owner can revoke.** A new owner decision kind, `revoke`, cancels the
  current decision on a target. The newest decision on a target wins, as the
  spec already states. Readiness, Start, and landing follow it. A target the
  owner revoked can't be decided by the Lead again.
- **Operational revisions.** A revision differs from the current approved
  revision only in operational fields (a pure, field-by-field diff) and keeps
  its strategy pin. Such a revision inherits the approved revision's
  assessments and decisions, so product judgements carry over. The Lead role
  publishes it with a new tool, `plan_publish_operational`, under the same
  approval preconditions the human's approval meets. Operational fields:
  - roles and their profiles;
  - implementing and review groups, plan-wide and per change;
  - change guidance;
  - added `dependsOn` edges;
  - added extra checks.

  Anything else needs the human's approval, including changes to the goal,
  criteria, non-goals, approach, alignment, the change set, acceptance,
  landing, `leadGroup`, `delegate`, a removed check, or the pin.
- **The Lead starts.** A new tool, `plan_start`, lets the Lead role start the
  current approved revision when it delegates `start`. It runs the same Start
  path and preconditions as the human. Stop, Retry, Apply, holds, pause, and
  promotion stay human-only.
- **The owner sees what the Lead did.** Lead decisions carry the deciding
  session, Lead publications and Starts record the agent actor, and the
  morning summary gains a bucket of Lead plan actions. The Plans view shows
  `delegate`, each item's domain, and who decided it, and gives the owner a
  **Revoke** control.
- **Teaching.** The plan note tells the Lead what it may do, to tag
  questions and conditions honestly, and to ask the owner product questions
  with `decision_ask`.
- **BREAKING (agent contract only):** the specs that say no agent tool
  approves, decides validation items, or starts an execution now carry a
  scoped exception for a delegating plan's Lead role. Nothing changes for a
  plan without `delegate`.

## Capabilities

### New Capabilities

- `plan-delegation`: the `delegate` field, the Lead role's authority over
  delivery decisions, operational revisions, and Start, the operational
  diff, inheritance, and the Lead actions summary.

### Modified Capabilities

- `plan-validation`:
  - the domain tag on questions and findings;
  - Lead decisions and the owner's `revoke`;
  - the newest decision wins in readiness;
  - inherited records;
  - the new tool;
  - the decider shown in the view.
- `plan-alignment`: the domain tag on conditions, Lead resolution of
  delivery conditions, and inherited assessments.
- `plan-approval`: the Lead role's approval of an operational revision is the
  one exception to human-only approval.
- `plan-execution`: the Lead role's Start under `delegate.start`.
- `plans`: the agent tool list, and `delegate` in content and structure
  checks.

## Impact

- `src/shared/plans.ts`, `src/shared/planChecks.ts`: `delegate` content and
  its structure rule. A new pure `src/shared/planOperationalDiff.ts`.
- `src/shared/planValidation.ts`: domain tags, `revoke`, newest-decision
  readiness, inherited inputs.
- `src/server/plans/validation/`: Lead decisions in their own module, new
  tools, assessment input, inheritance in inputs and standing.
- `src/server/plans/PlanService.ts` plus a new module: inheritance recorded at
  submission and the Lead's operational publication.
- `src/server/plans/execution/ExecutionService.ts` and `planTools.ts`: the
  agent Start path and `plan_start`.
- A schema migration adds `plan_revisions.inherits_from` and
  `plan_validation_decisions.actor_session`.
- `src/server/team/planAttention.ts` and the Team page's summary: the Lead
  actions bucket. `PlanValidationSection.tsx` and the plan detail: domain,
  decider, Revoke, delegation.
- `src/server/team/teamPrompt.ts`, `docs/architecture/plans.md`,
  `plan-execution.md`, `team-page.md`.
- Sequencing:
  - Lands after `resolve-carried-conditions`, whose condition list this
    change extends with the decider and Revoke.
  - Reuses `plan-lead-task-publication`'s `leadOf` and summary pattern.
