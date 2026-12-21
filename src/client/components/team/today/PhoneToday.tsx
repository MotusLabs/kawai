// Today on a phone (team-workspace-redesign D9): a banner naming the plans
// paused on the human, then **Unblocks a plan** (decisions, stuck rework,
// stopped changes and failed promotions), then **Quick yes or no**
// (approvals, acceptances, uncertain deliveries), then the rest of Needs
// you. A decision opens the full-screen answer view; every other item
// expands in place to the same control Today mounts (`renderControl`).
// After the attention lists, **Awaiting promotion** (`PromotionReminder`)
// lists the plans that owe a promotion, each with its Promote link.
// Every target is at least 44 by 44 px (N1).
import { useState, type ReactNode } from 'react'
import type { AttentionItem } from '@shared/teamWorkspace'
import type { PlanSummary } from '@shared/plans'
import type { SendClientMessage } from '@shared/types'
import type { TeamLocation } from '../../../utils/teamLocation'
import { attentionKindLabel } from '../TeamAttentionQueue'
import PhoneDecisionView from './PhoneDecisionView'
import PromotionReminder from './PromotionReminder'
import { planIdOf, todayControlOf, type TodayControl } from './todayControlKind'

const UNBLOCKS: ReadonlySet<TodayControl> = new Set(['decision', 'rework', 'plan-execution'])
const QUICK: ReadonlySet<TodayControl> = new Set(['approval', 'acceptance', 'delivery'])

/** Needs you split the phone's way, each list in the queue's order. */
export function phoneSections(items: readonly AttentionItem[]) {
  const human = items.filter(item => item.requiresHuman)
  return {
    unblocks: human.filter(item => UNBLOCKS.has(todayControlOf(item))),
    quick: human.filter(item => QUICK.has(todayControlOf(item))),
    other: human.filter(item => !UNBLOCKS.has(todayControlOf(item)) && !QUICK.has(todayControlOf(item))),
  }
}

/** The plans a human-required item holds, in first-seen order. */
export function pausedPlans(items: readonly AttentionItem[]): string[] {
  return [...new Set(items.filter(item => item.requiresHuman).map(planIdOf).filter((id): id is string => id !== null))]
}

export default function PhoneToday({ teamKey, items, loaded, plans, navigate, renderControl, connected, connectionEpoch, sendMessage }: {
  teamKey: string
  items: readonly AttentionItem[]
  loaded: boolean
  plans: readonly PlanSummary[] | null
  navigate: (location: TeamLocation) => void
  renderControl: (item: AttentionItem) => ReactNode
  connected: boolean
  connectionEpoch: number
  sendMessage: SendClientMessage
}) {
  const [expanded, setExpanded] = useState<string | null>(null)
  const [answering, setAnswering] = useState<string | null>(null)
  const { unblocks, quick, other } = phoneSections(items)
  const paused = pausedPlans(items)
  const titleOf = (planId: string) => plans?.find(plan => plan.id === planId)?.title ?? planId
  const decision = answering ? unblocks.find(item => item.id === answering) ?? null : null
  const nextAfter = (item: AttentionItem) => unblocks.find(candidate => candidate.id !== item.id) ?? null
  const openItem = (item: AttentionItem) => todayControlOf(item) === 'decision' && planIdOf(item)
    ? setAnswering(item.id) : setExpanded(current => current === item.id ? null : item.id)
  const list = (title: string, testId: string, rows: AttentionItem[]) => rows.length > 0 && <section aria-label={title} data-testid={testId}>
    <h3 className="px-1 text-sm font-semibold">{title}</h3>
    <ul className="mt-1 space-y-1">{rows.map(item => <li key={item.id} data-testid="phone-item" data-item-id={item.id}
      className="rounded border border-team-border bg-team-panel">
      <button type="button" className="min-h-[44px] w-full px-3 text-left text-sm" aria-expanded={todayControlOf(item) === 'decision' ? undefined : expanded === item.id}
        onClick={() => openItem(item)}>
        <span className="block font-medium">{item.cause}</span>
        <span className="block text-xs text-team-text-2">{attentionKindLabel(item.kind)} · {item.nextAction}</span>
      </button>
      {expanded === item.id && <div className="phone-targets border-t border-team-border p-2" data-testid="phone-item-control">{renderControl(item)}</div>}
    </li>)}</ul>
  </section>
  return <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-2" data-testid="phone-today">
    {paused.length > 0 && <p role="status" className="rounded border border-team-attention bg-team-panel p-2 text-sm" data-testid="phone-paused-banner">
      {paused.length === 1 ? 'Plan' : `${paused.length} plans`} waiting on you: {paused.map(titleOf).join(', ')}
    </p>}
    {!loaded && <p role="status" className="text-sm text-team-text-2">Loading…</p>}
    {loaded && unblocks.length + quick.length + other.length === 0 && <p className="text-sm text-team-text-2" data-testid="phone-today-empty">Nothing needs you.</p>}
    {list('Unblocks a plan', 'phone-unblocks', unblocks)}
    {list('Quick yes or no', 'phone-quick', quick)}
    {list('Also needs you', 'phone-other', other)}
    <PromotionReminder phone teamKey={teamKey} plans={plans} navigate={navigate} />
    {decision && <PhoneDecisionView teamPath={teamKey} planId={planIdOf(decision)!} cardId={decision.link.id}
      connected={connected} connectionEpoch={connectionEpoch} sendMessage={sendMessage} onClose={() => setAnswering(null)}
      next={(() => {
        const next = nextAfter(decision)
        return next ? { label: next.cause, open: () => { setAnswering(null); openItem(next) } } : null
      })()} />}
  </div>
}
