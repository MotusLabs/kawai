// team-pending-feedback table P rows P1 and P2 (design.md D8): a plan command
// dialog's confirm and a task action control — the detail's, and the list's
// create buttons — read "Working…" while their own request is pending,
// disabled and busy, and only that control: the view's other controls stay
// disabled with their plain label, and the plain label returns once the
// request settles. The Plans area and the Tasks tab are mounted on their
// stores' views, and every server frame goes through the real protocol
// router.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { ReactElement } from 'react'
import type { ClientMessage, ServerMessage } from '@shared/types'
import type { TeamTaskAssignment, TeamTaskDetail, TeamTaskSummary } from '@shared/teamTasks'
import TeamPlansView from '../components/team/TeamPlansView'
import TeamTasksView from '../components/team/TeamTasksView'
import { useTeamPlanStore } from '../stores/teamPlanStore'
import { useTeamTaskStore } from '../stores/teamTaskStore'
import { useTeamWorkspaceStore } from '../stores/teamWorkspaceStore'
import { approvedPlanDetail } from './planViewFixtures'
import { buttonState, createRouterHarness, findButton, resetCommandStores, type ButtonState } from './support/teamCommandHarness'

const TEAM = '/repo'
const WORKING: ButtonState = { label: 'Working…', disabled: true, busy: true }
const idle = (label: string): ButtonState => ({ label, disabled: false, busy: false })

const renderers: TestRenderer.ReactTestRenderer[] = []
let h: ReturnType<typeof createRouterHarness>
let focused: string[]
/** No renderer, no view and no frame: the state before the Team page opens. */
const reset = () => {
  for (const renderer of renderers.splice(0)) act(() => renderer.unmount())
  resetCommandStores()
  useTeamPlanStore.setState({ views: {}, reveal: null })
  useTeamTaskStore.setState({ views: {} })
  useTeamWorkspaceStore.setState({ views: {} })
  h = createRouterHarness()
  focused = []
}
beforeEach(reset)
afterEach(reset)

/** Every mount's host objects: a focusable one that records what was focused, by test id. */
const nodeMock = (element: ReactElement) => ({ focus: () => { focused.push(String(element.props['data-testid'] ?? element.type)) } })
const mount = (element: ReactElement) => {
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => { renderer = TestRenderer.create(element, { createNodeMock: nodeMock }) })
  renderers.push(renderer)
  return renderer
}

interface Panel {
  sent: ClientMessage[]
  root: ReactTestInstance
  button: (key: string) => ReactTestInstance
  has: (testId: string) => boolean
  state: (key: string) => ButtonState
  click: (key: string) => void
  /** Types into the field (input, textarea or select) with this accessible name. */
  type: (label: string, value: string) => void
}

/** What a mounted view lets a test observe and drive. */
function panelOf(renderer: TestRenderer.ReactTestRenderer, sent: ClientMessage[]): Panel {
  const button = (key: string) => {
    const found = findButton(renderer.root, key)
    if (!found) throw new Error(`No button ${key}`)
    return found
  }
  return {
    sent, root: renderer.root, button,
    has: (testId: string) => renderer.root.findAllByProps({ 'data-testid': testId }).length > 0,
    state: key => buttonState(button(key)),
    click: key => act(() => { button(key).props.onClick() }),
    type: (label, value) => act(() => {
      const field = renderer.root.find(node => typeof node.type === 'string' && ['input', 'textarea', 'select'].includes(node.type)
        && node.props['aria-label'] === label)
      field.props.onChange({ target: { value } })
    }),
  }
}

/** The frames of one client message type a view sent; each carries its request id. */
const framesOf = (sent: ClientMessage[], type: string): Array<ClientMessage & { requestId: string }> =>
  sent.filter(next => next.type === type) as Array<ClientMessage & { requestId: string }>
type AssignFrame = Extract<ClientMessage, { type: 'team-task-assign' }>
/** An assignment frame's request key: the same key resend means the same assignment. */
const requestKeyOf = (frame: ClientMessage & { requestId: string }) => (frame as AssignFrame).requestKey
const planResult = (requestId: string, error?: string): ServerMessage => error === undefined
  ? { type: 'team-plan-result', teamPath: TEAM, requestId, replayed: false }
  : { type: 'team-plan-result', teamPath: TEAM, requestId, error }
const taskResult = (requestId: string, error?: string): ServerMessage => error === undefined
  ? { type: 'team-task-result', teamPath: TEAM, requestId }
  : { type: 'team-task-result', teamPath: TEAM, requestId, error }
/** A server frame reaches the router, and whatever it schedules renders. */
const deliver = (frame: ServerMessage) => { h.push(frame); act(() => {}) }

/** The Plans area on the plan store's view, as the Team page mounts it. */
function PlansHost({ sent }: { sent: ClientMessage[] }) {
  const view = useTeamPlanStore(state => state.views[TEAM])
  if (!view) return null
  return <TeamPlansView teamPath={TEAM} view={view} sendMessage={next => { sent.push(next) }} connected connectionEpoch={0} sessions={[]} />
}

/** The Plans area with p1 open (revision 2 in review, one draft), its detail delivered through the router. */
const mountPlans = () => {
  const sent: ClientMessage[] = []
  useTeamPlanStore.getState().open(TEAM)
  useTeamPlanStore.getState().select(TEAM, 'p1')
  const panel = panelOf(mount(<PlansHost sent={sent} />), sent)
  deliver({ type: 'team-plan-detail', teamPath: TEAM, teamId: 't', detail: approvedPlanDetail() })
  return panel
}

/** The plan's command dialogs on p1, by opener test id: the opener's and the confirm's plain labels, the frame its confirm sends, and whether it needs a reason. */
const PLAN_DIALOGS = {
  'plan-approve-2': { open: 'Approve revision 2', confirm: 'Approve', frame: 'team-plan-approve', reason: false },
  'plan-withdraw-2': { open: 'Withdraw', confirm: 'Withdraw revision 2', frame: 'team-plan-withdraw', reason: false },
  'plan-discard-lead': { open: 'Discard draft', confirm: 'Discard draft lead', frame: 'team-plan-withdraw', reason: false },
  'plan-complete': { open: 'Complete plan', confirm: 'Complete', frame: 'team-plan-finish', reason: true },
  'plan-cancel': { open: 'Cancel plan', confirm: 'Cancel the plan', frame: 'team-plan-finish', reason: true },
} as const
type DialogId = keyof typeof PLAN_DIALOGS
const DIALOG_IDS = Object.keys(PLAN_DIALOGS) as DialogId[]

/** Open one of the plan's dialogs; a dialog with a required reason gets one, so its confirm is enabled. */
const openDialog = (panel: Panel, id: DialogId) => {
  panel.click(id)
  if (PLAN_DIALOGS[id].reason) {
    const dialog = panel.root.findByProps({ 'data-testid': `${id}-dialog` })
    act(() => { dialog.findByType('textarea').props.onChange({ target: { value: 'Decided on review' } }) })
  }
}

// @covers: team-command-feedback › Controls that already track a pending request show it › A plan command shows its pending label
test('P1: plan command dialogs — while its own request is pending a dialog\'s confirm reads "Working…" (disabled, busy) and the other plan controls only disable; the plain label returns once it clears', () => {
  for (const id of DIALOG_IDS) {
    const row = PLAN_DIALOGS[id]
    const confirm = `${id}-confirm`
    const others = DIALOG_IDS.filter(other => other !== id)
    reset()
    const panel = mountPlans()
    expect(panel.state(id), id).toEqual(idle(row.open))
    openDialog(panel, id)
    // Opening focuses the confirm when the dialog has no reason field.
    if (!row.reason) expect(focused.at(-1), id).toBe(confirm)
    expect(panel.state(confirm), id).toEqual(idle(row.confirm))
    panel.click(confirm)
    const [frame] = framesOf(panel.sent, row.frame)
    expect(frame, id).toMatchObject({ teamPath: TEAM, planId: 'p1' })
    // The control that sent the request reads the pending label.
    expect(panel.state(confirm), id).toEqual(WORKING)
    // Every other plan control keeps its plain label, disabled, through the wait.
    for (const other of others) expect(panel.state(other), `${id}: ${other}`).toEqual({ label: PLAN_DIALOGS[other].open, disabled: true, busy: false })
    deliver(planResult(frame.requestId))
    expect({ open: panel.has(`${id}-dialog`), opener: panel.state(id) }, id)
      .toEqual({ open: false, opener: idle(row.open) })
    for (const other of others) expect(panel.state(other), `${id}: ${other} after`).toEqual(idle(PLAN_DIALOGS[other].open))
    // A refusal keeps the dialog open: its confirm reads its plain label again, disabled, with the refusal shown.
    openDialog(panel, id)
    panel.click(confirm)
    deliver(planResult(framesOf(panel.sent, row.frame).at(-1)!.requestId, 'Refused: the plan moved on.'))
    expect({ open: panel.has(`${id}-dialog`), confirm: panel.state(confirm), refusal: panel.has(`${id}-refused`) }, id)
      .toEqual({ open: true, confirm: { label: row.confirm, disabled: true, busy: false }, refusal: true })
  }
  // Two dialogs share an action (withdraw revision 2, discard draft lead): the one that did not send reads its plain label, disabled.
  reset()
  const panel = mountPlans()
  openDialog(panel, 'plan-withdraw-2')
  openDialog(panel, 'plan-discard-lead')
  panel.click('plan-withdraw-2-confirm')
  expect({ sent: panel.state('plan-withdraw-2-confirm'), neighbour: panel.state('plan-discard-lead-confirm') })
    .toEqual({ sent: WORKING, neighbour: { label: 'Discard draft lead', disabled: true, busy: false } })
})

const summary = (extra: Partial<TeamTaskSummary> = {}): TeamTaskSummary => ({
  id: 't1', teamId: 'team', title: 'Task t1', status: 'open', creator: { kind: 'agent', sessionId: 'lead' }, parentId: null,
  worktree: null, openspecChange: null, revision: 1, direction: 'Build it', acceptance: null, createdAt: '2026-10-11T00:00:00.000Z',
  updatedAt: '2026-10-11T00:00:00.000Z', participants: [], assignment: null, ...extra,
})
const outstanding = (): TeamTaskAssignment => ({
  id: 'as1', taskId: 't1', requestKey: 'key-as1', targetKind: 'group', targetId: 'devs', role: 'devs', instruction: 'Go',
  createdBy: { kind: 'human', sessionId: null }, messageId: 'mail-as1', claimedBy: null, claimedAt: null, supersededBy: null,
  state: 'queued', reason: null, createdAt: '2026-10-13T00:00:00.000Z', updatedAt: '2026-10-13T00:00:00.000Z',
})
const detail = (task: TeamTaskSummary): TeamTaskDetail => ({ task, revisions: [], journal: [], subtasks: [], assignments: [], messages: [] })

/** The Tasks tab on the task store's view, as the Team page mounts it. */
function TasksHost({ sent }: { sent: ClientMessage[] }) {
  const view = useTeamTaskStore(state => state.views[TEAM])
  if (!view) return null
  return <TeamTasksView teamPath={TEAM} projectPath={TEAM} view={view} sendMessage={next => { sent.push(next) }} connected />
}

/** The Tasks tab with `task` listed: its detail is open when `open` is given, else the list with the create form. */
const mountTasks = (task: TeamTaskSummary, open?: TeamTaskDetail) => {
  const sent: ClientMessage[] = []
  useTeamTaskStore.getState().open(TEAM)
  h.push({ type: 'team-tasks-snapshot', teamPath: TEAM, teamId: 'team', tasks: [task] })
  useTeamTaskStore.getState().select(TEAM, open ? task.id : null)
  if (open) h.push({ type: 'team-task-detail', teamPath: TEAM, teamId: 'team', detail: open, directory: [] })
  return panelOf(mount(<TasksHost sent={sent} />), sent)
}

/** Fill a form's assignment: a group target and an instruction. */
const target = (panel: Panel, id: string, instruction: string) => {
  panel.type('Assignment target kind', 'group')
  panel.type('Assignment group', id)
  panel.type('Assignment instruction', instruction)
}
/** The status buttons an open task lists, top to bottom, in its Status section (they carry no test id at the base). */
const STATUSES = ['active', 'blocked', 'done', 'cancelled']
const statusButtons = (panel: Panel) => panel.root
  .find(node => node.type === 'section' && node.props['data-section'] === 'Status')
  .findAll(node => node.type === 'button' && node.props['data-testid'] !== 'task-section-toggle-Status')
const statusButton = (panel: Panel, status: string) => statusButtons(panel)[STATUSES.indexOf(status)]!
/** The Journal section's note form. */
const journalForm = (panel: Panel) => panel.root.find(node => node.type === 'form' && node.findAll(inner => inner.props['aria-label'] === 'Journal note').length > 0)
const createForm = (panel: Panel) => panel.root.find(node => node.type === 'form' && node.findAll(inner => inner.props['aria-label'] === 'Task title').length > 0)
const assignFrames = (panel: Panel) => framesOf(panel.sent, 'team-task-assign')

/** One control of the open task's detail: how it is made ready, how it is sent, and its state idle and after its result. */
interface TaskRow {
  id: string
  frame: string
  node: (panel: Panel) => ReactTestInstance
  idle: ButtonState
  settled: ButtonState
  prepare: (panel: Panel) => void
  send: (panel: Panel) => void
}
const ASSIGNED = idle('Assign / send task')
const NOTE = idle('Add note')
const DETAIL_ROWS: TaskRow[] = [
  ...STATUSES.map((status): TaskRow => {
    const plain = idle(`Mark ${status}`)
    return { id: `Mark ${status}`, frame: 'team-task-status', node: panel => statusButton(panel, status), idle: plain, settled: plain,
      prepare: () => undefined, send: panel => act(() => { statusButton(panel, status).props.onClick() }) }
  }),
  { id: 'Assign / send task', frame: 'team-task-assign', node: panel => panel.button('task-assign-send'), idle: ASSIGNED, settled: ASSIGNED,
    prepare: panel => target(panel, 'devs', 'Go'), send: panel => panel.click('task-assign-send') },
  // The note form clears its input when it sends, so the settled button waits for a new note.
  { id: 'Add note', frame: 'team-task-note', node: panel => journalForm(panel).findByType('button'), idle: NOTE, settled: { ...NOTE, disabled: true },
    prepare: panel => panel.type('Journal note', 'A note'), send: panel => act(() => { journalForm(panel).props.onSubmit({ preventDefault: () => {} }) }) },
]

// @covers: team-command-feedback › Controls that already track a pending request show it › A task action shows its pending label
test('P2: task actions — while its own request is pending the control reads "Working…" (disabled, busy) and the other task controls only disable; the plain label returns once it clears', () => {
  const tasked = summary()
  for (const row of DETAIL_ROWS) {
    reset()
    const panel = mountTasks(tasked, detail(tasked))
    row.prepare(panel)
    expect(buttonState(row.node(panel)), row.id).toEqual(row.idle)
    row.send(panel)
    const [frame] = framesOf(panel.sent, row.frame)
    expect(frame, row.id).toMatchObject({ teamPath: TEAM, taskId: 't1' })
    // The control that sent the request reads the pending label; every other task control keeps its plain label, disabled.
    expect(buttonState(row.node(panel)), row.id).toEqual(WORKING)
    for (const other of DETAIL_ROWS.filter(other => other.id !== row.id)) {
      expect(buttonState(other.node(panel)), `${row.id}: ${other.id}`).toEqual({ ...other.idle, disabled: true })
    }
    deliver(taskResult(frame.requestId))
    expect(buttonState(row.node(panel)), row.id).toEqual(row.settled)
  }
  // Reassign: the choice panel's confirm sends the assign action and closes with it, so the action's control that remains reads the label.
  const assigned = summary({ assignment: outstanding() })
  reset()
  let panel = mountTasks(assigned, { ...detail(assigned), assignments: [outstanding()] })
  target(panel, 'devs', 'Take over')
  panel.click('task-assign-send')
  expect(panel.state('task-reassign-confirm')).toEqual(idle('Reassign (notify)'))
  panel.click('task-reassign-confirm')
  const [reassign] = assignFrames(panel)
  expect(reassign).toMatchObject({ taskId: 't1', handling: 'notify' })
  expect({ choice: panel.has('task-reassign-choice'), send: panel.state('task-assign-send'), status: buttonState(statusButton(panel, 'active')) })
    .toEqual({ choice: false, send: WORKING, status: { label: 'Mark active', disabled: true, busy: false } })
  deliver(taskResult(reassign.requestId))
  expect(panel.state('task-assign-send')).toEqual(ASSIGNED)
  // Retry assignment: a refused dispatch's Retry sends the same action under its key and leaves; again the action's control reads the label.
  reset()
  panel = mountTasks(tasked, detail(tasked))
  target(panel, 'devs', 'Go')
  panel.click('task-assign-send')
  const [first] = assignFrames(panel)
  deliver(taskResult(first.requestId, 'Unknown group: devs'))
  expect(panel.state('task-retry-assign')).toEqual(idle('Retry assignment'))
  panel.click('task-retry-assign')
  const retried = assignFrames(panel).at(-1)!
  expect(requestKeyOf(retried)).toBe(requestKeyOf(first))
  expect({ retry: panel.has('task-retry-assign'), send: panel.state('task-assign-send') }).toEqual({ retry: false, send: WORKING })
  deliver(taskResult(retried.requestId))
  expect(panel.state('task-assign-send')).toEqual(ASSIGNED)
})

test('P2: task list create — the create button that sent its request reads "Working…" (disabled, busy) while the other keeps its plain label, disabled; a refusal returns both to idle with the form as typed', () => {
  const states = (panel: Panel) => ({ create: panel.state('task-create-button'), assign: panel.state('task-create-assign-button') })
  const UNTARGETED = { label: 'Create and assign', disabled: true, busy: false }
  const titled = () => {
    const panel = mountTasks(summary())
    panel.type('Task title', 'Export')
    panel.type('Task direction', 'CSV')
    return panel
  }
  const typedTitle = (panel: Panel) => panel.root.find(node => node.type === 'input' && node.props['aria-label'] === 'Task title').props.value
  const refuseCreate = (panel: Panel) => deliver(taskResult(framesOf(panel.sent, 'team-task-create')[0]!.requestId, 'Refused: the plan moved on.'))
  // The form's submit sends Create task while no target is chosen.
  let panel = titled()
  expect(states(panel)).toEqual({ create: idle('Create task'), assign: UNTARGETED })
  act(() => { createForm(panel).props.onSubmit({ preventDefault: () => {} }) })
  expect(framesOf(panel.sent, 'team-task-create')[0]).toMatchObject({ teamPath: TEAM, title: 'Export', direction: 'CSV' })
  expect(states(panel)).toEqual({ create: WORKING, assign: UNTARGETED })
  refuseCreate(panel)
  expect({ buttons: states(panel), title: typedTitle(panel) }).toEqual({ buttons: { create: idle('Create task'), assign: UNTARGETED }, title: 'Export' })
  // Create and assign with a target chosen: Create task was enabled, and only disables.
  panel = titled()
  target(panel, 'devs', 'Go')
  expect(states(panel)).toEqual({ create: idle('Create task'), assign: idle('Create and assign') })
  panel.click('task-create-assign-button')
  expect(framesOf(panel.sent, 'team-task-create')).toHaveLength(1)
  expect(states(panel)).toEqual({ create: { label: 'Create task', disabled: true, busy: false }, assign: WORKING })
  refuseCreate(panel)
  expect({ buttons: states(panel), title: typedTitle(panel) })
    .toEqual({ buttons: { create: idle('Create task'), assign: idle('Create and assign') }, title: 'Export' })
})
