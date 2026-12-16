// The server's delivery reader (plan-completes-on-promotion D1): gathers the
// pure derivation's input from the plan, its last execution
// (`latestForPlan`), and its integration views, and returns the reading
// `{ delivery, executionId, unpromoted }`. `composePlanServices` sets it on
// `PlanStore` once, and every reader — the summary, `completeIfLanded`, the
// merged finish's callback, and `closePlan` — reaches it through
// `PlanStore.delivery` (I4). It reads only; nothing here is stored (I5).
import { planDelivery, type DeliveryExecution, type PlanDeliveryReading } from '../../../shared/planDelivery'
import { branchUnpromoted } from '../../../shared/planIntegration'
import { integrationViews } from '../landing/integration/integrationView'
import type { IntegrationStore } from '../landing/integration/integrationStore'
import type { PlanStore } from '../planStore'
import type { ExecutionRow } from './executionRows'
import type { ExecutionStore } from './executionStore'

export interface DeliveryReads {
  plans: PlanStore
  executions: Pick<ExecutionStore, 'latestForPlan'>
  integration: IntegrationStore
}

/** The execution as the derivation reads it: running, stopped, or done (finished as completed). */
export function deliveryExecution(row: ExecutionRow): DeliveryExecution {
  const state = row.state === 'running' ? 'running' : row.outcome === 'completed' ? 'done' : 'stopped'
  return { state, revision: row.revision, landingMode: row.landingMode }
}

/** The plan's delivery reading; an unknown plan reads `none`. */
export function planDeliveryOf(reads: DeliveryReads, planId: string): PlanDeliveryReading {
  const plan = reads.plans.get(planId)
  const last = reads.executions.latestForPlan(planId)
  const owed = integrationViews(reads.integration, planId).filter(branchUnpromoted)
  const unpromoted = owed.map(view => ({ branch: view.branch, targetBranch: view.targetBranch }))
  if (plan === null) return { delivery: 'none', executionId: last?.id ?? null, unpromoted }
  const delivery = planDelivery({
    lifecycle: plan.lifecycle,
    currentApprovedRevision: plan.currentApprovedRevision,
    last: last === null ? null : deliveryExecution(last),
    unpromoted: unpromoted.length > 0,
  })
  return { delivery, executionId: last?.id ?? null, unpromoted }
}
