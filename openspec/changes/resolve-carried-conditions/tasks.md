# Tasks

## 1. Condition controls in the Validation section

- [ ] 1.1 In `src/client/__tests__/planValidationUi.test.tsx`, render `TeamPlansView` and commit tables K (K1–K2), C (C1–C7), H (H1–H3), B (B1–B4) and T (T1) from design.md verbatim as table-driven cases, using the D6 test ids. Fixtures:
  - an older and a newer alignment assessment, with the older one's `start` condition undecided (C4) and decided (C5);
  - a newest `aligned` assessment holding a `start` condition, undecided (C6) and decided (C7);
  - the revision with `report: null` and with a report, for B1–B4 and H1;
  - T1: one detail whose resolved carried `start` target is a K2 row, rendered again after a newer alignment assessment is appended. The target's K row is gone, and its C5 row shows the "replaces" reason and the same rationale, with no control and no hint.

  Annotate them with `// @covers: plan-validation › The owner resolves conditions of every gate from the view › Two start conditions on an approved revision`, `› A start condition resolved before any report`, `› An older assessment's conditions are not carried`, `› A newest assessment that carries no conditions` and `› A resolved condition becomes historical`. Verify: they fail on the base component (red first).
- [ ] 1.2 In `src/client/components/team/PlanValidationSection.tsx`, compute `carriedConditionsOf(assessments, decisions)` per revision. Render the K list after the Validate control and outside the `report && …` block. Give each K2 row the resolved line from the newest `resolve-condition` decision on its target, and the `start` hint by table H against the newest report's `readiness.carriedConditions` (null report: H1). Render condition rows inside the report block by table C, leaving the `ready` control where it is. C5 and C7 rows read the same decisions for their resolved line (D1–D4, D3a, D6). Verify: 1.1 passes. It cites K1–K2, C1–C7, H1–H3, B1–B4 and T1, killing:
  - M1: the carried rule re-derived as "any assessment";
  - M2: the K list moved back inside the report block;
  - M3: C6 rendered with C4's "replaces" copy;
  - M7: the resolved line dropped from C5 and C7, which fails C5, C7 and T1.
- [ ] 1.3 Pass "<gate> condition: <text>" as the dialog's children for every K1 and C1 control (D5), and add cases for A3: the dialog text, Confirm disabled on a blank rationale, the exact `team-plan-validation-decide` payload with its command id, an inline refusal, and every condition control disabled while disconnected. Verify: the cases pass and fail with the children or the target removed (I3, A3).

## 2. Server regression guards

- [ ] 2.1 Add `src/server/__tests__/acceptanceConditionResolve.test.ts` on the real-manager harness of `adviceAttentionLinks.test.ts` (A5): seed an approved revision whose newest assessment is `aligned-with-conditions` with one `start` and one `acceptance` condition, and a running execution whose change is `gating` at step `conditions`. Assert, before any decision, that `manager.planAttentionFacts(teamId)` gives the change the cause `{ kind: 'condition', conditions: [<acceptance text>] }` and the `WorkspaceRead` snapshot holds one `plan-condition` item with next action Resolve condition. Then a human `manager.validation.decide` of `resolve-condition` on the `acceptance` target, with no new report: the change names no condition wait, the item is gone, and the composed `conditionsOf` is empty. An agent caller's `decide` on the `start` target and on the `acceptance` target is each refused `forbidden`, and the decision rows are unchanged. Annotate with `› Acceptance condition releases a held change` and `› Agents cannot resolve a start or acceptance condition`. Verify: passes, and kills M4 (`conditionsOf` reading the newest report's `carriedConditions`), M5 (the human check removed from `decide`), and M6 (the `conditions.length > 0` guard dropped from the condition wait in `src/shared/planSupervision.ts`).

## 3. Browser walkthrough

- [ ] 3.1 In `tests/e2e/plan-validation.spec.ts` (and `tests/e2e/fixtures/planWalkthrough.ts` if seeding needs it), add a walkthrough on an approved revision with a Ready report whose newest assessment is `aligned-with-conditions` with two `start` conditions. Read the Start dialog's preview each time, reopening the dialog after each step (D7): (a) both K1 controls show, `plan-execution-start-failures` lists `start-conditions-resolved` quoting both, and `plan-execution-start-confirm` is disabled; (b) resolve one and reload: its K2 row shows the rationale and the H2 hint, the standing reads Out of date naming assessments or decisions, the other row is K1, the preview lists `validation-current` ("inputs changed since report" naming assessments or decisions) and `start-conditions-resolved` still quoting both, and Start is disabled; (c) Validate: the preview has no `validation-current`, lists `start-conditions-resolved` quoting only the other, and Start is disabled; (d) resolve the second and Validate: the preview lists neither `validation-current` nor `start-conditions-resolved`. Never submit Start. Capture desktop and mobile screenshots. Annotate with `› Resolving one start condition`, `› Start after revalidation`, and `› Every start condition resolved`. Verify: `bun run build` then the spec passes under the fixture server (A4 (a)–(d)).

## 4. Documentation and check

- [ ] 4.1 Update the "Plan validation" bullet in `docs/architecture/plans.md` per A7. Verify: `grep -n "start" docs/architecture/plans.md` shows the new wording in that bullet.
- [ ] 4.2 Verify I1 with `git diff --stat origin/master -- src/server src/shared` (test files only), run `openspec validate resolve-carried-conditions --strict`, and run `bun run check` on the clean committed tree. The result maps every oracle id (K1–K2, C1–C7, H1–H3, B1–B4, T1) and A1–A7 to a test title and its killed mutant (M1–M7).

## Workflow follow-up

- Archive the change after review, adding any coverage annotations the archive requires.
