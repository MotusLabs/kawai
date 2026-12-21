// The one predicate behind a plan's Promote opener (today-promotion-reminder
// D3): something landed is left to promote, no execution of the plan runs,
// the socket is up, and no promote request of the plan's view waits.
// `PlanPromoteDialog` disables its opener by it, and the Plans view's
// `plan-promote` reveal picks the first branch whose opener it admits, so the
// reveal never lands on a control the dialog would have disabled.
import type { PlanDetail } from '@shared/plans'
import { somethingToPromote, type PlanIntegrationView } from '@shared/planIntegration'
import type { PlanView } from '../../stores/teamPlanStore'

export interface PromoteOpenerState {
  connected: boolean
  /** A `promote` request of the plan's view waits for its result. */
  promoteBusy: boolean
  /** An execution of the plan runs: Promote waits for it (`no-execution`). */
  executionRunning: boolean
}

export function promoteOpenerEnabled(view: PlanIntegrationView, state: PromoteOpenerState): boolean {
  return somethingToPromote(view) && !state.executionRunning && state.connected && !state.promoteBusy
}

/** Whether a `promote` request of the team's plan view waits, as every Promote dialog of that view reads it. */
export function promoteRequestWaiting(view: PlanView | undefined): boolean {
  return Object.values(view?.pending ?? {}).includes('promote')
}

/** Whether an execution of the plan runs, as its Execution section reads it: the newest one is `running`. */
export function hasRunningExecution(detail: PlanDetail): boolean {
  const newest = detail.executions?.[0] ?? null
  return newest !== null && newest.state === 'running'
}

/** The `plan-promote` reveal's target: the first branch, in panel order, whose opener is enabled — null when none is, and the plan title takes the focus instead. */
export function promoteRevealTarget(views: readonly PlanIntegrationView[], state: PromoteOpenerState): PlanIntegrationView | null {
  return views.find(view => promoteOpenerEnabled(view, state)) ?? null
}
