// The one way a promotion finishes (integration-candidates D10 step 10 and
// its failure rule): in one transaction it cancels the promotion's pending and unknown
// effects, releases the landing slot if the promotion holds it, finishes the
// row with its outcome and detail, queues `close-pr` when a pull request was
// or may have been opened and the promotion did not merge, and records `promotion-finished`
// through `PlanService.recordPromotionEvent` under `promo:<id>:finish`, so
// the event is written exactly once whoever finishes it — the runner, a
// Cancel, or a restart repeating the step. A merged finish then completes the
// plan it delivers in the same transaction (plan-completes-on-promotion D3):
// a reading that is not delivered, landed work still unpromoted, or a replay
// or refusal from `completeBySystemWithin` writes nothing and the finish
// commits alone; any thrown error rolls the whole finish back, so the runner
// repeats it and a promotion never finishes merged without its completion.
import type { PromotionOutcome } from '../../../../shared/planIntegration'
import { logger } from '../../../logger'
import type { ExecutionStore } from '../../execution/executionStore'
import { PlanRefusal } from '../../planCommands'
import type { PlanService } from '../../PlanService'
import type { IntegrationStore, PromotionRow } from './integrationStore'

export const PROMOTION_HOLDER_KIND = 'promotion'

export interface PromotionCore {
  integration: IntegrationStore
  executions: ExecutionStore
  plans: PlanService
  /** origin as owner/repo for the team (the effects' `repo`). */
  repoOf: (teamId: string) => string
}

/** The comment a closed promotion pull request carries. */
function closeComment(promotion: PromotionRow, outcome: PromotionOutcome, detail: Record<string, unknown> | null): string {
  const why = typeof detail?.message === 'string' ? ` ${detail.message}` : ''
  return `Kawai closed this pull request: promotion ${promotion.number} of ${promotion.branch} finished as ${outcome}.${why} The branch and this pull request are kept as evidence; nothing was merged.`
}

/**
 * Finish a running promotion. Returns false when it had already finished
 * (the finish replays, or another path finished it first) — never throws for
 * that, so a repeated step settles quietly.
 */
export function finishPromotion(core: PromotionCore, promotion: PromotionRow, outcome: PromotionOutcome, detail: Record<string, unknown> | null = null): boolean {
  const recorded = core.plans.recordPromotionEvent(promotion.planId, { kind: 'promotion-finished', promotionId: promotion.id, outcome }, () => {
    const fresh = core.integration.promotion(promotion.id)
    if (fresh === null || fresh.state !== 'running') throw new PlanRefusal('state', `Promotion ${promotion.number} has already finished.`)
    // An open-pr that ran but never recorded its number (a Cancel while it ran, or an effect left unknown) may
    // have opened the pull request: close-pr then finds it by its head branch.
    const opened = core.integration.promotionEffects(fresh.id).find(effect => effect.kind === 'open-pr')
    const mayHavePr = fresh.prNumber !== null || (opened !== undefined && (opened.state !== 'pending' || opened.tries > 0))
    core.integration.cancelPromotionEffects(fresh.id)
    core.executions.releaseSlotFor(fresh.teamId, PROMOTION_HOLDER_KIND, fresh.id)
    core.integration.finishPromotion(fresh.id, outcome, detail)
    if (outcome !== 'merged' && mayHavePr) {
      core.integration.insertEffect({
        promotionId: fresh.id, kind: 'close-pr', effectKey: `promo:${fresh.id}:close-pr`,
        command: {
          repo: core.repoOf(fresh.teamId), pr: fresh.prNumber, head: fresh.promotionBranch, base: fresh.targetBranch,
          comment: closeComment(fresh, outcome, detail),
        },
      })
    }
    return true
  }, outcome === 'merged' ? () => completeDelivered(core, promotion) : undefined)
  return recorded.ok && !recorded.replayed
}

/**
 * D3's merged-finish callback, after `promotion-finished` and inside its
 * transaction. No try/catch: a thrown error must roll the finish back (I1).
 */
function completeDelivered(core: PromotionCore, promotion: PromotionRow): void {
  const reading = core.plans.delivery(promotion.planId)
  const left = { planId: promotion.planId, promotionId: promotion.id, delivery: reading.delivery, unpromoted: reading.unpromoted }
  if (reading.delivery !== 'delivered' || reading.unpromoted.length > 0 || reading.executionId === null) {
    logger.info('plan_promotion_plan_left_open', left)
    return
  }
  const completion = core.plans.completeBySystemWithin(promotion.planId, reading.executionId)
  if (!completion.ok) logger.info('plan_promotion_plan_left_open', { ...left, executionId: reading.executionId, reason: completion.reason, message: completion.message })
  else if (completion.replayed) logger.info('plan_promotion_plan_left_open', { ...left, executionId: reading.executionId, reason: 'replayed' })
}
