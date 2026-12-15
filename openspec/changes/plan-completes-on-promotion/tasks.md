# Tasks

## 1. The delivery derivation

- [ ] 1.1 Add `unpromoted(views)` to `src/shared/planIntegration.ts`: true when any landed increment candidate on any branch has `seq` above that branch's `promotedThroughSeq`, whether or not a promotion is running (D1, D6). Verify with unit rows in `src/shared/__tests__/planIntegration.test.ts` for a running promotion, a merged one, and two branches.
- [ ] 1.2 Add the pure `planDelivery(input)` in `src/shared/planDelivery.ts` (D1). Commit table T1–T8 verbatim as a table-driven test in `src/shared/__tests__/planDelivery.test.ts`, together with the completeness enumeration over `L × A × E × M × U`. Verify V1: the test passes and kills M1 and M2 (cite the oracle ids T1–T8).
- [ ] 1.3 Add the server reader `planDeliveryOf(planId)` in `src/server/plans/execution/planDelivery.ts`, built over `ExecutionStore.latestForPlan`, the execution's landing mode, and `integrationViews`. Verify with a store-backed test that the reader returns T3, T4, and T5 for fixture rows.

## 2. Displayed state and the Complete reason rule

- [ ] 2.1 Add `'awaiting-promotion'` to `PlanDisplayState` and to `PLAN_STATE_LABELS` (**Awaiting promotion**), and give `planDisplayState` the `delivery` argument (D4). Fix every exhaustive use the typecheck reports. Verify the T-rows' displayed-state column in `planDelivery.test.ts` and `bun run typecheck`.
- [ ] 2.2 Give `PlanStore` the optional `delivery` reader (default `'none'`), use it in `summary`, and pass `planDeliveryOf` from the plans composition (D4, I4). Verify that a summary test shows Awaiting promotion for a T4 fixture, and that the existing plan store tests pass unchanged.
- [ ] 2.3 Add the D5 refusal to `closePlan` after the unfinished-changes check. Commit R1–R4 as table rows in `src/server/__tests__/planConnections.test.ts`, with `@covers: plans › The human closes and reopens plans › Completing an unpromoted plan needs a reason`. Verify V4: the rows pass and kill M7 (cite R1–R4).
- [ ] 2.4 Make `PlanLifecycleControls` require the reason when the summary's state is `awaiting-promotion`. Cover A6 in `src/client/__tests__/planListFilter.test.ts` and `teamPlansView.test.tsx`, with `@covers` annotations on "A plan awaiting promotion stays listed", "Landed but unpromoted", and "A new revision leaves Awaiting promotion". Verify V5.
- [ ] 2.5 Update the plans bullet in `docs/architecture/plans.md` (displayed states, the Complete reason rule). Verify by reading it against D4 and D5.

## 3. Completion triggers

- [ ] 3.1 Split `completeIfLanded` (D2): finish the execution, then complete the plan only when `planDeliveryOf` says `delivered`. Commit rows C1, C2, and C6 in `src/server/__tests__/planDeliveryCompletion.test.ts`, with `@covers` annotations on the plan-execution scenarios "The last landing completes the plan", "A newer approved revision keeps the plan open", and "An integration plan's last landing leaves the plan open", and on integration-landing's "The plan awaits promotion". Verify that M3 is killed (cite C1, C2) and that the existing direct-landing completion tests pass unchanged (A5).
- [ ] 3.2 Add `completeBySystemWithin` (no transaction, no announce, same command id and payload as `completeBySystem`), and make `completeBySystem` delegate to it inside `runPlanCommand` (D3). Verify that the existing `completeBySystem` tests pass and that a replay of either form writes no second event (I2).
- [ ] 3.3 Give `recordPromotionEvent` the `afterEvent` callback, and pass the merged-only completion callback from `finishPromotion` (D3). The callback catches every error, logs `plan_promotion_plan_left_open`, and writes nothing on a refusal (I1). Commit rows C3, C4, C5, and C7, with `@covers` annotations on the integration-promotion scenarios "The promotion completes the plan", "A failed promotion keeps the plan open", "A newer approved revision keeps the plan open", "A restart before the merge is recorded", and "The owner closed the plan during the promotion". Verify that M4 and M5 are killed (cite C3, C5).
- [ ] 3.4 Run P1–P3 in `planDeliveryCompletion.test.ts` through `propertyCases`, with seeds `0x5eed0c0d` (200 cases) and `0x5eed0c0e` (100 cases), over `freshTestDatabase`. Verify V3: the properties hold, and P3 kills M6 (cite P1–P3).
- [ ] 3.5 Keep "Promoting a completed plan" and "Promoting part of a cancelled plan" covered against the modified requirement, in `src/server/__tests__/promotionService.integration.test.ts` or the new file. Verify the `@covers` annotations resolve.
- [ ] 3.6 Update the plan-execution bullet in `docs/architecture/plan-execution.md`: execution completion versus plan completion, and completion inside the merged finish. Verify by reading it against D2 and D3, including the sentence "the plan's lifecycle is untouched, so a completed or cancelled plan promotes", which must now say that a merged promotion completes an open plan it delivers.

## 4. Integration check

- [ ] 4.1 Run the real `parseContract` on the committed `design.md` (zero problems), `openspec validate plan-completes-on-promotion --strict`, and `bun run check --full-properties` on the clean committed tree. Map each oracle id (T1–T8, C1–C7, R1–R4, P1–P3) to its test title and killed mutant in the result (V6).

## Workflow follow-up

- Archive the change once the review requirements are met. Archiving removes integration-landing's "Landing on the integration branch is acceptance" and adds its replacement, so every ADDED or MODIFIED scenario left in the main specs needs a covering `@covers` annotation in the archiving change.
