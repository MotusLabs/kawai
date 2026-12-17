// The Sessions shell (team-workspace-redesign D1, 1.3): the left column (the
// session list), its resize handle, and the chat or terminal pane, under the
// page header (TopBar) it shares with the Team shell. App builds that header;
// this shell fills its two Sessions slots: Back to Team after the heading,
// once a chat was opened from Team mode and the pane is not a chat (a chat's
// own header shows it, chat-header spec), and New session on the right
// (desktop; on a phone the pane's own header carries it). App renders this
// shell exactly when no team location is shown, so Team mode mounts none of
// it (SH1, SH2).
import { useCallback, useEffect, useRef, type ReactNode } from 'react'
import type { AgentSession, SendClientMessage, ServerMessage, Session, SessionKillSource } from '@shared/types'
import type { WorkspaceView } from '../../utils/workspaceView'
import { useTeamLocationStore } from '../../hooks/useTeamLocation'
import type { ConnectionStatus } from '../../stores/sessionStore'
import { SIDEBAR_MAX_WIDTH, SIDEBAR_MIN_WIDTH, useSettingsStore } from '../../stores/settingsStore'
import PlusIcon from '@untitledui-icons/react/line/esm/PlusIcon'
import { useIsMobileLayout } from '../../hooks/useMobileLayout'
import { getEffectiveModifier, getModifierDisplay } from '../../utils/device'
import SessionList from '../SessionList'
import Terminal from '../Terminal'
import ChatView from '../chat/ChatView'
import BackToTeamButton from '../team/shell/BackToTeamButton'

/** The navigator and terminal handlers both panes share. */
export interface SessionActions {
  onSelect: (sessionId: string) => void
  /** Close the pane's session (the selection becomes none). */
  onClearSelection: () => void
  onSelectHibernating: (sessionId: string) => void
  onRename: (sessionId: string, newName: string) => void
  onResume: (sessionId: string) => void
  onHibernate: (sessionId: string) => void
  onArchiveChat: (sessionId: string) => void
  onRestoreChat: (sessionId: string) => void
  onKill: (sessionId: string, source?: SessionKillSource) => void
  onDuplicate: (sessionId: string) => void
  onMoveToHistory: (sessionId: string) => void
  onNewSession: () => void
  onOpenSettings: () => void
  onToggleSectionCollapse: (sectionKey: string) => void
  onNewSessionInWorktree: (worktreePath: string, changeName?: string) => void
  onCreateChangeWorktree: (repositoryId: string, change: string) => void
  onBrowseBranches: (repositoryId: string) => void
  onOpenTeam: (teamKey: string) => void
}

/** A shell's content for the shared page header (TopBar's `start` and `end`). */
export interface TopBarSlots {
  start?: ReactNode
  end?: ReactNode
}

export interface SessionsShellProps {
  topBar: (slots: TopBarSlots) => ReactNode
  actions: SessionActions
  connectionStatus: ConnectionStatus
  connectionEpoch: number
  sendMessage: SendClientMessage
  subscribe: (listener: (message: ServerMessage) => void) => () => void
  sessions: Session[]
  hibernatingSessions: AgentSession[]
  historySessions: AgentSession[]
  navigationLiveSessions: Session[]
  selectedSessionId: string | null
  selectedHibernatingSessionId: string | null
  selectedSession: Session | null
  selectedHibernatingSession: AgentSession | null
  loading: boolean
  error: string | null
  workspaceView: WorkspaceView | null
}

export default function SessionsShell(props: SessionsShellProps) {
  const { actions, selectedSession } = props
  const sidebarWidth = useSettingsStore((state) => state.sidebarWidth)
  const setSidebarWidth = useSettingsStore((state) => state.setSidebarWidth)
  const shortcutModifier = useSettingsStore((state) => state.shortcutModifier)
  const narrow = useIsMobileLayout()

  // Sidebar resize handling
  const isResizing = useRef(false)
  const handleResizeStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    isResizing.current = true
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
  }, [])
  useEffect(() => {
    // Guard for SSR/test environments where document.addEventListener may not exist
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return
    const handleMouseMove = (e: MouseEvent) => {
      if (!isResizing.current) return
      setSidebarWidth(Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, e.clientX)))
    }
    const handleMouseUp = () => {
      if (!isResizing.current) return
      isResizing.current = false
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
    document.addEventListener('mousemove', handleMouseMove)
    document.addEventListener('mouseup', handleMouseUp)
    return () => {
      document.removeEventListener('mousemove', handleMouseMove)
      document.removeEventListener('mouseup', handleMouseUp)
    }
  }, [setSidebarWidth])

  const chatShown = selectedSession?.kind === 'chat'
  return <div data-testid="sessions-shell" className="sessions-shell flex min-h-0 min-w-0 flex-1 flex-col">
    {props.topBar({
      start: chatShown ? null : <BackToTeamButton />,
      end: narrow ? null : <button type="button" onClick={actions.onNewSession}
        className="flex size-7 items-center justify-center rounded bg-accent text-white transition-all hover:bg-accent/90 active:scale-95"
        title={`New session (${getModifierDisplay(getEffectiveModifier(shortcutModifier))}N)`} aria-label="New session">
        <PlusIcon width={16} height={16} />
      </button>,
    })}
    <div className="flex min-h-0 flex-1 overflow-hidden">
      {/* Left column: the session list - always hidden on mobile (drawer handles it) */}
      <div data-testid="session-navigator-column" className="hidden h-full flex-col md:flex md:shrink-0" style={{ width: sidebarWidth }}>
        <SessionList
          sessions={props.sessions}
          hibernatingSessions={props.hibernatingSessions}
          historySessions={props.historySessions}
          selectedSessionId={props.selectedSessionId}
          selectedHibernatingSessionId={props.selectedHibernatingSessionId}
          onSelect={actions.onSelect}
          onSelectHibernating={actions.onSelectHibernating}
          onRename={actions.onRename}
          onResume={actions.onResume}
          onHibernate={actions.onHibernate}
          onArchiveChat={actions.onArchiveChat}
          onRestoreChat={actions.onRestoreChat}
          onKill={actions.onKill}
          onDuplicate={actions.onDuplicate}
          onMoveToHistory={actions.onMoveToHistory}
          onNewSession={actions.onNewSession}
          loading={props.loading}
          error={props.error}
          workspaceView={props.workspaceView}
          onToggleSectionCollapse={actions.onToggleSectionCollapse}
          onNewSessionInWorktree={actions.onNewSessionInWorktree}
          onCreateChangeWorktree={actions.onCreateChangeWorktree}
          onBrowseBranches={actions.onBrowseBranches}
          onOpenTeam={actions.onOpenTeam}
        />
      </div>

      {/* Sidebar resize handle */}
      <div
        className="hidden md:block w-1 shrink-0 cursor-col-resize bg-transparent transition-colors hover:bg-white/10 active:bg-white/20"
        onMouseDown={handleResizeStart}
      />

      {/* Active session pane - full height on desktop. */}
      {selectedSession && chatShown ? <ChatView
        session={selectedSession} sendMessage={props.sendMessage} subscribe={props.subscribe}
        connectionStatus={props.connectionStatus} connectionEpoch={props.connectionEpoch}
        error={props.error} onClose={actions.onClearSelection}
        onKill={() => actions.onKill(selectedSession.id)}
        onOpenTeam={actions.onOpenTeam}
        onOpenTask={(teamKey, taskId) => useTeamLocationStore.getState().navigate({ teamKey, tab: 'tasks', id: taskId })}
      /> : <Terminal
        session={selectedSession}
        sessions={props.navigationLiveSessions}
        hibernatingSession={props.selectedHibernatingSession}
        hibernatingSessions={props.hibernatingSessions}
        connectionStatus={props.connectionStatus}
        connectionEpoch={props.connectionEpoch}
        sendMessage={props.sendMessage}
        subscribe={props.subscribe}
        onClose={actions.onClearSelection}
        onSelectSession={actions.onSelect}
        onSelectHibernatingSession={actions.onSelectHibernating}
        onNewSession={actions.onNewSession}
        onKillSession={actions.onKill}
        onRenameSession={actions.onRename}
        onOpenSettings={actions.onOpenSettings}
        onResumeSession={actions.onResume}
        onHibernateSession={actions.onHibernate}
        onMoveToHistory={actions.onMoveToHistory}
        onArchiveChat={actions.onArchiveChat}
        onRestoreChat={actions.onRestoreChat}
        historySessions={props.historySessions}
        loading={props.loading}
        error={props.error}
        workspaceView={props.workspaceView}
        onToggleSectionCollapse={actions.onToggleSectionCollapse}
        onNewSessionInWorktree={actions.onNewSessionInWorktree}
        onCreateChangeWorktree={actions.onCreateChangeWorktree}
        onBrowseBranches={actions.onBrowseBranches}
        onOpenTeam={actions.onOpenTeam}
      />}
    </div>
  </div>
}
