# Tasks

## 1. Condition controls in the Validation section

- [ ] 1.1 In `src/client/__tests__/planValidationUi.test.tsx`, commit tables C (C1–C6) and H (H1–H3) from design.md verbatim as table-driven cases over a revision with an older and a newer alignment assessment, using the D5 test ids. Annotate them with `// @covers: plan-validation › The owner resolves conditions of every gate from the view › Two start conditions on an approved revision` and `› Superseded assessment offers no start or acceptance control`. Verify: they fail on the base component (red first).
- [ ] 1.2 In `src/client/components/team/PlanValidationSection.tsx`, compute `carriedConditionsOf(assessments, decisions)` per revision and render each condition row by table C, the resolved line from the newest `resolve-condition` decision on its target, and the `start` hint by table H against the newest report's `readiness.carriedConditions` (D1–D3, D5). Verify: 1.1 passes; cites C1–C6 and H1–H3, killing M1 (carried rule re-derived as "any assessment"), M2 (C5 offering a control), and M3 (H2 hint dropped).
- [ ] 1.3 Pass "<gate> condition: <text>" as the dialog's children for every condition control (D4), and add cases for A3: the dialog text, Confirm disabled on a blank rationale, the exact `team-plan-validation-decide` payload with its command id, an inline refusal, and every condition control disabled while disconnected. Verify: the cases pass and fail with the children or the target removed (I3, A3).

## 2. Server regression guards

- [ ] 2.1 Add `src/server/__tests__/acceptanceConditionResolve.test.ts` on the real-manager harness of `adviceAttentionLinks.test.ts` (A5): seed an approved revision whose newest assessment is `aligned-with-conditions` with one `start` and one `acceptance` condition, and a running execution whose change is `gating` at step `conditions`. Assert, before any decision, that `manager.planAttentionFacts(teamId)` gives the change the cause `{ kind: 'condition', conditions: [<acceptance text>] }` and the `WorkspaceRead` snapshot holds one `plan-condition` item with next action Resolve condition. Then a human `manager.validation.decide` of `resolve-condition` on the `acceptance` target, with no new report: the change names no condition wait, the item is gone, and the composed `conditionsOf` is empty. An agent caller's `decide` on the `start` target and on the `acceptance` target is each refused `forbidden`, and the decision rows are unchanged. Annotate with `› Acceptance condition releases a held change` and `› Agents cannot resolve a start or acceptance condition`. Verify: passes, and kills M4 (`conditionsOf` reading the newest report's `carriedConditions`), M5 (the human check removed from `decide`), and M6 (the `conditions.length > 0` guard dropped from the condition wait in `src/shared/planSupervision.ts`).

## 3. Browser walkthrough

- [ ] 3.1 In `tests/e2e/plan-validation.spec.ts` (and `tests/e2e/fixtures/planWalkthrough.ts` if seeding needs it), add a walkthrough: seed an approved revision with a Ready report whose newest assessment is `aligned-with-conditions` with two `start` conditions; open Start and see both quoted under `start-conditions-resolved`; resolve one, reload, see the rationale, Out of date naming assessments or decisions, and Start refusing `validation-current`; Validate and see Start quote only the other; resolve the second, Validate, and see `start-conditions-resolved` pass. Capture desktop and mobile screenshots. Annotate with `› Resolving one start condition`, `› Start after revalidation`, and `› Every start condition resolved`. Verify: `bun run build` then the spec passes under the fixture server (A4).

## 4. Documentation and check

- [ ] 4.1 Update the "Plan validation" bullet in `docs/architecture/plans.md` per A7. Verify: `grep -n "start" docs/architecture/plans.md` shows the new wording in that bullet.
- [ ] 4.2 Verify I1 with `git diff --stat origin/master -- src/server src/shared` (test files only), run `openspec validate resolve-carried-conditions --strict`, and run `bun run check` on the clean committed tree. The result maps every oracle id (C1–C6, H1–H3) and A1–A7 to a test title and its killed mutant (M1–M6).

## Workflow follow-up

- Archive the change after review, adding any coverage annotations the archive requires.
