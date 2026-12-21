// Today, Team mode's home area (team-workspace-redesign D3): Needs you — the
// snapshot's human-required items, filterable by kind, each expanding in
// place to the control that owns its action (`todayControlOf`, rows
// TD1–TD10) — and Waiting on agents, folded; then the task flow strip, plans
// awaiting promotion (`PromotionReminder`: the plan list store's, each with a
// Promote link), plans in flight (the plan list store), agents now (the
// snapshot's members), and the last 24 hours (the morning summary's buckets
// as counts that open their items; a runtime-only bucket states its bound).
// The queue keeps its identity, focus, and toast rules (the toasts live in
// the workspace data store); Today adds no command of its own.
// Below 768 px (`narrow`, D9) Today renders as the phone inbox (PhoneToday)
// with the same controls.
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { AttentionItem, MorningSummary, SummaryItem, TeamWorkspaceSnapshot } from '@shared/teamWorkspace'
import type { SendClientMessage, Session } from '@shared/types'
import { useTeamPlanStore } from '../../../stores/teamPlanStore'
import type { TeamLocation } from '../../../utils/teamLocation'
import { openParticipantChat } from '../../chat/openParticipant'
import { openAttentionLink } from '../attentionLinks'
import TeamAttentionQueue, { attentionKindLabel } from '../TeamAttentionQueue'
import { AcceptanceControl, DecisionControl, PlanExecutionControl } from './TodayDetailControls'
import { ApprovalControl, DeliveryControl, QuestionControl } from './TodayInlineControls'
import ReworkControl from './ReworkControl'
import PhoneToday from './PhoneToday'
import PromotionReminder from './PromotionReminder'
import TasksFlowStrip from '../flow/TasksFlowStrip'
import { planIdOf, todayControlOf } from './todayControlKind'

const BUCKETS: Array<{ key: keyof Omit<MorningSummary, 'since'>; title: string }> = [
  { key: 'completedResults', title: 'Completed results' },
  { key: 'approvals', title: 'Approvals' },
  { key: 'uncertainDeliveries', title: 'Uncertain deliveries' },
  { key: 'finishedTurnsWithoutResult', title: 'Finished turns without a result' },
  { key: 'capacityWaits', title: 'Capacity waits' },
  { key: 'outbound', title: 'Outbound sends' },
  { key: 'landings', title: 'Landings' },
  { key: 'stops', title: 'Stopped changes' },
  { key: 'stallAlerts', title: 'Stall alerts' },
  { key: 'decisions', title: 'Lead decisions' },
  { key: 'overrides', title: 'Overridden decisions' },
  { key: 'leadRevisions', title: 'Lead task revisions' },
  { key: 'leadPlanActions', title: 'Lead plan actions' },
]

/** The capacity bucket's bound (team-workspace E13): it lists only what the running server observed. */
export const RUNTIME_ONLY_NOTE = 'Runtime only — lists only waits the running server has observed.'

function Section({ title, testId, children }: { title: string; testId: string; children: ReactNode }) {
  return <section aria-label={title} data-testid={testId} className="rounded border border-team-border bg-team-panel p-3">
    <h3 className="text-sm font-semibold">{title}</h3>
    <div className="mt-2">{children}</div>
  </section>
}

function LastDay({ summary, onOpen }: { summary: MorningSummary; onOpen: (item: SummaryItem) => void }) {
  const [open, setOpen] = useState<string | null>(null)
  return <ul className="grid gap-1 sm:grid-cols-2" data-testid="today-last-day">
    {BUCKETS.map(({ key, title }) => {
      const items = summary[key].items
      return <li key={key} data-bucket={key}>
        <button type="button" className="text-sm hover:underline disabled:no-underline disabled:text-team-text-2" disabled={items.length === 0}
          aria-expanded={open === key} data-testid="today-bucket" onClick={() => setOpen(current => current === key ? null : key)}>
          {title}: <span className="font-semibold">{items.length}</span>
        </button>
        {summary[key].runtimeOnly && <span className="ml-1 text-xs text-team-text-2" data-testid="summary-runtime-only">{RUNTIME_ONLY_NOTE}</span>}
        {open === key && <ul className="ml-3 mt-1 space-y-0.5">{items.map(item => <li key={item.id}>
          <button type="button" className="text-left text-xs hover:underline" data-testid="today-bucket-item" onClick={() => onOpen(item)}>{item.label}</button>
        </li>)}</ul>}
      </li>
    })}
  </ul>
}

export default function TodayView({ teamKey, snapshot, navigate, sendMessage, connected, connectionEpoch, sessions, groups, narrow = false }: {
  teamKey: string
  /** Null until the first snapshot arrives. */
  snapshot: TeamWorkspaceSnapshot | null
  navigate: (location: TeamLocation) => void
  sendMessage: SendClientMessage
  connected: boolean
  connectionEpoch: number
  sessions: Session[]
  /** The team's group ids (the delivery control's hand-off suggestions). */
  groups: string[]
  /** Below 768 px: the phone inbox (D9). */
  narrow?: boolean
}) {
  // Plans in flight read the plan list: Today holds its subscription while shown.
  useEffect(() => { useTeamPlanStore.getState().open(teamKey) }, [teamKey])
  useEffect(() => {
    if (!connected) return
    sendMessage({ type: 'team-plans-open', teamPath: teamKey })
    return () => sendMessage({ type: 'team-plans-close', teamPath: teamKey })
  }, [teamKey, connected, connectionEpoch, sendMessage])
  const plans = useTeamPlanStore(state => state.views[teamKey]?.plans ?? null)
  const [kind, setKind] = useState<string | null>(null)
  const items = useMemo(() => snapshot?.attention ?? [], [snapshot])
  const kinds = useMemo(() => [...new Set(items.filter(item => item.requiresHuman).map(item => item.kind))], [items])
  // A filter whose kind has left the queue shows everything again.
  const activeKind = kind !== null && kinds.includes(kind) ? kind : null
  const shown = activeKind === null ? items : items.filter(item => !item.requiresHuman || item.kind === activeKind)
  const open = (item: AttentionItem | SummaryItem) => openAttentionLink(teamKey, item.link, navigate)
  const openTask = (taskId: string) => navigate({ teamKey, tab: 'tasks', id: taskId })

  const renderControl = (item: AttentionItem): ReactNode => {
    const shared = { teamPath: teamKey, sessions, connected, connectionEpoch, sendMessage, onOpenTask: openTask }
    const planId = planIdOf(item)
    switch (todayControlOf(item)) {
      case 'approval':
        return item.detail?.kind === 'approval' && <ApprovalControl teamPath={teamKey} detail={item.detail} connected={connected} sendMessage={sendMessage} />
      case 'question':
        return item.detail?.kind === 'question' && <QuestionControl teamPath={teamKey} detail={item.detail} connected={connected} sendMessage={sendMessage} />
      case 'decision':
        return <DecisionControl {...shared} planId={planId!} cardId={item.link.id} />
      case 'acceptance':
        return <AcceptanceControl teamPath={teamKey} taskId={item.link.id} sessions={sessions} connected={connected}
          connectionEpoch={connectionEpoch} sendMessage={sendMessage} />
      case 'delivery':
        return <DeliveryControl teamPath={teamKey} messageId={item.link.id} groups={groups} connected={connected}
          sendMessage={sendMessage} />
      case 'plan-execution':
        return <PlanExecutionControl {...shared} planId={planId!} {...(item.link.change ? { change: item.link.change } : {})} />
      case 'rework':
        return <ReworkControl teamPath={teamKey} row={snapshot?.tasks.find(row => row.id === item.link.id) ?? null}
          connected={connected} sendMessage={sendMessage} />
      case 'open-plan':
      case 'open-audit':
      case 'open':
        return <div data-testid="today-open">
          <p className="text-sm text-team-text-2">{attentionKindLabel(item.kind)}: {item.cause}</p>
          <button type="button" className="btn mt-1 text-sm" data-testid="today-open-button" onClick={() => open(item)}>
            {todayControlOf(item) === 'open-plan' ? 'Open plan' : todayControlOf(item) === 'open-audit' ? 'Open audit' : 'Open'}
          </button>
        </div>
    }
  }

  if (narrow) return <PhoneToday teamKey={teamKey} items={items} loaded={snapshot !== null} plans={plans} navigate={navigate} renderControl={renderControl}
    connected={connected} connectionEpoch={connectionEpoch} sendMessage={sendMessage} />
  const inFlight = (plans ?? []).filter(plan => plan.state === 'in-progress')
  const agents = (snapshot?.members ?? []).flatMap(group => group.members.map(member => ({ group, member })))
  return <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3" data-testid="today-view">
    {kinds.length > 1 && <div role="group" aria-label="Needs you by kind" className="flex flex-wrap gap-1" data-testid="today-kind-filter">
      <button type="button" className="btn text-xs" aria-pressed={activeKind === null} onClick={() => setKind(null)}>All</button>
      {kinds.map(value => <button key={value} type="button" className="btn text-xs" aria-pressed={activeKind === value}
        data-testid="today-kind" data-kind={value} onClick={() => setKind(value)}>{attentionKindLabel(value)}</button>)}
    </div>}
    <TeamAttentionQueue items={shown} loaded={snapshot !== null} onOpen={open} renderControl={renderControl} foldAgentWaits />
    {snapshot && <TasksFlowStrip teamPath={teamKey} rows={snapshot.tasks} mode="today" connected={connected} sendMessage={sendMessage}
      onOpenTask={openTask} onOpenTasks={() => navigate({ teamKey, tab: 'tasks' })} />}
    <div className="grid gap-3 lg:grid-cols-2">
      <PromotionReminder teamKey={teamKey} plans={plans} navigate={navigate} />
      <Section title="Plans in flight" testId="today-plans">
        {plans === null ? <p role="status" className="text-sm text-team-text-2">Loading plans…</p>
          : inFlight.length === 0 ? <p className="text-sm text-team-text-2">No plan is in progress.</p>
          : <ul className="space-y-1">{inFlight.map(plan => <li key={plan.id}>
            <button type="button" className="text-left text-sm hover:underline" data-testid="today-plan"
              onClick={() => navigate({ teamKey, tab: 'plans', id: plan.id })}>{plan.title}</button>
          </li>)}</ul>}
      </Section>
      <Section title="Agents now" testId="today-agents">
        {agents.length === 0 ? <p className="text-sm text-team-text-2">No live agent.</p>
          : <ul className="space-y-1">{agents.map(({ group, member }) => <li key={member.sessionId} className="text-sm">
            <button type="button" className="hover:underline" data-testid="today-agent" onClick={() => openParticipantChat(member.sessionId)}>{member.name}</button>
            <span className="text-team-text-2"> · {group.label} · {member.status}</span>
          </li>)}</ul>}
      </Section>
    </div>
    {snapshot && <Section title={`Last 24 hours · since ${new Date(snapshot.summary.since).toLocaleString()}`} testId="today-summary">
      <LastDay summary={snapshot.summary} onOpen={open} />
    </Section>}
  </div>
}
