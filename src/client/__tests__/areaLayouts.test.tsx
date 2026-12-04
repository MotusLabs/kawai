// Insights and Outbound audit in the shared area layout (team-workspace-
// redesign D7, AH5): through the Team page host, each renders inside the
// layout with today's controls — Insights its window segment (choosing a
// window still names it in the URL), Outbound audit its filters.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { ClientMessage, Session } from '@shared/types'
import TeamWorkspaceView from '../components/team/TeamWorkspaceView'
import { resetTeamLocationForTests, useTeamLocationStore } from '../hooks/useTeamLocation'
import { useSessionStore } from '../stores/sessionStore'
import { useTeamAuditStore } from '../stores/teamAuditStore'
import { useTeamWorkspaceStore } from '../stores/teamWorkspaceStore'
import { useWorkspaceStore } from '../stores/workspaceStore'
import type { TeamLocation } from '../utils/teamLocation'

const sent: ClientMessage[] = []
const active: TestRenderer.ReactTestRenderer[] = []
const find = (renderer: TestRenderer.ReactTestRenderer, testId: string) => renderer.root.findAll(node => node.props['data-testid'] === testId)
const mount = (location: TeamLocation) => {
  act(() => { useTeamLocationStore.getState().navigate(location) })
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => {
    renderer = TestRenderer.create(<TeamWorkspaceView teamKey={location.teamKey} location={location}
      sendMessage={message => sent.push(message)} connected connectionEpoch={0} />)
  })
  active.push(renderer)
  return renderer
}

const realFetch = globalThis.fetch
beforeEach(() => {
  sent.length = 0
  globalThis.fetch = (() => new Promise(() => {})) as unknown as typeof fetch
  useSessionStore.setState({ sessions: [{ id: 'chat-repo', name: 'dev', projectPath: '/repo', status: 'waiting', lastActivity: '',
    lastActivityAt: '', createdAt: '', source: 'managed', kind: 'chat' } as Session], hasLoaded: true, selectedSessionId: null,
    selectedHibernatingSessionId: null, selectionEpoch: 0 })
  useWorkspaceStore.setState({ snapshot: null, lastError: null, operationResults: [], collapsedSectionIds: [] })
  resetTeamLocationForTests()
})
afterEach(() => {
  for (const renderer of active.splice(0)) act(() => renderer.unmount())
  globalThis.fetch = realFetch
  useTeamAuditStore.setState({ views: {} })
  useTeamWorkspaceStore.setState({ views: {} })
  useSessionStore.setState({ sessions: [], hasLoaded: false })
})

test('AH5: Insights keeps the window segment inside the shared layout', () => {
  const renderer = mount({ teamKey: '/repo', tab: 'insights', window: '7d' })
  const layout = find(renderer, 'area-layout')
  expect(layout.map(node => node.props['data-area'])).toEqual(['insights'])
  const windows = layout[0]!.findAll(node => typeof node.props['data-testid'] === 'string' && node.props['data-testid'].startsWith('metrics-window-'))
  expect(windows.length).toBeGreaterThan(1)
  const other = windows.find(node => node.props['aria-checked'] !== true)!
  act(() => { other.props.onClick() })
  expect(useTeamLocationStore.getState().location).toMatchObject({ teamKey: '/repo', tab: 'insights', window: other.props['data-testid'].replace('metrics-window-', '') })
})

test('AH5: Outbound audit keeps its filters inside the shared layout', () => {
  const renderer = mount({ teamKey: '/repo', tab: 'audit' })
  const layout = find(renderer, 'area-layout')
  expect(layout.map(node => node.props['data-area'])).toEqual(['audit'])
  const filters = layout[0]!.findAll(node => node.props['data-testid'] === 'audit-filters')
  expect(filters).toHaveLength(1)
  const labels = filters[0]!.findAll(node => typeof node.props['aria-label'] === 'string' && (node.type === 'select' || node.type === 'input'))
    .map(node => node.props['aria-label'])
  expect(labels).toEqual(['Filter by verdict', 'Filter by rule', 'Filter by destination', 'Filter by session', 'From date', 'To date'])
})
