// Today's inline controls that need a record's detail (team-workspace-
// redesign D3): expanding a decision question (TD3) or a stopped change or
// failed promotion (TD6) opens the plan's detail subscription — the one the
// Plans area uses, through the plan store — and mounts the plan's own
// decision card or execution section; expanding a pending acceptance (TD4)
// opens the task's detail through the task store and mounts the task's own
// Results section (Accept result, Return for fixes). Collapsing closes the
// subscription. Refusals and busy states are those components' own, read
// from the same stores, so an answer from either place updates both.
import { useEffect } from 'react'
import type { SendClientMessage, Session } from '@shared/types'
import type { TaskActFn } from '../TaskDirectionEditor'
import { useTeamPlanStore } from '../../../stores/teamPlanStore'
import { taskActionPending, useTeamTaskStore } from '../../../stores/teamTaskStore'
import { useTeamGroups } from '../../chat/useTeamGroups'
import PlanDecisionCard from '../PlanDecisionCard'
import PlanExecutionSection from '../PlanExecutionSection'
import TaskResultsSection from '../TaskResultsSection'
import { newClientId } from '../../../utils/clientId'

export function usePlanDetail(teamPath: string, planId: string, connected: boolean, connectionEpoch: number, sendMessage: SendClientMessage) {
  useEffect(() => { useTeamPlanStore.getState().open(teamPath, planId) }, [teamPath, planId])
  useEffect(() => {
    if (!connected) return
    sendMessage({ type: 'team-plan-open', teamPath, planId })
    return () => sendMessage({ type: 'team-plan-close', teamPath, planId })
  }, [teamPath, planId, connected, connectionEpoch, sendMessage])
  const view = useTeamPlanStore(state => state.views[teamPath])
  const detail = view?.detail?.plan.id === planId ? view.detail : null
  return { view, detail }
}

const Loading = ({ what }: { what: string }) => <p role="status" className="text-sm text-team-text-2">Loading {what}…</p>

export function DecisionControl({ teamPath, planId, cardId, sessions, connected, connectionEpoch, sendMessage, onOpenTask }: {
  teamPath: string; planId: string; cardId: string; sessions: Session[]
  connected: boolean; connectionEpoch: number; sendMessage: SendClientMessage; onOpenTask: (taskId: string) => void
}) {
  const { view, detail } = usePlanDetail(teamPath, planId, connected, connectionEpoch, sendMessage)
  if (!detail) return <Loading what="the decision" />
  const cardView = (detail.decisions ?? []).find(entry => entry.card.id === cardId)
  if (!cardView) return <p className="text-sm text-team-text-2" data-testid="today-decision-missing">This decision is no longer open on the plan.</p>
  return <div data-testid="today-decision">
    <PlanDecisionCard teamPath={teamPath} planId={planId} cardView={cardView} sessions={sessions} connected={connected}
      busy={Object.keys(view?.pending ?? {}).length > 0} onSend={sendMessage} onOpenTask={onOpenTask} />
    {view?.error && <p role="alert" data-testid="today-refusal" className="mt-1 text-sm text-team-stopped">Refused: {view.error}</p>}
  </div>
}

export function PlanExecutionControl({ teamPath, planId, change, sessions, connected, connectionEpoch, sendMessage, onOpenTask }: {
  teamPath: string; planId: string; change?: string; sessions: Session[]
  connected: boolean; connectionEpoch: number; sendMessage: SendClientMessage; onOpenTask: (taskId: string) => void
}) {
  const { view, detail } = usePlanDetail(teamPath, planId, connected, connectionEpoch, sendMessage)
  if (!detail) return <Loading what="the plan's execution" />
  return <div data-testid="today-plan-execution">
    <PlanExecutionSection teamPath={teamPath} plan={detail.plan} detail={detail} connected={connected} onSend={sendMessage}
      onOpenTask={onOpenTask} sessions={sessions} busy={Object.keys(view?.pending ?? {}).length > 0}
      revealAnchor={change ? `plan-change-${change}` : null} />
    {view?.error && <p role="alert" data-testid="today-refusal" className="mt-1 text-sm text-team-stopped">Refused: {view.error}</p>}
  </div>
}

export function AcceptanceControl({ teamPath, taskId, sessions, connected, connectionEpoch, sendMessage }: {
  teamPath: string; taskId: string; sessions: Session[]
  connected: boolean; connectionEpoch: number; sendMessage: SendClientMessage
}) {
  // The task store holds one detail per team: expanding selects this task, as opening it on Tasks would.
  useEffect(() => { useTeamTaskStore.getState().open(teamPath, taskId) }, [teamPath, taskId])
  useEffect(() => {
    if (!connected) return
    sendMessage({ type: 'team-task-open', teamPath, taskId })
    return () => sendMessage({ type: 'team-task-close', teamPath, taskId })
  }, [teamPath, taskId, connected, connectionEpoch, sendMessage])
  const view = useTeamTaskStore(state => state.views[teamPath])
  const { groups } = useTeamGroups(connected, teamPath)
  const detail = view?.detail?.task.id === taskId ? view.detail : null
  if (!detail) return <Loading what="the task's results" />
  // The task view's own act: a request id, the store's pending entry, and the armed command key.
  const act: TaskActFn = (action, message, command) => {
    const requestId = newClientId()
    const store = useTeamTaskStore.getState()
    const requestKey = command ? store.command(teamPath, command.slot, command.payload, requestId) : undefined
    store.begin(teamPath, requestId, action)
    sendMessage({ teamPath, requestId, taskId, ...message, ...(requestKey ? { requestKey } : {}) } as Parameters<SendClientMessage>[0])
  }
  return <div data-testid="today-acceptance">
    <TaskResultsSection detail={detail} groups={groups} sessions={sessions} connected={connected}
      disabled={!connected || Object.keys(view?.pending ?? {}).length > 0} working={action => taskActionPending(view, action)}
      act={act} host={{ teamPath, sendMessage }} />
    {view?.error && <p role="alert" data-testid="today-refusal" className="mt-1 text-sm text-team-stopped">Refused: {view.error}</p>}
  </div>
}
