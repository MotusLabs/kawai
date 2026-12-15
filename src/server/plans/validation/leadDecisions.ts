// The Lead role's validation decisions (plan-lead-delegation D6), the
// `plan_validation_decide` tool's service path, in three phases:
// 1. identity, before the transaction — the caller's session and team, the
//    plan in that team, a non-blank command id;
// 2. replay, first in the transaction — the recorded decision under the
//    command id, compared over the owner's payload plus `actor`; a match
//    returns it with the target's current effective decision and writes
//    nothing, whatever changed since;
// 3. authority and target, same transaction, fresh writes only: plan open,
//    the grant read now (`deliveryDecisions` for the caller's group), a
//    delivery kind, the standing guard, the target in the view, a delivery
//    item, an author outside the Lead group, no owner decision on the target
//    in the revision's family, and a rationale.
// The row is the owner's insert with `actor_kind = 'agent'` and the session.
import type { DecisionRecord } from '../../../shared/planValidation'
import { effectiveDecision, itemDomain, ownerDecided, warningDomain } from '../../../shared/planDelegation'
import { payloadDifference } from '../planCommands'
import { leadGrantRefusal } from '../decisions/decisionScope'
import { ValidationCommandRaceError } from './validationStore'
import { ASSESS_TEXT_LIMIT, ValidationRefusal, trimmed, validationContext, validationTarget, type ValidationDeps } from './validationAssess'
import { checkDecisionTarget, conditionOf } from './decisionTarget'
import type { DecideInput, DecideOutcome } from './ValidationService'

/** The kinds a Lead may record (D6 step 3); every other kind stays the owner's. */
export const LEAD_DECISION_KINDS = ['answer', 'accept-warning', 'resolve-condition'] as const

/** A race seam: awaited after the team resolution, before the transaction (L24). */
export type LeadDecisionSeam = () => Promise<void> | void

export type LeadDecideOutcome = DecideOutcome | { ok: true; replayed: true; decision: DecisionRecord; effective: DecisionRecord | null }

export async function leadDecide(deps: ValidationDeps, sessionId: string, input: DecideInput, afterTeam?: LeadDecisionSeam): Promise<LeadDecideOutcome> {
  const session = deps.getSession(sessionId)
  if (!session) throw new Error(`Unknown calling session: ${sessionId}`)
  const team = await validationContext(deps, { kind: 'agent', sessionId })
  if (!deps.plans.forTeam(team.teamId, input.planId)) return { ok: false, reason: 'not-found', message: `Plan not found in this team: ${input.planId}` }
  const commandId = trimmed(input.commandId ?? '')
  if (!commandId) return { ok: false, reason: 'payload', message: 'A decision needs a stable command id so a resend replays instead of repeating.' }
  await afterTeam?.()
  const payload = { revision: input.revision, kind: input.kind, target: input.target, text: input.text, scope: input.scope ?? null, actor: { kind: 'agent', sessionId } }
  const refuse = (reason: 'forbidden' | 'target' | 'limit', message: string): never => { throw new ValidationRefusal({ ok: false, reason, message }) }
  const run = (): LeadDecideOutcome => {
    const recorded = deps.store.decisionByCommand(input.planId, commandId)
    if (recorded) {
      const field = payloadDifference(recorded.payload as never, payload as never)
      if (field) return { ok: false, reason: 'payload', message: `command_id ${commandId} was already used with a different ${field}; the recorded decision stands and nothing was written.` }
      const view = deps.store.records(input.planId, recorded.decision.revision ?? input.revision)
      return { ok: true, replayed: true, decision: recorded.decision, effective: effectiveDecision(view.decisions, recorded.decision.target) }
    }
    const plan = deps.plans.get(input.planId)!
    if (plan.lifecycle !== 'open') refuse('target', `The plan is ${plan.lifecycle}; only an open plan's revisions can be decided.`)
    // AU: the caller's group is read again here, in the committing transaction.
    const group = deps.getSession(sessionId)?.groupId ?? null
    const grant = leadGrantRefusal(deps.plans, input.planId, group, 'deliveryDecisions')
    if (grant) refuse('forbidden', `${grant} Nothing was written.`)
    if (!(LEAD_DECISION_KINDS as readonly string[]).includes(input.kind)) {
      refuse('forbidden', `A "${input.kind}" decision is the owner's: the Lead role answers, accepts, and resolves delivery items only. Nothing was written.`)
    }
    validationTarget(deps, team, input.planId, input.revision)
    const text = trimmed(input.text)
    if (text.length > ASSESS_TEXT_LIMIT) refuse('limit', 'The text is over the 2,000-character limit; refused, never cut.')
    checkDecisionTarget(deps, input.planId, input.revision, input.kind, input.target, null)
    const view = deps.store.records(input.planId, input.revision)
    checkItem(deps, view.assessments, input, group, refuse)
    if (ownerDecided(deps.store.familyDecisions(input.planId, input.revision, input.target), input.target)) {
      refuse('forbidden', `The owner decided "${input.target}" on this revision's family; only a newer owner decision changes it. Nothing was written.`)
    }
    if (!text) refuse('limit', 'The decision needs its answer or rationale; an empty rationale is refused and nothing is written.')
    const decision = deps.store.insertDecision({ planId: input.planId, revision: input.revision, kind: input.kind, target: input.target, text, scope: null, commandId, payload, actorSession: sessionId })
    return { ok: true, replayed: false, decision }
  }
  let outcome: LeadDecideOutcome
  try {
    outcome = deps.store.atomically(run)
  } catch (error) {
    if (error instanceof ValidationRefusal) return error.outcome as DecideOutcome
    if (!(error instanceof ValidationCommandRaceError)) throw error
    try {
      outcome = deps.store.atomically(run)
    } catch (rerun) {
      if (rerun instanceof ValidationRefusal) return rerun.outcome as DecideOutcome
      throw rerun
    }
  }
  if (outcome.ok && !outcome.replayed) deps.plans.announce(input.planId)
  return outcome
}

/** D6 steps 6–7: the item is a delivery item, and its author is outside the Lead group. */
function checkItem(deps: ValidationDeps, assessments: ReturnType<ValidationDeps['store']['records']>['assessments'], input: DecideInput, lead: string | null, refuse: (reason: 'forbidden', message: string) => never): void {
  const item = input.kind === 'resolve-condition'
    ? conditionOf(assessments.filter((row): row is Extract<typeof row, { kind: 'alignment' }> => row.kind === 'alignment'), input.target)
    : null
  const row = item?.row ?? (input.kind === 'answer'
    ? assessments.find(entry => entry.id === input.target)
    : input.target.startsWith('finding:') ? assessments.find(entry => `finding:${entry.id}` === input.target) : undefined)
  const domain = input.kind === 'accept-warning' ? warningDomain(input.target, assessments) : row ? itemDomain(row, item?.index) : 'product'
  if (domain !== 'delivery') refuse('forbidden', `"${input.target}" is a product item (its domain is product, or unset); only the owner decides it. Nothing was written.`)
  if (!row || row.author.kind === 'human' || row.author.sessionId === null) return
  const author = deps.getSession(row.author.sessionId)
  if (!author) refuse('forbidden', `The author rule: "${input.target}" was written by session ${row.author.sessionId}, which is unknown, so it may be the Lead group's own; only the owner decides it. Nothing was written.`)
  if ((author!.groupId ?? null) === lead) refuse('forbidden', `The author rule: "${input.target}" was written by a session of the Lead group ${lead}; the Lead never decides its own group's items. Nothing was written.`)
}
