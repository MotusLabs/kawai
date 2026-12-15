// Where a validation decision may land (plan-validation D6 step 3,
// plan-lead-delegation D3/D4): the target must suit its kind against the
// revision's view — its own and inherited records, read through the one
// chain reader — and a `revoke` needs a target whose effective decision
// exists and is no revoke. The owner may also decide on a superseded
// revision a running execution reads, when that revision's content
// delegates or its view holds a Lead decision (invariant OR); every other
// caller keeps the standing guard. Runs inside the decision's transaction.
import type { TeamIdentity } from '../../team/teamIdentity'
import type { AssessmentRow, DecisionKind } from '../../../shared/planValidation'
import { effectiveDecision } from '../../../shared/planDelegation'
import { ValidationRefusal, validationTarget, type ValidationDeps } from './validationAssess'

type Alignment = Extract<AssessmentRow, { kind: 'alignment' }>

/** D6 step 3: the target suits the kind, against the revision's view; refuses by throwing. */
export function checkDecisionTarget(deps: ValidationDeps, planId: string, revision: number, kind: DecisionKind, target: string, scope: string | null): void {
  const refuse = (message: string): never => { throw new ValidationRefusal({ ok: false, reason: 'target', message }) }
  const view = deps.store.records(planId, revision)
  const assessments = view.assessments
  if (kind === 'revoke') {
    const effective = effectiveDecision(view.decisions, target)
    if (!effective || effective.kind === 'revoke') refuse(`Revoke targets a decided item of revision ${revision}; "${target}" has no effective decision to revoke, and nothing was written.`)
    return
  }
  if (kind === 'answer') {
    const question = assessments.find(row => row.id === target)
    if (!question || question.kind !== 'question') refuse(`Answer targets a question of revision ${revision}; "${target}" is not one.`)
    return
  }
  if (kind === 'accept-warning') {
    const report = deps.store.newestReport(planId, revision)
    if (!report) refuse(`Revision ${revision} has no report to accept warnings from; validate it first.`)
    // Every warning the report raised, plus every finding of the view — an
    // already-accepted finding stays acceptable, so a later decision on it
    // supersedes the earlier one (D6).
    const raised = new Set([
      ...report!.findings.filter(finding => finding.severity === 'warning').map(finding => finding.key),
      ...report!.readiness.unacceptedWarnings,
      ...assessments.filter(row => row.kind === 'finding').map(row => `finding:${row.id}`),
    ])
    if (!raised.has(target)) refuse(`Warning key "${target}" is not raised by revision ${revision}'s newest report (report ${report!.seq}).`)
    return
  }
  const alignments = assessments.filter((row): row is Alignment => row.kind === 'alignment')
  if (kind === 'resolve-condition') {
    if (!conditionOf(alignments, target)) refuse(`Resolve-condition targets "<assessment id>#<n>" of revision ${revision}'s alignment conditions; "${target}" is not one.`)
    return
  }
  if (kind === 'alignment-exception') {
    if (!alignments.find(row => row.id === target && row.payload.assessment === 'conflicting')) refuse(`An alignment exception targets a conflicting assessment of revision ${revision}; "${target}" is not one.`)
    if (!scope) refuse('An alignment exception needs its scope.')
    return
  }
  if (kind === 'authorize-exploration') {
    const exploratory = alignments.find(row => row.id === target && (row.payload.assessment === 'exploratory' || row.payload.assessment === 'insufficient-information'))
    if (!exploratory) refuse(`An exploration authorization targets an exploratory or insufficient-information assessment of revision ${revision}; "${target}" is not one.`)
    if (!scope) refuse('An exploration authorization needs its scope.')
    return
  }
  refuse(`Unknown decision kind "${kind}"; nothing was written.`)
}

/** A `<assessment id>#<n>` target's assessment and condition index, or null. */
export function conditionOf(alignments: readonly Alignment[], target: string): { row: Alignment; index: number } | null {
  const match = /^(.+)#(0|[1-9]\d*)$/.exec(target)
  const row = match ? alignments.find(entry => entry.id === match[1]) : undefined
  const index = match ? Number(match[2]) : NaN
  return row && Number.isInteger(index) && index < row.payload.conditions.length ? { row, index } : null
}

/**
 * The owner's target (D3, invariant OR): the standing guard, or a
 * superseded revision of an open plan that a running execution reads, when
 * its content carries any `delegate` switch or its view holds a Lead
 * decision. A plan that never delegated keeps the base refusal (R12d).
 */
export function ownerDecisionTarget(deps: ValidationDeps, team: TeamIdentity, planId: string, revision: number, runningRevisions: (planId: string) => number[]): void {
  try {
    validationTarget(deps, team, planId, revision)
  } catch (error) {
    if (!(error instanceof ValidationRefusal) || error.outcome.reason !== 'target') throw error
    const plan = deps.plans.forTeam(team.teamId, planId)
    if (!plan || !ownerReaches(deps, plan.id, revision, runningRevisions)) throw error
  }
}

/**
 * OR's allowance alone: `revision` of an open plan is superseded, a running
 * execution reads it, and its content carries any `delegate` switch or its
 * view holds a Lead decision. The Plans view shows such a revision's
 * Validation section too, so the owner can reach it (D9).
 */
export function ownerReaches(deps: Pick<ValidationDeps, 'plans' | 'store'>, planId: string, revision: number, runningRevisions: (planId: string) => number[]): boolean {
  const plan = deps.plans.get(planId)
  const row = plan ? deps.plans.revision(plan.id, revision) : null
  if (!plan || plan.lifecycle !== 'open' || !row || row.status !== 'superseded') return false
  if (!runningRevisions(plan.id).includes(revision)) return false
  return row.content.delegate !== undefined || deps.store.records(plan.id, revision).decisions.some(decision => decision.actor?.kind === 'agent')
}
