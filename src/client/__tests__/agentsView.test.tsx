// The Agents area through the Team page host (team-workspace-redesign D7,
// AH4): its header holds the team approval default control and the rework
// threshold; a card per group names live members against the cap and its
// workers by provider; choosing a card names the group in the URL and shows
// that group's detail only; a URL naming no group says so.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { ClientMessage, Session } from '@shared/types'
import type { TeamMemberRow, TeamWorkspaceSnapshot } from '@shared/teamWorkspace'
import TeamWorkspaceView from '../components/team/TeamWorkspaceView'
import { resetTeamLocationForTests, useTeamLocationStore } from '../hooks/useTeamLocation'
import { useSessionStore } from '../stores/sessionStore'
import { useWorkspaceStore } from '../stores/workspaceStore'
import { useTeamWorkspaceDataStore } from '../stores/teamWorkspaceDataStore'
import { useTeamWorkspaceStore } from '../stores/teamWorkspaceStore'
import type { TeamLocation } from '../utils/teamLocation'

const group = (id: string, extra: Partial<TeamMemberRow> = {}): TeamMemberRow => ({
  id, label: `Group ${id}`, description: `Role ${id}`, canCreateTasks: false, max: 2,
  profiles: [
    { profileId: 'claude', providerId: 'claude', providerLabel: 'Claude', cap: 2, live: 1 },
    { profileId: 'glm', providerId: 'zai', providerLabel: 'Z.AI', live: 0 },
  ],
  approval: 'manual', approvalSource: 'built-in', strategy: 'first-available',
  onLimit: { parkIfResetWithinMs: 3_600_000, otherwise: 'release' },
  warnings: [], sources: [{ file: `/home/u/.kawai/groups/${id}.md`, layer: 'user', inEffect: true }],
  members: [{ sessionId: `chat-${id}`, name: `${id} one`, spawned: true, profile: 'claude', status: 'working', taskId: null }],
  ...extra,
})
const empty = { items: [] }
const snapshot = (members: TeamMemberRow[]): TeamWorkspaceSnapshot => ({
  tasks: [], attention: [], members, approvalDefault: null, autoRequestedBy: [], directory: [], reworkAlertRounds: 4,
  summary: { since: '2026-10-14T00:00:00.000Z', completedResults: empty, capacityWaits: empty, approvals: empty,
    uncertainDeliveries: empty, finishedTurnsWithoutResult: empty, outbound: empty,
    landings: empty, stops: empty, stallAlerts: empty, decisions: empty, overrides: empty, leadRevisions: empty, leadPlanActions: empty },
} as TeamWorkspaceSnapshot)

const sent: ClientMessage[] = []
const active: TestRenderer.ReactTestRenderer[] = []
const find = (renderer: TestRenderer.ReactTestRenderer, testId: string) => renderer.root.findAll(node => node.props['data-testid'] === testId)
const mount = (location: TeamLocation) => {
  for (const previous of active.splice(0)) act(() => previous.unmount())
  act(() => { useTeamLocationStore.getState().navigate(location) })
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => {
    renderer = TestRenderer.create(<TeamWorkspaceView teamKey={location.teamKey} location={location}
      sendMessage={message => sent.push(message)} connected connectionEpoch={0} />)
  })
  active.push(renderer)
  act(() => { useTeamWorkspaceDataStore.getState().apply({ type: 'team-workspace-snapshot', teamPath: '/repo', teamId: 'team', ...snapshot([group('devs'), group('reviewers', { warnings: ['cap fell back'] })]) }) })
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
  useTeamWorkspaceDataStore.setState({ views: {}, seen: new Set() })
  useTeamWorkspaceStore.setState({ views: {} })
  useSessionStore.setState({ sessions: [], hasLoaded: false })
})

test('AH4: Agents shows the approval default control and the rework threshold in its header', () => {
  const renderer = mount({ teamKey: '/repo', tab: 'agents' })
  const header = find(renderer, 'agents-header')[0]!
  expect(header.findAll(node => node.props['data-testid'] === 'team-approval-default')).toHaveLength(1)
  expect(header.findAll(node => node.props['data-testid'] === 'rework-threshold')).toHaveLength(1)
  expect(header.findAll(node => node.props['data-testid'] === 'rework-threshold-select')[0]!.props.value).toBe(4)
})

test('group cards name live members against the cap and workers by provider; with none chosen every group shows', () => {
  const renderer = mount({ teamKey: '/repo', tab: 'agents' })
  const cards = find(renderer, 'agents-group-card')
  expect(cards.map(card => card.props['data-group-id'])).toEqual(['devs', 'reviewers'])
  const text = (node: TestRenderer.ReactTestInstance | string): string => typeof node === 'string' ? node : node.children.map(text).join('')
  expect(text(cards[0]!)).toContain('1 of 2 live')
  expect(text(cards[0]!)).toContain('Claude: claude · 1 of 2 · Z.AI: glm · 0 live')
  expect(text(cards[1]!)).toContain('1 warning')
  expect(find(renderer, 'member-group').map(node => node.props['data-group-id'])).toEqual(['devs', 'reviewers'])
})

test('choosing a card names the group in the URL and shows its detail only; a missing group says so', () => {
  const renderer = mount({ teamKey: '/repo', tab: 'agents' })
  act(() => { find(renderer, 'agents-group-card')[1]!.props.onClick() })
  expect(useTeamLocationStore.getState().location).toEqual({ teamKey: '/repo', tab: 'agents', id: 'reviewers' })
  const chosen = mount({ teamKey: '/repo', tab: 'agents', id: 'reviewers' })
  expect(find(chosen, 'member-group').map(node => node.props['data-group-id'])).toEqual(['reviewers'])
  expect(find(chosen, 'agents-group-card')[1]!.props['aria-pressed']).toBe(true)
  // Choosing it again returns to every group.
  act(() => { find(chosen, 'agents-group-card')[1]!.props.onClick() })
  expect(useTeamLocationStore.getState().location).toEqual({ teamKey: '/repo', tab: 'agents' })
  const missing = mount({ teamKey: '/repo', tab: 'agents', id: 'ghosts' })
  expect(find(missing, 'agents-group-missing')).toHaveLength(1)
  expect(find(missing, 'member-group')).toHaveLength(2)
})
