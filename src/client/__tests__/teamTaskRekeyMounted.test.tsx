// Task-detail-pending-feedback W1: exercise the merged task view and the
// mounted form's real Create and dispatch paths, observing client frames.
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { ClientMessage, SendClientMessage } from '@shared/types'
import TeamTasksView from '../components/team/TeamTasksView'
import { resetTeamLocationForTests, useTeamLocationStore } from '../hooks/useTeamLocation'
import { handleTeamMessage } from '../protocol/teamMessages'
import type { MessageRouterDeps } from '../protocol/types'
import { useSessionStore, type ConnectionStatus } from '../stores/sessionStore'
import { useTeamTaskStore } from '../stores/teamTaskStore'
import { rekeyTeamViewsForTests } from '../stores/teamViewMigration'
import { useTeamWorkspaceStore } from '../stores/teamWorkspaceStore'
import { clearTeamKeyAliases } from '../utils/teamKeyAliases'
import {
  K, M, REFUSED, createFields, editedAssignment, originalAssignment, resetTaskViews, resultFrame, store, task, view, type TaskResultFrame,
} from './support/teamTaskRekeyFixtures'

const CREATE = 'task-create-button'
const CREATE_ASSIGN = 'task-create-assign-button'
const RETRY_ASSIGN = 'task-retry-assign'
const routerDeps = {} as MessageRouterDeps // The task message handler reads only its frame.
const renderers = new Set<TestRenderer.ReactTestRenderer>()
const textOf = (node: ReactTestInstance | string): string =>
  typeof node === 'string' ? node : node.children.map(textOf).join('')
let restoreFetch: () => void

beforeEach(() => {
  const fetchGroups = spyOn(globalThis, 'fetch').mockImplementation(Object.assign((input: Parameters<typeof fetch>[0]) => {
    expect([K, M].map(path => `/api/chat/groups?projectPath=${encodeURIComponent(path)}`)).toContain(String(input))
    return Promise.resolve(Response.json({ groups: [{ id: 'G', label: 'Group G', description: 'Assignment group' }] }))
  }, { preconnect: globalThis.fetch.preconnect }))
  restoreFetch = () => fetchGroups.mockRestore()
  useSessionStore.getState().setConnectionState('connected', null, 1)
})

afterEach(() => {
  for (const renderer of renderers) act(() => renderer.unmount())
  renderers.clear()
  restoreFetch()
  resetTaskViews()
  clearTeamKeyAliases()
  resetTeamLocationForTests()
  useTeamWorkspaceStore.setState({ views: {} })
})

function Tasks({ sendMessage }: { sendMessage: SendClientMessage }) {
  const teamPath = useTeamLocationStore(state => state.location?.teamKey ?? K)
  const taskView = useTeamTaskStore(state => state.views[teamPath])
  const connected = useSessionStore(state => state.connectionStatus === 'connected')
  return taskView && <TeamTasksView {...{ teamPath, sendMessage, connected }} projectPath={teamPath} view={taskView} />
}

async function mountTasks(teamPath: string) {
  useTeamLocationStore.getState().navigate({ teamKey: teamPath, tab: 'tasks' })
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
    navigate: async (key: string) => {
      await act(async () => useTeamLocationStore.getState().navigate({ teamKey: key, tab: 'tasks' }))
    },
    result: (frame: TaskResultFrame) => act(() => handleTeamMessage(frame, routerDeps)),
    unmount: () => {
      act(() => renderer.unmount())
      renderers.delete(renderer)
    },
  }
}

async function setStatus(status: ConnectionStatus): Promise<void> {
  await act(async () => {
    useSessionStore.getState().setConnectionState(status, null, status === 'connected' ? 2 : 1)
  })
}

function offerWorkers(teamPath: string): void {
  store().applyCapacityResult({
    type: 'team-task-capacity-result', teamPath, requestId: 'capacity', capacity: {
      computedAt: '', providers: [],
      groups: [{ id: 'G', max: 2, live: 0, strategy: 'profile-order', workers: ['w1', 'w2'].map(provider =>
        ({ model: 'model', provider, cap: null, live: 0, cooldownUntil: null })) }],
    },
  })
}

async function beginMountedAssignment() {
  store().open(K)
  store().setDraft(K, { ...createFields, ...originalAssignment })
  offerWorkers(K)
  const panel = await mountTasks(K)
  panel.click(CREATE_ASSIGN)
  const [created] = panel.frames('team-task-create')
  expect(panel.frames('team-task-create')).toHaveLength(1)
  expect(created).toMatchObject({ teamPath: K, requestKey: expect.any(String), ...createFields })
  panel.result(resultFrame(created!.requestId, { task: task('T') }))
  const expectedAssign = {
    teamPath: K, requestKey: created!.requestKey, taskId: 'T',
    target: { kind: 'group', id: 'G' }, worker: 'w1', instruction: 'I',
  }
  expect(panel.frames('team-task-assign')).toEqual([expect.objectContaining(expectedAssign)])
  return { panel, expectedAssign }
}

test('RK41: the mounted dispatch effect replays the sent assignment after reconnect', async () => {
  const { panel, expectedAssign } = await beginMountedAssignment()
  panel.change('Assignment worker', editedAssignment.worker)
  panel.change('Assignment instruction', editedAssignment.instruction)
  panel.sent.length = 0
  await setStatus('disconnected')
  await setStatus('connected')
  expect(panel.frames('team-task-create')).toEqual([])
  expect(panel.buttons(CREATE)).toEqual([])
  expect(panel.buttons(CREATE_ASSIGN)).toEqual([])
  expect(textOf(panel.button(RETRY_ASSIGN))).toBe('Retry assignment')
  expect(panel.button(RETRY_ASSIGN).props.disabled).toBe(true)
  expect(panel.frames('team-task-assign')).toEqual([expect.objectContaining(expectedAssign)])
})

test('RK35: after a real key move and reconnect, Create never sends the discarded flow’s key', async () => {
  for (const keptRefused of [false, true]) {
    resetTaskViews()
    clearTeamKeyAliases()
    await setStatus('connected')
    store().open(M)
    store().setDraft(M, createFields)
    store().open(K)
    store().setDraft(K, { title: 'Kept draft', direction: 'Kept direction' })
    const panel = await mountTasks(M)
    panel.create()
    const [dropped] = panel.frames('team-task-create')
    expect(dropped).toMatchObject({ teamPath: M, requestKey: expect.any(String), ...createFields })
    await panel.navigate(K)
    let keptKey: string | undefined
    if (keptRefused) {
      panel.change('Task title', createFields.title)
      panel.change('Task direction', createFields.direction)
      panel.create()
      const kept = panel.frames('team-task-create').at(-1)!
      expect(kept).toMatchObject({ teamPath: K, requestKey: expect.any(String), ...createFields })
      keptKey = kept.requestKey
      panel.result(resultFrame(kept.requestId, { error: REFUSED }))
      panel.change('Task title', 'Kept draft')
    }
    act(() => rekeyTeamViewsForTests(M, K))
    expect(view().detached).toEqual({ [dropped!.requestId]: true })
    expect(textOf(panel.button(CREATE))).toBe('Create task')
    expect(panel.button(CREATE).props.disabled).toBe(true)
    expect(panel.button(CREATE).props['aria-busy']).toBeUndefined()
    panel.sent.length = 0
    await setStatus('disconnected')
    await setStatus('connected')
    expect(panel.frames('team-task-create')).toEqual([])
    panel.change('Task title', createFields.title)
    panel.change('Task direction', createFields.direction)
    panel.create()
    const frames = panel.frames('team-task-create')
    expect(frames).toEqual([expect.objectContaining({ teamPath: K, ...createFields, requestKey: keptKey ?? expect.any(String) })])
    expect(panel.sent.some(frame => 'requestKey' in frame && frame.requestKey === dropped!.requestKey)).toBe(false)
    panel.unmount()
  }
})
