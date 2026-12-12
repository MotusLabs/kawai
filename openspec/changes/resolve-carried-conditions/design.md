# Design

## Context

See proposal.md, "Why". The current state the approach rests on:

- `src/client/components/team/PlanValidationSection.tsx:325-333` renders
  every alignment assessment's conditions and draws the `resolve-condition`
  `DecisionDialog` only when `condition.gate === 'ready'` and no decision
  targets `<assessment id>#<n>`. Its test id is
  `plan-resolve-<revision>-<n>`, which collides across assessments; no test
  or e2e spec references it (`grep -rn "plan-resolve-" tests src`).
- The view shows no decision's text anywhere, so a resolution's rationale
  is invisible once recorded.
- `ValidationService.decide` (`src/server/plans/validation/ValidationService.ts:120-123`)
  refuses any non-human caller as `forbidden`; `checkDecisionTarget`
  (`:195-203`) accepts `<assessment id>#<n>` for any alignment assessment of
  the revision and any gate. A successful decide announces the plan, which
  pushes a fresh validation detail to the view.
- `carriedConditionsOf(assessments, decisions)` (`src/shared/planValidation.ts:345-367`)
  returns the `start` and `acceptance` conditions of the newest alignment
  assessment (by `createdAt`, code-point order) when it is
  `aligned-with-conditions`, else none, each with `target` and `resolved`.
  It is the rule readiness stores in the report and the one
  `planComposition.ts:262-270` (`conditionsOf`) reads live for landing and
  supervision.
- Start (`src/server/plans/execution/startPreconditions.ts:98-111`) reads
  `start` conditions from the newest report's stored
  `readiness.carriedConditions`, after `validation-current` compares that
  report's input hash, which covers decisions
  (`validationStanding.ts`, part name "assessments or decisions").

## Goals / Non-Goals

**Goals:**

- One rule decides which `start` and `acceptance` conditions are
  resolvable in the view, and it is the rule Start and landing read.
- The owner sees each resolution's rationale and, for a `start`
  resolution not yet in the newest report, that Validate must run again
  before Start.

**Non-Goals:**

- Making Start read decisions live, or exempting `resolve-condition` from
  the input hash. Both would break plan-validation's "Readiness is derived
  from the report" and plan-execution's "Start rests on a current
  validation report".
- Resolving a condition from the Start dialog or the attention item.
  Both keep pointing at the Validation section.
- Changing which assessment the readiness alignment rule calls effective
  for `ready` conditions, or the `ready` control.

## Decisions

### D1. The client reuses `carriedConditionsOf`

The section computes `carriedConditionsOf(validation.assessments,
validation.decisions)` once per revision and keys it by `target`. A
`start` or `acceptance` condition row is *carried* exactly when its
`<assessment id>#<n>` is in that map. No second definition of "effective"
exists in the client.

*Alternative:* re-derive "newest" in the component. Rejected: two
orderings of `createdAt` could drift, and the hazard is a control that
records a decision nothing reads.

### D2. Condition row rendering (table C)

Inputs: the condition's gate, whether it is carried (D1; `ready`
conditions are never carried), and whether a `resolve-condition`
decision targets it. The newest such decision is the one shown, as
`validationStore.decisions` orders them oldest first and a later one
supersedes.

| id | gate | carried | decided | control | resolved line |
|----|------|---------|---------|---------|---------------|
| C1 | ready | n/a | no | Resolve condition | none |
| C2 | ready | n/a | yes | none | Resolved: <text> |
| C3 | start, acceptance | yes | no | Resolve condition | none |
| C4 | start, acceptance | yes | yes | none | Resolved: <text> |
| C5 | start, acceptance | no | no | none | none; the row reads "superseded by a newer assessment" |
| C6 | start, acceptance | no | yes | none | Resolved: <text> |

Unreachable: none — the three inputs are independent for a stored
condition. Every control disables while disconnected or busy, as today.

### D3. The revalidate hint (table H)

Beside a C4 `start` row the view tells the owner whether Start can see
the resolution. Inputs: whether the revision has a newest report, and
whether that report's `readiness.carriedConditions` holds this target as
resolved.

| id | newest report | target resolved in it | hint |
|----|---------------|-----------------------|------|
| H1 | none | n/a | "Validate before Start" |
| H2 | yes | no (or absent) | "Validate again: Start reads the newest report" |
| H3 | yes | yes | none |

`acceptance` rows carry no hint: landing reads decisions live.

### D4. The dialog names the condition

The `DecisionDialog` for a condition receives as `children` one line,
"<gate> condition: <text>", so the owner sees what they resolve. The
text label stays "How it is resolved"; the confirm stays disabled until
the text is non-blank, as for every decision dialog.

### D5. Test ids

Every condition control uses
`plan-resolve-<revision>-<assessment id>-<n>` and its resolved line
`plan-validation-<revision>-condition-<assessment id>-<n>-resolved`; the
hint is `…-<n>-hint`. The old `plan-resolve-<revision>-<n>` id is
dropped: it collided, and nothing references it.

## Risks / Trade-offs

- [A `start` resolution makes an approved revision's report out of date,
  so Start refuses until Validate runs] → table H tells the owner, and the
  Start refusal already names `validation-current` with the changed part.
- [Validate on an approved revision re-reads files that may have moved
  since approval, so a new report can block on unrelated drift] → this is
  shipped behaviour for any later decision; the change does not alter it,
  and the e2e keeps its fixtures unchanged between the two validations.
- [An `acceptance` resolution after Apply moves the execution to a newer
  revision targets the old revision's assessment] → `conditionsOf` reads
  the execution's current revision, so the view of that revision is the
  one that releases it. The view already shows each standing revision
  separately.

### Acceptance oracles

Table C (C1–C6) and table H (H1–H3) are the oracles; the component test
commits them verbatim as table-driven cases. No property is stated: the
inputs are three booleans per row, enumerated in full.

## Migration Plan

None. Client-only; rollback is a revert.

## Implementation contract

### Acceptance

- A1: In the Validation section, each condition row renders the control and resolved line of table C (C1–C6) and, for `start` rows, the hint of table H (H1–H3), with the D5 test ids.
- A2: A `start` or `acceptance` condition is carried exactly when `carriedConditionsOf(assessments, decisions)` from `src/shared/planValidation.ts` lists its `<assessment id>#<n>` target; the component defines no other rule (D1).
- A3: Opening Resolve condition on any gate shows "<gate> condition: <text>", keeps Confirm disabled until the rationale is non-blank, and sends one `team-plan-validation-decide` with `kind: 'resolve-condition'`, `target: '<assessment id>#<n>'`, the revision, and the dialog's command id; a refusal keeps the dialog open as for other decisions.
- A4: With two unresolved `start` conditions on an approved revision with a Ready report, the browser walkthrough shows both controls and a Start refusal quoting both; after resolving one and reloading, the row shows the rationale, the standing reads Out of date naming assessments or decisions, and Start refuses `validation-current`; after Validate, Start refuses `start-conditions-resolved` quoting only the other; after resolving the second and validating, `start-conditions-resolved` passes.
- A5: Through a real `ChatSessionManager` (the harness of `src/server/__tests__/adviceAttentionLinks.test.ts`), an approved revision whose newest alignment assessment is `aligned-with-conditions` with one `start` and one `acceptance` condition, and a running execution whose change is `gating` at step `conditions`: before any decision, `manager.planAttentionFacts(teamId)` gives that change the cause `{ kind: 'condition', conditions: [<acceptance text>] }` and the `WorkspaceRead` snapshot holds one `plan-condition` item with next action Resolve condition; after a human `manager.validation.decide` of `resolve-condition` on the `acceptance` target, with no new report, the change names no condition wait, the item is gone, and the composed `conditionsOf` that landing reads is empty. An agent caller's `decide` on the `start` target and on the `acceptance` target is each refused `forbidden` and writes no decision row.
- A6: `ready` conditions keep their control on every assessment, and readiness, Start, landing, and the server's decision handling are unchanged.
- A7: `docs/architecture/plans.md`, the "Plan validation" bullet, states that condition resolutions of every gate are made in the Validation section, `start` and `acceptance` on the effective assessment only, and that a `start` resolution reaches Start through a new report.

### Invariants

- I1: No file under `src/server/` or `src/shared/` changes, apart from tests.
- I2: The section never offers Resolve condition for a target that already has a `resolve-condition` decision, nor for a `start` or `acceptance` condition outside `carriedConditionsOf`.
- I3: Every condition control disables while disconnected or busy.

### Scope

- `src/client/components/team/PlanValidationSection.tsx`
- `src/client/__tests__/planValidationUi.test.tsx`
- `src/server/__tests__/acceptanceConditionResolve.test.ts`
- `tests/e2e/plan-validation.spec.ts`
- `tests/e2e/fixtures/planWalkthrough.ts`
- `docs/architecture/plans.md`
- `openspec/changes/resolve-carried-conditions/**`

### Verification

- V1: `src/client/__tests__/planValidationUi.test.tsx` runs C1–C6 and H1–H3 verbatim as table-driven cases, plus A3's dialog text, payload, refusal, and disconnected cases; it kills M1 (carried rule re-derived as "any assessment"), M2 (C5 offering a control), and M3 (H2 hint dropped).
- V2: `src/server/__tests__/acceptanceConditionResolve.test.ts` proves A5 on the real-manager harness, killing M4 (`conditionsOf` in `src/server/plans/planComposition.ts` reading the newest report's `carriedConditions` instead of live decisions), M5 (the `caller.kind !== 'human'` refusal removed from `ValidationService.decide`), and M6 (the `input.conditions.length > 0` guard dropped from the condition wait in `src/shared/planSupervision.ts`).
- V3: `tests/e2e/plan-validation.spec.ts` gains a walkthrough proving A4 against the fixture server, with desktop and mobile screenshots.
- V4: Each delta scenario of `specs/plan-validation/spec.md` has a `// @covers: plan-validation › The owner resolves conditions of every gate from the view › <scenario>` annotation above its test, and `scripts/__tests__/specCoverageGuard.test.ts` passes.
- V5: `git diff --stat origin/master -- src/server src/shared` lists test files only, and `bun run check` passes on the clean committed tree.

### Excluded

- X1: Any change to Start, approval, readiness, the input hash, landing, supervision, the attention queue, or the decision protocol.
- X2: A resolve control outside the Validation section (Start dialog, attention item, Today).
- X3: Revisiting which assessment readiness treats as effective for `ready` conditions or conflicts.
