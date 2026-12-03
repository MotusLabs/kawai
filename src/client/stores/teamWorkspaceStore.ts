// Per-team Team mode view state (team-workspace-pages D8): each view slot's
// `search`, `filters`, `expanded` row ids, and `collapsedSections`, keyed by
// team key and slot. Memory only — never sent to the server, never persisted —
// and nothing resets it on area switches, chat visits, or reconnects, so each
// view keeps its state for as long as the browser tab is open and two teams
// never share it. The store also records each team's last-used area (the
// header Team button reopens it; Today the first time), the fallback notice
// for an unknown repository or a missing item (D3), and two browser-tab-wide
// locations (team-workspace-redesign D1): `lastLocation`, the last Team
// location shown (the mode switch reopens it), and `returnTo`, the Team
// location a chat was opened from (Back to Team).
import { create } from 'zustand'
import { DEFAULT_TEAM_AREA, type TeamArea, type TeamLocation } from '../utils/teamLocation'

/**
 * The view-state slots: one per hosted view, keyed by the view's own name
 * (Conversations hosts the `messages` and `mailbox` views, Agents the
 * `members` view, Insights the `metrics` view), so each keeps its state.
 */
export type TeamViewSlot = 'today' | 'strategy' | 'tasks' | 'messages' | 'mailbox' | 'members' | 'plans' | 'metrics' | 'audit'
export const TEAM_VIEW_SLOTS: readonly TeamViewSlot[] = ['today', 'strategy', 'tasks', 'messages', 'mailbox', 'members', 'plans', 'metrics', 'audit']

export interface TeamTabViewState {
  search: string
  filters: Record<string, string | boolean>
  /** Expanded row, thread, or task ids. */
  expanded: string[]
  /** Collapsed section names (list sections and task-detail sections). */
  collapsedSections: string[]
}

export const emptyTabViewState = (): TeamTabViewState => ({
  search: '',
  filters: {},
  expanded: [],
  collapsedSections: [],
})

export interface TeamWorkspaceViewState {
  /** True while the team's Team page is the rendered route. */
  open: boolean
  /** The last area used for this team; the Team button reopens it. */
  tab: TeamArea
  tabs: Record<TeamViewSlot, TeamTabViewState>
  /** The D3 fallback notice (unknown repository, missing item); null = none. */
  notice: string | null
}

export const closedWorkspaceView = (): TeamWorkspaceViewState => ({
  open: false,
  tab: DEFAULT_TEAM_AREA,
  tabs: Object.fromEntries(TEAM_VIEW_SLOTS.map(tab => [tab, emptyTabViewState()])) as Record<TeamViewSlot, TeamTabViewState>,
  notice: null,
})

interface TeamWorkspaceState {
  views: Record<string, TeamWorkspaceViewState>
  /** The last Team location shown in this browser tab; null before the first (D1). */
  lastLocation: TeamLocation | null
  /** The Team location a chat was opened from; Sessions shows Back to Team while set (D1). */
  returnTo: TeamLocation | null
  setLastLocation: (location: TeamLocation) => void
  setReturnTo: (location: TeamLocation | null) => void
  /** Whether Team mode's command palette is open (⌘K, 1.9). */
  paletteOpen: boolean
  setPaletteOpen: (open: boolean) => void
  /** Mark the team's page open; existing view state is kept (D8). */
  open: (teamKey: string) => void
  /**
   * Mark the team's page closed. State stays: a chat visit or a later return
   * finds the same search, filters, and expansion until the browser tab closes.
   */
  close: (teamKey: string) => void
  /**
   * Move the view to the chat's new team key (team-workspace-pages D2), like
   * every other team store; a view already under the new key wins.
   */
  rekey: (from: string, to: string) => void
  /** Record the last-used area. */
  setTab: (teamKey: string, tab: TeamArea) => void
  setSearch: (teamKey: string, tab: TeamViewSlot, search: string) => void
  /** Merge a filter patch; an `undefined` value drops its key. */
  setFilters: (teamKey: string, tab: TeamViewSlot, patch: Record<string, string | boolean | undefined>) => void
  toggleExpanded: (teamKey: string, tab: TeamViewSlot, id: string) => void
  /** Replace the expanded list (Expand all / Collapse all). */
  setExpanded: (teamKey: string, tab: TeamViewSlot, ids: string[]) => void
  toggleSectionCollapsed: (teamKey: string, tab: TeamViewSlot, section: string) => void
  /** Replace the collapsed set (a tab's default section state on first open). */
  setCollapsedSections: (teamKey: string, tab: TeamViewSlot, sections: string[]) => void
  setNotice: (teamKey: string, notice: string | null) => void
}

const teamHashKey = (location: TeamLocation): string =>
  JSON.stringify([location.teamKey, location.tab, location.sub ?? null, location.window ?? null, location.id ?? null])

const patchTab = (
  state: TeamWorkspaceState,
  teamKey: string,
  tab: TeamViewSlot,
  update: (view: TeamTabViewState) => TeamTabViewState,
): Partial<TeamWorkspaceState> => {
  // Tab state is lazily created: a view hosted outside the Team page (the
  // chat side slot, a task embed) keeps its per-tab state too (D8).
  const view = state.views[teamKey] ?? closedWorkspaceView()
  return { views: { ...state.views, [teamKey]: { ...view, tabs: { ...view.tabs, [tab]: update(view.tabs[tab] ?? emptyTabViewState()) } } } }
}

export const useTeamWorkspaceStore = create<TeamWorkspaceState>(set => ({
  views: {},
  lastLocation: null,
  returnTo: null,
  setLastLocation: location => set(state => state.lastLocation !== null && teamHashKey(state.lastLocation) === teamHashKey(location)
    ? state : { lastLocation: location }),
  setReturnTo: returnTo => set(state => state.returnTo === returnTo ? state : { returnTo }),
  paletteOpen: false,
  setPaletteOpen: paletteOpen => set(state => state.paletteOpen === paletteOpen ? state : { paletteOpen }),
  open: teamKey => set(state => {
    const view = state.views[teamKey] ?? closedWorkspaceView()
    if (view.open) return state
    return { views: { ...state.views, [teamKey]: { ...view, open: true } } }
  }),
  close: teamKey => set(state => {
    const view = state.views[teamKey]
    if (!view?.open) return state
    return { views: { ...state.views, [teamKey]: { ...view, open: false } } }
  }),
  rekey: (from, to) => set(state => {
    const view = state.views[from]
    if (!view || from === to) return state
    const views = { ...state.views }
    delete views[from]
    if (!views[to]) views[to] = view
    const moved = (location: TeamLocation | null) => location?.teamKey === from ? { ...location, teamKey: to } : location
    return { views, lastLocation: moved(state.lastLocation), returnTo: moved(state.returnTo) }
  }),
  setTab: (teamKey, tab) => set(state => {
    const view = state.views[teamKey]
    if (!view || view.tab === tab) return state
    return { views: { ...state.views, [teamKey]: { ...view, tab } } }
  }),
  setSearch: (teamKey, tab, search) => set(state => patchTab(state, teamKey, tab, view => ({ ...view, search }))),
  setFilters: (teamKey, tab, patch) => set(state => patchTab(state, teamKey, tab, view => {
    const filters = { ...view.filters }
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) delete filters[key]
      else filters[key] = value
    }
    return { ...view, filters }
  })),
  toggleExpanded: (teamKey, tab, id) => set(state => patchTab(state, teamKey, tab, view => ({
    ...view,
    expanded: view.expanded.includes(id) ? view.expanded.filter(entry => entry !== id) : [...view.expanded, id],
  }))),
  setExpanded: (teamKey, tab, ids) => set(state => patchTab(state, teamKey, tab, view => ({ ...view, expanded: ids }))),
  toggleSectionCollapsed: (teamKey, tab, section) => set(state => patchTab(state, teamKey, tab, view => ({
    ...view,
    collapsedSections: view.collapsedSections.includes(section)
      ? view.collapsedSections.filter(entry => entry !== section)
      : [...view.collapsedSections, section],
  }))),
  setCollapsedSections: (teamKey, tab, sections) => set(state => patchTab(state, teamKey, tab, view => ({
    ...view, collapsedSections: sections,
  }))),
  setNotice: (teamKey, notice) => set(state => {
    const view = state.views[teamKey]
    if (!view || view.notice === notice) return state
    return { views: { ...state.views, [teamKey]: { ...view, notice } } }
  }),
}))
