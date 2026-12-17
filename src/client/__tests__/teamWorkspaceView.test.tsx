// Team mode's area router (team-workspace-redesign D2, after
// team-workspace-pages §5): the rail's groups and order (RL1, RL2), the
// Strategy entry's review marker for in-review and no-record cases, the
// strategy subscription behind it, the workspace subscription, and the
// unknown-repository notice (D3).
import { StrictMode } from 'react'
import { afterEach, beforeEach, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { ClientMessage, SendClientMessage, Session } from '@shared/types'
import type { ProductStrategy, StrategyDetail } from '@shared/productStrategy'
import { normalizeStrategyContent } from '@shared/productStrategy'
import TeamWorkspaceView from '../components/team/TeamWorkspaceView'
import { runTasksEntrySelection } from '../components/team/tasksEntrySelection'
import { resetTeamLocationForTests, useTeamLocationStore } from '../hooks/useTeamLocation'
import { useSessionStore } from '../stores/sessionStore'
import { useTeamTaskStore } from '../stores/teamTaskStore'
import { useStrategyStore } from '../stores/strategyStore'
import { useTeamWorkspaceDataStore } from '../stores/teamWorkspaceDataStore'
import { useTeamWorkspaceStore } from '../stores/teamWorkspaceStore'
import type { TeamWorkspaceSnapshot } from '@shared/teamWorkspace'
import { useWorkspaceStore } from '../stores/workspaceStore'
import { beginArchiveConnection, mergeArchiveRows, useArchiveRowsStore } from '../stores/archivedChatRows'
import type { TeamLocation } from '../utils/teamLocation'

const hashOf = (seed: string): string => `h-${seed.slice(0, 12)}`

const chatAt = (projectPath: string): Session => ({
  id: `chat-${projectPath}`, name: 'dev', projectPath, status: 'waiting',
  lastActivity: '', lastActivityAt: '', createdAt: '', source: 'managed', kind: 'chat',
} as Session)

const strategy = (extra: Partial<ProductStrategy> = {}): ProductStrategy => ({
  id: 'strategy-1', productId: 'kawai', title: 'Kawai', owner: { kind: 'human', sessionId: null }, lifecycle: 'active',
  currentApprovedRevision: 2,
  repoBindings: [{ root: '/repo/.git', kind: 'team' }, { root: '/repo', kind: 'worktree' }],
  createdAt: '2026-10-13T00:00:00.000Z', updatedAt: '2026-10-13T00:00:00.000Z', ...extra,
})

const content = () => normalizeStrategyContent({ purpose: 'Supervised autonomous development' })

const revision = (number: number, status: 'approved' | 'in_review' | 'superseded' | 'withdrawn') => ({
  revision: number, status, content: content(), contentHash: hashOf(`rev-${number}`),
  author: { kind: 'human' as const, sessionId: null }, impactProposal: null,
  createdAt: `2026-10-13T0${number}:00:00.000Z`,
})

const detail = (extra: Partial<StrategyDetail> = {}): StrategyDetail => ({
  strategy: strategy(),
  revisions: [revision(1, 'superseded'), revision(2, 'approved')],
  drafts: [], evidence: [], decisions: [], impactReviews: [],
  ...extra,
})

const sent: ClientMessage[] = []
const sendMessage: SendClientMessage = message => { sent.push(message) }

/** Every renderer mounted by a test, unmounted in afterEach so a later test's store resets cannot fire a stale effect. */
const active: TestRenderer.ReactTestRenderer[] = []

const mountPage = (location: TeamLocation, connected = true) => {
  const element = (current: TeamLocation) => <TeamWorkspaceView
    teamKey={current.teamKey} location={current} sendMessage={sendMessage}
    connected={connected} connectionEpoch={0} />
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => { renderer = TestRenderer.create(element(location)) })
  active.push(renderer)
  const update = () => {
    const current = useTeamLocationStore.getState().location ?? location
    act(() => { renderer.update(element(current)) })
  }
  return { renderer, update }
}

const find = (root: TestRenderer.ReactTestRenderer, testId: string) =>
  root.root.findAll(node => node.props['data-testid'] === testId)
const textOf = (node: TestRenderer.ReactTestInstance | string): string =>
  typeof node === 'string' ? node : node.children.map(textOf).join('')
const locationNow = () => useTeamLocationStore.getState().location

beforeEach(() => {
  sent.length = 0
  useSessionStore.setState({
    sessions: [chatAt('/repo')],
    hasLoaded: true,
    selectedSessionId: null,
    selectedHibernatingSessionId: null,
    selectionEpoch: 0,
  })
  useWorkspaceStore.setState({ snapshot: null, lastError: null, operationResults: [], collapsedSectionIds: [] })
  useStrategyStore.setState({ views: {} })
  useTeamWorkspaceStore.setState({ views: {} })
  useTeamWorkspaceDataStore.setState({ views: {}, seen: new Set() })
  resetTeamLocationForTests()
})

afterEach(() => {
  for (const renderer of active.splice(0)) {
    act(() => { renderer.unmount() })
  }
  useStrategyStore.setState({ views: {} })
  useTeamWorkspaceStore.setState({ views: {} })
  // RL1 visits every area, opening each area's store view; none may leak into the next test.
  useTeamTaskStore.setState({ views: {} })
  useSessionStore.setState({ sessions: [], hasLoaded: false })
  useWorkspaceStore.setState({ snapshot: null, lastError: null, operationResults: [], collapsedSectionIds: [] })
  resetTeamLocationForTests()
})

// @covers: team-workspace › Team mode has its own shell › Areas are grouped by work
test('RL1–RL2: the rail groups Today; Work: Plans, Tasks, Conversations; Direction: Strategy; Team: Agents, Insights, Outbound audit, and marks the current area', () => {
  const { renderer, update } = mountPage({ teamKey: '/repo', tab: 'tasks' })
  const rail = renderer.root.findByProps({ 'data-testid': 'team-rail' })
  const groups = rail.findAll(node => node.props.role === 'group' && typeof node.type === 'string')
  expect(groups.map(group => group.props['aria-label'])).toEqual(['Home', 'Work', 'Direction', 'Team'])
  // Each group holds exactly its own links.
  const isLink = (node: TestRenderer.ReactTestInstance) => typeof node.props['data-testid'] === 'string' && /^team-area-[a-z]+$/.test(node.props['data-testid']) && node.type === 'button'
  expect(groups.map(group => [group.props['aria-label'], group.findAll(isLink).map(link => textOf(link))])).toEqual([
    ['Home', ['Today']], ['Work', ['Plans', 'Tasks', 'Conversations']], ['Direction', ['Strategy']], ['Team', ['Agents', 'Insights', 'Outbound audit']],
  ])
  const links = rail.findAll(node => typeof node.props['data-testid'] === 'string' && /^team-area-[a-z]+$/.test(node.props['data-testid']) && node.type === 'button')
  expect(links.map(link => link.props['data-testid'])).toEqual([
    'team-area-today', 'team-area-plans', 'team-area-tasks', 'team-area-conversations', 'team-area-strategy',
    'team-area-agents', 'team-area-insights', 'team-area-audit',
  ])
  expect(links.map(link => textOf(link))).toEqual(['Today', 'Plans', 'Tasks', 'Conversations', 'Strategy', 'Agents', 'Insights', 'Outbound audit'])
  // RL1: exactly the current area's link carries aria-current="page", on every area.
  for (const area of ['today', 'plans', 'tasks', 'conversations', 'strategy', 'agents', 'insights', 'audit'] as const) {
    act(() => { useTeamLocationStore.getState().navigate(area === 'conversations' ? { teamKey: '/repo', tab: area, sub: 'threads' } : { teamKey: '/repo', tab: area }) })
    update()
    const current = renderer.root.findAll(node => node.type === 'button' && node.props['aria-current'] === 'page')
    expect([area, current.map(node => node.props['data-testid'])]).toEqual([area, [`team-area-${area}`]])
  }
})

test('mounting opens the workspace read model; unmount closes it; a reconnect re-opens for a fresh snapshot', () => {
  const page = mountPage({ teamKey: '/repo', tab: 'tasks' })
  expect(sent.filter(message => message.type === 'team-workspace-open')).toEqual([{
    type: 'team-workspace-open', teamPath: '/repo', requestId: expect.any(String), closedRows: true,
  }])
  act(() => { page.renderer.unmount() })
  expect(sent).toContainEqual({ type: 'team-workspace-close', teamPath: '/repo' })
})

// @covers: team-workspace › A Team workspace opens at repository level, independent of the selected chat › The workspace survives its transport chat being killed
test('killing the only chat in the team keeps the workspace open, connected, and subscribed', () => {
  // The team is the repository's main checkout, known without any chat.
  useWorkspaceStore.setState({ snapshot: { generatedAt: '2026-01-01T00:00:00.000Z', repositories: [{
    id: '/repo/.git', name: 'repo', commonDir: '/repo/.git', stale: false, branches: [],
    worktrees: [{ id: '/repo/.git::/repo', repositoryId: '/repo/.git', path: '/repo', branch: 'main', headRevision: 'aaaaaaa',
      detached: false, isMain: true, dirty: false, openspec: { changes: [], stale: false } }],
  }] } as never })
  const page = mountPage({ teamKey: '/repo', tab: 'tasks' })
  const opened = () => sent.filter(message => message.type === 'team-workspace-open').length
  expect(opened()).toBe(1)
  // The chat that opened the team is killed: it leaves the session list.
  act(() => { useSessionStore.setState({ sessions: [], selectedSessionId: null }) })
  page.update()
  expect(find(page.renderer, 'team-workspace')).toHaveLength(1)
  expect(page.renderer.root.findAll(node => node.props.role === 'status' && textOf(node).startsWith('Disconnected'))).toHaveLength(0)
  expect(sent.filter(message => message.type === 'team-workspace-close')).toHaveLength(0)
  expect(opened()).toBe(1)
  expect(find(page.renderer, 'team-workspace')[0]!.props['data-team-key']).toBe('/repo')
  expect(find(page.renderer, 'team-workspace-notice')).toHaveLength(0)
})

test('an unknown repository key opens no workspace subscription', () => {
  mountPage({ teamKey: '/not-a-repo', tab: 'tasks' })
  expect(sent.filter(message => message.type === 'team-workspace-open')).toHaveLength(0)
})

test('a pushed approval appears in the attention queue on every tab without a refresh', () => {
  const page = mountPage({ teamKey: '/repo', tab: 'today' })
  expect(textOf(find(page.renderer, 'attention-summary')[0]!)).toContain('loading')
  const empty = { items: [] }
  const push = (attention: TeamWorkspaceSnapshot['attention'], type: 'team-workspace-snapshot' | 'team-workspace' = 'team-workspace') => act(() => {
    useTeamWorkspaceDataStore.getState().apply({
      type, teamPath: '/repo', teamId: 'team', tasks: [], attention, members: [], approvalDefault: null, autoRequestedBy: [], directory: [],
      summary: { since: '2026-10-14T00:00:00.000Z', completedResults: empty, capacityWaits: empty, approvals: empty,
        uncertainDeliveries: empty, finishedTurnsWithoutResult: empty, outbound: empty,
        landings: empty, stops: empty, stallAlerts: empty, decisions: empty, overrides: empty, leadRevisions: empty, leadPlanActions: empty },
    })
  })
  push([], 'team-workspace-snapshot')
  expect(find(page.renderer, 'attention-empty')).toHaveLength(1)
  push([{ id: 'approval:a', kind: 'approval', cause: 'Approval requested: Bash', owner: { kind: 'session', id: 's', label: 'dev' },
    impact: {}, nextAction: 'Answer approval', link: { kind: 'chat', id: 's' }, requiresHuman: true }])
  expect(find(page.renderer, 'attention-item')).toHaveLength(1)
  // The queue lives on Today; on Agents the rail's Today count still says one item needs the human.
  act(() => { useTeamLocationStore.getState().navigate({ teamKey: '/repo', tab: 'agents' }) })
  page.update()
  expect(find(page.renderer, 'team-members')).toHaveLength(1)
  expect(find(page.renderer, 'team-area-count-today').map(node => node.props['aria-label'])).toEqual(['1 need you'])
})

// @covers: team-workspace › Team views request rows only for sessions they name › Today does not fetch the archive
// @covers: team-workspace › Team views request rows only for sessions they name › Opening Team does not page through archived chats
// @covers: team-workspace › Team views request rows only for sessions they name › Summary-only links load on demand
test('R1–R4: mounted Today and Agents resolve only unloaded references and summary links open on click', async () => {
  const previousFetch = globalThis.fetch
  const batches: string[][] = []
  useArchiveRowsStore.setState(useArchiveRowsStore.getInitialState(), true)
  beginArchiveConnection(50)
  globalThis.fetch = (async (url: string) => {
    if (url.startsWith('/api/chat/sessions/rows?')) {
      batches.push(new URL(url, 'http://fixture').searchParams.get('ids')!.split(','))
      return Response.json({ rows: [], unknown: [] })
    }
    return Response.json({ groups: [] })
  }) as typeof fetch
  try {
    mergeArchiveRows([{ ...chatAt('/repo'), id: 'cached', archivedAt: '2026-10-14T00:00:00Z' }], [])
    const page = mountPage({ teamKey: '/repo', tab: 'today' })
    const empty = { items: [] }
    const data: TeamWorkspaceSnapshot = {
      tasks: [], attention: [], members: [], approvalDefault: null, autoRequestedBy: ['requesting-group'],
      directory: Array.from({ length: 1071 }, (_, i) => ({ sessionId: `archive-${i}`, name: 'Archived', group: null })),
      summary: { since: '2026-10-14T00:00:00Z', completedResults: empty, capacityWaits: empty, approvals: empty,
        uncertainDeliveries: empty, outbound: empty, landings: empty, stops: empty, stallAlerts: empty, decisions: empty, overrides: empty, leadRevisions: empty, leadPlanActions: empty,
        finishedTurnsWithoutResult: { items: [{ id: 'summary', label: 'Summary chat', link: { kind: 'chat', id: 'summary-only' } }] } },
    }
    const wire = async (type: 'team-workspace-snapshot' | 'team-workspace', snapshot: TeamWorkspaceSnapshot) => {
      act(() => { useTeamWorkspaceDataStore.getState().apply({ ...snapshot, type, teamPath: '/repo', teamId: 'team' }) })
      await act(async () => { await Bun.sleep(15) })
    }
    await wire('team-workspace-snapshot', data)
    expect(batches, 'R1/R4 initial requests').toEqual([])
    const bucket = find(page.renderer, 'today-bucket').find(node => textOf(node).startsWith('Finished turns without a result'))!
    act(() => { bucket.props.onClick() })
    act(() => { find(page.renderer, 'today-bucket-item')[0]!.props.onClick() })
    expect(useSessionStore.getState().selectedSessionId).toBe('summary-only')
    const targets = ['one', 'two', 'three', 'four', 'cached', 'chat-/repo']
    act(() => { useTeamLocationStore.getState().navigate({ teamKey: '/repo', tab: 'agents' }) })
    await wire('team-workspace', { ...data, tasks: targets.map(id => ({
      id, title: id, status: 'open', stage: 'unstarted', accountable: { kind: 'session', id, label: id }, groupId: null,
      worktree: null, waitingReason: null, needsReevaluation: false, acknowledgement: null, nextAction: null, requiresHuman: false,
    })) })
    expect(batches, 'R2/R3').toEqual([['one', 'two', 'three', 'four']])
  } finally {
    globalThis.fetch = previousFetch
    useArchiveRowsStore.setState(useArchiveRowsStore.getInitialState(), true)
  }
})

test('a tab click navigates the location and records the last-used tab', () => {
  const page = mountPage({ teamKey: '/repo', tab: 'tasks' })
  act(() => { page.renderer.root.findByProps({ 'data-testid': 'team-area-conversations' }).props.onClick() })
  expect(locationNow()).toEqual({ teamKey: '/repo', tab: 'conversations', sub: 'threads' })
  // The app re-renders the page from the store's location; mirror that here.
  page.update()
  expect(useTeamWorkspaceStore.getState().views['/repo']?.tab).toBe('conversations')
  expect(useTeamWorkspaceStore.getState().views['/repo']?.open).toBe(true)
})

// @covers: team-workspace › The strategy status is shown in the rail and on Strategy › A revision awaits review
test('the rail marks Strategy while a revision is in review, on any area', () => {
  useStrategyStore.getState().open('/repo')
  useStrategyStore.getState().applySnapshot({ type: 'strategy-snapshot', teamPath: '/repo', teamId: 't', strategy: strategy() })
  useStrategyStore.getState().applyDetail({
    type: 'strategy-detail', teamPath: '/repo', teamId: 't',
    detail: detail({ revisions: [revision(1, 'superseded'), revision(2, 'approved'), revision(3, 'in_review')] }),
  })
  const { renderer } = mountPage({ teamKey: '/repo', tab: 'tasks' })
  const marker = renderer.root.findByProps({ 'data-testid': 'team-area-strategy-review' })
  expect(textOf(marker)).toBe('In review: revision 3')
  act(() => renderer.unmount())
  // Strategy leads with the banner for revision 3 (team-workspace-redesign D7).
  const strategyPage = mountPage({ teamKey: '/repo', tab: 'strategy', sub: 'overview' })
  expect(strategyPage.renderer.root.findByProps({ 'data-testid': 'strategy-banner' }).props['data-revision']).toBe(3)
})

test('with no revision in review the rail shows no Strategy marker', () => {
  useStrategyStore.getState().open('/repo')
  useStrategyStore.getState().applySnapshot({ type: 'strategy-snapshot', teamPath: '/repo', teamId: 't', strategy: strategy() })
  useStrategyStore.getState().applyDetail({ type: 'strategy-detail', teamPath: '/repo', teamId: 't', detail: detail() })
  const { renderer } = mountPage({ teamKey: '/repo', tab: 'conversations', sub: 'delivery' })
  expect(find(renderer, 'team-area-strategy-review')).toHaveLength(0)
})

// @covers: team-workspace › The strategy status is shown in the rail and on Strategy › No strategy
test('a team with no strategy record shows no rail marker', () => {
  useStrategyStore.getState().open('/repo')
  useStrategyStore.getState().applySnapshot({ type: 'strategy-snapshot', teamPath: '/repo', teamId: 't', strategy: null })
  const { renderer } = mountPage({ teamKey: '/repo', tab: 'tasks' })
  expect(find(renderer, 'team-area-strategy-review')).toHaveLength(0)
  act(() => renderer.unmount())
  // Strategy offers capture, and no banner.
  const strategyPage = mountPage({ teamKey: '/repo', tab: 'strategy', sub: 'overview' })
  expect(find(strategyPage.renderer, 'strategy-capture')).toHaveLength(1)
  expect(find(strategyPage.renderer, 'strategy-banner')).toHaveLength(0)
})

test('mounting subscribes to the strategy for the rail marker; unmount closes it', () => {
  const { renderer } = mountPage({ teamKey: '/repo', tab: 'tasks' })
  expect(sent).toContainEqual({ type: 'strategy-open', teamPath: '/repo' })
  act(() => { renderer.unmount() })
  expect(sent).toContainEqual({ type: 'strategy-close', teamPath: '/repo' })
})

test('an unknown repository key opens with a notice and no subscription', () => {
  const { renderer } = mountPage({ teamKey: '/not-a-repo', tab: 'tasks' })
  expect(textOf(renderer.root.findByProps({ 'data-testid': 'team-workspace-notice' }))).toContain('Unknown repository /not-a-repo')
  expect(sent.filter(message => message.type === 'strategy-open')).toHaveLength(0)
})

test('disconnected shows a status line but sends nothing', () => {
  const { renderer } = mountPage({ teamKey: '/repo', tab: 'tasks' }, false)
  expect(sent).toHaveLength(0)
  expect(renderer.root.findAll(node => node.props.role === 'status' && textOf(node).startsWith('Disconnected'))).toHaveLength(1)
})

test('the Strategy tab mounts the strategy view and routes its sub-views through the location', () => {
  const { renderer, update } = mountPage({ teamKey: '/repo', tab: 'strategy', sub: 'overview' })
  expect(find(renderer, 'strategy-subnav')).toHaveLength(1)
  // Moving to the draft sub-view pushes the location.
  act(() => { renderer.root.findByProps({ 'data-testid': 'strategy-sub-draft' }).props.onClick() })
  expect(locationNow()).toEqual({ teamKey: '/repo', tab: 'strategy', sub: 'draft' })
  update()
  // The URL names the review of a revision, and the view follows it back.
  act(() => {
    useTeamLocationStore.getState().navigate({ teamKey: '/repo', tab: 'strategy', sub: 'review', id: '3' })
  })
  update()
  expect(locationNow()).toEqual({ teamKey: '/repo', tab: 'strategy', sub: 'review', id: '3' })
})

// @covers: team-workspace › The Team page location is in the URL › A missing task
test('the Tasks tab mounts the view, follows the URL selection, and notices a missing task', () => {
  useSessionStore.setState({ sessions: [chatAt('/repo'), chatAt('/repo')], hasLoaded: true })
  const workspace = { open: true, loading: false, tasks: [], selectedTaskId: null, detail: null, directory: [],
    pending: {}, error: null, draft: { title: '', direction: '', acceptance: '', contract: '', parentId: '', worktree: '', openspecChange: '', targetKind: '', targetId: '', instruction: '' },
    flow: null, preview: null, previewPending: {}, targets: null, targetsLoading: false, commands: {}, commandRequests: {} } as unknown as Record<string, unknown>
  act(() => { useTeamTaskStore.setState({ views: { '/repo': workspace as never } }) })
  const taskSummary = {
    id: 't-1', teamId: 'team', title: 'Export', status: 'open', creator: { kind: 'human', sessionId: null },
    parentId: null, worktree: null, openspecChange: null, revision: 1, direction: 'Build it', acceptance: null,
    createdAt: '2026-10-11T00:00:00.000Z', updatedAt: '2026-10-11T00:00:00.000Z', participants: [], assignment: null,
  }
  const selected: Record<string, unknown> = { ...workspace, tasks: [taskSummary], selectedTaskId: 't-1' }
  const { renderer, update } = mountPage({ teamKey: '/repo', tab: 'tasks' })
  expect(find(renderer, 'team-tasks')).toHaveLength(1)
  // The URL names a task the team has: it is selected.
  act(() => { useTeamLocationStore.getState().navigate({ teamKey: '/repo', tab: 'tasks', id: 't-1' }) })
  act(() => { useTeamTaskStore.setState({ views: { '/repo': selected as never } }) })
  update()
  expect(useTeamTaskStore.getState().views['/repo']?.selectedTaskId).toBe('t-1')
  // A URL naming a task the team does not have opens the list with a notice.
  act(() => { useTeamLocationStore.getState().navigate({ teamKey: '/repo', tab: 'tasks', id: 'gone-task' }) })
  update()
  expect(useTeamTaskStore.getState().views['/repo']?.selectedTaskId).toBeNull()
  expect(textOf(renderer.root.findByProps({ 'data-testid': 'team-workspace-notice' }))).toContain('Task gone-task was not found')
})

test('the selected task survives a visit to another tab; the browser Back to a list location still clears it', () => {
  const view = { open: true, loading: false, tasks: [{
    id: 't-1', teamId: 'team', title: 'Export', status: 'open', creator: { kind: 'human', sessionId: null }, parentId: null, worktree: null,
    openspecChange: null, revision: 1, direction: 'Build it', acceptance: null, createdAt: '2026-10-11T00:00:00.000Z',
    updatedAt: '2026-10-11T00:00:00.000Z', participants: [], assignment: null,
  }], selectedTaskId: 't-1', detail: null, directory: [], pending: {}, error: null,
    draft: { title: '', direction: '', acceptance: '', contract: '', parentId: '', worktree: '', openspecChange: '', targetKind: '', targetId: '', instruction: '' },
    flow: null, preview: null, previewPending: {}, targets: null, targetsLoading: false, commands: {}, commandRequests: {} }
  act(() => { useTeamTaskStore.setState({ views: { '/repo': view as never } }) })
  act(() => { useTeamLocationStore.getState().navigate({ teamKey: '/repo', tab: 'tasks', id: 't-1' }) })
  const page = mountPage({ teamKey: '/repo', tab: 'tasks', id: 't-1' })
  act(() => { useTeamLocationStore.getState().navigate({ teamKey: '/repo', tab: 'conversations', sub: 'threads' }) })
  page.update()
  act(() => { useTeamLocationStore.getState().navigate({ teamKey: '/repo', tab: 'tasks' }) })
  page.update()
  // Entering Tasks put the held selection back in the URL, replacing the id-less entry.
  expect(locationNow()).toEqual({ teamKey: '/repo', tab: 'tasks', id: 't-1' })
  expect(useTeamTaskStore.getState().views['/repo']?.selectedTaskId).toBe('t-1')
  // Back to an id-less Tasks location while the tab stays open asks for the list.
  act(() => { useTeamLocationStore.getState().navigate({ teamKey: '/repo', tab: 'tasks' }) })
  page.update()
  expect(useTeamTaskStore.getState().views['/repo']?.selectedTaskId).toBeNull()
})

test('returning to a Tasks page with a held selection never clears it, under StrictMode too', () => {
  // End-state check only: react-test-renderer doesn't replay effects, so this
  // cannot pin the replay itself — the replay test below drives it directly.
  const view = { open: true, loading: false, tasks: [{
    id: 't-1', teamId: 'team', title: 'Export', status: 'open', creator: { kind: 'human', sessionId: null }, parentId: null, worktree: null,
    openspecChange: null, revision: 1, direction: 'Build it', acceptance: null, createdAt: '2026-10-11T00:00:00.000Z',
    updatedAt: '2026-10-11T00:00:00.000Z', participants: [], assignment: null,
  }], selectedTaskId: 't-1', detail: null, directory: [], pending: {}, error: null,
    draft: { title: '', direction: '', acceptance: '', contract: '', parentId: '', worktree: '', openspecChange: '', targetKind: '', targetId: '', instruction: '' },
    flow: null, preview: null, previewPending: {}, targets: null, targetsLoading: false, commands: {}, commandRequests: {} }
  act(() => { useTeamTaskStore.setState({ views: { '/repo': view as never } }) })
  // The Team entry reopens the page on the tab with no id in the URL.
  act(() => { useTeamLocationStore.getState().navigate({ teamKey: '/repo', tab: 'tasks' }) })
  const seen: Array<string | null> = []
  const unsubscribe = useTeamTaskStore.subscribe(state => { seen.push(state.views['/repo']?.selectedTaskId ?? null) })
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => {
    renderer = TestRenderer.create(<StrictMode>
      <TeamWorkspaceView teamKey="/repo" location={{ teamKey: '/repo', tab: 'tasks' }} sendMessage={sendMessage} connected connectionEpoch={0} />
    </StrictMode>)
  })
  active.push(renderer)
  unsubscribe()
  expect(seen).not.toContain(null)
  expect(locationNow()).toEqual({ teamKey: '/repo', tab: 'tasks', id: 't-1' })
  expect(useTeamTaskStore.getState().views['/repo']?.selectedTaskId).toBe('t-1')
})

test('the entry selection replay keeps a restored selection the stale closure cannot see', () => {
  const view = { open: true, loading: false, tasks: [{
    id: 't-1', teamId: 'team', title: 'Export', status: 'open', creator: { kind: 'human', sessionId: null }, parentId: null, worktree: null,
    openspecChange: null, revision: 1, direction: 'Build it', acceptance: null, createdAt: '2026-10-11T00:00:00.000Z',
    updatedAt: '2026-10-11T00:00:00.000Z', participants: [], assignment: null,
  }], selectedTaskId: 't-1', detail: null, directory: [], pending: {}, error: null,
    draft: { title: '', direction: '', acceptance: '', contract: '', parentId: '', worktree: '', openspecChange: '', targetKind: '', targetId: '', instruction: '' },
    flow: null, preview: null, previewPending: {}, targets: null, targetsLoading: false, commands: {}, commandRequests: {} }
  act(() => { useTeamTaskStore.setState({ views: { '/repo': view as never } }) })
  act(() => { useTeamLocationStore.getState().navigate({ teamKey: '/repo', tab: 'tasks', id: 't-1' }, { replace: true }) })
  const navigate = useTeamLocationStore.getState().navigate
  // StrictMode's replay: the entering run's closure (no id) runs again after
  // the entry navigation restored the URL. The live read must win.
  runTasksEntrySelection({ entering: false, closureLocationId: undefined, teamKey: '/repo', navigate })
  expect(useTeamTaskStore.getState().views['/repo']?.selectedTaskId).toBe('t-1')
  expect(locationNow()).toEqual({ teamKey: '/repo', tab: 'tasks', id: 't-1' })

  // The entering run itself: no id anywhere, a held selection goes to the URL.
  act(() => { useTeamLocationStore.getState().navigate({ teamKey: '/repo', tab: 'tasks' }, { replace: true }) })
  runTasksEntrySelection({ entering: true, closureLocationId: undefined, teamKey: '/repo', navigate })
  expect(locationNow()).toEqual({ teamKey: '/repo', tab: 'tasks', id: 't-1' })
  expect(useTeamTaskStore.getState().views['/repo']?.selectedTaskId).toBe('t-1')
})
