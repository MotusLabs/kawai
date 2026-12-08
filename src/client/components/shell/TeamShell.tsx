// Team mode's shell (team-workspace-redesign D1, D8): rendered by App exactly
// when the URL names a team location, full width, without the session
// navigator or the session header (SH1). Its top bar holds the context
// heading, the team switcher, the Sessions | Team switch, the ⌘K palette
// button, and the connection state; below it the area router
// (`TeamWorkspaceView`) renders the rail and the current area. The `--team-*`
// tokens are declared on this root (`.team-shell`), so Team mode keeps its
// own dark look whatever the Sessions theme is. The shell records every
// location it shows as `lastLocation`, which the mode switch reopens (M1).
// Below 768 px (D9) a compact header replaces the top bar and the router
// renders the bottom bar and the phone Today.
import { useEffect, useMemo, useRef } from 'react'
import type { SendClientMessage, ServerMessage } from '@shared/types'
import type { WorkspaceRepository } from '@shared/workspace'
import { useTeamLocationStore } from '../../hooks/useTeamLocation'
import type { ConnectionStatus } from '../../stores/sessionStore'
import { useTeamMessageStore } from '../../stores/teamMessageStore'
import { useTeamPlanStore } from '../../stores/teamPlanStore'
import { useTeamWorkspaceDataStore, workspaceSnapshotFor } from '../../stores/teamWorkspaceDataStore'
import { useTeamWorkspaceStore } from '../../stores/teamWorkspaceStore'
import type { TeamLocation } from '../../utils/teamLocation'
import { openParticipantChat } from '../chat/openParticipant'
import TeamWorkspaceView from '../team/TeamWorkspaceView'
import CommandPalette, { paletteEntries } from '../team/shell/CommandPalette'
import TeamSwitcher from '../team/shell/TeamSwitcher'
import TopBar from '../team/shell/TopBar'
import CompactHeader from '../team/shell/CompactHeader'
import { useIsMobileLayout } from '../../hooks/useMobileLayout'

const EMPTY_MESSAGES: never[] = []

export default function TeamShell({
  location, sendMessage, subscribe, connectionStatus, connectionEpoch, markers, onSessions, onTeam,
  heading, repositories, onOpenNewSession, onCreateWorktree,
}: {
  location: TeamLocation
  sendMessage: SendClientMessage
  subscribe?: (listener: (message: ServerMessage) => void) => () => void
  connectionStatus: ConnectionStatus
  connectionEpoch: number
  markers: { team: number; sessions: number }
  onSessions: () => void
  onTeam: () => void
  /** The context name (chat-context-name D3): the team's repository. */
  heading: string
  repositories: readonly WorkspaceRepository[] | null | undefined
  onOpenNewSession?: (teamPath: string, onDismissed?: (created: boolean) => void) => void
  onCreateWorktree?: (projectPath: string) => void
}) {
  const navigate = useTeamLocationStore(state => state.navigate)
  const narrow = useIsMobileLayout()
  const teamKey = location.teamKey
  const paletteOpen = useTeamWorkspaceStore(state => state.paletteOpen)
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => { useTeamWorkspaceStore.getState().setLastLocation(location) }, [location])
  // The palette closes when Team mode does, so a later visit starts closed.
  useEffect(() => () => useTeamWorkspaceStore.getState().setPaletteOpen(false), [])
  const connected = connectionStatus === 'connected'
  const workspaceActivation = useMemo(() => ({}), [teamKey, connected, connectionEpoch])
  const workspace = useTeamWorkspaceDataStore(state => state.views[teamKey])
  const snapshot = workspaceSnapshotFor(workspace, workspaceActivation)
  const includeClosed = location.tab === 'tasks' && workspaceSnapshotFor(workspace, workspaceActivation, true) !== null
  const plans = useTeamPlanStore(state => state.views[teamKey]?.plans ?? null)
  const messages = useTeamMessageStore(state => state.views[teamKey]?.messages ?? EMPTY_MESSAGES)
  const entries = useMemo(() => paletteOpen ? paletteEntries({
    teamKey, snapshot, includeClosed, plans, messages, navigate, openChat: openParticipantChat,
    newTask: () => {
      useTeamWorkspaceStore.getState().setFilters(teamKey, 'tasks', { newTaskRequested: true })
      navigate({ teamKey, tab: 'tasks' })
    },
  }) : [], [paletteOpen, teamKey, snapshot, includeClosed, plans, messages, navigate])
  const closePalette = () => {
    useTeamWorkspaceStore.getState().setPaletteOpen(false)
    trigger.current?.focus()
  }
  return <div data-testid="team-shell" data-team-key={teamKey}
    className="team-shell flex min-h-0 min-w-0 flex-1 flex-col bg-team-bg text-team-text">
    {narrow ? <CompactHeader heading={heading} area={location.tab} onSessions={onSessions}
      onOpen={area => navigate({ teamKey, tab: area })}
      switcher={<TeamSwitcher location={location} repositories={repositories} onSwitch={next => navigate(next)} />} />
    : <TopBar mode="team" markers={markers} onSessions={onSessions} onTeam={onTeam} teamAvailable
      connectionStatus={connectionStatus}
      start={<>
        <h1 className="min-w-0 truncate text-sm font-semibold" data-testid="context-heading">{heading}</h1>
        <TeamSwitcher location={location} repositories={repositories} onSwitch={next => navigate(next)} />
      </>}
      end={<button ref={trigger} type="button" data-testid="command-palette-trigger"
        aria-label="Open command palette" aria-keyshortcuts="Meta+K" aria-haspopup="dialog" aria-expanded={paletteOpen}
        className="inline-flex min-h-[32px] items-center rounded border border-border px-2 text-xs text-secondary hover:text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-team-focus"
        onClick={() => useTeamWorkspaceStore.getState().setPaletteOpen(true)}>
        ⌘K
      </button>} />}
    <TeamWorkspaceView teamKey={teamKey} location={location} sendMessage={sendMessage} subscribe={subscribe}
      onOpenNewSession={onOpenNewSession} connected={connected} connectionEpoch={connectionEpoch}
      onCreateWorktree={onCreateWorktree} narrow={narrow} workspaceActivation={workspaceActivation} />
    {paletteOpen && <CommandPalette entries={entries} onClose={closePalette} />}
  </div>
}
