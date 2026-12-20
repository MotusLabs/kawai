// The human's decision on one recommendation (process-workflow-observability
// 6.4, D3, Table H): the current action, the decision covering it — or that a
// fresh decision is needed because the action changed (H6) — Accept, Reject
// or Defer with a reason, every earlier decision marked superseded, and the
// intervention links with expired evidence stated rather than hidden.
// Approval, implementation, and observed outcome are separate: accepting
// records a decision only; the human applies the change elsewhere and links
// it here; the outcome shows in later assessments. Commands arm keys in the
// metrics store; a refusal stays on the panel, and the control that sent the
// waiting command reads "Working…" while its siblings disable (D8).
import { useState } from 'react'
import { ADVICE_DECISIONS, INTERVENTION_TARGETS, type AdviceDecisionKind, type InterventionTarget, type ProcessRecommendationDetail,
  type RecommendationWorkflow } from '@shared/processRecommendations'
import type { SendClientMessage } from '@shared/types'
import { slotPending, useMetricsStore } from '../../../stores/metricsStore'
import PendingButton from '../PendingButton'
import { timeLabel } from './reportLabels'

const DECISION_LABELS: Record<AdviceDecisionKind, string> = { accepted: 'Accept', rejected: 'Reject', deferred: 'Defer' }
const TARGET_LABELS: Record<InterventionTarget, string> = { assignment: 'Assignment', start: 'Agent start', settings: 'Settings change', experiment: 'Experiment' }

export default function AdviceDecisions({ teamPath, recommendation, workflow, sendMessage, connected }: {
  teamPath: string
  recommendation: ProcessRecommendationDetail
  workflow: RecommendationWorkflow | undefined
  sendMessage: SendClientMessage
  connected: boolean
}) {
  const decideSlot = useMetricsStore(state => state.views[teamPath]?.commands[`advice:${recommendation.id}`])
  const linkSlot = useMetricsStore(state => state.views[teamPath]?.commands[`intervention:${recommendation.id}`])
  const [reason, setReason] = useState('')
  const [targetKind, setTargetKind] = useState<InterventionTarget>('assignment')
  const [targetId, setTargetId] = useState('')
  const current = recommendation.current
  const disabled = !connected || !!decideSlot?.busy || !!linkSlot?.busy

  const decide = (decision: AdviceDecisionKind) => {
    if (!current) return
    const payload = { assessmentVersion: current.version, decision, reason: reason.trim() || null }
    const commandId = useMetricsStore.getState().arm(teamPath, `advice:${recommendation.id}`, payload, decision)
    sendMessage({ type: 'process-advice-decide', teamPath, recommendationId: recommendation.id, ...payload, commandId })
  }
  const link = () => {
    const payload = { decisionId: workflow?.current?.id ?? null, targetKind, targetId: targetId.trim() }
    const commandId = useMetricsStore.getState().arm(teamPath, `intervention:${recommendation.id}`, payload, 'link')
    sendMessage({ type: 'process-intervention-link', teamPath, recommendationId: recommendation.id, ...payload, commandId })
  }

  return <div className="flex flex-col gap-1 border-t border-border pt-2" data-testid="advice-decisions">
    <p className="text-chat-meta text-secondary">
      A decision records your call only: Kawai dispatches, edits, and switches nothing. Apply a change yourself, link it as an
      intervention, and read its observed outcome in later assessments.
    </p>
    {workflow?.current
      ? <p className="text-sm" data-testid="advice-current-decision">
        {workflow.current.decision} for version {workflow.current.assessmentVersion} · {timeLabel(workflow.current.decidedAt)}
        {workflow.current.reason ? ` — ${workflow.current.reason}` : ''}
      </p>
      : current && <p className="text-sm font-medium" data-testid="advice-decision-needed">
        {workflow?.decisions.length ? 'The recommended action changed: a fresh decision is needed.' : 'No decision yet.'}
      </p>}
    {current && <div className="flex flex-wrap items-center gap-1">
      <input value={reason} disabled={disabled} placeholder="Reason (optional)" aria-label="Decision reason"
        className="border border-border bg-base px-1 text-sm" onChange={event => setReason(event.target.value)} />
      {ADVICE_DECISIONS.map(decision => <PendingButton key={decision} className="btn text-sm" disabled={disabled}
        state={slotPending(decideSlot, decision) ? 'pending' : 'idle'} label={`${DECISION_LABELS[decision]} v${current.version}`} pendingLabel="Working…"
        testId={`advice-decide-${decision}`} onClick={() => decide(decision)} />)}
    </div>}
    {decideSlot?.error && <p role="alert" className="text-chat-meta text-chat-danger" data-testid="advice-decide-error">{decideSlot.error}</p>}
    {workflow && workflow.decisions.length > 0 && <ul className="text-chat-meta text-secondary" data-testid="advice-decision-history">
      {[...workflow.decisions].reverse().map(d => <li key={d.id} data-superseded={d.superseded}>
        {d.decision} v{d.assessmentVersion} · {timeLabel(d.decidedAt)}{d.superseded ? ' · superseded' : ''}
      </li>)}
    </ul>}
    <form className="flex flex-wrap items-center gap-1" onSubmit={event => { event.preventDefault(); if (targetId.trim()) link() }}>
      <select value={targetKind} disabled={disabled} aria-label="Intervention kind" className="border border-border bg-base text-sm"
        onChange={event => setTargetKind(event.target.value as InterventionTarget)}>
        {INTERVENTION_TARGETS.map(kind => <option key={kind} value={kind}>{TARGET_LABELS[kind]}</option>)}
      </select>
      <input value={targetId} disabled={disabled} placeholder="Record id" aria-label="Intervention record id"
        className="border border-border bg-base px-1 text-sm" onChange={event => setTargetId(event.target.value)} />
      <PendingButton type="submit" className="btn text-sm" disabled={disabled || !targetId.trim()} testId="advice-link"
        state={slotPending(linkSlot, 'link') ? 'pending' : 'idle'} label="Link intervention" pendingLabel="Working…" />
    </form>
    {linkSlot?.error && <p role="alert" className="text-chat-meta text-chat-danger" data-testid="advice-link-error">{linkSlot.error}</p>}
    {workflow && workflow.interventions.length > 0 && <ul className="text-chat-meta" data-testid="advice-interventions">
      {workflow.interventions.map(i => <li key={i.id} data-testid="advice-intervention" data-expired={i.expired}>
        {TARGET_LABELS[i.targetKind]} {i.targetId} · linked {timeLabel(i.linkedAt)}
        {i.expired && <span className="text-secondary" data-testid="advice-intervention-expired"> · record expired</span>}
      </li>)}
    </ul>}
  </div>
}
