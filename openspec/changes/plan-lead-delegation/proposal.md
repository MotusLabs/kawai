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
- **The Lead does not assess alignment on a delegating plan.** While the
  approved revision delegates anything, the Lead group's alignment
  assessments are refused, so the Lead can't replace the assessment whose
  conditions it acts on. Questions and findings stay allowed.
- **The owner can revoke, and the owner's decisions take precedence.** A
  new owner decision kind, `revoke`, cancels the current decision on a
  target. No Lead decision outranks an owner decision on the same target,
  whatever its recency, across a revision and the revisions it inherits
  from; only a newer owner decision changes it. Readiness, Start, and
  landing follow this rule. A target the owner decided or revoked can't be
  decided by the Lead again.
  When the Lead superseded or decided on a running execution's revision,
  the owner can still decide and revoke on it after it is superseded; plans
  that never delegated keep today's refusal.
- **Operational revisions.** A revision differs from the current approved
  revision only in operational fields (a pure, field-by-field diff) and keeps
  its strategy pin. Such a revision inherits the approved revision's
  assessments and decisions, so product judgements carry over. The Lead role
  publishes it with a new tool, `plan_publish_operational`, under the same
  approval preconditions the human's approval meets. A Lead action's
  grant counts only while its revision is the current approved one at
  commit, and a resend under the same command id replays its recorded
  outcome; a resent Start returns the execution its own command created
  (a Start recorded before the change keeps today's lookup, over executions
  started before the change only). Operational
  fields:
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
  - the effective decision in readiness: the owner's newest, else the
    Lead's newest;
  - inherited records in one creation order, in the input hash, and in dry
    runs;
  - the actor in the decision replay payload;
  - the new tool;
  - the decider shown in the view, and the scoped exception to
    `resolve-carried-conditions`' agent refusal.
- `plan-alignment`: the domain tag on conditions, Lead resolution of
  delivery conditions, inherited assessments, and no Lead-group assessments
  on a delegating plan.
- `plan-approval`: the Lead role's approval of an operational revision is the
  one exception to human-only approval, with its actor and rationale in the
  replay payload.
- `plan-execution`: the Lead role's Start under `delegate.start`.
- `plans`: the approver in the plan record, the agent tool list, and
  `delegate` in content and structure checks.

## Impact

- `src/shared/plans.ts`, `src/shared/planChecks.ts`: `delegate` content and
  its structure rule. A new pure `src/shared/planDelegation.ts`.
- `src/shared/planValidation.ts`: domain tags, `revoke`, newest-decision
  readiness, inherited inputs.
- `src/server/plans/validation/`: Lead decisions in their own module, new
  tools, assessment input, inheritance in inputs and standing.
- `src/server/plans/PlanService.ts` plus a new module: inheritance recorded at
  submission and the Lead's operational publication.
- `src/server/plans/execution/ExecutionService.ts` and `planTools.ts`: the
  agent Start path and `plan_start`.
- A schema migration at the next free version (37 at base 0c8fbc1a) adds
  `plan_revisions.inherits_from` and
  `plan_validation_decisions.actor_session`. Rolling back means restoring
  the pre-migration backup, because an older build refuses the newer
  database.
- `src/server/team/planAttention.ts` and the Team page's summary: the Lead
  actions bucket. `PlanValidationSection.tsx` and the plan detail: domain,
  decider, Revoke, delegation.
- `src/server/team/teamPrompt.ts`, `docs/architecture/plans.md`,
  `plan-execution.md`, `team-page.md`.
- Sequencing:
  - Lands after `resolve-carried-conditions`, whose condition list this
    change extends with the decider and Revoke, and whose "agents cannot
    resolve" scenario this change scopes. Archiving this change needs that
    change archived first.
  - Reuses `plan-lead-task-publication`'s `leadOf` and summary pattern.
