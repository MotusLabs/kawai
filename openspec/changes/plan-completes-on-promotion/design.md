# Design

## Context

See proposal.md for the motivation. Current state, as read on master at 171c823c:

- `completeIfLanded` (`src/server/plans/execution/executionCompletion.ts`) finishes a running execution once every change of its current revision has landed. It then calls `PlanService.completeBySystem(planId, executionId)` under the command id `exec:<executionId>:complete`. That call refuses a plan that is not open, or whose current approved revision differs from the execution's, and the refusal only logs. It runs after every landing fact, after an Apply commits, and on each executor pass over running executions.
- An integration-branch landing records the change `landed` and then runs "acceptance and completion as in direct landing", so the plan completes with nothing promoted.
- A promotion finishes only through `finishPromotion` (`promotionFinish.ts`). In one transaction it runs `PlanService.recordPromotionEvent` with `promotion-finished` under `promo:<id>:finish`: the `within` callback finishes the row, then the event is inserted. `recordPromotionEvent` never reads the plan's state.
- `promotedThrough` (`src/shared/planIntegration.ts`) takes each branch's highest `through_seq` over merged promotions. `somethingToPromote` is false while a promotion runs.
- Promote requires `no-execution`, and Start requires `promotion-idle`. An execution and a promotion of one plan therefore never run at the same time.
- The displayed state is derived in `planStore.summary` by `planDisplayState(plan, linkedTaskCount)`, from the lifecycle and links only.
- The executor wakes teams that have running executions or promotions. A team with neither is not ticked, so nothing after a finished promotion would retry a completion that a separate step missed.

## Goals / Non-Goals

**Goals:**
- One derivation answers "is this plan's work delivered, awaiting promotion, or neither". The displayed state, both completion triggers, and the Complete reason rule all read it.
- The merged finish and the plan's completion commit together.
- A `direct` plan behaves exactly as it does today.

**Non-Goals:**
- No new lifecycle value, column, table, or migration.
- No change to Promote's preconditions, its steps, the landing slot, or the Start preconditions.
- No Today or attention-queue item for an owed promotion.
- No change to plans that are already Completed or Cancelled.

## Decisions

### D1 — One delivery derivation

`planDelivery(input): 'none' | 'awaiting-promotion' | 'delivered'` is a pure function in `src/shared/planDelivery.ts`. Its input:

- the plan's lifecycle and current approved revision;
- the last execution of the plan (`latestForPlan`): its state, revision, and landing mode;
- `unpromoted`: whether any landed increment candidate on any of the plan's integration branches has `seq` above that branch's `promotedThrough` value.

`unpromoted` is a new export beside `somethingToPromote`. Unlike `somethingToPromote`, it ignores running promotions, because a running promotion has not delivered anything yet. A server reader, `planDeliveryOf(planId)` in `src/server/plans/execution/planDelivery.ts`, gathers the input from `ExecutionStore` and `IntegrationStore` and calls the pure function. Every reader goes through this one function, which avoids the "Several readers disagreeing on derived state" hazard.

*Alternative rejected:* reuse `somethingToPromote`. It is false while a promotion runs, so a plan would flicker out of Awaiting promotion and could look delivered mid-promotion.

*Alternative rejected:* a stored flag or a new lifecycle value. The owner chose "open with a flag", so nothing new is stored and nothing needs a migration.

### D2 — Execution completion is split from plan completion

`completeIfLanded` still finishes the execution. It then reads `planDeliveryOf` and calls `completeBySystem` only for `delivered`. For a `direct` plan that is every time it calls it today, so direct behaviour is unchanged (oracle row T3). For an integration plan, the result is `delivered` only when nothing landed is unpromoted, which is reachable when an Apply removed the last unlanded change after an earlier promotion.

### D3 — Completion inside the merged finish

`recordPromotionEvent` gains an optional `afterEvent` callback. It runs inside the same `runPlanCommand` transaction, after the `promotion-finished` event is inserted, and is skipped on a replay. For outcome `merged` only, `finishPromotion` passes a callback that:

1. reads `planDeliveryOf` (the promotion row is already finished, so `promotedThrough` includes it);
2. when the result is `delivered`, writes the completion through `completeBySystemWithin(planId, executionId)`. This is the body of `completeBySystem`, without its own transaction or announce: the same command id `exec:<executionId>:complete`, the same payload `{ command: 'complete-by-system', executionId }`, and replay-or-refuse first;
3. otherwise, or on any refusal, writes nothing and logs `plan_promotion_plan_left_open`.

The callback never throws, so a completion can never roll back the merged finish (I1). It reuses the existing command id and payload, so the triggers in D2 and D3 for one execution replay rather than duplicate (I2). `runPlanCommand` already announces the plan after commit, so the completion needs no announce of its own.

*Alternative rejected:* complete in a separate step after commit, with a sweep as recovery. Nothing ticks a team after its promotion finished (see Context), so it would need a new startup reconciliation and a recovery-matrix row. The single transaction needs neither.

### D4 — Displayed state

`PlanDisplayState` gains `'awaiting-promotion'`, labelled **Awaiting promotion**. `planDisplayState(plan, linkedTaskCount, delivery)` returns it for an open plan with an approved revision when `delivery === 'awaiting-promotion'`. Otherwise it returns Draft, Ready, or In progress as today. `PlanStore` takes an optional constructor reader `delivery?: (planId) => PlanDelivery`, defaulting to `'none'`, so tests and older wiring keep today's states. The plans composition passes `planDeliveryOf`. In the client, `planListFilter.ts`'s closed-state list stays `completed` and `cancelled`, so the new state counts as open without any change there. Only `PLAN_STATE_LABELS` in `src/shared/plans.ts` and the tests change.

### D5 — The Complete reason rule

In `closePlan`, Complete without a reason is refused while `delivery === 'awaiting-promotion'`, with the message `The plan's landed work is not promoted to <target>. Completing anyway needs a reason.` This check runs after the existing unfinished-changes check, so a plan with both conditions names the unfinished changes first. `PlanLifecycleControls` marks the reason as required under the same condition, read from the summary's `state`.

### D6 — Which branches count

`unpromoted` scans every integration branch of the plan (`branchesOfPlan`), not only the current revision's branch. When a revision renames the branch, work left on the old branch keeps the plan awaiting promotion. Abandoning that work is a deliberate owner act: Complete with a reason (D5).

### Acceptance oracles

**Delivery table** (`planDelivery`). `L` is the lifecycle. `A` is whether the plan has an approved revision. `E` is the last execution: `none`, `running`, `stopped`, `done=` (completed, revision equal to the current approved revision), or `done≠` (completed, a different revision). `M` is that execution's landing mode. `U` is `unpromoted`.

| id | L | A | E | M | U | delivery | displayed state |
|---|---|---|---|---|---|---|---|
| T1 | closed | * | * | * | * | none | Completed / Cancelled |
| T2 | open | no | * | * | * | none | Draft |
| T3 | open | yes | done= | direct | * | delivered | In progress |
| T4 | open | yes | done= | integration | yes | awaiting-promotion | Awaiting promotion |
| T5 | open | yes | done= | integration | no | delivered | In progress |
| T6 | open | yes | none | * | * | none | Ready or In progress by links |
| T7 | open | yes | running / stopped | * | * | none | Ready or In progress by links |
| T8 | open | yes | done≠ | * | * | none | Ready or In progress by links |

Unreachable: `open, no approved revision, E ≠ none` is impossible on a never-approved plan. Start needs an approved revision and approval is never undone, so such a row would fall into T2 anyway. `U` for a direct plan is always `no`, since a direct plan has no branches, and the `*` covers it. T3 and T5 show In progress only in the instant before their completion commits. The displayed state is what a read inside that window returns.

**Completion triggers.** These fix the write each trigger makes.

| id | trigger | delivery after the trigger's own writes | plan write |
|---|---|---|---|
| C1 | execution completes (`completeIfLanded`) | delivered | `completed` event `exec:<E>:complete`, actor system |
| C2 | execution completes | awaiting-promotion or none | none; plan stays open |
| C3 | promotion finishes `merged` | delivered | in the same transaction, after `promotion-finished`: `completed` event `exec:<E>:complete` |
| C4 | promotion finishes `merged` | awaiting-promotion or none (e.g. T8 after a newer approval) | none |
| C5 | promotion finishes `failed:*` or `cancelled` | * | none; no delivery read |
| C6 | any trigger on a plan that is not open | * | none; the finish still commits |
| C7 | a replayed finish (`promo:<id>:finish` already recorded) | * | none; `afterEvent` does not run |

**Complete reason rule.**

| id | delivery | unfinished changes | reason | result |
|---|---|---|---|---|
| R1 | awaiting-promotion | none | empty | refused, naming the unpromoted work |
| R2 | awaiting-promotion | none | given | completed, reason recorded |
| R3 | none or delivered | none | empty | completed (today's behaviour) |
| R4 | * | some | empty | refused naming the changes (today's message) |

Completeness claim: every combination of `L × A × E × M × U` matches exactly one T row or the unreachable claim above. `src/shared/__tests__/planDelivery.test.ts` enumerates the cross product and asserts this.

**Properties.**

- **P1 (never completed while unpromoted).** Generator: seeded sequences of up to 12 commands from {land candidate, complete execution, approve a new revision, Start, Promote, finish promotion merged / failed / cancelled, owner Complete with reason, owner Cancel, Reopen, replay last finish}, over a fixture plan in integration mode with 1–3 changes. Seams: the real `PlanService`, `ExecutionStore`, `IntegrationStore` and `finishPromotion` over `freshTestDatabase`, with no GitHub. Property: after every command, a system-actor `completed` event exists only when `planDelivery` returned `delivered` in that event's transaction. Seed `0x5eed0c0d`, 200 cases through `propertyCases`.
- **P2 (at most once).** Same generator. Property: each execution id has at most one `completed` event, and a replayed finish changes no row.
- **P3 (finish atomicity).** Same generator, with a thrown error injected at the end of `afterEvent`'s transaction body on a random merged finish. Property: neither the finish row, the `promotion-finished` event, nor a completion is persisted. The rerun of that finish then writes both. Seed `0x5eed0c0e`, 100 cases.

## Implementation contract

### Acceptance
- A1: `planDelivery` returns the delivery and `planDisplayState` the displayed state of every row T1–T8, and every combination of the table's axes matches exactly one row or the stated unreachable claim.
- A2: Each completion trigger writes exactly what rows C1–C7 state: the event kind, actor, command id `exec:<executionId>:complete`, and its order after `promotion-finished` in C3.
- A3: Complete follows rows R1–R4. R1's refusal names the unpromoted work and writes nothing.
- A4: An integration plan whose last change lands stays open and shows Awaiting promotion, and a merged promotion that carries its last landed candidate completes it (the delta scenarios "The plan awaits promotion" and "The promotion completes the plan").
- A5: A direct plan completes on its last landing exactly as before. The existing completion tests pass unchanged.
- A6: The Plans list shows an Awaiting promotion plan by default with the label **Awaiting promotion**, and the Complete dialog requires a reason for it.

### Invariants
- I1: Completion inside a merged finish never throws and never rolls back the finish. A refusal or a non-delivered plan writes nothing and logs `plan_promotion_plan_left_open`.
- I2: Each execution has at most one system `completed` event, whichever trigger writes it.
- I3: An `integration-branch` plan is never completed by the system while `unpromoted` is true.
- I4: Every reader of delivery (summary, `completeIfLanded`, the finish callback, `closePlan`) calls the one `planDeliveryOf`/`planDelivery` derivation.
- I5: No migration, new table, or stored delivery value is added.

### Scope
- `src/shared/planDelivery.ts`
- `src/shared/plans.ts`
- `src/shared/planIntegration.ts`
- `src/server/plans/execution/planDelivery.ts`
- `src/server/plans/execution/executionCompletion.ts`
- `src/server/plans/landing/integration/promotionFinish.ts`
- `src/server/plans/PlanService.ts`
- `src/server/plans/planStore.ts`
- `src/server/plans/planLifecycle.ts`
- `src/server/plans/**/*Composition.ts`
- `src/client/components/team/PlanLifecycleControls.tsx`
- `src/shared/__tests__/**`
- `src/server/__tests__/**`
- `src/client/__tests__/**`
- `docs/architecture/plans.md`
- `docs/architecture/plan-execution.md`

### Verification
- V1: `src/shared/__tests__/planDelivery.test.ts` commits T1–T8 verbatim as a table-driven test plus the completeness enumeration. It kills M1 (T4 returns `delivered` when `unpromoted` ignores branches above `promotedThrough`) and M2 (T8 returns `awaiting-promotion` when the revision check is dropped).
- V2: `src/server/__tests__/planDeliveryCompletion.test.ts` commits C1–C7 as table rows over the real stores. It kills M3 (`completeIfLanded` calls `completeBySystem` unconditionally), M4 (the completion runs before the `promotion-finished` insert), and M5 (`afterEvent` also runs for `failed`).
- V3: The same file runs P1–P3 through `propertyCases` with the stated seeds and counts. P3 kills M6 (the callback catches the injected error and commits the finish alone).
- V4: `src/server/__tests__/planConnections.test.ts` gains R1–R4. It kills M7 (the reason check reads `somethingToPromote` instead of the derivation, so R1 passes while a promotion runs).
- V5: `src/client/__tests__/planListFilter.test.ts` and `src/client/__tests__/teamPlansView.test.tsx` cover A6, with `@covers` annotations on the delta scenarios "A plan awaiting promotion stays listed" and "Completing an unpromoted plan needs a reason".
- V6: Every delta scenario has a `@covers` annotation, and `bun run check` passes on the committed tree.

### Excluded
- X1: No Today, attention-queue, or rail item for an owed promotion.
- X2: Plans already completed before this change are not reopened or migrated.
- X3: No change to the Team page button pending states, which is a separate concern.
- X4: No new agent tool. `plan_get` and `plan_list` show the new state through the existing summary.

## Risks / Trade-offs

- [An Awaiting promotion plan stays open, so Lead mail, decision cards, and strategy impact reviews keep including it] → This is intended (the owner's choice). A strategy approval that lists it as affected is the last chance to stop it before it reaches master.
- [Work left on an old integration branch after a rename keeps the plan awaiting forever] → D6: the owner completes it with a reason, and the refusal names the unpromoted work.
- [`PlanStore` gains a dependency on execution and integration reads] → It is injected as a reader with a `'none'` default, so the store keeps no import of either store, and the existing tests keep today's states.
- [Adding a `PlanDisplayState` member breaks exhaustive `Record`s and switches] → The typecheck finds them. They are the label map, the filter, and the tests.
- [`afterEvent` nested inside `runPlanCommand`] → `completeBySystemWithin` opens no transaction and announces nothing. Only the outer command commits and announces.

## Migration Plan

No data migration. On deploy, an open integration plan whose execution had already completed (the plan stayed open because a newer revision had been approved) is classified by the same derivation. Plans already completed stay completed. Rollback is a plain revert: completed plans stay completed, and an Awaiting promotion plan reverts to showing In progress, open, as the old code would leave it.
