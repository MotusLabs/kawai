// Who decided what in a revision's Validation section (plan-lead-delegation
// D9): each item's domain, the decider of its effective decision (the owner,
// or the Lead session that recorded it), the source revision of an
// inherited row, and the owner's **Revoke** on any effective decision that is
// not a revoke. Every read goes through the shared `effectiveDecision` rule
// (owner precedence, then the newest Lead decision), so a revoked target
// reads undecided here exactly as readiness and landing read it.
import type { SendClientMessage } from '@shared/types'
import type { DecisionRecord } from '@shared/planValidation'
import { domainOf, effectiveDecision, type ItemDomain } from '@shared/planDelegation'
import { DecisionDialog } from './PlanValidationDecisionDialog'

/** The effective decision of `kind` on `target`, or null when another kind (a revoke included) or none is effective. */
export function effectiveOf(decisions: readonly DecisionRecord[], kind: DecisionRecord['kind'], target: string): DecisionRecord | null {
  const effective = effectiveDecision(decisions, target)
  return effective !== null && effective.kind === kind ? effective : null
}

/** The decider's words: a Lead decision names its session; a record with no actor is the owner's. */
export function deciderLabel(decision: DecisionRecord): string {
  return decision.actor?.kind === 'agent' ? `Lead ${decision.actor.sessionId}` : 'the owner'
}

/** An item's domain tag; a missing or unknown domain reads as product (D2). */
export function DomainTag({ domain, testId }: { domain: ItemDomain | unknown; testId?: string }) {
  const value = domainOf(domain)
  return <>{' '}<span className="text-secondary" data-testid={testId} data-domain={value}>[{value}]</span></>
}

/** "inherited from revision N" for a row recorded on another revision of the chain. */
export function InheritedTag({ from, revision, testId }: { from: number | undefined; revision: number; testId?: string }) {
  if (from === undefined || from === revision) return null
  return <span className="text-secondary" data-testid={testId}> (inherited from revision {from})</span>
}

/**
 * The effective decision's line: what it records, who decided, where it was
 * recorded when inherited, and the owner's Revoke control.
 */
export function DecidedBy({ teamPath, sendMessage, planId, revision, decision, label, testId, connected, busy }: {
  teamPath: string
  sendMessage: SendClientMessage
  planId: string
  revision: number
  decision: DecisionRecord
  /** The decision's words ("Accepted", "Exception", …) shown before its text; omitted where the row already shows the text. */
  label?: string
  testId: string
  connected: boolean
  busy: boolean
}) {
  return <>
    {' — '}<span data-testid={testId} data-decider={decision.actor?.kind === 'agent' ? decision.actor.sessionId : 'owner'}>
      {label !== undefined && <>{label}: {decision.text} — </>}by {deciderLabel(decision)}
    </span>
    <InheritedTag from={decision.revision} revision={revision} testId={`${testId}-inherited`} />
    {' '}<DecisionDialog teamPath={teamPath} sendMessage={sendMessage} planId={planId} revision={revision}
      kind="revoke" target={decision.target} slot={`revoke:${planId}:${revision}:${decision.target}`}
      openLabel="Revoke" confirmLabel="Revoke" textLabel="Why the decision is revoked"
      testId={`plan-revoke-${revision}-${decision.target}`} connected={connected} busy={busy} />
  </>
}

/** Whether a target's effective decision is anything but a revoke — the item counts as decided (D3). */
export function isDecided(decisions: readonly DecisionRecord[], target: string): boolean {
  const effective = effectiveDecision(decisions, target)
  return effective !== null && effective.kind !== 'revoke'
}
