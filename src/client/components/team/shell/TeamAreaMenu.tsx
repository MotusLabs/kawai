// The phone areas menu (team-workspace-redesign D9): below 768 px Team mode's
// page header (TopBar) carries this disclosure in place of the ⌘K button. It
// holds the areas the bottom bar leaves out (Strategy, Agents, Insights,
// Outbound audit); the mode switch beside the heading is the way back to
// Sessions. Every target is at least 44 by 44 px (N1).
import { useState } from 'react'
import Menu01Icon from '@untitledui-icons/react/line/esm/Menu01Icon'
import { AREA_LABELS, type TeamArea } from '../../../utils/teamLocation'
import { topBarIconButton } from './TopBar'

export const MENU_AREAS: readonly TeamArea[] = ['strategy', 'agents', 'insights', 'audit']

export default function TeamAreaMenu({ area, onOpen }: {
  area: TeamArea
  onOpen: (area: TeamArea) => void
}) {
  const [open, setOpen] = useState(false)
  return <div className="relative">
    <button type="button" data-testid="team-compact-menu" aria-expanded={open} aria-controls="team-compact-menu-list" aria-label="More areas"
      className={topBarIconButton(true)} onClick={() => setOpen(current => !current)}><Menu01Icon width={16} height={16} aria-hidden="true" /></button>
    {open && <ul id="team-compact-menu-list" className="absolute right-0 top-full z-20 mt-1 min-w-48 border border-team-border bg-team-panel" data-testid="team-compact-menu-list">
      {MENU_AREAS.map(entry => <li key={entry}>
        <button type="button" data-testid={`team-menu-${entry}`} aria-current={area === entry ? 'page' : undefined}
          className="min-h-[44px] w-full px-3 text-left text-sm" onClick={() => { setOpen(false); onOpen(entry) }}>{AREA_LABELS[entry]}</button>
      </li>)}
    </ul>}
  </div>
}
