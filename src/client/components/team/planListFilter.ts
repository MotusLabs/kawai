// The Plans list's filter (plans-list-filter D1–D2): one pure function over the
// team's plan snapshot. Closed plans (the displayed state Completed or
// Cancelled) leave the list unless the toggle admits them, and the trimmed,
// case-insensitive query keeps the plans whose title or id contains it.
// `closedCount` counts the whole snapshot, so the toggle's label keeps still
// while the human types. The query and the toggle are the team's `plans` slot
// in `teamWorkspaceStore` (D3); nothing here sends or stores.
import type { PlanDisplayState, PlanSummary } from '@shared/plans'

/** The displayed states of a closed plan. The rail counts open plans the same way. */
const CLOSED_STATES: readonly PlanDisplayState[] = ['completed', 'cancelled']

export interface PlanListFilter {
  /** List closed plans too. */
  showClosed: boolean
  /** The search text, trimmed and lower-cased here. */
  query: string
}

export interface PlanListSelection {
  /** The plans to list, in snapshot order. */
  listed: PlanSummary[]
  /** Closed plans in the whole snapshot, whatever the query and the toggle. */
  closedCount: number
}

/** Keep, in input order, the plans the toggle admits and the query matches. */
export function filterPlanList(
  plans: readonly PlanSummary[],
  { showClosed, query }: PlanListFilter,
): PlanListSelection {
  const needle = query.trim().toLowerCase()
  const listed: PlanSummary[] = []
  let closedCount = 0
  for (const plan of plans) {
    const closed = CLOSED_STATES.includes(plan.state)
    if (closed) closedCount += 1
    if (closed && !showClosed) continue
    if (needle !== '' && !plan.title.toLowerCase().includes(needle) && !plan.id.toLowerCase().includes(needle)) continue
    listed.push(plan)
  }
  return { listed, closedCount }
}
