# Proposal

## Why

Today an `integration-branch` plan completes as soon as its last change lands on the integration branch, before any of the work reaches the default branch. A Completed plan is then hidden from the Plans list by default, so an owed promotion drops out of sight, and "Completed" reads as "shipped" when nothing is in master yet.

## What Changes

- An `integration-branch` plan **stays open** after its last change lands, until a merged promotion carries every landed candidate onto the default branch. Only then does Kawai complete it as the system. A `direct` plan completes exactly as today.
- A new derived displayed state, **Awaiting promotion**, replaces In progress for an open plan whose execution of the current approved revision has completed while a landed candidate is still unpromoted. The lifecycle stays `open`, so nothing is stored and nothing is migrated. As an open plan it stays in the default Plans list, its Lead role keeps its authority, Start and revision approval stay available (the path to fix a failed promotion), and a strategy approval counts it as affected when its pin is stale.
- One shared derivation decides **delivered** (complete now) and **awaiting promotion** (stay open). Completion runs where an execution completes, as today, and also in the same transaction as a promotion's merged finish, so a promotion never finishes as merged without the completion it owes.
- A failed or cancelled promotion leaves the plan open and awaiting promotion.
- **Owner decision (roll back and retry):** an error while writing the completion inside a merged finish rolls back that finish's own transaction, and Kawai retries the finish. The error is not absorbed, so a promotion never finishes as merged without the completion it owes. The earlier record step (the merge commit, the promotion candidate and the slot release) stays durable and unchanged.
- **Behaviour change:** the owner's manual Complete needs a reason while the plan awaits promotion, as it already does while a change is not done.
- Plans that are already Completed but were never promoted are left as they are. The owner can still promote them, or reopen them.

## Capabilities

### New Capabilities
None.

### Modified Capabilities
- `plan-execution`: "An execution completes when its changes have landed". The execution still completes when its changes land. For an `integration-branch` plan, the plan's own completion waits for delivery.
- `integration-landing`: "Landing on the integration branch is acceptance" is replaced by "Landing on the integration branch is acceptance, not delivery". The landing fact, acceptance, and scheduling are unchanged, but the plan awaits promotion instead of completing. It is replaced rather than modified because its scenario "The plan completes before promotion" now states the opposite.
- `integration-promotion`: "Promotion works whatever the plan's state". A merged promotion now completes an open plan that it delivers, and a new requirement states when.
- `plans`: "Plan state is derived from lifecycle, approval, and links" gains Awaiting promotion. "The human closes and reopens plans" requires a reason to complete a plan that awaits promotion. "The Plans list hides closed plans by default" counts Awaiting promotion as open.

## Impact

- Server: `src/server/plans/execution/executionCompletion.ts` (execution completion is split from plan completion), a new delivery derivation beside it, `src/server/plans/landing/integration/promotionFinish.ts` and `PlanService.recordPromotionEvent` (completion inside the merged finish's transaction), `src/server/plans/planStore.ts` (`summary` reads the derived flag through a reader that `planComposition.ts` sets), `src/server/plans/planLifecycle.ts` (the reason rule for Complete), and the `plan_list` description in `src/server/plans/planTools.ts` (the new state among its filter values).
- Shared: `src/shared/plans.ts` (`PlanDisplayState` gains `awaiting-promotion`, plus its label), `src/shared/planIntegration.ts` (an `unpromoted` predicate beside `somethingToPromote`).
- Client: the Complete dialog's reason rule in `PlanLifecycleControls.tsx`. The Plans view renders the new label through `PLAN_STATE_LABELS`. The list filter and the rail already count every state except Completed and Cancelled as open, so they need no edit. Today's "Plans in flight" keeps listing In progress plans only.
- Docs: the plan-execution and plans bullets in `docs/architecture/`. No recovery-matrix row is needed, because the completion adds no recovery mechanism: it rides the promotion finish's existing transaction and replay key.
- No migration, no new table, no new agent tool, and no change to promotion steps or preconditions.
