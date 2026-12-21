// Test host for the real Team Tasks component and protocol, with captured
// client sends and the app's disconnect release on connection status changes.
import { expect, spyOn } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { ClientMessage, SendClientMessage } from '@shared/types'
import type { AttentionItem } from '@shared/teamWorkspace'
import TeamTasksView from '../../components/team/TeamTasksView'
import TodayView from '../../components/team/today/TodayView'
import { resetTeamLocationForTests, useTeamLocationStore } from '../../hooks/useTeamLocation'
import { releaseStrandedWaits } from '../../protocol/connectionWaits'
import { handleTeamMessage } from '../../protocol/teamMessages'
import type { MessageRouterDeps } from '../../protocol/types'
import { useSessionStore, type ConnectionStatus } from '../../stores/sessionStore'
import { useTeamPlanStore } from '../../stores/teamPlanStore'
import { useTeamTaskStore } from '../../stores/teamTaskStore'
import { useTeamWorkspaceStore } from '../../stores/teamWorkspaceStore'
import { clearTeamKeyAliases } from '../../utils/teamKeyAliases'
import { K, M, createFields, detail, originalAssignment, resetTaskViews, resultFrame, store, task } from './teamTaskRekeyFixtures'
import { workspaceSnapshot } from './teamCommandHarness'

export const CREATE = 'task-create-button'
export const CREATE_ASSIGN = 'task-create-assign-button'
export const RETRY_ASSIGN = 'task-retry-assign'
export const PREVIEW = 'task-assign-preview-button'
const routerDeps = {} as MessageRouterDeps // The task message handler reads only its frame.
export const renderers = new Set<TestRenderer.ReactTestRenderer>()
export const textOf = (node: ReactTestInstance | string): string =>
  typeof node === 'string' ? node : node.children.map(textOf).join('')
let restoreFetch: () => void

export function startTaskHarness(): void {
  const fetchGroups = spyOn(globalThis, 'fetch').mockImplementation(Object.assign((input: Parameters<typeof fetch>[0]) => {
    expect([K, M].map(path => `/api/chat/groups?projectPath=${encodeURIComponent(path)}`)).toContain(String(input))
    return Promise.resolve(Response.json({ groups: [{ id: 'G', label: 'Group G', description: 'Assignment group' }] }))
  }, { preconnect: globalThis.fetch.preconnect }))
  restoreFetch = () => fetchGroups.mockRestore()
  useSessionStore.setState({ sessions: [{
    id: 'dev', name: 'Developer', projectPath: K, status: 'waiting', lastActivity: '', createdAt: '', kind: 'chat', source: 'managed',
  }] })
  useSessionStore.getState().setConnectionState('connected', null, 1)
}

export function resetTaskHarness(): void {
  for (const renderer of renderers) act(() => renderer.unmount())
  renderers.clear()
  restoreFetch()
  resetTaskViews()
  clearTeamKeyAliases()
  resetTeamLocationForTests()
  useTeamWorkspaceStore.setState({ views: {} })
  useTeamPlanStore.setState({ views: {} })
  useSessionStore.setState({ sessions: [] })
}

function Tasks({ sendMessage }: { sendMessage: SendClientMessage }) {
  const teamPath = useTeamLocationStore(state => state.location?.teamKey ?? K)
  const taskView = useTeamTaskStore(state => state.views[teamPath])
  const connected = useSessionStore(state => state.connectionStatus === 'connected')
  const connectionEpoch = useSessionStore(state => state.connectionEpoch)
  return taskView && <TeamTasksView {...{ teamPath, sendMessage, connected, connectionEpoch }} projectPath={teamPath} view={taskView} />
}

export async function mountTasks(teamPath: string, id?: string) {
  useTeamLocationStore.getState().navigate({ teamKey: teamPath, tab: 'tasks', ...(id ? { id } : {}) })
  const sent: ClientMessage[] = []
  const sendMessage: SendClientMessage = frame => { sent.push(frame) }
  let renderer!: TestRenderer.ReactTestRenderer
  await act(async () => { renderer = TestRenderer.create(<Tasks sendMessage={sendMessage} />) })
  renderers.add(renderer)
  const buttons = (id: string) => renderer.root.findAll(node => node.type === 'button' && node.props['data-testid'] === id)
  const button = (id: string): ReactTestInstance => {
    const found = buttons(id)
    expect(found, id).toHaveLength(1)
    return found[0]!
  }
  return {
    sent, renderer, button, buttons,
    frames: <T extends ClientMessage['type'],>(type: T) =>
      sent.filter((frame): frame is Extract<ClientMessage, { type: T }> => frame.type === type),
    click: (id: string) => {
      const node = button(id)
      expect(node.props.disabled, id).toBe(false)
      act(() => node.props.onClick())
    },
    change: (label: string, value: string) => {
      const field = renderer.root.find(node => typeof node.type === 'string' && node.props['aria-label'] === label)
      expect(field.props.disabled, label).toBe(false)
      act(() => field.props.onChange({ target: { value } }))
    },
    create: () => {
      expect(button(CREATE).props.disabled).toBe(false)
      act(() => renderer.root.findByType('form').props.onSubmit({ preventDefault() {} }))
    },
    field: (label: string) => renderer.root.find(node => typeof node.type === 'string' && node.props['aria-label'] === label),
    byLabel: (label: string) => renderer.root.find(node => node.type === 'button' && textOf(node) === label),
    navigate: async (key: string, taskId?: string) => {
      await act(async () => useTeamLocationStore.getState().navigate({ teamKey: key, tab: 'tasks', ...(taskId ? { id: taskId } : {}) }))
    },
    result: (frame: Parameters<typeof handleTeamMessage>[0]) => act(() => handleTeamMessage(frame, routerDeps)),
    unmount: () => {
      act(() => renderer.unmount())
      renderers.delete(renderer)
    },
  }
}

export async function setStatus(status: ConnectionStatus): Promise<void> {
  await act(async () => {
    const sessions = useSessionStore.getState()
    sessions.setConnectionState(status, null, sessions.connectionEpoch + Number(status === 'connected'))
    releaseStrandedWaits(status)
  })
}

export function offerWorkers(teamPath: string): void {
  store().applyCapacityResult({
    type: 'team-task-capacity-result', teamPath, requestId: 'capacity', capacity: {
      computedAt: '', providers: [],
      groups: [{ id: 'G', max: 2, live: 0, strategy: 'profile-order', workers: ['w1', 'w2'].map(provider =>
        ({ model: 'model', provider, cap: null, live: 0, cooldownUntil: null })) }],
    },
  })
}

export async function beginMountedAssignment(teamPath = K) {
  store().open(teamPath)
  store().setDraft(teamPath, { ...createFields, ...originalAssignment })
  offerWorkers(teamPath)
  const panel = await mountTasks(teamPath)
  panel.click(CREATE_ASSIGN)
  const [created] = panel.frames('team-task-create')
  expect(panel.frames('team-task-create')).toHaveLength(1)
  expect(created).toMatchObject({ teamPath, requestKey: expect.any(String), ...createFields })
  panel.result(resultFrame(created!.requestId, { task: task('T') }, teamPath))
  const expectedAssign = {
    teamPath, requestKey: created!.requestKey, taskId: 'T',
    target: { kind: 'group', id: 'G' }, worker: 'w1', instruction: 'I',
  }
  expect(panel.frames('team-task-assign')).toEqual([expect.objectContaining(expectedAssign)])
  return { panel, expectedAssign }
}

const acceptanceItem: AttentionItem = {
  id: 'pending-acceptance:T', kind: 'pending-acceptance', cause: 'Awaiting acceptance', owner: { kind: 'human', id: null, label: 'Human' },
  impact: {}, nextAction: 'Accept result', requiresHuman: true, link: { kind: 'task', id: 'T' },
}
const acceptanceSnapshot = workspaceSnapshot([acceptanceItem])

function Today({ sendMessage }: { sendMessage: SendClientMessage }) {
  const connected = useSessionStore(state => state.connectionStatus === 'connected')
  const connectionEpoch = useSessionStore(state => state.connectionEpoch)
  return <TodayView teamKey={K} snapshot={acceptanceSnapshot} navigate={() => {}} sessions={[]} groups={[]}
    {...{ sendMessage, connected, connectionEpoch }} />
}

export function mountTodayAcceptance() {
  store().open(K, 'T')
  store().applyDetail({
    type: 'team-task-detail', teamPath: K, teamId: 'team', directory: [], detail: {
      ...detail('T'), results: [{
        id: 'R', taskId: 'T', commit: 'abc123', summary: 'Task result', diff: null, worktree: null, tests: [], limitations: null,
        taskRevision: 3, submittedBy: { kind: 'agent', sessionId: 'dev' }, supersedesResultId: null, supersededBy: null,
        acceptedBy: null, acceptedAt: null, needsReevaluation: false, findings: [], createdAt: '2026-10-14T00:00:00.000Z',
      }],
    },
  })
  const sent: ClientMessage[] = []
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => { renderer = TestRenderer.create(<Today sendMessage={message => { sent.push(message) }} />) })
  renderers.add(renderer)
  const button = (id: string) => renderer.root.find(node => node.type === 'button' && node.props['data-testid'] === id)
  const click = async (id: string) => {
    await act(async () => button(id).props.onClick())
  }
  return {
    sent, button, click,
    acceptanceIsMounted: () => renderer.root.findAllByProps({ 'data-testid': 'today-acceptance' }).length > 0,
  }
}
