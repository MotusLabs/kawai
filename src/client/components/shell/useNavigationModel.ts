// The Sessions navigator's derived model, moved out of App unchanged
// (team-workspace-redesign 1.3): sorted and filtered sessions, the sectioned
// workspace view, and the flattened visible order that keyboard and terminal
// navigation follow. Both shells read it: Sessions renders it, and the
// selection fallbacks and shortcuts navigate by it in either mode.
import { useMemo } from 'react'
import type { AgentSession } from '@shared/types'
import { FALLBACK_ARCHIVE_SECTION_KEY } from '@shared/workspace'
import { useSessionStore } from '../../stores/sessionStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { useWorkspaceStore } from '../../stores/workspaceStore'
import { sortSessions } from '../../utils/sessions'
import { buildWorkspaceView } from '../../utils/workspaceView'

function filterAgentSessions(
  sessions: AgentSession[],
  projectFilters: string[],
  hostFilters: string[]
) {
  let next = sessions
  if (projectFilters.length > 0) {
    next = next.filter((session) => projectFilters.includes(session.projectPath))
  }
  if (hostFilters.length > 0) {
    next = next.filter((session) => hostFilters.includes(session.host ?? ''))
  }
  return next
}

export function useNavigationModel(pendingHibernatingSession: AgentSession | null) {
  const sessions = useSessionStore((state) => state.sessions)
  const agentSessions = useSessionStore((state) => state.agentSessions)
  const selectedHibernatingSessionId = useSessionStore((state) => state.selectedHibernatingSessionId)
  const projectFilters = useSettingsStore((state) => state.projectFilters)
  const hostFilters = useSettingsStore((state) => state.hostFilters)
  const archivedChats = useSessionStore(state => state.archivedChats)
  const archivedCount = useSessionStore(state => state.archivedCount)
  const hibernatingAgentSessions = agentSessions.hibernating ?? []
  const historyAgentSessions = agentSessions.history ?? []
  const filteredHibernatingSessions = useMemo(
    () => filterAgentSessions(hibernatingAgentSessions, projectFilters, hostFilters),
    [hibernatingAgentSessions, projectFilters, hostFilters]
  )
  const selectedHibernatingSession = useMemo(() => {
    return (
      filteredHibernatingSessions.find(
        (session) => session.sessionId === selectedHibernatingSessionId
      ) ||
      (pendingHibernatingSession?.sessionId === selectedHibernatingSessionId
        ? pendingHibernatingSession
        : null)
    )
  }, [
    filteredHibernatingSessions,
    pendingHibernatingSession,
    selectedHibernatingSessionId,
  ])
  const sessionSortMode = useSettingsStore((state) => state.sessionSortMode)
  const sessionSortDirection = useSettingsStore(
    (state) => state.sessionSortDirection
  )
  const manualSessionOrder = useSettingsStore(
    (state) => state.manualSessionOrder
  )

  const sortedSessions = useMemo(
    () =>
      sortSessions(sessions, {
        mode: sessionSortMode,
        direction: sessionSortDirection,
        manualOrder: manualSessionOrder,
      }),
    [sessions, sessionSortMode, sessionSortDirection, manualSessionOrder]
  )

  // Apply filters to sorted sessions for keyboard navigation
  const filteredSortedSessions = useMemo(() => {
    let next = sortedSessions
    if (projectFilters.length > 0) {
      next = next.filter((session) => projectFilters.includes(session.projectPath))
    }
    if (hostFilters.length > 0) {
      next = next.filter((session) => hostFilters.includes(session.host ?? ''))
    }
    return next
  }, [sortedSessions, projectFilters, hostFilters])

  // Sectioned workspace view: sessions partitioned into change and worktree
  // explicit local-ungrouped and remote fallbacks. Built when a successful
  // workspace snapshot exists; navigation falls back to the flat order
  // otherwise (older server or before the first snapshot).
  const workspaceSnapshot = useWorkspaceStore((state) => state.snapshot)
  const showWorkspaceView = workspaceSnapshot !== null || archivedCount > 0
  const collapsedSectionIds = useWorkspaceStore((state) => state.collapsedSectionIds)
  const archiveSectionExpanded = useWorkspaceStore((state) => state.archiveSectionExpanded)
  const toggleSectionCollapsed = useWorkspaceStore((state) => state.toggleSectionCollapsed)
  // First-use collapse: until the user has expanded it once, the Archive
  // section reads as collapsed even without a stored collapse entry.
  const effectiveCollapsedSectionIds = useMemo(
    () =>
      archiveSectionExpanded || collapsedSectionIds.includes(FALLBACK_ARCHIVE_SECTION_KEY)
        ? collapsedSectionIds
        : [...collapsedSectionIds, FALLBACK_ARCHIVE_SECTION_KEY],
    [collapsedSectionIds, archiveSectionExpanded]
  )
  // Compact worktree options for the new-session picker.
  const worktreeOptions = useMemo(() => {
    if (!workspaceSnapshot) return []
    return workspaceSnapshot.repositories.flatMap((repository) =>
      repository.worktrees.map((worktree) => ({
        worktreeId: worktree.id,
        repositoryName: repository.name,
        path: worktree.path,
        ...(worktree.branch !== undefined ? { branch: worktree.branch } : {}),
        detached: worktree.detached,
        headRevision: worktree.headRevision,
      }))
    )
  }, [workspaceSnapshot])
  // Every known worktree path, for create-worktree destination de-confliction.
  const allWorktreePaths = useMemo(
    () =>
      workspaceSnapshot?.repositories.flatMap((repository) =>
        repository.worktrees.map((worktree) => worktree.path)
      ) ?? [],
    [workspaceSnapshot]
  )
  const workspaceView = useMemo(
    () =>
      buildWorkspaceView(
        workspaceSnapshot,
        sortedSessions,
        hibernatingAgentSessions,
        historyAgentSessions,
        {
          filter: { projectFilters, hostFilters },
          collapsedSectionIds: effectiveCollapsedSectionIds,
          archivedChats: [...archivedChats.values()], archivedCount,
        }
      ),
    [
      workspaceSnapshot,
      sortedSessions,
      hibernatingAgentSessions,
      historyAgentSessions,
      projectFilters,
      hostFilters,
      effectiveCollapsedSectionIds, archivedChats, archivedCount,
    ]
  )

  // Flattened visible order across expanded groups drives keyboard and
  // terminal navigation; falls back to the flat filtered order when no
  // workspace snapshot is available.
  const navigationLiveSessions = useMemo(() => {
    if (!showWorkspaceView) return filteredSortedSessions
    return workspaceView.visibleEntries.flatMap((entry) =>
      entry.kind === 'live' && entry.liveSession ? [entry.liveSession] : []
    )
  }, [showWorkspaceView, workspaceView, filteredSortedSessions])

  const navigationHibernatingSessions = useMemo(() => {
    if (!showWorkspaceView) return filteredHibernatingSessions
    return workspaceView.visibleEntries.flatMap((entry) =>
      entry.kind === 'hibernating' && entry.agentSession ? [entry.agentSession] : []
    )
  }, [showWorkspaceView, workspaceView, filteredHibernatingSessions])
  return {
    hibernatingAgentSessions, historyAgentSessions, filteredHibernatingSessions, selectedHibernatingSession,
    sortedSessions, filteredSortedSessions, workspaceSnapshot, showWorkspaceView, toggleSectionCollapsed,
    worktreeOptions, allWorktreePaths, workspaceView, navigationLiveSessions, navigationHibernatingSessions,
  }
}
