// Team mode's shell (team-workspace-redesign D1, D8): rendered by App exactly
// when the URL names a team location, full width, without the session
// navigator (SH1). App builds the page header (TopBar, shared with the
// Sessions shell: mode switch, context heading, update, Settings, connection
// state); this shell fills its two Team slots — the team switcher after the
// heading and the ⌘K palette button on the right — and below it the area
// router (`TeamWorkspaceView`) renders the rail and the current area. The
// `--team-*` tokens are declared on this root (`.team-shell`), so Team mode
// keeps its own dark look whatever the Sessions theme is. The shell records
// every location it shows as `lastLocation`, which the mode switch reopens
// (M1). Below 768 px (D9) the header's palette button gives way to the areas
// menu and the router renders the bottom bar and the phone Today.
import { useEffect, useMemo, useRef, type ReactNode } from 'react'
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
import TeamAreaMenu from '../team/shell/TeamAreaMenu'
import type { TopBarSlots } from './SessionsShell'
import { useIsMobileLayout } from '../../hooks/useMobileLayout'

const EMPTY_MESSAGES: never[] = []

export default function TeamShell({
  location, sendMessage, subscribe, connectionStatus, connectionEpoch, topBar,
  repositories, onOpenNewSession, onCreateWorktree,
}: {
  location: TeamLocation
  sendMessage: SendClientMessage
  subscribe?: (listener: (message: ServerMessage) => void) => () => void
  connectionStatus: ConnectionStatus
  connectionEpoch: number
  /** The shared page header, given this shell's slots. */
  topBar: (slots: TopBarSlots) => ReactNode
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
    {topBar({
      start: <TeamSwitcher location={location} repositories={repositories} onSwitch={next => navigate(next)} />,
      end: narrow ? <TeamAreaMenu area={location.tab} onOpen={area => navigate({ teamKey, tab: area })} />
        : <button ref={trigger} type="button" data-testid="command-palette-trigger"
          aria-label="Open command palette" aria-keyshortcuts="Meta+K" aria-haspopup="dialog" aria-expanded={paletteOpen}
          className="inline-flex h-7 items-center rounded border border-border px-2 text-xs text-secondary transition-all hover:bg-hover hover:text-primary active:scale-95 focus-visible:outline focus-visible:outline-2 focus-visible:outline-team-focus"
          onClick={() => useTeamWorkspaceStore.getState().setPaletteOpen(true)}>
          ⌘K
        </button>,
    })}
    <TeamWorkspaceView teamKey={teamKey} location={location} sendMessage={sendMessage} subscribe={subscribe}
      onOpenNewSession={onOpenNewSession} connected={connected} connectionEpoch={connectionEpoch}
      onCreateWorktree={onCreateWorktree} narrow={narrow} workspaceActivation={workspaceActivation} />
    {paletteOpen && <CommandPalette entries={entries} onClose={closePalette} />}
  </div>
}
