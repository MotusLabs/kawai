// Team mode's left rail (team-workspace-redesign D2, RL1–RL3): Today, then
// Work (Plans, Tasks, Conversations), Direction (Strategy), and Team
// (Agents, Insights, Outbound audit). The current area's link carries
// `aria-current="page"`. Counts come from stores already loaded — the
// workspace snapshot (needs you, open tasks, uncertain deliveries,
// unacknowledged violations) and the plan list — and the Strategy entry
// shows a review marker while a revision is in review. Every count and
// marker is text, never color alone.
import type { TeamWorkspaceSnapshot } from '@shared/teamWorkspace'
import type { PlanSummary } from '@shared/plans'
import { attentionCounts } from '../../../stores/teamWorkspaceDataStore'
import type { StrategyView } from '../../../stores/strategyStore'
import { AREA_LABELS, RAIL_GROUPS, type TeamArea } from '../../../utils/teamLocation'

/** Whether a strategy revision is in review (the rail marker and the Strategy banner). */
export function strategyInReview(view: StrategyView | undefined): number | null {
  const inReview = view?.detail?.revisions.filter(revision => revision.status === 'in_review') ?? []
  return inReview.at(-1)?.revision ?? null
}

/** The per-area counts and markers the rail shows; absent = nothing to show. */
export function railCounts(snapshot: TeamWorkspaceSnapshot | null, plans: readonly PlanSummary[] | null): Partial<Record<TeamArea, { count: number; label: string }>> {
  const counts: Partial<Record<TeamArea, { count: number; label: string }>> = {}
  if (snapshot) {
    const human = attentionCounts(snapshot.attention).human
    if (human > 0) counts.today = { count: human, label: `${human} need you` }
    const open = snapshot.tasks.filter(row => row.stage !== null).length
    if (open > 0) counts.tasks = { count: open, label: `${open} open` }
    const uncertain = snapshot.attention.filter(item => item.kind === 'uncertain-delivery').length
    if (uncertain > 0) counts.conversations = { count: uncertain, label: `${uncertain} delivery issues` }
    const violations = snapshot.attention.filter(item => item.kind === 'outbound-violation').length
    if (violations > 0) counts.audit = { count: violations, label: `${violations} unacknowledged` }
  }
  const openPlans = plans?.filter(plan => plan.state !== 'completed' && plan.state !== 'cancelled').length ?? 0
  if (openPlans > 0) counts.plans = { count: openPlans, label: `${openPlans} open` }
  return counts
}

export default function TeamRail({ area, onOpen, snapshot, plans, strategy, plansAvailable = true }: {
  area: TeamArea
  onOpen: (area: TeamArea) => void
  snapshot: TeamWorkspaceSnapshot | null
  plans: readonly PlanSummary[] | null
  strategy: StrategyView | undefined
  /** False when no Plans view is registered: the entry is not rendered (spec "No placeholder Plans"). */
  plansAvailable?: boolean
}) {
  const counts = railCounts(snapshot, plans)
  const reviewRevision = strategyInReview(strategy)
  return <nav aria-label="Team areas" data-testid="team-rail" className="flex w-52 shrink-0 flex-col gap-3 overflow-y-auto border-r border-team-border bg-team-panel p-2">
    {RAIL_GROUPS.map(group => {
      const areas = group.areas.filter(entry => entry !== 'plans' || plansAvailable)
      if (areas.length === 0) return null
      return <div key={group.label ?? 'home'} role="group" aria-label={group.label ?? 'Home'}>
        {group.label && <p className="px-2 pb-1 text-xs font-medium uppercase tracking-wide text-team-text-2">{group.label}</p>}
        <ul className="flex flex-col gap-0.5">
          {areas.map(entry => {
            const current = entry === area
            const count = counts[entry]
            const marker = entry === 'strategy' && reviewRevision !== null
            return <li key={entry}>
              <button type="button" data-testid={`team-area-${entry}`} aria-current={current ? 'page' : undefined}
                onClick={() => onOpen(entry)}
                className={`flex min-h-[32px] w-full items-center justify-between gap-2 rounded px-2 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-team-focus ${current ? 'bg-white/10 font-medium text-team-text' : 'text-team-text-2 hover:bg-white/5 hover:text-team-text'}`}>
                <span>{AREA_LABELS[entry]}</span>
                {count && <span data-testid={`team-area-count-${entry}`} className="text-xs" aria-label={count.label}>{count.count}</span>}
                {marker && <span data-testid="team-area-strategy-review" className="rounded bg-team-attention px-1 text-xs text-black">
                  In review<span className="sr-only">: revision {reviewRevision}</span>
                </span>}
              </button>
            </li>
          })}
        </ul>
      </div>
    })}
  </nav>
}
