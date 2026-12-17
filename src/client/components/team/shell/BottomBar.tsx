// The phone bottom bar (team-workspace-redesign D9): below 768 px it replaces
// the rail with four destinations — Needs you (Today), Plans, Task flow
// (Tasks), and Messages (Conversations › Threads) — each with the rail's
// count as text; the other areas sit under the page header's More areas menu. Every
// target is at least 44 by 44 px (N1).
import type { TeamWorkspaceSnapshot } from '@shared/teamWorkspace'
import type { PlanSummary } from '@shared/plans'
import type { TeamArea } from '../../../utils/teamLocation'
import { railCounts } from './TeamRail'

export const BOTTOM_BAR: ReadonlyArray<{ area: TeamArea; label: string }> = [
  { area: 'today', label: 'Needs you' },
  { area: 'plans', label: 'Plans' },
  { area: 'tasks', label: 'Task flow' },
  { area: 'conversations', label: 'Messages' },
]

export default function BottomBar({ area, onOpen, snapshot, plans }: {
  area: TeamArea
  onOpen: (area: TeamArea) => void
  snapshot: TeamWorkspaceSnapshot | null
  plans: readonly PlanSummary[] | null
}) {
  const counts = railCounts(snapshot, plans)
  return <nav aria-label="Team areas" data-testid="team-bottom-bar" className="flex shrink-0 border-t border-team-border bg-team-panel">
    {BOTTOM_BAR.map(entry => {
      const count = counts[entry.area]
      return <button key={entry.area} type="button" data-testid={`team-bottom-${entry.area}`} aria-current={area === entry.area ? 'page' : undefined}
        aria-label={count ? `${entry.label}, ${count.label}` : entry.label} onClick={() => onOpen(entry.area)}
        className={`flex min-h-[44px] min-w-[44px] flex-1 flex-col items-center justify-center px-1 text-xs focus-visible:outline focus-visible:outline-2 focus-visible:outline-team-focus ${area === entry.area ? 'font-semibold text-team-text' : 'text-team-text-2'}`}>
        <span>{entry.label}</span>
        {count && <span aria-hidden="true" className="text-[10px]">{count.count}</span>}
      </button>
    })}
  </nav>
}
