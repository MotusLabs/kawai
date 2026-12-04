// The Team mode location (team-workspace-redesign D2, after
// team-workspace-pages D3): `#/team/<key>/<area>[/<sub>][/<id>]`, where
// `<key>` is the team key (a repository's main-checkout path or a plain
// directory, URL-encoded — it contains slashes), `<area>` is one of Team
// mode's areas, `<sub>` is the Strategy or Conversations sub-view, and `<id>`
// is a task id, thread id, plan id, review revision, report id, or call id.
// Insights (formerly the Metrics tab, team-process-metrics D5) is
// `insights/<window>[/<report id>]`: its second segment is the window, kept
// raw so the view can fall back with a notice when it names no window.
// A former tab segment (messages, mailbox, members, metrics) parses to the
// area that replaced it with `legacy: true`, so the route hook replaces the
// URL once; the mapping only produces canonical areas, so it never loops.
// Parse/format are pure so the hook and its tests share one grammar; an
// absent or unknown area reads as Today, never an error.
export type TeamArea = 'today' | 'plans' | 'tasks' | 'conversations' | 'strategy' | 'agents' | 'insights' | 'audit'

/** Every area key. */
export const TEAM_AREAS: readonly TeamArea[] = [
  'today', 'plans', 'tasks', 'conversations', 'strategy', 'agents', 'insights', 'audit',
]

/** The area Team mode opens on when none was used yet for a team (D2). */
export const DEFAULT_TEAM_AREA: TeamArea = 'today'

/** The rail's grouping (D2, RL2): Today, then Work, Direction, Team. */
export const RAIL_GROUPS: ReadonlyArray<{ label: string | null; areas: readonly TeamArea[] }> = [
  { label: null, areas: ['today'] },
  { label: 'Work', areas: ['plans', 'tasks', 'conversations'] },
  { label: 'Direction', areas: ['strategy'] },
  { label: 'Team', areas: ['agents', 'insights', 'audit'] },
]

export const AREA_LABELS: Record<TeamArea, string> = {
  today: 'Today',
  plans: 'Plans',
  tasks: 'Tasks',
  conversations: 'Conversations',
  strategy: 'Strategy',
  agents: 'Agents',
  insights: 'Insights',
  audit: 'Outbound audit',
}

/** The Strategy sub-views (team-workspace-pages D5; `impact`: strategy-revision-impact D9). */
export const STRATEGY_SUB_VIEWS = ['overview', 'review', 'impact', 'draft', 'history'] as const
export type StrategySubView = (typeof STRATEGY_SUB_VIEWS)[number]

/** The Conversations sub-views (D6): Threads (the default) and Delivery. */
export const CONVERSATION_SUB_VIEWS = ['threads', 'delivery'] as const
export type ConversationSubView = (typeof CONVERSATION_SUB_VIEWS)[number]

export interface TeamLocation {
  teamKey: string
  /** The area (the field keeps its former name; its values are areas). */
  tab: TeamArea
  /** Strategy's sub-view, or Conversations' (always present there). */
  sub?: StrategySubView | ConversationSubView
  /** Present only on Insights: its window segment, raw (the view validates it). */
  window?: string
  /** A task id, thread id, plan id, review revision, report id, or call id, per area. */
  id?: string
}

/** A parsed hash: the canonical location, flagged when it came from a former tab. */
export type ParsedTeamLocation = TeamLocation & { legacy?: true }

export const TEAM_HASH_PREFIX = '#/team/'

/** The Strategy sub-view of a location, when it is one. */
export const strategySubOf = (location: TeamLocation): StrategySubView | undefined =>
  location.tab === 'strategy' && (STRATEGY_SUB_VIEWS as readonly string[]).includes(location.sub ?? '')
    ? location.sub as StrategySubView : undefined

/** The Conversations sub-view of a location; Threads when unnamed. */
export const conversationSubOf = (location: TeamLocation): ConversationSubView =>
  location.sub === 'delivery' ? 'delivery' : 'threads'

export function teamHashOf(location: TeamLocation): string {
  const segments = [`${TEAM_HASH_PREFIX}${encodeURIComponent(location.teamKey)}`, location.tab]
  if (location.sub !== undefined) segments.push(location.sub)
  if (location.window !== undefined) segments.push(encodeURIComponent(location.window))
  if (location.id !== undefined) segments.push(encodeURIComponent(location.id))
  return segments.join('/')
}

/** Decode one segment; null on a malformed escape, so a bad hash is never an error (D3). */
const decodeSegment = (value: string | undefined): string | null => {
  if (!value) return null
  try { return decodeURIComponent(value) } catch { return null }
}

const compact = (location: TeamLocation): TeamLocation => ({
  teamKey: location.teamKey,
  tab: location.tab,
  ...(location.sub !== undefined ? { sub: location.sub } : {}),
  ...(location.window !== undefined ? { window: location.window } : {}),
  ...(location.id !== undefined ? { id: location.id } : {}),
})

/** The area a former tab maps to (D2's table), with its rest of the path. */
function legacyLocation(teamKey: string, tab: string, rest: string[]): TeamLocation | null {
  switch (tab) {
    case 'messages':
      return compact({ teamKey, tab: 'conversations', sub: 'threads', id: decodeSegment(rest[0]) ?? undefined })
    case 'mailbox':
      return compact({ teamKey, tab: 'conversations', sub: 'delivery', id: decodeSegment(rest[0]) ?? undefined })
    case 'members':
      return compact({ teamKey, tab: 'agents', id: decodeSegment(rest[0]) ?? undefined })
    case 'metrics':
      return compact({
        teamKey, tab: 'insights', window: decodeSegment(rest[0]) ?? undefined, id: decodeSegment(rest[1]) ?? undefined,
      })
    default:
      return null
  }
}

export function parseTeamHash(hash: string): ParsedTeamLocation | null {
  // Test-window mocks may leave `location.hash` undefined; that is no route.
  if (typeof hash !== 'string' || !hash.startsWith(TEAM_HASH_PREFIX)) return null
  const parts = hash.slice(TEAM_HASH_PREFIX.length).split('/')
  // A malformed key is no route at all; a malformed id is dropped.
  const teamKey = decodeSegment(parts[0])
  if (!teamKey) return null
  const segment = parts[1] ?? ''
  const legacy = legacyLocation(teamKey, segment, parts.slice(2))
  if (legacy) return { ...legacy, legacy: true }
  // An unknown area is Today, and its trailing segments mean nothing there.
  if (!(TEAM_AREAS as readonly string[]).includes(segment)) return { teamKey, tab: DEFAULT_TEAM_AREA }
  const tab = segment as TeamArea
  if (tab === 'strategy') {
    // `<sub>` is one of the Strategy sub-views; any other segment is `<id>`.
    const sub = (STRATEGY_SUB_VIEWS as readonly string[]).includes(parts[2] ?? '') ? parts[2] as StrategySubView : undefined
    return compact({ teamKey, tab, sub, id: decodeSegment(sub !== undefined ? parts[3] : parts[2]) ?? undefined })
  }
  if (tab === 'conversations') {
    // Threads is the default sub-view; a third segment that names none is a thread id (L10).
    const named = (CONVERSATION_SUB_VIEWS as readonly string[]).includes(parts[2] ?? '')
    const sub = named ? parts[2] as ConversationSubView : 'threads'
    return compact({ teamKey, tab, sub, id: decodeSegment(named ? parts[3] : parts[2]) ?? undefined })
  }
  if (tab === 'insights') {
    // `<window>` is always the third segment, the report id the fourth.
    return compact({ teamKey, tab, window: decodeSegment(parts[2]) ?? undefined, id: decodeSegment(parts[3]) ?? undefined })
  }
  return compact({ teamKey, tab, id: decodeSegment(parts[2]) ?? undefined })
}
