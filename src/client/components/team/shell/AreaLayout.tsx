// The shared area layout (team-workspace-redesign D7): Insights and Outbound
// audit render today's views inside it — the view keeps its own data and
// controls (the Insights window segment and slice, the audit filters), and
// the layout gives every such area the same panel frame and an optional side
// column beside the main content.
import type { ReactNode } from 'react'
import type { TeamArea } from '../../../utils/teamLocation'

export default function AreaLayout({ area, side, children }: { area: TeamArea; side?: ReactNode; children: ReactNode }) {
  return <div className="flex min-h-0 flex-1 bg-team-bg" data-testid="area-layout" data-area={area}>
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
    {side && <aside className="hidden w-72 shrink-0 overflow-y-auto border-l border-team-border p-3 lg:block" data-testid="area-layout-side">{side}</aside>}
  </div>
}
