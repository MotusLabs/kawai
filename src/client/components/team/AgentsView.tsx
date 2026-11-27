// The Agents area (team-workspace-redesign D7, AH4): its header holds the
// team approval default (team-approval-default's control, wording and
// notice rules unchanged) and the rework threshold (the flow strip's
// control); a card per group names its live members against the cap and its
// workers by provider; choosing a card shows that group's detail — the
// Members row, read-only, with the file that defines it — and the URL names
// the group. With no group chosen every group's detail shows, as Members did.
import type { ReactNode } from 'react'
import type { TeamMemberRow } from '@shared/teamWorkspace'
import type { SendClientMessage } from '@shared/types'
import type { TeamLocation } from '../../utils/teamLocation'
import TeamMembersPanel, { workersLabel } from './TeamMembersPanel'
import ReworkThresholdControl from './flow/ReworkThresholdControl'

export default function AgentsView({ teamKey, members, loaded, selectedGroup, reworkAlertRounds, connected, sendMessage, navigate,
  onOpenSession, approvalControl, setupControl }: {
  teamKey: string
  members: readonly TeamMemberRow[]
  loaded: boolean
  /** The group the URL names. */
  selectedGroup: string | undefined
  reworkAlertRounds: number | undefined
  connected: boolean
  sendMessage: SendClientMessage
  navigate: (location: TeamLocation) => void
  onOpenSession: (sessionId: string) => void
  approvalControl: ReactNode
  setupControl: ReactNode
}) {
  const selected = members.find(row => row.id === selectedGroup) ?? null
  const choose = (groupId: string | null) => navigate(groupId === null || groupId === selected?.id
    ? { teamKey, tab: 'agents' } : { teamKey, tab: 'agents', id: groupId })
  return <div className="flex min-h-0 flex-1 flex-col" data-testid="agents">
    <div className="flex flex-wrap items-start gap-4 border-b border-team-border px-3 py-2" data-testid="agents-header">
      {approvalControl}
      {loaded && <ReworkThresholdControl teamPath={teamKey} value={reworkAlertRounds} connected={connected} sendMessage={sendMessage} />}
    </div>
    {loaded && members.length > 0 && <nav aria-label="Groups" className="flex flex-wrap gap-2 px-3 pt-3" data-testid="agents-groups">
      {members.map(row => <button key={row.id} type="button" data-testid="agents-group-card" data-group-id={row.id}
        aria-pressed={selected?.id === row.id} onClick={() => choose(row.id)}
        className={`w-56 border p-2 text-left ${selected?.id === row.id ? 'border-team-focus' : 'border-team-border'}`}>
        <span className="block font-medium">{row.label}</span>
        <span className="block text-sm text-team-text-2" data-testid="agents-group-live">{row.members.length} of {row.max} live</span>
        <span className="block truncate text-sm text-team-text-2">{row.profiles.length === 0 ? 'default profile' : workersLabel(row)}</span>
        {row.warnings.length > 0 && <span className="block text-sm text-team-attention">{row.warnings.length} warning{row.warnings.length === 1 ? '' : 's'}</span>}
      </button>)}
    </nav>}
    {selectedGroup !== undefined && loaded && !selected && <p role="status" className="px-3 pt-2 text-sm text-team-text-2" data-testid="agents-group-missing">
      Group {selectedGroup} is not defined for this team.
    </p>}
    <TeamMembersPanel members={selected ? [selected] : members} loaded={loaded} onOpenSession={onOpenSession} setupControl={setupControl} />
  </div>
}
