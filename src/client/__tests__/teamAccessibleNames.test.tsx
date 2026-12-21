// Accessible names (team-workspace-redesign 5.2, AX2): every interactive
// element on Today, Tasks, and the phone views — buttons, links, inputs,
// selects, text areas — has a name a screen reader announces: its
// aria-label, an aria-labelledby target, a wrapping label, or text with a
// letter or digit (a bare symbol such as ☰ or × names nothing). Inputs may
// also be named by their placeholder, as the accessible-name computation
// allows.
import { afterEach, beforeEach, expect, jest, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { AttentionItem, TeamTaskRow, TeamWorkspaceSnapshot } from '@shared/teamWorkspace'
import type { TeamTaskSummary } from '@shared/teamTasks'
import type { DecisionCard } from '@shared/planDecisions'
import TodayView from '../components/team/today/TodayView'
import PhoneToday from '../components/team/today/PhoneToday'
import PendingAnswerBar from '../components/team/today/PendingAnswerBar'
import BottomBar from '../components/team/shell/BottomBar'
import TeamAreaMenu from '../components/team/shell/TeamAreaMenu'
import TeamTasksView from '../components/team/TeamTasksView'
import { useSessionStore } from '../stores/sessionStore'
import { useTeamPlanStore } from '../stores/teamPlanStore'
import { useTeamTaskStore } from '../stores/teamTaskStore'
import { useTeamWorkspaceStore } from '../stores/teamWorkspaceStore'
import { resetPendingAnswerForTests, useTeamPendingAnswerStore } from '../stores/teamPendingAnswerStore'
import { planDetail, planSummary } from './planViewFixtures'

const INTERACTIVE = new Set(['button', 'a', 'input', 'select', 'textarea'])
const textOf = (node: TestRenderer.ReactTestInstance | string): string =>
  typeof node === 'string' ? node : node.children.map(textOf).join('')
const named = (text: unknown) => typeof text === 'string' && /[\p{L}\p{N}]/u.test(text)

/** The interactive host elements of a tree with no accessible name, described for the failure message. */
function unnamed(renderer: TestRenderer.ReactTestRenderer): string[] {
  const root = renderer.root
  return root.findAll(node => typeof node.type === 'string' && INTERACTIVE.has(node.type)).filter(node => {
    const props = node.props
    if (props.type === 'hidden' || props.hidden) return false
    if (named(props['aria-label'])) return false
    if (typeof props['aria-labelledby'] === 'string' && root.findAll(other => other.props.id === props['aria-labelledby']).some(other => named(textOf(other)))) return false
    if (node.type !== 'input' && node.type !== 'select' && node.type !== 'textarea' && named(textOf(node))) return false
    if ((node.type === 'input' || node.type === 'textarea') && named(props.placeholder)) return false
    let parent = node.parent
    while (parent) { if (parent.type === 'label' && named(textOf(parent))) return false; parent = parent.parent }
    return true
  }).map(node => `<${String(node.type)} ${JSON.stringify(Object.fromEntries(Object.entries(node.props).filter(([key]) => key !== 'children' && typeof node.props[key] !== 'function')))}>`)
}

const item = (id: string, kind: AttentionItem['kind'], link: AttentionItem['link']): AttentionItem => ({
  id: `${kind}:${id}`, kind, cause: `Cause ${id}`, owner: { kind: 'human', id: null, label: 'Human' }, impact: {},
  nextAction: 'Act', link, requiresHuman: true,
})
const items = [
  item('card-1', 'decision-question', { kind: 'card', id: 'card-1', planId: 'plan-1' }),
  item('t-1', 'pending-acceptance', { kind: 'task', id: 't-1' }),
  item('x', 'outbound-violation', { kind: 'audit', id: 'x' }),
]
const row = (id: string, stage: TeamTaskRow['stage']): TeamTaskRow => ({
  id, title: `Task ${id}`, status: 'open', stage, accountable: null, groupId: null, worktree: null, waitingReason: null,
  needsReevaluation: false, acknowledgement: null, nextAction: null, requiresHuman: false, stageSince: '2026-10-14T00:00:00.000Z',
  reworkRounds: 1, planId: null, reworkStuck: false,
})
const summaryTask = (id: string): TeamTaskSummary => ({
  id, teamId: 'team', title: `Task ${id}`, status: 'open', creator: { kind: 'human', sessionId: null }, parentId: null,
  worktree: null, openspecChange: null, revision: 1, direction: `Direction ${id}`, acceptance: null,
  createdAt: '2026-10-11T00:00:00.000Z', updatedAt: '2026-10-11T00:00:00.000Z', participants: [], assignment: null,
})
const empty = { items: [] }
const snapshot = { tasks: [row('a', 'implementing'), row('b', 'in-review'), row('c', 'in-review')], attention: items, members: [],
  approvalDefault: null, autoRequestedBy: [], directory: [], reworkAlertRounds: 3,
  summary: { since: '2026-10-14T00:00:00.000Z', completedResults: empty, capacityWaits: empty, approvals: empty,
    uncertainDeliveries: empty, finishedTurnsWithoutResult: empty, outbound: empty,
    landings: empty, stops: empty, stallAlerts: empty, decisions: empty, overrides: empty, leadRevisions: empty, leadPlanActions: empty } } as unknown as TeamWorkspaceSnapshot
const card: DecisionCard = {
  id: 'card-1', kind: 'question', teamId: 't', planId: 'plan-1', revision: 1, change: null, taskId: null,
  question: 'Keep v1?', options: ['keep', 'drop'], context: null, askedBy: { session: 'dev', group: 'devs', profile: 'glm' },
  addressedTo: 'owner', addressedGroup: null, messageId: null, createdAt: '2026-10-14T00:00:00.000Z',
}

const mounted: TestRenderer.ReactTestRenderer[] = []
const mount = (element: React.ReactElement) => {
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => { renderer = TestRenderer.create(element, { createNodeMock: () => ({ focus: () => {}, querySelector: () => null }) }) })
  mounted.push(renderer)
  return renderer
}
const realFetch = globalThis.fetch
beforeEach(() => {
  globalThis.fetch = (() => new Promise(() => {})) as unknown as typeof fetch
  useSessionStore.setState({ connectionStatus: 'connected' })
  useTeamWorkspaceStore.getState().open('/repo')
})
afterEach(() => {
  for (const renderer of mounted.splice(0)) act(() => renderer.unmount())
  globalThis.fetch = realFetch
  resetPendingAnswerForTests()
  jest.useRealTimers()
  useTeamPlanStore.setState({ views: {}, reveal: null })
  useTeamTaskStore.setState({ views: {} })
  useTeamWorkspaceStore.setState({ views: {} })
})

test('AX2: Today’s interactive elements all have accessible names', () => {
  const renderer = mount(<TodayView teamKey="/repo" snapshot={snapshot} navigate={() => {}} sendMessage={() => {}} connected
    connectionEpoch={0} sessions={[]} groups={[]} />)
  expect(unnamed(renderer)).toEqual([])
})

test('AX2: Tasks — Tree, List, Board, and the side sheet — have accessible names', () => {
  act(() => {
    useTeamTaskStore.getState().open('/repo')
    useTeamTaskStore.setState(state => ({ views: { ...state.views, '/repo': { ...state.views['/repo']!, loading: false, tasks: ['a', 'b', 'c'].map(summaryTask) } } }))
  })
  function Host() {
    const view = useTeamTaskStore(state => state.views['/repo'])!
    return <TeamTasksView teamPath="/repo" projectPath="/repo" view={view} rows={snapshot.tasks} sendMessage={() => {}} connected />
  }
  const renderer = mount(<Host />)
  for (const layout of ['tree', 'list', 'board'] as const) {
    act(() => { renderer.root.findByProps({ 'data-testid': `task-layout-${layout}` }).props.onClick() })
    expect({ layout, unnamed: unnamed(renderer) }).toEqual({ layout, unnamed: [] })
  }
  act(() => { useTeamTaskStore.getState().select('/repo', 'b') })
  expect(unnamed(renderer)).toEqual([])
})

test('AX2: the phone views — bottom bar, areas menu, inbox, answer view, undo bar — have accessible names', () => {
  jest.useFakeTimers()
  const bar = mount(<BottomBar area="today" onOpen={() => {}} snapshot={snapshot} plans={null} />)
  expect(unnamed(bar)).toEqual([])
  const header = mount(<TeamAreaMenu area="today" onOpen={() => {}} />)
  act(() => { header.root.findByProps({ 'data-testid': 'team-compact-menu' }).props.onClick() })
  expect(unnamed(header)).toEqual([])
  useTeamPlanStore.getState().open('/repo', 'plan-1')
  // The plan list holds a plan awaiting promotion, so the sweep covers its Promote link.
  const today = mount(<PhoneToday teamKey="/repo" items={items} loaded plans={[planSummary('plan-1', { state: 'awaiting-promotion' })]} navigate={() => {}}
    renderControl={() => null} connected connectionEpoch={0} sendMessage={() => {}} />)
  act(() => {
    useTeamPlanStore.getState().applyDetail({ type: 'team-plan-detail', teamPath: '/repo', teamId: 't',
      detail: planDetail(planSummary('plan-1'), { decisions: [{ card, state: 'open', decisions: [], current: null, fixes: [], commits: [] }] }) })
  })
  expect(unnamed(today)).toEqual([])
  act(() => { today.root.findAll(node => node.props['data-item-id'] === 'decision-question:card-1')[0]!.findByType('button').props.onClick() })
  expect(today.root.findAllByProps({ 'data-testid': 'phone-decision' }).length).toBeGreaterThan(0)
  expect(unnamed(today)).toEqual([])
  act(() => { today.root.findAllByProps({ 'data-testid': 'phone-decision-option' })[0]!.props.onClick() })
  act(() => { today.root.findAllByProps({ 'data-testid': 'phone-decision-send' })[0]!.props.onClick() })
  expect(useTeamPendingAnswerStore.getState().pending).not.toBeNull()
  expect(unnamed(today)).toEqual([])
  const undo = mount(<PendingAnswerBar />)
  expect(unnamed(undo)).toEqual([])
})
