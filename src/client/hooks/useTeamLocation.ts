// `useTeamLocation` (team-workspace-pages D3): the Team page's location in
// the URL hash, held in a small store so every entry point — the navigator's
// Team entry, the chat header's Team button, the task chip, and the page's
// own tab and selection controls — writes one grammar and App renders from
// one value. Tab and selection changes push a history entry, so Back and
// Forward move between locations; search and expansion never touch the URL.
// `hashchange` (a typed or edited hash) and `popstate` (Back/Forward) sync
// the store from the URL, and `leave()` — selecting a session — pushes the
// hashless URL so Back returns to the page. A hash naming a former tab
// (team-workspace-redesign D2) is replaced once by its canonical area — no
// history entry — and the canonical hash never redirects again (I3).
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { create } from 'zustand'
import { useSessionStore } from '../stores/sessionStore'
import { useTeamWorkspaceStore } from '../stores/teamWorkspaceStore'
import {
  DEFAULT_TEAM_AREA,
  TEAM_AREAS,
  parseTeamHash,
  teamHashOf,
  type TeamLocation,
} from '../utils/teamLocation'

interface TeamLocationState {
  location: TeamLocation | null
  /**
   * The URL has been read once (SH1): until then the route is unknown, and
   * App mounts neither shell — a cold load at a Team hash never commits the
   * Sessions shell first.
   */
  synced: boolean
  /** Push (default) or replace the history entry for `location`. */
  navigate: (location: TeamLocation, options?: { replace?: boolean }) => void
  /** Leave the Team page: clears the hash; Back returns. No-op when off the page. */
  leave: () => void
}

const historyApi = () => (typeof window === 'undefined' ? undefined : window.history)

const sameLocation = (a: TeamLocation | null, b: TeamLocation | null): boolean =>
  a?.teamKey === b?.teamKey && a?.tab === b?.tab && a?.sub === b?.sub && a?.window === b?.window && a?.id === b?.id

export const useTeamLocationStore = create<TeamLocationState>(() => ({
  // The mount effect of `useTeamLocation` reads the URL (a reload restores
  // the location), so the store starts null rather than touching window at
  // import time.
  location: null,
  synced: false,
  navigate: (location, options) => {
    // Navigating to the location already shown (clicking the active tab, or
    // the status line while on that review) adds no history entry, so Back
    // needs no extra presses.
    if (sameLocation(useTeamLocationStore.getState().location, location)) return
    const hash = teamHashOf(location)
    if (options?.replace) historyApi()?.replaceState(null, '', hash)
    else historyApi()?.pushState(null, '', hash)
    useTeamLocationStore.setState({ location, synced: true })
  },
  leave: () => {
    if (useTeamLocationStore.getState().location === null) return
    const history = historyApi()
    if (history && window.location) history.pushState(null, '', window.location.pathname + window.location.search)
    useTeamLocationStore.setState({ location: null })
  },
}))

/** The Team page location, synced from the URL on mount and every history event. */
export function useTeamLocation(): TeamLocation | null {
  const location = useTeamLocationStore((state) => state.location)
  // A layout effect: the first read lands before the browser paints, so the
  // unknown-route commit (no shell) is never shown.
  useLayoutEffect(() => {
    const sync = () => {
      const read = typeof window === 'undefined' || !window.location
        ? null
        : parseTeamHash(window.location.hash)
      let parsed: TeamLocation | null = read
      if (read?.legacy) {
        // A former tab's link: replace it with the area's canonical hash, so
        // Back leaves the page instead of returning to the old link (H1, H3).
        const { legacy: _legacy, ...canonical } = read
        parsed = canonical
        historyApi()?.replaceState(null, '', teamHashOf(canonical))
      }
      const state = useTeamLocationStore.getState()
      if (!state.synced || !sameLocation(state.location, parsed)) {
        useTeamLocationStore.setState({ location: parsed, synced: true })
      }
    }
    sync()
    window.addEventListener('hashchange', sync)
    window.addEventListener('popstate', sync)
    return () => {
      window.removeEventListener('hashchange', sync)
      window.removeEventListener('popstate', sync)
    }
  }, [])
  return location
}

/** Reset for tests: forget the location without touching history. */
export function resetTeamLocationForTests(): void {
  useTeamLocationStore.setState({ location: null, synced: false })
}

/**
 * The Team mode route as App uses it (team-workspace-pages D3,
 * team-workspace-redesign D1): the current location, the entry points'
 * shared opener — a team opens on its last location in this browser tab, else
 * the area last used for it, else Today — and the leave-on-selection rule. A
 * selection *act* after mount (selectionEpoch, never persisted) leaves the
 * route so Back returns to the same area and item, while a reload's restored
 * selection must not. Team mode mounts no navigator, so a selection act while
 * a team route shows opened a chat from Team: it records `returnTo` for Back
 * to Team. A selection act in Sessions clears it.
 */
export function useTeamPageRoute(): { teamLocation: TeamLocation | null; openTeamPage: (teamKey: string) => void } {
  const teamLocation = useTeamLocation()
  const selectionEpoch = useSessionStore(state => state.selectionEpoch)
  const selectionEpochAtMount = useRef(selectionEpoch)
  useEffect(() => {
    if (selectionEpoch > selectionEpochAtMount.current) {
      const shown = useTeamLocationStore.getState().location
      useTeamWorkspaceStore.getState().setReturnTo(shown)
      if (shown) useTeamLocationStore.getState().leave()
    }
  }, [selectionEpoch])
  const openTeamPage = useCallback((teamKey: string) => {
    useTeamLocationStore.getState().navigate(teamEntryLocation(teamKey))
  }, [])
  return { teamLocation, openTeamPage }
}

/** Where a team's entry points open it (E1, E2): its last location, else its last area, else Today. */
export function teamEntryLocation(teamKey: string): TeamLocation {
  const workspace = useTeamWorkspaceStore.getState()
  const last = workspace.lastLocation
  if (last?.teamKey === teamKey) return last
  const area = workspace.views[teamKey]?.tab
  return { teamKey, tab: area !== undefined && TEAM_AREAS.includes(area) ? area : DEFAULT_TEAM_AREA }
}

/**
 * The mode switch's Team side (D1, M1/M2): the last Team location of this
 * browser tab, else Today of `fallbackTeamKey` (the selected chat's team,
 * else the first discovered repository). Null when there is no team at all.
 */
export function openTeamMode(fallbackTeamKey: string | null): boolean {
  const last = useTeamWorkspaceStore.getState().lastLocation
  const target = last ?? (fallbackTeamKey ? teamEntryLocation(fallbackTeamKey) : null)
  if (!target) return false
  useTeamLocationStore.getState().navigate(target)
  return true
}

/** The mode switch's Sessions side (M3): leave the team route; the selection was never changed. */
export function openSessionsMode(): void {
  useTeamLocationStore.getState().leave()
}

/** Back to Team (M5): reopen the location the chat was opened from, then forget it. */
export function backToTeam(): void {
  const target = useTeamWorkspaceStore.getState().returnTo
  if (!target) return
  useTeamWorkspaceStore.getState().setReturnTo(null)
  useTeamLocationStore.getState().navigate(target)
}
