// One approval's commit (durable-plans D7), shared by the human's Approve and
// the Lead's operational publication (plan-lead-delegation D7): the
// pre-transaction gather, then one transaction that replays by command id
// first, evaluates every approval precondition against fresh rows, and
// commits supersede, approve, the current revision, and the `approved`
// event with the given actor and compared payload. A second approved row
// refused by the partial index rolls back and reads as
// `approved-revision-unchanged`. Nothing outside the plan tables is written.
import type { Plan, PlanActor } from '../../shared/plans'
import { PlanApprovedRaceError, type PlanStore } from './planStore'
import { PlanRefusal, runPlanCommand, type CommandPayload, type PlanCommandOutcome } from './planCommands'
import { buildApprovalContext, evaluatePreconditions, prepareApproval, type ApprovalDeps, type ApprovalPrecondition, type ApprovalRequest } from './planPreconditions'

export interface ApprovalRun {
  store: PlanStore
  approval: ApprovalDeps
  preconditions: readonly ApprovalPrecondition[]
}

/**
 * Approve `request.revision` as `actor`; `afterPrepare` runs between the
 * pre-reads and the transaction (a race seam). `authorize`, when given, runs
 * first inside the transaction after replay and throws a `PlanRefusal` to
 * refuse with nothing written (the Lead's live group, AU).
 */
export async function commitApproval(run: ApprovalRun, plan: Plan, request: ApprovalRequest, payload: CommandPayload, actor: PlanActor, afterPrepare?: () => Promise<void> | void, authorize?: () => void): Promise<PlanCommandOutcome> {
  const prepared = await prepareApproval(run.approval, plan, request)
  await afterPrepare?.()
  return runPlanCommand(run.store, plan.id, request.commandId, payload, () => {
    authorize?.()
    const ctx = buildApprovalContext(run.approval, prepared, run.store.get(plan.id)!, request)
    const failures = evaluatePreconditions(run.preconditions, ctx)
    if (failures.length > 0) {
      throw new PlanRefusal('precondition', `Approval refused: ${failures.map(failure => `${failure.name}: ${failure.message}`).join(' ')}`, failures)
    }
    const previous = ctx.plan.currentApprovedRevision
    try {
      if (previous !== null) run.store.setRevisionStatus(plan.id, previous, 'superseded')
      run.store.setRevisionStatus(plan.id, request.revision, 'approved')
    } catch (error) {
      if (!(error instanceof PlanApprovedRaceError)) throw error
      const failure = { name: 'approved-revision-unchanged', message: 'Another revision of this plan was approved first; this approval is refused as stale. Reload and review the current state.' }
      throw new PlanRefusal('precondition', `Approval refused: ${failure.name}: ${failure.message}`, [failure])
    }
    run.store.setCurrentApproved(plan.id, request.revision)
    return run.store.insertEvent(plan.id, {
      kind: 'approved', revision: request.revision, contentHash: request.contentHash, actor, commandId: request.commandId, payload,
    })
  })
}
