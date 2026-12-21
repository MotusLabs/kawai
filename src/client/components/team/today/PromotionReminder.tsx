// Today's reminder of plans awaiting promotion (today-promotion-reminder
// D1, D2, D3, D4): every plan of the shown team whose displayed state is
// Awaiting promotion, in the plan list's order, each with a **Promote** link
// that opens the plan in the Plans area on its enabled Promote control: the
// link requests the plan store's `plan-promote` reveal, then makes the one
// history entry. The state is the server's single derivation, so a plan
// leaves on the first list snapshot that reads otherwise and nothing here
// remembers it. The section renders only once the list has loaded and holds
// such a plan, and raises no attention item, toast or rail count of its own.
// On a phone the same rows follow the attention lists, every target at least
// 44 by 44 px (N1).
import type { PlanSummary } from '@shared/plans'
import { useTeamPlanStore } from '../../../stores/teamPlanStore'
import type { TeamLocation } from '../../../utils/teamLocation'

export default function PromotionReminder({ teamKey, plans, navigate, phone = false }: {
  teamKey: string
  /** The shown team's plan list; null until it loads. */
  plans: readonly PlanSummary[] | null
  navigate: (location: TeamLocation) => void
  /** The phone inbox (team-workspace-redesign D9). */
  phone?: boolean
}) {
  const owed = plans?.filter(plan => plan.state === 'awaiting-promotion') ?? []
  if (owed.length === 0) return null
  // D3: the Plans view consumes the reveal on the plan's first enabled
  // Promote opener, else its title; the location opens the plan there.
  const promote = (plan: PlanSummary) => {
    useTeamPlanStore.getState().requestReveal(teamKey, plan.id, 'plan-promote')
    navigate({ teamKey, tab: 'plans', id: plan.id })
  }
  return <section aria-label="Awaiting promotion" data-testid="today-awaiting-promotion" className={phone ? undefined : 'rounded border border-team-border bg-team-panel p-3 lg:col-span-2'}>
    <h3 className={phone ? 'px-1 text-sm font-semibold' : 'text-sm font-semibold'}>Awaiting promotion</h3>
    <ul className={phone ? 'mt-1 space-y-1' : 'mt-2 space-y-1'}>{owed.map(plan => <li key={plan.id}
      className={phone ? 'flex items-center justify-between gap-2 rounded border border-team-border bg-team-panel text-sm' : 'flex items-center justify-between gap-2 text-sm'}>
      <span className={phone ? 'px-3 py-2' : undefined}>{plan.title}</span>
      <button type="button" className={phone ? 'btn min-h-[44px] min-w-[44px]' : 'btn text-sm'} data-testid="today-promote"
        aria-label={`Promote ${plan.title}`} onClick={() => promote(plan)}>Promote</button>
    </li>)}</ul>
  </section>
}
