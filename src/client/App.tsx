// Root component: the shell for the route (team-workspace-redesign D1) —
// Team mode's `TeamShell` exactly when the URL names a team location, else
// the `SessionsShell` — plus the dialogs, the pending decision answer's undo
// bar (D9), and the WebSocket subscription that
// routes every server message into stores and local state. The navigator
// model, selection fallbacks, shortcuts, and worktree flows live in
// `components/shell/`; Team mode never changes `selectedSessionId` (I1).
import { createMessageRouter } from './protocol/messageRouter'
import type { SessionFormPrefill } from './protocol/types'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AgentSession, AutoStartAgent, ChatApprovalPolicy, Session, SessionKillSource } from '@shared/types'
import NewSessionModal from './components/NewSessionModal'
import { openTeamMembers } from './components/chat/MissingGroupsNotice'
import BranchBrowserModal from './components/BranchBrowserModal'
import CreateWorktreeModal from './components/CreateWorktreeModal'
import SettingsModal from './components/SettingsModal'
import UpdatePanel from './components/UpdatePanel'
import { ToastViewport } from './components/Toast'
import { useSessionRow, useArchiveRowsStore, blockSessionRow } from './stores/archivedChatRows'
import { useSessionStore, selectSessionById } from './stores/sessionStore'
import { useSettingsStore, useSettingsHasHydrated } from './stores/settingsStore'
import { useThemeStore } from './stores/themeStore'
import { useTeamWorkspaceStore } from './stores/teamWorkspaceStore'
import { useWebSocket } from './hooks/useWebSocket'
import { invalidateSnapshotCache } from './terminal/snapshotCache'
import { useVisualViewport } from './hooks/useVisualViewport'
import { workspaceName } from './utils/pageTitle'
import { brandLabels, contextName } from './utils/contextName'
import { repositoryTeamKey, teamKeyOf } from './utils/teamKey'
import { requestChatArchive } from './utils/chatArchive'
import { flushSync } from 'react-dom'
import { startTeamViewMigration } from './stores/teamViewMigration'
import { openSessionsMode, openTeamMode, useTeamLocationStore, useTeamPageRoute } from './hooks/useTeamLocation'
import SessionsShell from './components/shell/SessionsShell'
import TeamShell from './components/shell/TeamShell'
import PendingAnswerBar from './components/team/today/PendingAnswerBar'
import TopBar from './components/team/shell/TopBar'
import type { TopBarSlots } from './components/shell/SessionsShell'
import { useIsMobileLayout } from './hooks/useMobileLayout'
import { useModeMarkers } from './components/team/shell/ModeSwitch'
import { useNavigationModel } from './components/shell/useNavigationModel'
import { useSelectionFallbacks } from './components/shell/useSelectionFallbacks'
import { useAppShortcuts } from './components/shell/useAppShortcuts'
import { useWorktreeActions } from './components/shell/useWorktreeActions'
import { useBackgroundTeamSnapshot } from './components/shell/useBackgroundTeamSnapshot'
import { useAppEnvironment } from './components/shell/useAppEnvironment'

export default function App() {
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [newSessionInitialHost, setNewSessionInitialHost] = useState<string | undefined>(undefined)
  const [newSessionInitialPath, setNewSessionInitialPath] = useState<string | undefined>(undefined)
  const [newSessionInitialCommand, setNewSessionInitialCommand] = useState<string | undefined>(undefined)
  const [newSessionInitialAutoStartChange, setNewSessionInitialAutoStartChange] = useState<string | undefined>(undefined)
  // How the open new-session dialog ended (plan-workspace B5): stored at open
  // so the panel's create-then-bind arm learns a cancel vs a create-close.
  const newSessionDismissRef = useRef<((created: boolean) => void) | null>(null)
  const [isSettingsOpen, setIsSettingsOpen] = useState(false)
  const [serverError, setServerError] = useState<string | null>(null)
  const [pendingHibernatingSession, setPendingHibernatingSession] = useState<AgentSession | null>(null)

  const sessions = useSessionStore((state) => state.sessions)
  const agentSessionsEpoch = useSessionStore((state) => state.agentSessionsEpoch)
  const selectedSessionId = useSessionStore((state) => state.selectedSessionId)
  const selectedHibernatingSessionId = useSessionStore((state) => state.selectedHibernatingSessionId)
  const setSessions = useSessionStore((state) => state.setSessions)
  const setSelectedSessionId = useSessionStore((state) => state.setSelectedSessionId)
  const setSelectedHibernatingSessionId = useSessionStore((state) => state.setSelectedHibernatingSessionId)
  const hasLoaded = useSessionStore((state) => state.hasLoaded)
  const connectionStatus = useSessionStore((state) => state.connectionStatus)
  const connectionError = useSessionStore((state) => state.connectionError)
  const markSessionExiting = useSessionStore((state) => state.markSessionExiting)
  const hostStatuses = useSessionStore((state) => state.hostStatuses)
  const remoteAllowControl = useSessionStore((state) => state.remoteAllowControl)
  const hostLabel = useSessionStore((state) => state.hostLabel)

  const theme = useThemeStore((state) => state.theme)
  const settingsHydrated = useSettingsHasHydrated()
  const defaultProjectDir = useSettingsStore((state) => state.defaultProjectDir)
  const commandPresets = useSettingsStore((state) => state.commandPresets)
  const defaultPresetId = useSettingsStore((state) => state.defaultPresetId)
  const lastProjectPath = useSettingsStore((state) => state.lastProjectPath)
  const setLastProjectPath = useSettingsStore((state) => state.setLastProjectPath)


  const connectionEpoch = useSessionStore((state) => state.connectionEpoch)
  const { sendMessage, subscribe, getConnectionEpoch } = useWebSocket()
  // Audio priming and the server information fetch (useAppEnvironment.ts).
  const serverInfo = useAppEnvironment(connectionEpoch)
  // Empty defaultProjectDir means "not set" — fall back to the server's
  // KAWAI_PROJECT_DIR, then its working directory, when pre-filling the
  // New Session dialog.
  const serverDefaultProjectDir = serverInfo?.defaultProjectDir || serverInfo?.cwd || ''
  const effectiveDefaultProjectDir = defaultProjectDir || serverDefaultProjectDir

  // Stable UI callbacks for the protocol router (see protocol/types.ts): the
  // transient error banner owns one clearable timer, and the session-form
  // prefill resets every field like the inline code did.
  const transientErrorTimerRef = useRef<number | null>(null)
  const setTransientError = useCallback((message: string) => {
    setServerError(message)
    if (transientErrorTimerRef.current !== null) window.clearTimeout(transientErrorTimerRef.current)
    transientErrorTimerRef.current = window.setTimeout(() => setServerError(null), 6000)
  }, [])
  const clearTransientError = useCallback(() => {
    if (transientErrorTimerRef.current !== null) {
      window.clearTimeout(transientErrorTimerRef.current)
      transientErrorTimerRef.current = null
    }
    setServerError(null)
  }, [])
  const openSessionFormPrefilled = useCallback((prefill: SessionFormPrefill) => {
    setNewSessionInitialHost(prefill.host)
    setNewSessionInitialPath(prefill.path)
    setNewSessionInitialCommand(prefill.command)
    setNewSessionInitialAutoStartChange(prefill.autoStartChange)
    setIsModalOpen(true)
  }, [])

  // Handle mobile keyboard viewport adjustments
  useVisualViewport()


  // The Team mode route (team-workspace-pages D3, team-workspace-redesign
  // D1): the URL hash names the team, area, and selection, and Team mode
  // replaces the whole Sessions shell while leaving `selectedSessionId`
  // alone (team-workspace D10). A reload restores the location; a selection
  // act after mount leaves it, so Back returns to the same area and item.
  const { teamLocation, openTeamPage: handleOpenTeamPage } = useTeamPageRoute()
  const routeKnown = useTeamLocationStore(state => state.synced)


  // Team panel views follow workspace discovery to their team's key, for every
  // chat — not only the selected one (team-workspace-pages D2).
  useEffect(() => startTeamViewMigration(), [])


  const nav = useNavigationModel(pendingHibernatingSession)
  const {
    hibernatingAgentSessions, historyAgentSessions, selectedHibernatingSession, workspaceSnapshot,
    showWorkspaceView, toggleSectionCollapsed, worktreeOptions, allWorktreePaths, workspaceView,
    navigationLiveSessions, navigationHibernatingSessions,
  } = nav

  const selectedSession = useSessionRow(selectedSessionId) ?? null
  const selectedRowStatus = useArchiveRowsStore(state => selectedSessionId ? state.status[selectedSessionId] : undefined)
  useEffect(() => {
    if (selectedSessionId && selectedRowStatus === 'unknown') {
      setSelectedSessionId(null)
      setTransientError('Chat session was not found.')
    }
  }, [selectedSessionId, selectedRowStatus, setSelectedSessionId, setTransientError])
  // Track last viewed project path
  useEffect(() => {
    if (selectedSession?.projectPath && !selectedSession.remote) {
      setLastProjectPath(selectedSession.projectPath)
    }
  }, [selectedSession?.projectPath, selectedSession?.remote, setLastProjectPath])
  // The heading and browser title name the current context
  // (chat-context-name D3): the Team route's repository, else that of the
  // session the pane renders — a chat or terminal, else a hibernating session
  // (always local) — else the server workspace. One value feeds both, and
  // filters reach it only by moving the selection.
  const contextLabels = useMemo(() => {
    const displayed = selectedSession
      ? { projectPath: selectedSession.projectPath, remote: selectedSession.remote === true }
      : selectedHibernatingSession
        ? { projectPath: selectedHibernatingSession.projectPath, remote: false }
        : null
    return brandLabels(
      contextName({ teamKey: teamLocation?.teamKey, session: displayed, repositories: workspaceSnapshot?.repositories }),
      workspaceName(serverInfo),
    )
  }, [teamLocation?.teamKey, selectedSession, selectedHibernatingSession, workspaceSnapshot, serverInfo])

  const { pendingHibernateSelectionRef, pendingWakeSelectionRef, pendingWorktreeLaunchRef, pendingChangeLaunchRef } = useSelectionFallbacks({
    teamLocation, hasLoaded, selectedSessionId, selectedHibernatingSessionId, selectedSession, selectedRowStatus,
    hibernatingAgentSessions, navigationLiveSessions, navigationHibernatingSessions,
    pendingHibernatingSession, setPendingHibernatingSession, agentSessionsEpoch, connectionEpoch,
  })

  // Route every server message through the protocol router. Constructed
  // inside the effect so the pending refs (declared below in the component
  // body) are initialized; the deps are stable callbacks, so this subscribes
  // once for the app's lifetime instead of re-subscribing on selection
  // changes (which used to open a stale-closure window).
  useEffect(() => {
    const routeMessage = createMessageRouter({
      getConnectionEpoch,
      sendClient: sendMessage,
      setTransientError,
      clearTransientError,
      openSessionFormPrefilled,
      setPendingHibernatingSession,
      pendingKills,
      pendingHibernateSelection: pendingHibernateSelectionRef,
      pendingWakeSelection: pendingWakeSelectionRef,
      pendingWorktreeLaunch: pendingWorktreeLaunchRef,
      pendingChangeLaunch: pendingChangeLaunchRef,
    })
    const unsubscribe = subscribe(routeMessage)
    return () => { unsubscribe() }
  }, [subscribe, getConnectionEpoch, sendMessage, setTransientError, clearTransientError, openSessionFormPrefilled, setPendingHibernatingSession])
  // Pending kills: snapshot + selection state for rollback on kill-failed.
  // Separate from exitingSessions (which gets cleaned up by animation timers).
  // Each entry stores the connectionEpoch at which the kill was issued so stale
  // entries from a previous connection can be discarded on reconnect.
  const pendingKills = useRef<Map<string, { session: Session; wasSelected: boolean; epoch: number }>>(new Map())

  const handleKillSession = useCallback((
    sessionId: string,
    source: SessionKillSource = 'unknown',
  ) => {
    invalidateSnapshotCache(sessionId)
    // Snapshot session and selection state before removal for kill-failed rollback
    const { sessions: currentSessions, selectedSessionId: currentSelected } = useSessionStore.getState()
    const session = selectSessionById(useSessionStore.getState(), sessionId)
    blockSessionRow(sessionId)
    if (session) {
      pendingKills.current.set(sessionId, {
        session,
        wasSelected: currentSelected === sessionId,
        epoch: getConnectionEpoch(),
      })
    }
    // Force synchronous DOM update so the session card disappears immediately,
    // even if the browser's main thread is busy with WebSocket messages or
    // xterm.js rendering. Without flushSync, React 18 may defer the paint.
    flushSync(() => {
      if (currentSelected === sessionId && (!session || session.archivedAt)) setSelectedSessionId(null)
      markSessionExiting(sessionId)
      useSessionStore.setState(state => { const archivedChats = new Map(state.archivedChats); archivedChats.delete(sessionId); return { archivedChats } })
      setSessions(currentSessions.filter(s => s.id !== sessionId))
    })
    sendMessage({ type: 'session-kill', sessionId, source })
  }, [markSessionExiting, setSessions, setSelectedSessionId, getConnectionEpoch, sendMessage])

  // Chat archive/restore (chat-archive design D2/D3): the server operation is
  // unconditional and idempotent; requestChatArchive asks before
  // interrupting a turn in flight, same as the chat view header.
  const handleArchiveChat = useCallback(
    (sessionId: string) => {
      const session = selectSessionById(useSessionStore.getState(), sessionId)
      if (session) requestChatArchive(session, sendMessage)
    },
    [sendMessage]
  )
  const handleRestoreChat = useCallback(
    (sessionId: string) => {
      sendMessage({ type: 'chat-restore', sessionId })
    },
    [sendMessage]
  )

  // The mode switch (D1): Team reopens the last Team location, else Today of
  // the selected chat's team, else of the first discovered repository (M1,
  // M2); Sessions leaves the route (M3). ⌘. toggles between them.
  const lastLocation = useTeamWorkspaceStore(state => state.lastLocation)
  const fallbackTeamKey = useMemo(() => {
    if (selectedSession && !selectedSession.remote) return teamKeyOf(selectedSession.projectPath, workspaceSnapshot?.repositories)
    const first = workspaceSnapshot?.repositories[0]
    return first ? repositoryTeamKey(first) : null
  }, [selectedSession, workspaceSnapshot])
  const openTeam = useCallback(() => { openTeamMode(fallbackTeamKey) }, [fallbackTeamKey])
  const toggleMode = useCallback(() => {
    if (useTeamWorkspaceStore.getState().paletteOpen) return
    if (teamLocation) openSessionsMode()
    else openTeamMode(fallbackTeamKey)
  }, [teamLocation, fallbackTeamKey])
  const openPalette = useCallback(() => useTeamWorkspaceStore.getState().setPaletteOpen(true), [])
  // The markers read the last team's snapshot (MK1–MK3), kept subscribed in Sessions mode.
  const markerTeamKey = teamLocation?.teamKey ?? lastLocation?.teamKey ?? null
  const markers = useModeMarkers(markerTeamKey, sessions, workspaceSnapshot?.repositories)
  useBackgroundTeamSnapshot(teamLocation ? null : markerTeamKey, {
    sendMessage, connected: connectionStatus === 'connected', connectionEpoch,
  })

  useAppShortcuts({
    isModalOpen, isSettingsOpen, settingsHydrated, selectedSessionId, selectedHibernatingSessionId,
    setSelectedSessionId, setSelectedHibernatingSessionId, navigationLiveSessions, navigationHibernatingSessions,
    handleKillSession, setIsModalOpen, teamMode: teamLocation !== null, toggleMode, openPalette,
  })

  const handleNewSession = (): boolean => {
    if (!settingsHydrated) return false
    setNewSessionInitialHost(undefined)
    setNewSessionInitialPath(undefined)
    setNewSessionInitialCommand(undefined)
    setNewSessionInitialAutoStartChange(undefined)
    setIsModalOpen(true)
    return true
  }

  // The workspace conversation panel's create flow (plan-workspace §6.2):
  // the normal dialog, prefilled with the team's repository root so the
  // created chat lands in this team's project (the panel binds only
  // same-team chats, and only after an observed creation).
  const handleOpenNewSessionForTeam = useCallback((teamPath: string, onDismiss?: (created: boolean) => void) => {
    if (!settingsHydrated) return
    newSessionDismissRef.current = onDismiss ?? null
    setNewSessionInitialHost(undefined)
    setNewSessionInitialPath(teamPath)
    setNewSessionInitialCommand(undefined)
    setNewSessionInitialAutoStartChange(undefined)
    setIsModalOpen(true)
  }, [settingsHydrated])

  // Contextual new-session from a section header: preselect the worktree
  // root; command presets, names, and hosts flow through the normal form.
  // From a change section the form also offers the apply auto-start.
  const handleNewSessionInWorktree = useCallback(
    (worktreePath: string, changeName?: string) => {
      if (!settingsHydrated) return
      setNewSessionInitialHost(undefined)
      setNewSessionInitialPath(worktreePath)
      setNewSessionInitialCommand(undefined)
      setNewSessionInitialAutoStartChange(changeName)
      setIsModalOpen(true)
    },
    [settingsHydrated]
  )
  const worktrees = useWorktreeActions({ sendMessage, workspaceSnapshot, pendingWorktreeLaunchRef, pendingChangeLaunchRef })
  const handleOpenSettings = () => setIsSettingsOpen(true)

  const handleCreateSession = (
    projectPath: string,
    name?: string,
    command?: string,
    host?: string,
    autoStartChange?: string,
    autoStartAgent?: AutoStartAgent,
    kind?: 'terminal' | 'chat',
    claudeProfileId?: string,
    approvalPolicy?: ChatApprovalPolicy,
    groupId?: string
  ) => {
    sendMessage({ type: 'session-create', projectPath, name, command, host, autoStartChange, autoStartAgent, kind, claudeProfileId, approvalPolicy, ...(groupId ? { groupId } : {}) })
    if (!host) setLastProjectPath(projectPath)
  }

  const handleResumeSession = useCallback((sessionId: string) => {
    sendMessage({ type: 'session-wake', sessionId })
  }, [sendMessage])

  const handleHibernateSession = useCallback((sessionId: string) => {
    sendMessage({ type: 'session-hibernate', sessionId })
  }, [sendMessage])

  const handleRenameSession = useCallback((sessionId: string, newName: string) => {
    sendMessage({ type: 'session-rename', sessionId, newName })
  }, [sendMessage])

  const handleDuplicateSession = useCallback((sessionId: string) => {
    // Read sessions from the store at click time: memoized session rows must
    // duplicate from current data, not from a snapshot captured when this
    // callback was created (design D6 audit).
    const session = selectSessionById(useSessionStore.getState(), sessionId)
    if (!session) return
    sendMessage({
      type: 'session-create',
      projectPath: session.projectPath,
      command: session.command || undefined,
      host: session.remote && session.host ? session.host : undefined,
    })
  }, [sendMessage])

  const handleMoveToHistory = useCallback((sessionId: string) => {
    sendMessage({ type: 'session-move-to-history', sessionId })
  }, [sendMessage])

  // Apply theme to document
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
  }, [theme])

  useEffect(() => {
    document.title = contextLabels.title
  }, [contextLabels.title])


  const remoteHostStatuses = useMemo(() => {
    if (!hostLabel) return hostStatuses
    return hostStatuses.filter((hostStatus) => hostStatus.host !== hostLabel)
  }, [hostStatuses, hostLabel])

  // The page header, the same in both shells (TopBar); each shell fills its slots.
  const compactHeader = useIsMobileLayout()
  const topBar = (mode: 'sessions' | 'team') => (slots: TopBarSlots) => <TopBar mode={mode} markers={markers}
    onSessions={openSessionsMode} onTeam={openTeam}
    teamAvailable={mode === 'team' || lastLocation !== null || fallbackTeamKey !== null}
    connectionStatus={connectionStatus} heading={contextLabels.heading} version={serverInfo?.version ?? null}
    tailscaleIp={serverInfo?.tailscaleIp ?? null} onOpenSettings={handleOpenSettings}
    compact={compactHeader} start={slots.start} end={slots.end} />

  // SH1: until the URL is read the route is unknown, and neither shell mounts.
  const shell = !routeKnown ? null : teamLocation ? <TeamShell
    location={teamLocation} sendMessage={sendMessage} subscribe={subscribe}
    connectionStatus={connectionStatus} connectionEpoch={connectionEpoch}
    topBar={topBar('team')} repositories={workspaceSnapshot?.repositories}
    onOpenNewSession={handleOpenNewSessionForTeam} onCreateWorktree={worktrees.handleBrowseBranchesForPath}
  /> : <SessionsShell
    topBar={topBar('sessions')}
    actions={{
      onSelect: setSelectedSessionId, onClearSelection: () => setSelectedSessionId(null),
      onSelectHibernating: setSelectedHibernatingSessionId, onRename: handleRenameSession,
      onResume: handleResumeSession, onHibernate: handleHibernateSession, onArchiveChat: handleArchiveChat,
      onRestoreChat: handleRestoreChat, onKill: handleKillSession, onDuplicate: handleDuplicateSession,
      onMoveToHistory: handleMoveToHistory, onNewSession: handleNewSession, onOpenSettings: handleOpenSettings,
      onToggleSectionCollapse: toggleSectionCollapsed, onNewSessionInWorktree: handleNewSessionInWorktree,
      onCreateChangeWorktree: worktrees.handleCreateChangeWorktree, onBrowseBranches: worktrees.handleBrowseBranches,
      onOpenTeam: handleOpenTeamPage,
    }}
    connectionStatus={connectionStatus} connectionEpoch={connectionEpoch} sendMessage={sendMessage} subscribe={subscribe}
    sessions={sessions} hibernatingSessions={hibernatingAgentSessions} historySessions={historyAgentSessions}
    navigationLiveSessions={navigationLiveSessions}
    selectedSessionId={selectedSessionId} selectedHibernatingSessionId={selectedHibernatingSessionId}
    selectedSession={selectedSession} selectedHibernatingSession={selectedHibernatingSession}
    loading={!hasLoaded} error={connectionError || serverError}
    workspaceView={showWorkspaceView ? workspaceView : null}
  />

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {shell}
      <PendingAnswerBar />

      <NewSessionModal
        isOpen={isModalOpen}
        onDismiss={created => {
          newSessionDismissRef.current?.(created)
          newSessionDismissRef.current = null
        }}
        onClose={() => setIsModalOpen(false)}
        onOpenTeamMembers={projectPath => {
          // A project with no session yet is undiscovered: ask for it first.
          sendMessage({ type: 'workspace-refresh', projectPath })
          openTeamMembers(projectPath)
        }}
        onCreate={handleCreateSession}
        defaultProjectDir={effectiveDefaultProjectDir}
        commandPresets={commandPresets}
        defaultPresetId={defaultPresetId}
        lastProjectPath={lastProjectPath}
        activeProjectPath={selectedSession && !selectedSession.remote ? selectedSession.projectPath : undefined}
        remoteHosts={remoteHostStatuses}
        remoteAllowControl={remoteAllowControl}
        initialHost={newSessionInitialHost}
        initialPath={newSessionInitialPath}
        initialCommand={newSessionInitialCommand}
        initialAutoStartChange={newSessionInitialAutoStartChange}
        worktrees={worktreeOptions}
      />

      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        serverDefaultDir={serverDefaultProjectDir || null}
        version={serverInfo?.version ?? null}
      />

      <UpdatePanel />

      {worktrees.branchBrowserRepository && worktrees.createWorktreeBranch === null && (
        <BranchBrowserModal
          repository={worktrees.branchBrowserRepository}
          onClose={worktrees.handleCloseBranchBrowser}
          onCreateWorktree={worktrees.handleCreateWorktreeFromBranch}
        />
      )}

      {worktrees.branchBrowserRepository && worktrees.createWorktreeBranch !== null && (
        <CreateWorktreeModal
          repository={worktrees.branchBrowserRepository}
          branch={worktrees.createWorktreeBranch}
          existingWorktreePaths={allWorktreePaths}
          onConfirm={worktrees.handleConfirmCreateWorktree}
          onCancel={worktrees.handleCancelCreateWorktree}
        />
      )}

      <ToastViewport />
    </div>
  )
}
