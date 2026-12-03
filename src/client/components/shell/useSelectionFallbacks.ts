// The Sessions selection fallbacks, moved out of App unchanged
// (team-workspace-redesign 1.3): the wake/hibernate selection bookkeeping,
// the filtered-out correction, the hibernating correction, the wake
// re-selection, and the mobile first selection. While a team route is shown
// every correction waits (slow-link-resilience CX1 "Team deferral"): a
// filtered-out selection is corrected when the user returns to a chat, not
// by kicking them out of Team mode.
import { useCallback, useEffect, useRef } from 'react'
import type { AgentSession, Session } from '@shared/types'
import { useSessionStore } from '../../stores/sessionStore'
import { useTeamLocationStore } from '../../hooks/useTeamLocation'
import type { TeamLocation } from '../../utils/teamLocation'

export interface SelectionFallbackInput {
  teamLocation: TeamLocation | null
  hasLoaded: boolean
  selectedSessionId: string | null
  selectedHibernatingSessionId: string | null
  selectedSession: Session | null
  selectedRowStatus: unknown
  hibernatingAgentSessions: AgentSession[]
  navigationLiveSessions: Session[]
  navigationHibernatingSessions: AgentSession[]
  pendingHibernatingSession: AgentSession | null
  setPendingHibernatingSession: (session: AgentSession | null) => void
  agentSessionsEpoch: number
  connectionEpoch: number
}

export function useSelectionFallbacks(input: SelectionFallbackInput) {
  const {
    teamLocation, hasLoaded, selectedSessionId, selectedHibernatingSessionId, selectedSession, selectedRowStatus,
    hibernatingAgentSessions, navigationLiveSessions, navigationHibernatingSessions,
    pendingHibernatingSession, setPendingHibernatingSession, agentSessionsEpoch, connectionEpoch,
  } = input
  // The route the render saw, or the one the mount's hash sync has just
  // stored: on a reload into a team hash the first render still reads null,
  // and its effects run after the sync (App calls the route hook first), so
  // reading the store keeps the deferral from kicking the human off the page.
  const teamRouteShown = () => teamLocation !== null || useTeamLocationStore.getState().location !== null
  const setSelectedSessionId = useSessionStore(state => state.setSelectedSessionId)
  const setSelectedHibernatingSessionId = useSessionStore(state => state.setSelectedHibernatingSessionId)
  const lastSelectedHibernatingSessionIdRef = useRef<string | null>(
    selectedHibernatingSessionId
  )
  const pendingHibernateSelectionRef = useRef<string | null>(null)
  const pendingWakeSelectionRef = useRef<string | null>(null)
  /** Create-worktree request awaiting its result to open the session form. */
  const pendingWorktreeLaunchRef = useRef<{ repositoryId: string; branch: string } | null>(null)
  /** Create-change-worktree request awaiting its result the same way. */
  const pendingChangeLaunchRef = useRef<{ repositoryId: string; change: string } | null>(null)
  const lastConnectionEpochRef = useRef(connectionEpoch)

  const selectFirstVisibleTarget = useCallback(() => {
    if (navigationLiveSessions.length > 0) {
      setSelectedSessionId(navigationLiveSessions[0].id)
      return true
    }
    if (navigationHibernatingSessions.length > 0) {
      setSelectedHibernatingSessionId(navigationHibernatingSessions[0].sessionId)
      return true
    }
    return false
  }, [
    navigationLiveSessions,
    navigationHibernatingSessions,
    setSelectedSessionId,
    setSelectedHibernatingSessionId,
  ])

  useEffect(() => {
    const previousHibernatingSelectionId = lastSelectedHibernatingSessionIdRef.current

    if (
      previousHibernatingSelectionId &&
      selectedHibernatingSessionId === null &&
      !hibernatingAgentSessions.some(
        (session) => session.sessionId === previousHibernatingSelectionId
      )
    ) {
      pendingWakeSelectionRef.current = previousHibernatingSelectionId
    } else if (selectedHibernatingSessionId !== null) {
      pendingWakeSelectionRef.current = null
    }

    lastSelectedHibernatingSessionIdRef.current = selectedHibernatingSessionId
  }, [hibernatingAgentSessions, selectedHibernatingSessionId])

  useEffect(() => {
    if (!pendingHibernatingSession) return
    if (selectedHibernatingSessionId === pendingHibernatingSession.sessionId) return
    setPendingHibernatingSession(null)
  }, [pendingHibernatingSession, selectedHibernatingSessionId])

  useEffect(() => {
    if (lastConnectionEpochRef.current === connectionEpoch) {
      return
    }

    lastConnectionEpochRef.current = connectionEpoch
    pendingHibernateSelectionRef.current = null
    pendingWakeSelectionRef.current = null
    setPendingHibernatingSession(null)
  }, [connectionEpoch])

  // Auto-select first visible session when current selection is filtered out
  useEffect(() => {
    if (!hasLoaded) return
    // While the Team page is open, a filtered-out selection is corrected when
    // the user returns to a chat — not by kicking them off the page.
    if (teamRouteShown()) return
    if (selectedHibernatingSessionId) return
    if (!selectedSessionId) return
    // Missing-row resolution (including unknown clear/notice) owns this id;
    // this effect only corrects an actual live row excluded by filters.
    if (!selectedSession || selectedSession.archivedAt) return
    if (navigationLiveSessions.some((session) => session.id === selectedSessionId)) {
      return
    }
    if (selectFirstVisibleTarget()) return
    setSelectedSessionId(null)
  }, [
    hasLoaded,
    teamLocation,
    selectedSessionId,
    selectedSession, selectedRowStatus,
    selectedHibernatingSessionId,
    navigationLiveSessions,
    selectFirstVisibleTarget,
    setSelectedSessionId,
  ])

  useEffect(() => {
    if (!selectedHibernatingSessionId) return
    // Corrected on return instead (see the filtered-out effect above).
    if (teamRouteShown()) return
    if (pendingHibernatingSession?.sessionId === selectedHibernatingSessionId) {
      return
    }
    if (agentSessionsEpoch !== connectionEpoch) {
      return
    }
    if (
      navigationHibernatingSessions.some(
        (session) => session.sessionId === selectedHibernatingSessionId
      )
    ) {
      return
    }

    const matchingLiveSession = navigationLiveSessions.find(
      (session) => session.agentSessionId?.trim() === selectedHibernatingSessionId
    )
    if (matchingLiveSession) {
      setSelectedSessionId(matchingLiveSession.id)
      return
    }

    if (selectFirstVisibleTarget()) return
    setSelectedHibernatingSessionId(null)
  }, [
    teamLocation,
    navigationHibernatingSessions,
    navigationLiveSessions,
    agentSessionsEpoch,
    pendingHibernatingSession,
    selectedHibernatingSessionId,
    selectFirstVisibleTarget,
    setSelectedSessionId,
    setSelectedHibernatingSessionId,
    connectionEpoch,
  ])

  useEffect(() => {
    const pendingWakeSelectionId = pendingWakeSelectionRef.current
    if (!pendingWakeSelectionId) return
    if (selectedHibernatingSessionId !== null) {
      pendingWakeSelectionRef.current = null
      return
    }

    const matchingLiveSession = navigationLiveSessions.find(
      (session) => session.agentSessionId?.trim() === pendingWakeSelectionId
    )
    if (matchingLiveSession) {
      pendingWakeSelectionRef.current = null
      setSelectedSessionId(matchingLiveSession.id)
      return
    }

    if (selectedSessionId !== null) {
      pendingWakeSelectionRef.current = null
      return
    }

    if (selectFirstVisibleTarget()) {
      pendingWakeSelectionRef.current = null
    }
  }, [
    navigationLiveSessions,
    selectedSessionId,
    selectedHibernatingSessionId,
    selectFirstVisibleTarget,
    setSelectedSessionId,
  ])

  // Auto-select first session on mobile when sessions load
  useEffect(() => {
    const isMobile = window.matchMedia('(max-width: 767px)').matches
    // The Team page may be the reload target; it stays until a selection act.
    if (teamRouteShown()) return
    if (
      isMobile &&
      hasLoaded &&
      selectedSessionId === null &&
      selectedHibernatingSessionId === null &&
      (navigationLiveSessions.length > 0 || navigationHibernatingSessions.length > 0)
    ) {
      selectFirstVisibleTarget()
    }
  }, [
    navigationHibernatingSessions.length,
    navigationLiveSessions.length,
    hasLoaded,
    teamLocation,
    selectFirstVisibleTarget,
    selectedSessionId,
    selectedHibernatingSessionId,
  ])
  return { pendingHibernateSelectionRef, pendingWakeSelectionRef, pendingWorktreeLaunchRef, pendingChangeLaunchRef, selectFirstVisibleTarget }
}
