// Table H of team-workspace-redesign/design.md (legacy redirect history,
// `useTeamLocation` as App mounts it): a former tab's hash is replaced once by
// its area's canonical hash — no history entry — a canonical hash is left
// alone, and Back onto a page whose redirect already ran redirects nothing
// (I3: at most one replaceState, never a loop). The fake window's history
// writes move its hash, as a browser's do.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import { resetTeamLocationForTests, useTeamLocation, useTeamLocationStore } from '../hooks/useTeamLocation'

const globalAny = globalThis as typeof globalThis & { window?: Window & typeof globalThis }
const originalWindow = globalAny.window

let pushes: string[] = []
let replaces: string[] = []
const listeners = new Map<string, Set<() => void>>()
const fakeLocation = { hash: '', pathname: '/', search: '' }

beforeEach(() => {
  pushes = []
  replaces = []
  listeners.clear()
  fakeLocation.hash = ''
  globalAny.window = {
    location: fakeLocation,
    history: {
      pushState: (_state: unknown, _title: string, url: string) => { pushes.push(url); fakeLocation.hash = url.startsWith('#') ? url : '' },
      replaceState: (_state: unknown, _title: string, url: string) => { replaces.push(url); fakeLocation.hash = url.startsWith('#') ? url : '' },
    },
    addEventListener: (event: string, handler: () => void) => {
      const set = listeners.get(event) ?? new Set()
      set.add(handler)
      listeners.set(event, set)
    },
    removeEventListener: (event: string, handler: () => void) => { listeners.get(event)?.delete(handler) },
  } as unknown as Window & typeof globalThis
})

afterEach(() => {
  globalAny.window = originalWindow
  resetTeamLocationForTests()
})

function Probe() {
  useTeamLocation()
  return null
}

const fire = (event: string) => act(() => { for (const handler of listeners.get(event) ?? []) handler() })

const mount = () => {
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => { renderer = TestRenderer.create(<Probe />) })
  return renderer
}

// @covers: team-workspace › The Team page location is in the URL › An old Mailbox link
// @covers: team-workspace › The Team page location is in the URL › A former tab link is replaced
test('H1–H3: a legacy hash is replaced once, a canonical one never, and Back after a redirect does not loop', () => {
  // H1: open a legacy hash.
  fakeLocation.hash = '#/team/k/messages'
  const renderer = mount()
  expect([replaces.length, pushes.length]).toEqual([1, 0])
  expect(replaces).toEqual(['#/team/k/conversations/threads'])
  expect(useTeamLocationStore.getState().location).toEqual({ teamKey: 'k', tab: 'conversations', sub: 'threads' })
  // H3: Back onto the page whose redirect already ran — its entry now holds the canonical hash.
  replaces = []
  fire('popstate')
  fire('hashchange')
  expect([replaces.length, pushes.length]).toEqual([0, 0])
  act(() => { renderer.unmount() })
  resetTeamLocationForTests()

  // H2: open a canonical hash.
  fakeLocation.hash = '#/team/k/conversations/delivery'
  const second = mount()
  expect([replaces.length, pushes.length]).toEqual([0, 0])
  expect(useTeamLocationStore.getState().location).toEqual({ teamKey: 'k', tab: 'conversations', sub: 'delivery' })
  act(() => { second.unmount() })
})

// @covers: team-workspace › The Team page location is in the URL › A former tab link is replaced
test('every former tab replaces into its area: mailbox, members, and metrics with a window and report', () => {
  for (const [legacy, canonical] of [
    ['#/team/k/mailbox', '#/team/k/conversations/delivery'],
    ['#/team/k/members', '#/team/k/agents'],
    ['#/team/k/metrics/7d/r_2', '#/team/k/insights/7d/r_2'],
    ['#/team/k/messages/th_1', '#/team/k/conversations/threads/th_1'],
  ] as const) {
    replaces = []
    pushes = []
    resetTeamLocationForTests()
    fakeLocation.hash = legacy
    const renderer = mount()
    expect([legacy, replaces, pushes.length]).toEqual([legacy, [canonical], 0])
    act(() => { renderer.unmount() })
  }
})

// @covers: team-workspace › The Team page location is in the URL › Back returns to the previous tab
test('switching Tasks to Conversations pushes one entry, and Back restores the Tasks location', () => {
  fakeLocation.hash = '#/team/k/tasks'
  const renderer = mount()
  expect(useTeamLocationStore.getState().location).toEqual({ teamKey: 'k', tab: 'tasks' })
  act(() => { useTeamLocationStore.getState().navigate({ teamKey: 'k', tab: 'conversations', sub: 'threads' }) })
  expect(pushes).toEqual(['#/team/k/conversations/threads'])
  expect(useTeamLocationStore.getState().location?.tab).toBe('conversations')
  // The browser's Back: the previous entry's hash, then popstate.
  fakeLocation.hash = '#/team/k/tasks'
  fire('popstate')
  expect(useTeamLocationStore.getState().location).toEqual({ teamKey: 'k', tab: 'tasks' })
  expect([pushes.length, replaces.length]).toEqual([1, 0])
  act(() => { renderer.unmount() })
})
