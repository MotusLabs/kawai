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
- `runPlanCommand` (`planCommands.ts`) takes one command id and a body that returns one event. Inside `store.atomically` it first replays or refuses that id (`replayOrRefuse`, module-private), then runs the body. A `PlanRefusal` thrown by the body rolls the transaction back and becomes the outcome. Any other error propagates, except that `PlanCommandRaceError` on the command's own id resolves by a second replay lookup. It announces the plan once, after commit. The store's `eventByCommand`, `insertEvent` and `setLifecycle`, and `payloadDifference`, are public. So a body can look up, compare and write a second command id inside the same transaction. bun:sqlite runs that transaction synchronously on one connection, so no other writer can record the same second id between the lookup and the insert.
- A `finishPromotion` that throws rolls back only its own command, `promo:<id>:finish`. Earlier commits stay, and the promotion stays `running` at the step it was at:
  - On the merged path, that step is `finish`. The `record` step committed `mergeSha`, the promotion candidate and the slot release in its own transaction (`promotionRunner.ts:185-194`), and `fast-forwarded` set the step to `finish` (`:195-201`).
  - A failure and the move limit finish from the current step (`:176-178`, `:182-184`), which stays unchanged.
  - The owner's Cancel is two commands (`PromotionService.ts:143-158`). `promotion-cancelled` commits `cancelReason` and cancels the effects, then `finishPromotion` runs as a second command.
  `PromotionRunner.advanceAll` catches the runner's error (`promotion_step_failed`). The team stays active while a promotion runs, so the next pass repeats the finish. For a cancelled promotion, the planner finishes it as cancelled from `cancelReason` (`promotionPlanner.ts:86-92`). After a restart, the same runner pass reaches it.
- `PlanStore` is constructed in `src/server/team/sessionMailbox.ts` (`new PlanStore(db)`), before `composePlanServices` (`planComposition.ts`) builds the integration store and receives the execution store. A constructor argument cannot carry a reader over those stores. `composePlanServices` already late-binds hooks it builds after `PlanService`, such as `onPlanClosed`.
- Readers of `PlanSummary.state` on master: `planStore.summary` (it derives the state); `PLAN_STATE_LABELS` (`src/shared/plans.ts`, a `Record` over the union); `TeamPlansView.tsx`, which renders `PLAN_STATE_LABELS[plan.state]` in the list row and the detail header; `planListFilter.ts` (`CLOSED_STATES` is `completed`, `cancelled`); `shell/TeamRail.tsx` (its open count excludes the same two states); `today/TodayView.tsx` ("Plans in flight" lists `state === 'in-progress'` only); `PlanService.list`, behind the `plan_list` tool (it filters by lifecycle or state with a free string, and `planTools.ts`'s description enumerates the states). Strategy impact reads the lifecycle, not the displayed state.
- Two integration tests assert today's completion on the integration landing: `integrationLandingScenarios.integration.test.ts` › "the plan completes on the last landing and shows as not yet promoted", and `promotionService.integration.test.ts` › "a completed plan is promoted, its lifecycle unchanged, with promotion-started recorded once", which expects the plan completed right after its `twoLandings` fixture. No `@covers` annotation names the removed scenario "The plan completes before promotion".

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

`unpromoted` is a new export beside `somethingToPromote`. Unlike `somethingToPromote`, it ignores running promotions, because a running promotion has not delivered anything yet. A server reader, `planDeliveryOf(planId)` in `src/server/plans/execution/planDelivery.ts`, gathers the input from `PlanStore`, `ExecutionStore` and `IntegrationStore` and calls the pure function. It returns a reading: `{ delivery, executionId, unpromoted }`, where `executionId` is the last execution's id (or null) and `unpromoted` lists each integration branch with unpromoted landed work and its target branch, for D5's message. Every reader goes through this one function, which avoids the "Several readers disagreeing on derived state" hazard.

The reader reaches its callers through `PlanStore`: `composePlanServices` sets it once with `plans.setDeliveryReader(planDeliveryOf)` before it returns, and `PlanStore.delivery(planId)` calls it. Until it is set, `delivery` returns `{ delivery: 'none', executionId: null, unpromoted: [] }`. That is the reading that keeps today's states, so tests and wiring that build a bare `PlanStore` behave as on master. `PlanService.delivery(planId)` exposes the same call to `finishPromotion`. `sessionMailbox.ts`, which constructs the store, is unchanged.

*Alternative rejected:* reuse `somethingToPromote`. It is false while a promotion runs, so a plan would flicker out of Awaiting promotion and could look delivered mid-promotion.

*Alternative rejected:* a stored flag or a new lifecycle value. The owner chose "open with a flag", so nothing new is stored and nothing needs a migration.

### D2 — Execution completion is split from plan completion

`completeIfLanded` still finishes the execution. It then reads `PlanStore.delivery` (the one derivation) and calls `completeBySystem` unless the reading is `awaiting-promotion`. In that case it writes nothing and logs `plan_execution_plan_left_open` with reason `awaiting-promotion`.

The plan is completed only for `delivered`, because at this point the finished execution is the plan's last one (Start requires no running execution). So the reading is T1, T3, T3u, T4, T5 or T8. `completeBySystem`'s own checks already refuse T1 (not open) and T8 (another revision), as today. Skipping only `awaiting-promotion` therefore writes exactly what "complete only when delivered" writes. It also keeps an unwired store (reading `none`) on master's path, so the existing direct completion tests pass unchanged (A5). For a `direct` last execution the reading is `delivered` whenever master completes it (T3, and T3u when older integration work is still unpromoted), so direct completion is unchanged. For an integration plan it is `delivered` only when nothing landed is unpromoted. That is reachable when an Apply removed the last unlanded change after an earlier promotion.

### D3 — Completion inside the merged finish

**The eligibility predicate.** A merged finish completes the plan only when all of these hold:
- (a) the plan is open;
- (b) its last execution ran the current approved revision;
- (c) that execution completed, rather than running or stopped;
- (d) after this promotion, no landed candidate on any of the plan's integration branches is unpromoted;
- (e) `exec:<E>:complete` is not yet recorded.

(a)–(c) are `planDelivery = delivered` (T3, T3u, T5). (d) is checked on its own: the reading's `unpromoted` list must be empty, which `delivered` alone does not ensure (T3u). (e) is `completeBySystemWithin`'s replay check. Every other merged finish commits with no completion.

`recordPromotionEvent` gains an optional `afterEvent` callback. It runs inside the same `runPlanCommand` transaction, after the `promotion-finished` event is inserted, and is skipped on a replay. For outcome `merged` only, `finishPromotion` passes a callback that:

1. reads `PlanService.delivery(planId)` (the promotion row is already finished, so `promotedThrough` includes it);
2. when the reading is `delivered` and its `unpromoted` list is empty, writes the completion through `completeBySystemWithin(planId, executionId)` with the reading's `executionId`;
3. otherwise, or when `completeBySystemWithin` returns a replay or a refusal, writes nothing and logs `plan_promotion_plan_left_open` with the delivery, the `unpromoted` list, or the refusal reason.

`completeBySystemWithin` is a new `PlanService` method. It holds the body of `completeBySystem` and opens no transaction and announces nothing. It uses the same command id `exec:<executionId>:complete` and the same payload `{ command: 'complete-by-system', executionId }`. It works with the existing command store, so `planCommands.ts` and `planStore.ts`'s command methods are unchanged. It runs in this order:

1. `store.eventByCommand(planId, commandId)`. A recorded event with no `payloadDifference` returns `{ ok: true, replayed: true }`, and a differing payload returns a `payload` refusal. Neither writes.
2. Then the existing checks: plan found and open, the execution found on this plan, and its revision equal to the current approved revision. Each failed check returns its refusal before any write. It is returned as a value, not thrown.
3. Only then `setLifecycle(planId, 'completed')` and `insertEvent(… kind 'completed', actor system …)`, returning `{ ok: true, replayed: false, event }`.

`completeBySystem` becomes `runPlanCommand(…, () => { const r = completeBySystemWithin(…); if (!r.ok) throw new PlanRefusal(r.reason, r.message); return r.event })`. Its outcomes are unchanged. `runPlanCommand` has already replayed the id, so step 1 finds nothing there.

**Absorbed and propagated failures.** The finish callback has no `try`/`catch`. It absorbs exactly these: a `none` or `awaiting-promotion` reading, and the replay or refusal that `completeBySystemWithin` returns as a value. Each of them writes nothing, so the merged finish commits alone (C3a, C3b, C4, C6, I1). Any error thrown inside the callback propagates: a SQLite error, an error from `setLifecycle` or `insertEvent`, a reader failure, or an unexpected `PlanCommandRaceError`. It goes through `recordPromotionEvent` and `runPlanCommand`, which roll back only the finish's own command, `promo:<id>:finish`: its promotion-row update, its effect and slot writes, `promotion-finished`, and any completion write. Earlier commits stay, in particular the `record` step's `mergeSha`, promotion candidate and slot release (see Context). Promotion steps are unchanged (Non-Goals). That error is not a `PlanRefusal`. `runPlanCommand`'s race branch looks up `promo:<id>:finish` only, finds nothing, and rethrows it. The promotion stays `running` at `finish`, and the runner's next pass repeats the finish (see Context). So a merged finish never commits without the completion that its delivered reading requires (I1, P3).

Catching a thrown error would commit the finish without its completion. With a bare `catch`, the plan's `setLifecycle('completed')` would commit without its `completed` event, a closed plan with no event. With the catch outside a savepoint (`store.atomically` nested), the plan would stay open and delivered. In both cases nothing retries the completion, because the team is no longer ticked. Both forms are mutant M6.

*Alternative rejected:* absorb an unexpected throw behind a savepoint, so the finish commits alone. This is the author's first intent (task note note-3ee58bc9). It would let a promotion finish as merged with an open plan that it delivered, and no trigger would be left to complete it. The owner's decision, that a promotion never finishes as merged without the completion it owes, rules that out, and propagation keeps the finish repeatable instead. The cost is that a persistent fault keeps the promotion `running` at `finish`, logged as `promotion_step_failed` on every pass. That blocks this plan's Start and Promote, but not the team's landing slot (see Risks). That fails closed and is visible. The owner chose this ("roll back and retry", proposal.md).

It reuses the existing command id and payload, so the triggers in D2 and D3 for one execution replay rather than duplicate (I2). One case follows: the owner reopens a plan that the system completed under `exec:<E>:complete`. Its later merged promotion then replays that id and leaves the plan open, as the owner left it. `runPlanCommand` already announces the plan after commit, so the completion needs no announce of its own.

*Alternative rejected:* complete in a separate step after commit, with a sweep as recovery. Nothing ticks a team after its promotion finished (see Context), so it would need a new startup reconciliation and a recovery-matrix row. The single transaction needs neither.

### D4 — Displayed state

`PlanDisplayState` gains `'awaiting-promotion'`, labelled **Awaiting promotion**. `planDisplayState(plan, linkedTaskCount, delivery = 'none')` returns it for an open plan with an approved revision when `delivery === 'awaiting-promotion'`. Otherwise it returns Draft, Ready, or In progress as today. `planStore.summary` passes `this.delivery(plan.id).delivery`. That is the late-bound reader of D1, which returns `none` until `composePlanServices` sets it, so tests and older wiring keep today's states.

Each reader of the state listed in Context, after the change:

- `PLAN_STATE_LABELS` gains the label. That is the only exhaustive `Record` over the union.
- `TeamPlansView.tsx` renders the label through `PLAN_STATE_LABELS` in the list row and the detail header, so it needs no edit. Its tests in `teamPlansView.test.tsx` assert the new label.
- `planListFilter.ts` and `TeamRail.tsx` count every state other than `completed` and `cancelled` as open, so the new state counts as open without any edit.
- `TodayView.tsx`'s "Plans in flight" keeps listing `in-progress` only, so an Awaiting promotion plan is not listed there. This is X1 (no Today item for an owed promotion). On master such a plan was Completed and was not listed either.
- `PlanService.list` filters with a free string, so `plan_list` with status `awaiting-promotion` works unchanged. The `plan_list` description in `planTools.ts` names the new state among its filter values. That is a description edit, not a new tool (X4).
- `PlanLifecycleControls.tsx` reads the state for D5.

### D5 — The Complete reason rule

In `closePlan`, Complete without a reason is refused while `store.delivery(planId).delivery === 'awaiting-promotion'`, with the message `Landed work is not promoted: <branch> → <target>[, …]. Completing anyway needs a reason.`, naming each entry of the reading's `unpromoted`. This check runs after the existing unfinished-changes check, so a plan with both conditions names the unfinished changes first. `PlanLifecycleControls` marks the reason as required under the same condition, read from the summary's `state`, and its dialog says the landed work is not promoted yet.

### D7 — Recovery and the recovery matrix

No recovery-matrix row is added. The rule in AGENTS.md (Engineering) asks for a row when a change adds a recovery mechanism (a startup reconciliation, an inspector, a replay key) or an exclusive slot, and D3 adds none of these:

- the completion commits or rolls back with the finish, inside the existing `promo:<id>:finish` transaction;
- it reuses the existing replay key `exec:<executionId>:complete`;
- a rolled-back finish is repeated by the runner's existing pass over running promotions;
- a restart before the finish reaches it through the existing restart inspection, matrix row "Candidate created; promotion record absent".

The rejected alternative (a separate step with a sweep) would have needed a row.

### D8 — Ordering with other changes

The MODIFIED and REMOVED blocks carry the main spec text of master 171c823c, edited only as this change states. `plan-lead-delegation` is still active and modifies other requirements of the same two capabilities. In `plans` it modifies "A plan is a durable, team-scoped record" and "Agents read and propose plans". In `plan-execution` it modifies "Only the human starts an execution". None of those blocks is one this change modifies, so the two archives may land in either order. Whichever archives second re-checks that its blocks still match the main text. No other active change touches `plans`, `plan-execution`, `integration-landing`, or `integration-promotion`.

### D6 — Which branches count

`unpromoted` scans every integration branch of the plan (`branchesOfPlan`), not only the current revision's branch. When a revision renames the branch, work left on the old branch keeps the plan awaiting promotion. Abandoning that work is a deliberate owner act: Complete with a reason (D5).

### Acceptance oracles

**Delivery table** (`planDelivery`). `L` is the lifecycle. `A` is whether the plan has an approved revision. `E` is the last execution: `none`, `running`, `stopped`, `done=` (completed, revision equal to the current approved revision), or `done≠` (completed, a different revision). `M` is that execution's landing mode. `U` is `unpromoted`.

| id | L | A | E | M | U | delivery | displayed state |
|---|---|---|---|---|---|---|---|
| T1 | closed | * | * | * | * | none | Completed / Cancelled |
| T2 | open | no | * | * | * | none | Draft |
| T3 | open | yes | done= | direct | no | delivered | In progress |
| T3u | open | yes | done= | direct | yes | delivered | In progress |
| T4 | open | yes | done= | integration | yes | awaiting-promotion | Awaiting promotion |
| T5 | open | yes | done= | integration | no | delivered | In progress |
| T6 | open | yes | none | * | * | none | Ready or In progress by links |
| T7 | open | yes | running / stopped | * | * | none | Ready or In progress by links |
| T8 | open | yes | done≠ | * | * | none | Ready or In progress by links |

Unreachable: `open, no approved revision, E ≠ none` is impossible on a never-approved plan. Start needs an approved revision and approval is never undone, so such a row would fall into T2 anyway. `U` can be `yes` for a direct last execution (T3u). Start takes the new revision's landing mode (`ExecutionService.ts:235`), and its prior-landing check is Git ancestry (`integrationStart.ts:46-50`). `promotedThrough` counts merged Kawai promotions only (`planIntegration.ts:166-172`). So integration work carried onto the default branch outside Kawai stays unpromoted after a later direct revision completes. T3u keeps direct completion as today, and it never shows Awaiting promotion. T3, T3u and T5 show In progress only in the instant before their completion commits. The displayed state is what a read inside that window returns.

**Completion triggers.** These fix the write each trigger makes when the trigger's writes succeed. The rows' "none" outcomes are the absorbed ones of D3. A thrown error inside a finish rolls back only that finish's command instead (I1), and P3 states that.

Event frame of a finish:
- C3 adds `promotion-finished` (`promo:<id>:finish`) and then `completed` (`exec:<E>:complete`), and sets the lifecycle to `completed`.
- C3a, C3b, C4, C5, C6 on a finish, and P3's no-fault cases, add exactly one `promotion-finished` and no `completed` event, and leave the lifecycle unchanged.
- C6 on the execution-completion trigger adds no event, and leaves the lifecycle unchanged.
- A rolled-back finish adds no event.

| id | trigger | delivery after the trigger's own writes | plan write |
|---|---|---|---|
| C1 | execution completes (`completeIfLanded`) | delivered | `completed` event `exec:<E>:complete`, actor system |
| C2 | execution completes | awaiting-promotion (T4: integration, E's revision still current) | none; plan stays open and shows Awaiting promotion |
| C2a | execution completes after the owner approved r2 while E (r1) ran | none (T8) | none; `completeBySystem` refuses on the revision; plan stays open and shows In progress, not Awaiting promotion |
| C3 | promotion finishes `merged`; (a)–(e) hold. A direct-execution case is the control twin of C4's T3u fixture, without B2: the promotion of B1 merges with an empty `unpromoted` list | delivered | in the same transaction, after `promotion-finished`: `completed` event `exec:<E>:complete`, lifecycle `completed` |
| C3a | promotion finishes `merged`, `exec:<E>:complete` already recorded with the same payload (inner replay) | delivered | none; (e) fails: `completeBySystemWithin` returns the replay; one `promotion-finished`, and the plan stays open |
| C3b | promotion finishes `merged`, `exec:<E>:complete` recorded with a different payload (a test fixture: the real payload is deterministic) | delivered | none; `completeBySystemWithin` returns a `payload` refusal; one `promotion-finished`, and the plan stays open |
| C4 | promotion of an open plan finishes `merged` | awaiting-promotion, none, or delivered with `unpromoted` not empty: (d) fails (T4: other landed work still unpromoted), (b) fails (T8: r2 approved after E (r1) completed, before the outcome is recorded, also when the restart inspection recovers the merge), or (c) fails (T7: the owner stopped E after one of two changes landed and promoted that increment) or (d) fails on its own (T3u, its own fixture: earlier integration revisions left landed candidates on two of the plan's branches, B1 and B2 (`branchesOfPlan`), and their commits reached the default branch outside Kawai; a later direct revision ran as E2 and finished as completed through `ExecutionStore.finishExecution` alone, a restart between `executionCompletion.ts:37` and `:38`, so `exec:<E2>:complete` is unused; a promotion of B1 then merges, and the reading is `delivered` with `unpromoted` [B2], so (a), (b), (c) and (e) hold and only (d) fails) | none; one `promotion-finished`, and the plan stays open |
| C5 | promotion finishes `failed:*` or `cancelled` | * | none; the completion callback is not invoked. The summary that `runPlanCommand` builds after the body still reads delivery once |
| C6 | any trigger on a plan that is not open ((a) fails) | * | none; a finish still commits with one `promotion-finished`; the execution-completion trigger adds no event |
| C7 | a replayed finish (`promo:<id>:finish` already recorded) | * | none; `afterEvent` does not run |

**Scenarios to rows.** A negative names the condition that fails.

| capability › scenario | row | completion? |
|---|---|---|
| plan-execution › The last landing completes the plan | C1, T3 | yes |
| plan-execution › A newer approved revision keeps the plan open | C2a, T8 | no: (b) |
| plan-execution › An integration plan's last landing leaves the plan open | C2, T4 | no: (d) |
| integration-landing › Landing closes the task | (unchanged landing write) | — |
| integration-landing › The plan awaits promotion | C2, T4 | no: (d) |
| integration-landing › A newer approval during the run | C2a, T8 | no: (b) |
| integration-promotion › Promoting a completed plan | C6, T1 | no: (a) |
| integration-promotion › Promoting part of a cancelled plan | C6, T1 | no: (a) |
| integration-promotion › The promotion completes the plan | C3, T5 | yes: (a)–(e) |
| integration-promotion › A completion write error rolls the finish back | C3 under P3's one-time fault | rolled back, then yes on the repeat |
| integration-promotion › A persistent completion write error | C3 under a fault that never clears; Risks | rolled back on every pass |
| integration-promotion › A failed promotion keeps the plan open | C5, T4 | no: the outcome is not merged |
| integration-promotion › A newer approved revision keeps the plan open | C4, T8 | no: (b) |
| integration-promotion › A restart before the merge is recorded | C3, T5; C7 for the repeat | yes: (a)–(e) |
| integration-promotion › A recovered merge after a newer approval | C4, T8 | no: (b) |
| integration-promotion › A stopped execution's increment is promoted | C4, T7 | no: (c) |
| integration-promotion › A reopened plan's promotion merges | C3a, T5; then R3 when every change is done, else R4 | no: (e) |
| integration-promotion › The owner closed the plan during the promotion | C6, T1 | no: (a) |
| plans › Completing with unfinished changes needs a reason | R4, R5 | — |
| plans › Completing an unpromoted plan needs a reason | R1, R2 | — |
| plans › Cancel without a reason refused, Reopen, Close is idempotent by command id | (unchanged) | — |
| plans › Ready becomes In progress, Draft until approved | T6, T2 | — |
| plans › Landed but unpromoted | T4 | — |
| plans › A direct revision after integration work merged outside Kawai | C1, T3u, then T3u after the reopen | yes, on its landing |
| plans › A new revision leaves Awaiting promotion | T8 | — |
| plans › the six Plans list scenarios | D4 (list filter) | — |

The reviewer's F9 reproduction is a different row. A legacy completed plan is reopened, a later revision with unfinished changes is approved, and then the old execution's promotion merges. That reading is T8, so the merge is C4 with (b) failing, and Complete then follows R4: it needs a reason. The round-4 reproduction keeps the approval and links an open task to a landed change before the merge. The merge is still C3a, and Complete follows R4.

C3a is the reviewer's case, and it follows from the owner's fixed command id `exec:<executionId>:complete`. An integration plan completed by the old code on its last landing, before any promotion, already holds `exec:<E>:complete`. If the owner reopens it, it shows Awaiting promotion (T4). When its first promotion merges, the reading is `delivered`, the inner command replays, and the plan stays open, showing In progress (T5 by links). The owner then completes it by hand. No reason is needed while every change of the revision is done (R3). An open task linked to a landed change after the reopen leaves that change unfinished, and Complete then needs a reason (R4). The same holds for a plan the system completed under this change and the owner reopened.

**A delivery-reader failure.** Every command that `runPlanCommand` runs reads delivery once more after its body, through `summary`. A reader that throws there propagates like any thrown error, so only that command rolls back. Earlier commits stay, and the promotion stays `running` at the step it was at (see Context):
- merged: at `finish`, with `mergeSha` and the promotion candidate intact. The next pass repeats the finish.
- `failed:*`: at its current step, unchanged. The next pass decides the failure again and finishes it.
- the owner's Cancel, a throw in its second command (the finish) only: the Cancel call fails with the error. `promotion-cancelled` and `cancelReason` stay committed, and the step is unchanged. The runner then finishes the promotion as cancelled from `cancelReason`.
- a throw in the Cancel's first command (`promotion-cancelled`'s own summary): that command rolls back, and nothing is committed. The summary never substitutes `none` for a failed read: a substituted reading would show a wrong state and could let a merged finish commit without its completion.

**Complete reason rule.**

| id | delivery | unfinished changes | reason | result |
|---|---|---|---|---|
| R1 | awaiting-promotion | none | empty | refused, naming the unpromoted work; nothing written. One R1 case has a promotion running with every task done, so `somethingToPromote` is false and M7 dies |
| R2 | awaiting-promotion | none | given | completed, reason recorded |
| R3 | none or delivered | none | empty | completed (today's behaviour) |
| R4 | * | some | empty | refused naming the changes (today's message) |
| R5 | * | some | given | completed, reason recorded (today's behaviour) |
| R6 | none or delivered | none | given | completed, reason recorded (today's behaviour) |

Completeness claim: every combination of `L × A × E × M × U` matches exactly one T row or the unreachable claim above. `src/shared/__tests__/planDelivery.test.ts` enumerates the cross product and asserts this.

**Properties.**

- **P1 (never completed while unpromoted).** Generator: seeded sequences of up to 12 commands from {land candidate, complete execution, approve a new revision, Start, Promote, finish promotion merged / failed / cancelled, owner Complete with reason, owner Cancel, Reopen, replay last finish}, over a fixture plan in integration mode with 1–3 changes. Seams: the real `PlanService`, `ExecutionStore`, `IntegrationStore` and `finishPromotion` over `freshTestDatabase`, with the `PlanStore` reader set to the real `planDeliveryOf`, and no GitHub. Property: after every command, a system-actor `completed` event exists only when `planDelivery` returned `delivered` in that event's transaction. Seed `0x5eed0c0d`, 200 cases through `propertyCases`.
- **P2 (at most once).** Same generator. Property: each execution id has at most one `completed` event, and a replayed finish changes no row.
- **P3 (finish atomicity).** Same generator. On a random merged finish where a completion write is due, because (a)–(e) hold (the reading is `delivered`, its `unpromoted` list is empty, and `exec:<E>:complete` is unused: C3), a plain `Error` (not a `PlanRefusal`) is injected into the completion's second write: the test's `PlanStore` throws from `insertEvent` for `exec:<E>:complete`, once, after `setLifecycle('completed')` has run. Property: the finish call throws, and the promotion stays `running` at `finish`. Neither the finish row, the `promotion-finished` event, the `completed` lifecycle, nor a `completed` event is persisted. Repeating that finish without the fault then writes the finish and the completion together, after `promotion-finished`. No fault is injected where no completion write is due: a reading that is not `delivered`, or `delivered` with a non-empty `unpromoted` list (C4), an inner replay (C3a), or a returned refusal (C3b). There the finish commits with no completion: the lifecycle is unchanged, and the plan gains exactly one `promotion-finished` and no `completed` event.

A second fault mode makes the delivery reader throw once, on its first call inside `promo:<id>:finish`, for a `failed:*` finish or for the owner's Cancel. Assertions:
- No `promotion-finished` is added, and the promotion's step is unchanged.
- For a Cancel, `promotion-cancelled` and `cancelReason` stay committed.
- A runner pass then commits the failed or cancelled finish (C5). Seed `0x5eed0c0e`, 100 cases.

## Implementation contract

### Acceptance
- A1: `planDelivery` returns the delivery and `planDisplayState` the displayed state of every row T1–T8 with T3u, and every combination of the table's axes matches exactly one row or the stated unreachable claim.
- A2: Each completion trigger writes exactly what rows C1–C7 (with C2a, C3a and C3b) state: the event kind, actor, command id `exec:<executionId>:complete`, and its order after `promotion-finished` in C3.
- A3: Complete follows rows R1–R6. R1's refusal names the unpromoted work and writes nothing.
- A4: An integration plan whose last change lands stays open and shows Awaiting promotion, and a merged promotion that carries its last landed candidate completes it when D3's (a)–(e) hold (the delta scenarios "The plan awaits promotion" and "The promotion completes the plan").
- A5: A direct plan completes on its last landing exactly as before. The existing completion tests pass unchanged.
- A6: The Plans list shows an Awaiting promotion plan by default with the label **Awaiting promotion**, and the Complete dialog requires a reason for it. In the served frontend (`dist/client`), the plan's state reads Awaiting promotion after its last landing and Completed after the merged promotion.

### Invariants
- I1: Inside a merged finish, a non-delivered reading, a replay, or a refusal returned by `completeBySystemWithin` writes nothing and logs `plan_promotion_plan_left_open`, and the finish commits. Any error thrown inside the callback propagates and rolls back only the finish's own command (`promo:<id>:finish`). The earlier `record` step stays durable, and the runner repeats the finish. A promotion never finishes as merged without the completion that (a)–(e) require.
- I2: Each execution has at most one system `completed` event, whichever trigger writes it.
- I3: A plan whose last execution ran in `integration-branch` mode is never completed by the system while `unpromoted` is true. A direct last execution completes on landing as today, even with older integration work unpromoted (T3u).
- I4: Every reader of delivery (summary, `completeIfLanded`, the finish callback, `closePlan`) calls `PlanStore.delivery`, the one `planDeliveryOf`/`planDelivery` derivation that `composePlanServices` sets.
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
- `src/server/plans/planTools.ts`
- `src/client/components/team/PlanLifecycleControls.tsx`
- `src/shared/__tests__/**`
- `src/server/__tests__/**`
- `src/client/__tests__/**`
- `tests/e2e/plan-integration.spec.ts`
- `docs/architecture/plans.md`
- `docs/architecture/plan-execution.md`

### Verification
- V1: `src/shared/__tests__/planDelivery.test.ts` commits T1–T8 with T3u verbatim as a table-driven test plus the completeness enumeration. It kills M1 (T4 returns `delivered` when `unpromoted` ignores branches above `promotedThrough`) and M2 (T8 returns `awaiting-promotion` when the revision check is dropped).
- V2: `src/server/__tests__/planDeliveryCompletion.test.ts` commits C1–C7, C2a, C3a and C3b as table rows over the real stores. C2a and C4 include the ineligible landing (r2 approved while E runs) and the ineligible recovered merge (r2 approved before the restart inspection records the merge). C5 asserts, through a spy on the wired reader, that the completion callback is not invoked while the summary still reads delivery. It kills M3 (`completeIfLanded` calls `completeBySystem` unconditionally), M4 (the completion runs before the `promotion-finished` insert), M5 (`afterEvent` also runs for `failed`), and M8 (the finish callback completes on `delivered` without checking the `unpromoted` list): the C4 T3u case kills M8, and its C3 control twin shows the fixture can complete.
- V3: The same file runs P1–P3 through `propertyCases` with the stated seeds and counts. P3 kills M6 (the callback catches the injected write error, either bare, which commits the finish with a `completed` lifecycle and no event, or outside a nested savepoint, which commits the finish with the plan open).
- V4: `src/server/__tests__/planConnections.test.ts` gains R1–R6. It kills M7 (the reason check reads `somethingToPromote` instead of the derivation, so R1's running-promotion case completes without a reason).
- V5: `src/client/__tests__/planListFilter.test.ts` and `src/client/__tests__/teamPlansView.test.tsx` cover A6, with `@covers` annotations on the delta scenarios "A plan awaiting promotion stays listed" and "Completing an unpromoted plan needs a reason".
- V6: Every delta scenario has a `@covers` annotation, and `bun run check` passes on the committed tree.
- V7: `tests/e2e/plan-integration.spec.ts`, run in a real browser after `bun run build`, asserts that `plan-state` reads Awaiting promotion once the candidate lands and that the Complete dialog marks its reason required. After the promotion merges, it asserts that `plan-state` reads Completed. It runs with the fixture webServer in a disposable checkout and database on a spare port, never against a live server.

### Excluded
- X1: No Today, attention-queue, or rail item for an owed promotion.
- X2: Plans already completed before this change are not reopened or migrated.
- X3: No change to the Team page button pending states, which is a separate concern.
- X4: No new agent tool. `plan_get` and `plan_list` show the new state through the existing summary.

## Risks / Trade-offs

- [An Awaiting promotion plan stays open, so Lead mail, decision cards, and strategy impact reviews keep including it] → This is intended (the owner's choice). A strategy approval that lists it as affected is the last chance to stop it before it reaches master.
- [Work left on an old integration branch after a rename keeps the plan awaiting forever] → D6: the owner completes it with a reason, and the refusal names the unpromoted work.
- [`PlanStore` gains a dependency on execution and integration reads] → It is a late-bound reader that `composePlanServices` sets, with a `'none'` default, so the store keeps no import of either store, and the existing tests keep today's states.
- [The reader is never set in production, so no plan ever shows Awaiting promotion and no merged finish completes a plan] → Task 2.2 verifies the summary through `composePlanServices`, not a bare store, and P1–P3 set the reader to the real `planDeliveryOf`.
- [Adding a `PlanDisplayState` member breaks exhaustive `Record`s and switches] → The typecheck finds them. On master the only one is `PLAN_STATE_LABELS`. The other readers are listed in D4.
- [A persistent completion error inside a merged finish] → The error propagates (D3), so only the finish's own command rolls back, and the promotion stays `running` at `finish` with its recorded merge intact. `PromotionRunner.advanceAll` retries it on every pass and logs `promotion_step_failed`. The radius, on master 171c823c, is as follows.
  - The team's landing slot is not held, so other plans keep landing. The runner releases the slot at the `record` step, in the same transaction as `mergeSha`, before `fast-forward` and `finish` (`promotionRunner.ts:185-192`).
  - A merged promotion is not a live holder: its liveness check requires `mergeSha === null` (`promotionComposition.ts:50-55`).
  - `finishPromotion`'s `releaseSlotFor` (`promotionFinish.ts:45`) is a no-op on this path.
  - What stays blocked, until the fault is fixed, is this plan's Promote (`no-promotion`, `PromotionService.ts:118`) and this plan's Start (`promotion-idle`, `startPreconditions.ts:164`, which refuses while the plan has a running promotion).
  This is the owner's decision ("roll back and retry", recorded in proposal.md) and the Lead's (note-eceb4b3e). It is preferred to finishing as merged with a delivered plan left open, which no trigger would complete.
- [`afterEvent` nested inside `runPlanCommand`] → `completeBySystemWithin` opens no transaction and announces nothing. Only the outer command commits and announces. Its refusals are returned as values before any write, so the callback absorbs them without a savepoint.

## Migration Plan

No data migration. On deploy, an open integration plan whose execution had already completed (the plan stayed open because a newer revision had been approved) is classified by the same derivation. Plans already completed stay completed. Rollback is a plain revert: completed plans stay completed, and an Awaiting promotion plan reverts to showing In progress, open, as the old code would leave it.
