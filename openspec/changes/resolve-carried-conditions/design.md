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
- The whole alignment list, with every condition and control, sits inside
  the section's `report && …` block (`PlanValidationSection.tsx:274-356`),
  so nothing about conditions renders before the first report. The
  validation detail still carries the revision's assessments and decisions
  without a report (`validationDetail.ts:42-53`), and `decide` accepts a
  condition decision before any report (`ValidationService.ts:137-144`,
  `:195-203`).
- The Start dialog (`PlanExecutionStartDialog.tsx:32-83`) fetches a
  read-only preview as it opens (`ExecutionService.preview`,
  `ExecutionService.ts:157-171`). It lists every failing precondition
  under `plan-execution-start-failures`, renders "Ready to start."
  (`plan-execution-start-ready`) when none fails, and disables its Start
  button (`plan-execution-start-confirm`) while any fails. The command's
  own refusals render separately (`plan-execution-start-refused`). An
  out-of-date report fails `validation-current` as "inputs changed since
  report <n>: <parts>" (`validationStanding.ts:132-142`), and its stored
  `carriedConditions` still feed `start-conditions-resolved`.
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
  for `ready` conditions, or the `ready` control. `ready` conditions and
  their controls stay inside the report block, as today.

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

### D2. The carried-conditions list, outside the report boundary (table K)

A new list, "Start and acceptance conditions"
(`plan-validation-<revision>-carried-conditions`), renders after the
Validate control and before the `report && …` block. It renders whenever
D1's map is non-empty, with or without a report, so a resolution made
before the first report, and its hint, stay visible. It holds one row per
carried target, in condition order, reading "<gate> condition <n + 1>:
<text>". Inputs: whether a `resolve-condition` decision targets it. The
newest such decision is the one shown, as `validationStore.decisions`
orders them oldest first and a later one supersedes.

| id | decided | control | resolved line |
|----|---------|---------|---------------|
| K1 | no | Resolve condition | none |
| K2 | yes | none | "Resolved: <decision text>" |

Every control disables while disconnected or busy, as today. With an
empty map the list does not render.

### D3. Condition rows inside the report block (table C)

The alignment list inside the report block keeps its place and its
`ready` behaviour, and it renders only with a report, as today. It owns
the `ready` controls and the rows of conditions that are not carried.
Each condition row reads "condition <n + 1> (<gate>): <text>" as today,
followed by a reason and a resolved line. Inputs: the gate, whether the
target is carried (D1; `ready` is never carried), whether the
condition's assessment is the newest alignment assessment, and whether a
`resolve-condition` decision targets it. The resolved line reads
"Resolved: <decision text>" from the newest decision on the target, out
of the revision's decisions that the validation detail already sends.

| id | gate | carried | newest | decided | control | reason | resolved line |
|----|------|---------|--------|---------|---------|--------|---------------|
| C1 | ready | n/a | * | no | Resolve condition | none | none |
| C2 | ready | n/a | * | yes | none | none | Resolved: <decision text> |
| C3 | start, acceptance | yes | yes | * | none | "listed under Start and acceptance conditions" | none (the K row shows it) |
| C4 | start, acceptance | no | no | no | none | "not carried: a newer alignment assessment replaces this one" | none |
| C5 | start, acceptance | no | no | yes | none | "not carried: a newer alignment assessment replaces this one" | Resolved: <decision text> |
| C6 | start, acceptance | no | yes | no | none | "not carried: a <assessment value> assessment carries no conditions" | none |
| C7 | start, acceptance | no | yes | yes | none | "not carried: a <assessment value> assessment carries no conditions" | Resolved: <decision text> |

Unreachable: carried with newest = no, since D1 carries only the newest
assessment's conditions. C4–C7 rows never offer a control or a Start
hint. A decision on such a target is read by nothing that gates, but its
rationale stays visible as a record. C6 and C7 cover a newest assessment
whose value is not `aligned-with-conditions`, which
`validationAssess.ts:192-206` allows to hold conditions; they never read
as superseded.

### D3a. The report boundary and the historical transition (tables B and T)

The two lists answer to different boundaries. The K list (D2) depends on
D1's map alone. The alignment list (D3) depends on the report.

| id | report | carried map | K list | alignment list (table C rows) |
|----|--------|-------------|--------|-------------------------------|
| B1 | none | non-empty | renders (K1/K2, H1 on K2 `start` rows) | absent |
| B2 | present | non-empty | renders (K1/K2, H2 or H3) | renders, carried rows as C3 |
| B3 | none | empty | absent | absent |
| B4 | present | empty | absent | renders |

A later alignment assessment moves a resolved carried target out of D1's
map. The same validation detail, before and after one newer alignment
assessment is appended with a report present:

| id | before | after |
|----|--------|-------|
| T1 | the target is a K2 row with its resolved line (and its H hint when `start`), and its C3 row points to the list | no K row for the target; its row is C5: the "replaces" reason and the same "Resolved: <decision text>", no control, no hint |

### D4. The revalidate hint (table H)

Beside a K2 `start` row the view tells the owner whether Start can see
the resolution. Inputs: whether the revision has a newest report, and
whether that report's `readiness.carriedConditions` holds this target as
resolved.

| id | newest report | target resolved in it | hint |
|----|---------------|-----------------------|------|
| H1 | none | n/a | "Validate before Start" |
| H2 | yes | no (or absent) | "Validate again: Start reads the newest report" |
| H3 | yes | yes | none |

`acceptance` rows carry no hint: landing reads decisions live.

### D5. The dialog names the condition

The `DecisionDialog` for a K1 or C1 control receives as `children` one
line, "<gate> condition: <text>", so the owner sees what they resolve.
The text label stays "How it is resolved"; the confirm stays disabled
until the text is non-blank, as for every decision dialog.

### D6. Test ids

Every condition control uses
`plan-resolve-<revision>-<assessment id>-<n>`. K rows are
`plan-validation-<revision>-carried-<assessment id>-<n>`, their resolved
line `…-resolved` and their hint `…-hint`; C rows keep
`plan-validation-<revision>-condition-<assessment id>-<n>`, with C2's
line as `…-resolved`. The old `plan-resolve-<revision>-<n>` id is
dropped: it collided, and nothing references it.

### D7. The browser oracle is the Start dialog's preview

The walkthrough never submits Start in a failing state: the existing
dialog disables Start while its preview fails. It reads the preview's
failure list, the "Ready to start." line, and the disabled state of
`plan-execution-start-confirm`, reopening the dialog after each step so
a fresh preview is fetched. The command's refusal of an unresolved
`start` condition is already covered on the server
(`src/server/__tests__/startPreconditions.test.ts`) and is not
re-tested here.

## Risks / Trade-offs

- [A `start` resolution makes an approved revision's report out of date,
  so Start stays blocked until Validate runs] → table H tells the owner,
  and the Start preview already names `validation-current` with the
  changed part.
- [The same `start` or `acceptance` condition text appears twice, in the
  K list and in its C3 row] → C3 points to the K list and carries no
  control, so one target has one control.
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

Tables K (K1–K2), C (C1–C7), H (H1–H3), B (B1–B4) and T (T1) are the
oracles. The component test commits them verbatim as table-driven cases,
rendering the whole Plans view with `report` both present and null. No
property is stated: the inputs are at most four booleans per row,
enumerated in full.

## Migration Plan

None. Client-only; rollback is a revert.

## Implementation contract

### Acceptance

- A1: The Validation section renders table K (K1–K2) as the carried-conditions list outside the report boundary, with or without a report; table C (C1–C7) for condition rows in the report-backed alignment list, where C5 and C7 show their reason and the newest targeted decision's rationale with no control or hint; table H (H1–H3) beside K2 `start` rows, including H1 when `report` is null; the report boundary of table B (B1–B4); and the historical transition T1. Test ids follow D6.
- A2: A `start` or `acceptance` condition is carried exactly when `carriedConditionsOf(assessments, decisions)` from `src/shared/planValidation.ts` lists its `<assessment id>#<n>` target; the component defines no other rule (D1).
- A3: Opening Resolve condition from a K1 or C1 row shows "<gate> condition: <text>", keeps Confirm disabled until the rationale is non-blank, and sends one `team-plan-validation-decide` with `kind: 'resolve-condition'`, `target: '<assessment id>#<n>'`, the revision, and the dialog's command id. A refusal keeps the dialog open as for other decisions.
- A4: The browser walkthrough runs on an approved revision with a Ready report and two unresolved `start` conditions, reading the Start dialog's preview (D7). (a) Both K1 controls show. The preview lists `start-conditions-resolved` quoting both, and Start is disabled. (b) After resolving one and reloading, its K2 row shows the rationale and the H2 hint, the standing reads Out of date naming assessments or decisions, and the other row is still K1. The preview lists `validation-current` ("inputs changed since report" naming assessments or decisions) and `start-conditions-resolved` still quoting both from the stored report; Start is disabled. (c) After Validate, the preview has no `validation-current` and lists `start-conditions-resolved` quoting only the other condition; Start is disabled. (d) After resolving the second and validating, the preview lists neither `validation-current` nor `start-conditions-resolved`.
- A5: Through a real `ChatSessionManager` (the harness of `src/server/__tests__/adviceAttentionLinks.test.ts`), an approved revision whose newest alignment assessment is `aligned-with-conditions` with one `start` and one `acceptance` condition, and a running execution whose change is `gating` at step `conditions`: before any decision, `manager.planAttentionFacts(teamId)` gives that change the cause `{ kind: 'condition', conditions: [<acceptance text>] }` and the `WorkspaceRead` snapshot holds one `plan-condition` item with next action Resolve condition; after a human `manager.validation.decide` of `resolve-condition` on the `acceptance` target, with no new report, the change names no condition wait, the item is gone, and the composed `conditionsOf` that landing reads is empty. An agent caller's `decide` on the `start` target and on the `acceptance` target is each refused `forbidden` and writes no decision row.
- A6: `ready` conditions keep their control on every assessment, inside the report block as today, and readiness, Start, landing, and the server's decision handling are unchanged.
- A7: `docs/architecture/plans.md`, the "Plan validation" bullet, states that condition resolutions of every gate are made in the Validation section, `start` and `acceptance` on the effective assessment only, and that a `start` resolution reaches Start through a new report.

### Invariants

- I1: No file under `src/server/` or `src/shared/` changes, apart from tests.
- I2: The section never offers Resolve condition for a target that already has a `resolve-condition` decision, nor for a `start` or `acceptance` condition outside `carriedConditionsOf`, and offers at most one control per target.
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

- V1: `src/client/__tests__/planValidationUi.test.tsx` renders `TeamPlansView` and runs K1–K2, C1–C7, H1–H3, B1–B4 and T1 verbatim as table-driven cases: B1 and H1 with `report: null`; C6 and C7 on a newest `aligned` assessment that holds a `start` condition; T1 by rendering one detail before and after appending a newer alignment assessment. It adds A3's dialog text, payload, refusal, and disconnected cases. It kills M1 (the carried rule re-derived as "any assessment"), M2 (the K list moved back inside the report block), M3 (C6 rendered with C4's "replaces" copy), and M7 (the resolved line dropped from C5 and C7 rows, which fails C5, C7 and T1).
- V2: `src/server/__tests__/acceptanceConditionResolve.test.ts` proves A5 on the real-manager harness, killing M4 (`conditionsOf` in `src/server/plans/planComposition.ts` reading the newest report's `carriedConditions` instead of live decisions), M5 (the `caller.kind !== 'human'` refusal removed from `ValidationService.decide`), and M6 (the `input.conditions.length > 0` guard dropped from the condition wait in `src/shared/planSupervision.ts`).
- V3: `tests/e2e/plan-validation.spec.ts` gains a walkthrough proving A4 (a)–(d) through the Start dialog's preview against the fixture server, with desktop and mobile screenshots.
- V4: Each delta scenario of `specs/plan-validation/spec.md` has a `// @covers: plan-validation › The owner resolves conditions of every gate from the view › <scenario>` annotation above its test, and `scripts/__tests__/specCoverageGuard.test.ts` passes.
- V5: `git diff --stat origin/master -- src/server src/shared` lists test files only, and `bun run check` passes on the clean committed tree.

### Excluded

- X1: Any change to Start, approval, readiness, the input hash, landing, supervision, the attention queue, or the decision protocol.
- X2: A resolve control outside the Validation section (Start dialog, attention item, Today).
- X3: Revisiting which assessment readiness treats as effective for `ready` conditions or conflicts.
