// The phone header (team-workspace-redesign D9): below 768 px it replaces the
// top bar with the context heading, the team switcher, and one menu holding
// the areas the bottom bar leaves out (Strategy, Agents, Insights, Outbound
// audit) and the switch back to Sessions. The menu is a disclosure; every
// target is at least 44 by 44 px (N1).
import { useState, type ReactNode } from 'react'
import { AREA_LABELS, type TeamArea } from '../../../utils/teamLocation'

export const MENU_AREAS: readonly TeamArea[] = ['strategy', 'agents', 'insights', 'audit']

export default function CompactHeader({ heading, switcher, area, onOpen, onSessions }: {
  heading: string
  switcher: ReactNode
  area: TeamArea
  onOpen: (area: TeamArea) => void
  onSessions: () => void
}) {
  const [open, setOpen] = useState(false)
  const choose = (run: () => void) => { setOpen(false); run() }
  return <header data-testid="team-compact-header" className="relative flex shrink-0 items-center gap-2 border-b border-team-border bg-team-panel px-2">
    <h1 className="min-w-0 flex-1 truncate text-sm font-semibold" data-testid="context-heading">{heading}</h1>
    {switcher}
    <button type="button" data-testid="team-compact-menu" aria-expanded={open} aria-controls="team-compact-menu-list" aria-label="More areas"
      className="min-h-[44px] min-w-[44px] rounded px-2 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-team-focus"
      onClick={() => setOpen(current => !current)}>☰</button>
    {open && <ul id="team-compact-menu-list" className="absolute right-0 top-full z-20 min-w-48 border border-team-border bg-team-panel" data-testid="team-compact-menu-list">
      {MENU_AREAS.map(entry => <li key={entry}>
        <button type="button" data-testid={`team-menu-${entry}`} aria-current={area === entry ? 'page' : undefined}
          className="min-h-[44px] w-full px-3 text-left text-sm" onClick={() => choose(() => onOpen(entry))}>{AREA_LABELS[entry]}</button>
      </li>)}
      <li><button type="button" data-testid="team-menu-sessions" className="min-h-[44px] w-full px-3 text-left text-sm"
        onClick={() => choose(onSessions)}>Sessions</button></li>
    </ul>}
  </header>
}
