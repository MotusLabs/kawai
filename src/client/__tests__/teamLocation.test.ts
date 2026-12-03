// Team mode's URL location (team-workspace-redesign D2, after
// team-workspace-pages D3): the hash grammar
// `#/team/<key>/<area>[/<sub>][/<id>]`, table L verbatim, property P1 (the
// pure parse/format round trip), and the location store's navigate/leave
// history writes.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import {
  CONVERSATION_SUB_VIEWS,
  DEFAULT_TEAM_AREA,
  STRATEGY_SUB_VIEWS,
  TEAM_AREAS,
  parseTeamHash,
  teamHashOf,
  type TeamLocation,
} from '../utils/teamLocation'
import { propertyCases } from '../../server/__tests__/helpers/propertyCases'
import { resetTeamLocationForTests, useTeamLocationStore } from '../hooks/useTeamLocation'

const globalAny = globalThis as typeof globalThis & { window?: Window & typeof globalThis }
const originalWindow = globalAny.window

const pushed: string[] = []
let replaced: string[] = []

beforeEach(() => {
  pushed.length = 0
  replaced = []
  globalAny.window = {
    location: {
      hash: '',
      pathname: '/app',
      search: '?x=1',
    },
    history: {
      pushState: (_state: unknown, _title: string, url: string | URL) => { pushed.push(String(url)) },
      replaceState: (_state: unknown, _title: string, url: string | URL) => { replaced.push(String(url)) },
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as Window & typeof globalThis
})

afterEach(() => {
  globalAny.window = originalWindow
  resetTeamLocationForTests()
})

test('format and parse round-trip a task location', () => {
  const hashString = teamHashOf({ teamKey: '/home/coder/kawai', tab: 'tasks', id: 'task-12' })
  expect(hashString).toBe('#/team/%2Fhome%2Fcoder%2Fkawai/tasks/task-12')
  expect(parseTeamHash(hashString)).toEqual({ teamKey: '/home/coder/kawai', tab: 'tasks', id: 'task-12' })
})

test('a strategy review location carries sub and revision id', () => {
  const hashString = teamHashOf({ teamKey: '/repo', tab: 'strategy', sub: 'review', id: '3' })
  expect(hashString).toBe('#/team/%2Frepo/strategy/review/3')
  expect(parseTeamHash(hashString)).toEqual({ teamKey: '/repo', tab: 'strategy', sub: 'review', id: '3' })
})

test('an impact review location carries the impact sub-view and the review\'s strategy revision (strategy-revision-impact D9)', () => {
  const hashString = teamHashOf({ teamKey: '/repo', tab: 'strategy', sub: 'impact', id: '2' })
  expect(hashString).toBe('#/team/%2Frepo/strategy/impact/2')
  expect(parseTeamHash(hashString)).toEqual({ teamKey: '/repo', tab: 'strategy', sub: 'impact', id: '2' })
  expect(parseTeamHash('#/team/%2Frepo/strategy/impact')).toEqual({ teamKey: '/repo', tab: 'strategy', sub: 'impact' })
})

test('a bare key opens the default tab and other hash content is not a team route', () => {
  // The default area is Today (team-workspace-redesign L1), formerly Tasks.
  expect(DEFAULT_TEAM_AREA).toBe('today')
  expect(parseTeamHash('#/team/%2Frepo')).toEqual({ teamKey: '/repo', tab: 'today' })
  expect(parseTeamHash('#/team/')).toBeNull()
  expect(parseTeamHash('#/other/route')).toBeNull()
  expect(parseTeamHash('')).toBeNull()
})

test('an unknown tab reads as the default tab, never an error', () => {
  // An unknown area is Today, and its trailing segments mean nothing there (L11).
  expect(parseTeamHash('#/team/%2Frepo/bogus/t-1')).toEqual({ teamKey: '/repo', tab: 'today' })
})

test('a non-strategy tab keeps its id in the third segment', () => {
  expect(parseTeamHash('#/team/%2Frepo/plans/plan-9')).toEqual({ teamKey: '/repo', tab: 'plans', id: 'plan-9' })
  // A strategy sub-view word under a non-strategy tab is an id, not a sub.
  expect(parseTeamHash('#/team/%2Frepo/tasks/history')).toEqual({ teamKey: '/repo', tab: 'tasks', id: 'history' })
})

test('navigate pushes a history entry and records the location', () => {
  const store = useTeamLocationStore.getState()
  store.navigate({ teamKey: '/repo', tab: 'conversations', sub: 'delivery' })
  expect(pushed).toEqual(['#/team/%2Frepo/conversations/delivery'])
  expect(useTeamLocationStore.getState().location).toEqual({ teamKey: '/repo', tab: 'conversations', sub: 'delivery' })
})

test('navigate with replace swaps the current entry instead of pushing', () => {
  useTeamLocationStore.getState().navigate({ teamKey: '/repo', tab: 'tasks' })
  useTeamLocationStore.getState().navigate({ teamKey: '/repo', tab: 'tasks', id: 't-1' }, { replace: true })
  expect(pushed).toHaveLength(1)
  expect(replaced).toEqual(['#/team/%2Frepo/tasks/t-1'])
  expect(useTeamLocationStore.getState().location?.id).toBe('t-1')
})

test('leave pushes the hashless URL once and is a no-op off the page', () => {
  useTeamLocationStore.getState().leave()
  expect(pushed).toEqual([])
  useTeamLocationStore.getState().navigate({ teamKey: '/repo', tab: 'tasks' })
  useTeamLocationStore.getState().leave()
  expect(pushed.at(-1)).toBe('/app?x=1')
  expect(useTeamLocationStore.getState().location).toBeNull()
  useTeamLocationStore.getState().leave()
  expect(pushed).toHaveLength(2)
})

test('a malformed key escape is no route, never an error', () => {
  expect(parseTeamHash('#/team/%E0')).toBeNull()
  expect(parseTeamHash('#/team/%E0/tasks')).toBeNull()
  expect(parseTeamHash('#/team/%2Frepo/tasks/%E0')).toEqual({ teamKey: '/repo', tab: 'tasks' })
})

test('navigating to the location already shown pushes no history entry', () => {
  const store = useTeamLocationStore.getState()
  store.navigate({ teamKey: '/repo', tab: 'agents' })
  store.navigate({ teamKey: '/repo', tab: 'agents' })
  store.navigate({ teamKey: '/repo', tab: 'agents' })
  expect(pushed).toEqual(['#/team/%2Frepo/agents'])
  // A different location still pushes.
  store.navigate({ teamKey: '/repo', tab: 'agents', id: 'm-1' })
  expect(pushed).toEqual(['#/team/%2Frepo/agents', '#/team/%2Frepo/agents/m-1'])
})

test('a metrics location carries its window, then a report id (team-process-metrics D5)', () => {
  expect(teamHashOf({ teamKey: '/repo', tab: 'insights', window: '3d' })).toBe('#/team/%2Frepo/insights/3d')
  expect(parseTeamHash('#/team/%2Frepo/insights/3d')).toEqual({ teamKey: '/repo', tab: 'insights', window: '3d' })
  const withReport = teamHashOf({ teamKey: '/repo', tab: 'insights', window: '7d', id: 'rep-1' })
  expect(withReport).toBe('#/team/%2Frepo/insights/7d/rep-1')
  expect(parseTeamHash(withReport)).toEqual({ teamKey: '/repo', tab: 'insights', window: '7d', id: 'rep-1' })
  // The window segment is kept raw: the view validates it and falls back with a notice.
  expect(parseTeamHash('#/team/%2Frepo/insights/30d')).toEqual({ teamKey: '/repo', tab: 'insights', window: '30d' })
  expect(parseTeamHash('#/team/%2Frepo/insights')).toEqual({ teamKey: '/repo', tab: 'insights' })
  // Only Insights has a window segment.
  expect(parseTeamHash('#/team/%2Frepo/tasks/7d')).toEqual({ teamKey: '/repo', tab: 'tasks', id: '7d' })
})

test('a window change pushes a history entry; the same window pushes nothing', () => {
  const store = useTeamLocationStore.getState()
  store.navigate({ teamKey: '/repo', tab: 'insights', window: '7d' })
  store.navigate({ teamKey: '/repo', tab: 'insights', window: '1d' })
  store.navigate({ teamKey: '/repo', tab: 'insights', window: '1d' })
  expect(pushed).toEqual(['#/team/%2Frepo/insights/7d', '#/team/%2Frepo/insights/1d'])
})

// Table L of team-workspace-redesign/design.md, verbatim: hash → parsed
// location → whether the route hook replaces it (a former tab's link).
type LRow = readonly [id: string, hash: string, parsed: TeamLocation | null, redirect: 'none' | 'replace']
const k = 'k'
const tableL: readonly LRow[] = [
  ['L1', '#/team/k', { teamKey: k, tab: 'today' }, 'none'],
  ['L2', '#/team/k/today', { teamKey: k, tab: 'today' }, 'none'],
  ['L3', '#/team/k/tasks/t_1', { teamKey: k, tab: 'tasks', id: 't_1' }, 'none'],
  ['L4', '#/team/k/messages/th_1', { teamKey: k, tab: 'conversations', sub: 'threads', id: 'th_1' }, 'replace'],
  ['L5', '#/team/k/messages', { teamKey: k, tab: 'conversations', sub: 'threads' }, 'replace'],
  ['L6', '#/team/k/mailbox', { teamKey: k, tab: 'conversations', sub: 'delivery' }, 'replace'],
  ['L7', '#/team/k/members', { teamKey: k, tab: 'agents' }, 'replace'],
  ['L8', '#/team/k/metrics/7d/r_2', { teamKey: k, tab: 'insights', window: '7d', id: 'r_2' }, 'replace'],
  ['L9', '#/team/k/conversations/delivery', { teamKey: k, tab: 'conversations', sub: 'delivery' }, 'none'],
  ['L10', '#/team/k/conversations/th_1', { teamKey: k, tab: 'conversations', sub: 'threads', id: 'th_1' }, 'none'],
  ['L11', '#/team/k/nonsense/x', { teamKey: k, tab: 'today' }, 'none'],
  ['L12', '#/team/%E0%A4/tasks', null, 'none'],
  ['L13', '#/team/k/strategy/review/3', { teamKey: k, tab: 'strategy', sub: 'review', id: '3' }, 'none'],
  ['L14', '#/team/k/plans/p_9', { teamKey: k, tab: 'plans', id: 'p_9' }, 'none'],
]

// @covers: team-workspace › The Team page location is in the URL › An old Mailbox link
// @covers: team-workspace › The Team page location is in the URL › Reload keeps the location
test('L1–L14: the location grammar parses areas, sub-views, ids, and former tabs as table L states', () => {
  for (const [id, hash, parsed, redirect] of tableL) {
    const result = parseTeamHash(hash)
    const { legacy, ...location } = result ?? { legacy: undefined }
    expect([id, result === null ? null : location]).toEqual([id, parsed])
    expect([id, legacy === true ? 'replace' : 'none']).toEqual([id, redirect])
    // A redirect lands on the canonical hash, which never redirects again (I3).
    if (result) expect([id, parseTeamHash(teamHashOf(location as TeamLocation))?.legacy]).toEqual([id, undefined])
  }
})

// P1 (location round trip): for every canonical location l, parse(format(l)) = l.
// Seeded LCG, seed 0x7ea3, 500 declared cases, over areas, sub-views valid for
// the area, windows, and ids from a pool with `/`, `%`, spaces, and non-ASCII.
const P1_CASES = 500
test('P1: parseTeamHash(teamHashOf(l)) = l for every canonical location (seed 0x7ea3, 500 cases)', () => {
  let state = 0x7ea3
  const next = () => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return state }
  const pick = <T,>(values: readonly T[]): T => values[next() % values.length]!
  const pool = ['t_1', 'a/b', '100%', 'with space', '日本語', 'ü/%/ ', 'threads', 'delivery', 'review', '7d', '-', '%2F', '#hash', '?q=1']
  const keys = ['/home/coder/kawai', '/repo with space', '/日本/repo', 'k', '/a%b/c']
  for (let index = 0; index < propertyCases(P1_CASES); index++) {
    const tab = pick(TEAM_AREAS)
    const teamKey = pick(keys)
    const withId = next() % 2 === 0
    const id = pick(pool)
    let location: TeamLocation
    if (tab === 'strategy') {
      // A Strategy id is a revision of a sub-view; an id without a sub-view is not canonical.
      location = next() % 3 === 0 ? { teamKey, tab } : { teamKey, tab, sub: pick(STRATEGY_SUB_VIEWS), ...(withId ? { id } : {}) }
    } else if (tab === 'conversations') {
      location = { teamKey, tab, sub: pick(CONVERSATION_SUB_VIEWS), ...(withId ? { id } : {}) }
    } else if (tab === 'insights') {
      // The report id needs its window segment before it.
      location = next() % 3 === 0 ? { teamKey, tab } : { teamKey, tab, window: pick(pool), ...(withId ? { id } : {}) }
    } else {
      location = { teamKey, tab, ...(withId ? { id } : {}) }
    }
    expect([index, parseTeamHash(teamHashOf(location))]).toEqual([index, location])
  }
})
