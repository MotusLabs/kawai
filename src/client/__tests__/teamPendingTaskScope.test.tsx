// team-pending-feedback A2 (fix round 2): a task detail's local command state
// — the assign form with its armed key, the choice panel and its choice, the
// request a Reassign confirm or Retry assignment sent, the note draft —
// belongs to one (team, selected task). A selection move (the parent and
// subtask links and the board's sheet here; the list and board select the same
// way) remounts the detail empty, so nothing of one task renders on or sends
// for another, while the pending entry stays in the store and keeps every
// control disabled until the result. And the data rule for Retry assignment
// (D1 C20): a detail push that shows an outstanding assignment before Retry's
// result removes it, and Assign / send task stays plain and disabled, with
// nothing busy, until the result. The Tasks tab is mounted on its store's view
// and every server frame goes through the real protocol router.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { ReactElement } from 'react'
import type { ClientMessage, ServerMessage } from '@shared/types'
import type { TeamTaskAssignment, TeamTaskDetail, TeamTaskSummary } from '@shared/teamTasks'
import TeamTasksView from '../components/team/TeamTasksView'
import { useTeamTaskStore } from '../stores/teamTaskStore'
import { useTeamWorkspaceStore } from '../stores/teamWorkspaceStore'
import { buttonState, createRouterHarness, findButton, resetCommandStores, textOf, type ButtonState } from './support/teamCommandHarness'

const TEAM = '/repo'
const WORKING: ButtonState = { label: 'Working…', disabled: true, busy: true }
const idle = (label: string): ButtonState => ({ label, disabled: false, busy: false })
/** Assign / send task while it cannot be pressed: its plain label, disabled and not busy — never a pending label. */
const PLAIN: ButtonState = { label: 'Assign / send task', disabled: true, busy: false }
const STATUSES = ['active', 'blocked', 'done', 'cancelled']
const REFUSED = 'Unknown group: devs'
const renderers: TestRenderer.ReactTestRenderer[] = []
let h: ReturnType<typeof createRouterHarness>
/** No renderer, no view and no frame: the state before the Team page opens. */
const reset = () => {
  for (const renderer of renderers.splice(0)) act(() => renderer.unmount())
  resetCommandStores()
  useTeamTaskStore.setState({ views: {} })
  useTeamWorkspaceStore.setState({ views: {} })
  h = createRouterHarness()
}
beforeEach(reset)
afterEach(reset)

const mount = (element: ReactElement) => {
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => { renderer = TestRenderer.create(element, { createNodeMock: () => ({ focus: () => {} }) }) })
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

/** The open task's detail when the Tasks tab shows one: on the page, or as the board's sheet. */
const detailOf = (root: ReactTestInstance) => root.findAll(node => node.props['data-testid'] === 'task-detail')[0]

/** What a mounted view lets a test observe and drive. */
function panelOf(renderer: TestRenderer.ReactTestRenderer, sent: ClientMessage[]): Panel {
  // Buttons and fields are looked up in the open task's detail when there is one: the board's
  // list beside the sheet has a create form with fields and buttons of its own.
  const scope = () => detailOf(renderer.root) ?? renderer.root
  const button = (key: string) => {
    const found = findButton(scope(), key)
    if (!found) throw new Error(`No button ${key}`)
    return found
  }
  return {
    sent, root: renderer.root, button,
    has: (testId: string) => scope().findAll(node => node.props['data-testid'] === testId).length > 0,
    state: key => buttonState(button(key)),
    click: key => act(() => { button(key).props.onClick() }),
    type: (label, value) => act(() => {
      const field = scope().find(node => typeof node.type === 'string' && ['input', 'textarea', 'select'].includes(node.type)
        && node.props['aria-label'] === label)
      field.props.onChange({ target: { value } })
    }),
  }
}
type AssignFrame = Extract<ClientMessage, { type: 'team-task-assign' }> & { requestId: string }
/** Every assignment frame the Tasks tab sent, oldest first. */
const assignFrames = (panel: Panel) => panel.sent.filter(next => next.type === 'team-task-assign') as AssignFrame[]
/** The tasks the assignment frames went out for, oldest first. */
const sentFor = (panel: Panel) => assignFrames(panel).map(frame => frame.taskId)
const taskResult = (requestId: string, error?: string): ServerMessage => error === undefined
  ? { type: 'team-task-result', teamPath: TEAM, requestId }
  : { type: 'team-task-result', teamPath: TEAM, requestId, error }
/** A server frame reaches the router, and whatever it schedules renders. */
const deliver = (frame: ServerMessage) => { h.push(frame); act(() => {}) }
const taskView = () => useTeamTaskStore.getState().views[TEAM]!

/** The Tasks tab on the task store's view, as the Team page mounts it. */
function TasksHost({ sent }: { sent: ClientMessage[] }) {
  const view = useTeamTaskStore(state => state.views[TEAM])
  if (!view) return null
  return <TeamTasksView teamPath={TEAM} projectPath={TEAM} view={view} sendMessage={next => { sent.push(next) }} connected />
}

const summary = (extra: Partial<TeamTaskSummary> = {}): TeamTaskSummary => ({
  id: 't1', teamId: 'team', title: 'Task t1', status: 'open', creator: { kind: 'agent', sessionId: 'lead' }, parentId: null,
  worktree: null, openspecChange: null, revision: 1, direction: 'Build it', acceptance: null, createdAt: '2026-10-11T00:00:00.000Z',
  updatedAt: '2026-10-11T00:00:00.000Z', participants: [], assignment: null, ...extra,
})
/** An outstanding group assignment of `taskId`. */
const outstanding = (taskId: string): TeamTaskAssignment => ({
  id: `as-${taskId}`, taskId, requestKey: `key-${taskId}`, targetKind: 'group', targetId: 'devs', role: 'devs', instruction: 'Go',
  createdBy: { kind: 'human', sessionId: null }, messageId: `mail-${taskId}`, claimedBy: null, claimedAt: null, supersededBy: null,
  state: 'queued', reason: null, createdAt: '2026-10-13T00:00:00.000Z', updatedAt: '2026-10-13T00:00:00.000Z',
})
const child = (): TeamTaskSummary => summary({ id: 't1', title: 'Child', parentId: 'parent' })
const parent = (assignment: TeamTaskAssignment | null): TeamTaskSummary => summary({ id: 'parent', title: 'Parent', parentId: null, assignment })
/** A task's detail: its assignment history, and — for the parent — the child its Subtasks section links to. */
const detail = (task: TeamTaskSummary, assignments: TeamTaskAssignment[] = [], subtasks: TeamTaskSummary[] = []): TeamTaskDetail =>
  ({ task, revisions: [], journal: [], subtasks, assignments, messages: [] })
const childDetail = () => detail(summary({ ...child(), assignment: outstanding('t1') }), [outstanding('t1')])
const parentDetail = (parentTask: TeamTaskSummary) =>
  detail(parentTask, parentTask.assignment ? [parentTask.assignment] : [], [child()])
/** A task's detail arrives for the task now selected. */
const routeDetail = (open: TeamTaskDetail) =>
  deliver({ type: 'team-task-detail', teamPath: TEAM, teamId: 'team', detail: open, directory: [] })

type Place = 'page' | 'board'
/**
 * The Tasks tab with child t1 open — assigned unless `assigned` is false — and
 * its parent `parentTask` listed beside it: on the page, or on the board, where
 * the detail is the sheet.
 */
const mountChild = (parentTask: TeamTaskSummary, place: Place = 'page', assigned = true) => {
  const sent: ClientMessage[] = []
  if (place === 'board') useTeamWorkspaceStore.getState().setFilters(TEAM, 'tasks', { layout: 'board' })
  useTeamTaskStore.getState().open(TEAM)
  h.push({ type: 'team-tasks-snapshot', teamPath: TEAM, teamId: 'team', tasks: [child(), parentTask] })
  useTeamTaskStore.getState().select(TEAM, 't1')
  routeDetail(assigned ? childDetail() : detail(child()))
  return panelOf(mount(<TasksHost sent={sent} />), sent)
}
/**
 * The selection moves from the open child to its parent — on the page through
 * the detail's own "Subtask of" link, on the board through the parent's card —
 * and the parent's detail arrives for it.
 */
const toParent = (panel: Panel, parentTask: TeamTaskSummary, place: Place) => {
  act(() => {
    const link = place === 'page'
      ? panel.root.find(node => node.type === 'button' && textOf(node) === 'Parent')
      : panel.root.find(node => node.props['data-testid'] === 'task-card' && node.props['data-task-id'] === 'parent')
    link.props.onClick()
  })
  routeDetail(parentDetail(parentTask))
}
/** The selection moves back to the child through its parent's Subtasks link, and the child's detail arrives. */
const backToChild = (panel: Panel, assigned = true) => {
  act(() => { panel.root.find(node => node.type === 'button' && textOf(node) === 'Child').props.onClick() })
  routeDetail(assigned ? childDetail() : detail(child()))
}
/** The id of the task whose detail is open; null while it loads. */
const openTaskId = (panel: Panel) => panel.root.findAllByProps({ 'data-testid': 'task-detail' })[0]?.props['data-task-id'] ?? null
/** The value of the detail's field with this accessible name; '' when it shows none. */
const value = (panel: Panel, label: string) => detailOf(panel.root)!.findAll(node => typeof node.type === 'string'
  && ['input', 'textarea', 'select'].includes(node.type) && node.props['aria-label'] === label)[0]?.props.value ?? ''
/**
 * The detail's local command state as the human sees it: the choice panel and
 * its Confirm, Retry assignment, the form's target and instruction, the note draft.
 */
const localState = (panel: Panel) => ({
  choice: panel.has('task-reassign-choice'), confirm: panel.has('task-reassign-confirm'), retry: panel.has('task-retry-assign'),
  kind: value(panel, 'Assignment target kind'), group: value(panel, 'Assignment group'),
  instruction: value(panel, 'Assignment instruction'), note: value(panel, 'Journal note'),
})
/** A detail that carries nothing of another task. */
const NOTHING = { choice: false, confirm: false, retry: false, kind: '', group: '', instruction: '', note: '' }
/** The choice panel's radios, notify then stop: which is picked. */
const picks = (panel: Panel) => panel.root.findByProps({ 'data-testid': 'task-reassign-choice' })
  .findAll(node => node.type === 'input' && node.props.type === 'radio').map(node => node.props.checked === true)
const statusButton = (panel: Panel, status: string) => panel.root
  .find(node => node.type === 'section' && node.props['data-section'] === 'Status')
  .findAll(node => node.type === 'button' && node.props['data-testid'] !== 'task-section-toggle-Status')[STATUSES.indexOf(status)]!
/** The status buttons, each idle with its plain label. */
const idleStatus = () => STATUSES.map(status => idle(`Mark ${status}`))
/**
 * The detail's action controls, and how many nodes of the Tasks tab read
 * `aria-busy="true"`.
 */
const controls = (panel: Panel) => ({
  assign: panel.state('task-assign-send'), preview: buttonState(panel.button('task-detail-preview-button')),
  status: STATUSES.map(status => buttonState(statusButton(panel, status))),
  busy: panel.root.findAll(node => node.props['aria-busy'] === 'true').length,
})
/** The controls while a request of the team is pending and the form is empty: plain labels, every one disabled, nothing busy. */
const WAITING = {
  assign: PLAIN, preview: { label: 'Preview', disabled: true, busy: false },
  status: STATUSES.map(status => ({ label: `Mark ${status}`, disabled: true, busy: false })), busy: 0,
}
/** Fill a form's assignment: a group target and an instruction. */
const target = (panel: Panel, id: string, instruction: string) => {
  panel.type('Assignment target kind', 'group')
  panel.type('Assignment group', id)
  panel.type('Assignment instruction', instruction)
}
/** Pick Stop in the choice panel. */
const chooseStop = (panel: Panel) => act(() => {
  const stop = panel.root.findByProps({ 'data-testid': 'task-reassign-choice' })
    .find(node => node.type === 'input' && node.props.type === 'radio' && textOf(node.parent ?? '').startsWith('Stop'))
  stop.props.onChange({ target: { value: 'stop' } })
})
/**
 * A Reassign in flight on the open child: Stop chosen, the confirm's frame sent
 * and its result held. Only the confirm reads the pending label meanwhile.
 */
const reassignHeld = (panel: Panel) => {
  target(panel, 'devs', 'Take over')
  panel.click('task-assign-send')
  chooseStop(panel)
  panel.click('task-reassign-confirm')
  const [frame] = assignFrames(panel)
  expect(frame).toMatchObject({ type: 'team-task-assign', taskId: 't1', handling: 'stop', instruction: 'Take over' })
  expect(panel.state('task-reassign-confirm')).toEqual(WORKING)
  return frame
}
/**
 * The reviewer's switch (findings-c051199b F1) at one place of the Tasks tab:
 * Reassign on child t1 with its result held, the parent selected and its
 * detail routed, then t1's refusal delivered.
 */
const assertChoiceDiscarded = (place: Place) => {
  const parentTask = parent(outstanding('parent'))
  const panel = mountChild(parentTask, place)
  const reassign = reassignHeld(panel)
  toParent(panel, parentTask, place)
  expect({ open: openTaskId(panel), sheet: panel.root.findAllByProps({ 'data-testid': 'task-sheet' }).length, pending: taskView().pending })
    .toEqual({ open: 'parent', sheet: place === 'board' ? 1 : 0, pending: { [reassign.requestId]: 'assign:reassign' } })
  // t1's refusal lands while the parent is open.
  deliver(taskResult(reassign.requestId, REFUSED))
  // Nothing of t1 is on the parent — no choice panel, no Confirm, an empty form — and no frame went out for the parent.
  expect({ ...localState(panel), sentFor: sentFor(panel), pending: taskView().pending })
    .toEqual({ ...NOTHING, sentFor: ['t1'], pending: {} })
  expect(controls(panel)).toEqual({ ...WAITING, status: idleStatus() })
  // The parent's own dispatch starts over: its choice opens on the default pick, not on t1's.
  target(panel, 'qa', 'Review it')
  panel.click('task-assign-send')
  expect({ confirm: panel.state('task-reassign-confirm'), picks: picks(panel), sentFor: sentFor(panel) })
    .toEqual({ confirm: idle('Reassign (notify)'), picks: [true, false], sentFor: ['t1'] })
}

// @covers: team-command-feedback › Controls that already track a pending request show it › A task action shows its pending label
test('the page — Reassign on child t1 with its result held, then the parent selected by the Subtask link: after t1\'s refusal the parent shows no choice panel and no Confirm, an empty form, and no frame went out for the parent', () => {
  assertChoiceDiscarded('page')
})

// @covers: team-command-feedback › Controls that already track a pending request show it › A task action shows its pending label
test('the board\'s sheet — the same switch by the parent\'s card: after t1\'s refusal the sheet shows no choice panel and no Confirm, an empty form, and no frame went out for the parent', () => {
  assertChoiceDiscarded('board')
})

// @covers: team-command-feedback › Controls that already track a pending request show it › A task action shows its pending label
test('back on a task whose Reassign is still pending — the choice panel is closed, every control is disabled and nothing reads the pending label; the result then settles in the store', () => {
  const parentTask = parent(outstanding('parent'))
  const panel = mountChild(parentTask)
  const reassign = reassignHeld(panel)
  toParent(panel, parentTask, 'page')
  backToChild(panel)
  expect(openTaskId(panel)).toBe('t1')
  // The request is still pending for the team, but nothing of it shows on t1 and no control can be pressed.
  expect({ ...localState(panel), controls: controls(panel), pending: taskView().pending })
    .toEqual({ ...NOTHING, controls: WAITING, pending: { [reassign.requestId]: 'assign:reassign' } })
  deliver(taskResult(reassign.requestId))
  expect({ status: STATUSES.map(status => buttonState(statusButton(panel, status))), busy: controls(panel).busy, pending: taskView().pending })
    .toEqual({ status: idleStatus(), busy: 0, pending: {} })
})
// @covers: team-command-feedback › Controls that already track a pending request show it › A task action shows its pending label
test('a refused dispatch — Assign on t1 with its result held, then its unassigned parent selected: after t1\'s refusal the parent shows no Retry, an empty form and no note draft, its own same dispatch goes out under a fresh key, and t1 keeps nothing of it either', () => {
  const parentTask = parent(null)
  const panel = mountChild(parentTask, 'page', false)
  target(panel, 'devs', 'Go')
  panel.type('Journal note', 'A draft note')
  panel.click('task-assign-send')
  const [first] = assignFrames(panel)
  // The result is held: only Assign reads the pending label; the note draft waits with it.
  expect({ assign: panel.state('task-assign-send'), note: value(panel, 'Journal note') }).toEqual({ assign: WORKING, note: 'A draft note' })
  toParent(panel, parentTask, 'page')
  deliver(taskResult(first.requestId, REFUSED))
  // t1's target, instruction, armed key and note draft are not on the parent: no Retry, an empty form.
  expect({ ...localState(panel), sentFor: sentFor(panel), pending: taskView().pending }).toEqual({ ...NOTHING, sentFor: ['t1'], pending: {} })
  // The same dispatch typed on the parent is the parent's own: a new key, never the one t1's dispatch armed.
  target(panel, 'devs', 'Go')
  panel.click('task-assign-send')
  const own = assignFrames(panel).at(-1)!
  expect({ taskId: own.taskId, fresh: own.requestKey !== first.requestKey, assign: panel.state('task-assign-send') })
    .toEqual({ taskId: 'parent', fresh: true, assign: WORKING })
  deliver(taskResult(own.requestId))
  // Back on t1: its refused dispatch left nothing there either.
  backToChild(panel, false)
  expect(localState(panel)).toEqual(NOTHING)
})

// @covers: team-command-feedback › Controls that already track a pending request show it › A task action shows its pending label
test('Retry assignment hidden by a push before its result — a detail push showing an outstanding assignment removes Retry; Assign / send task stays plain and disabled with nothing busy until the result, and the controls are enabled after it', () => {
  const panel = mountChild(parent(null), 'page', false)
  target(panel, 'devs', 'Go')
  panel.click('task-assign-send')
  const [first] = assignFrames(panel)
  deliver(taskResult(first.requestId, REFUSED))
  expect(panel.state('task-retry-assign')).toEqual(idle('Retry assignment'))
  panel.click('task-retry-assign')
  const retried = assignFrames(panel).at(-1)!
  // Retry's own request is pending under the refused dispatch's key: only it reads the label.
  expect({ sameKey: retried.requestKey === first.requestKey, retry: panel.state('task-retry-assign'), assign: panel.state('task-assign-send') })
    .toEqual({ sameKey: true, retry: WORKING, assign: PLAIN })
  // Another surface assigned the task while Retry's result is out: its detail push arrives first.
  routeDetail(childDetail())
  // Data that no longer offers Retry removes it (D1 C20); the request is still pending, so nothing is enabled and nothing busy.
  expect({ retry: panel.has('task-retry-assign'), assigned: textOf(panel.root.findByProps({ 'data-testid': 'task-outstanding-assignment' })).startsWith('Outstanding'),
    controls: controls(panel), pending: taskView().pending })
    .toEqual({ retry: false, assigned: true, controls: WAITING, pending: { [retried.requestId]: 'assign:retry' } })
  deliver(taskResult(retried.requestId))
  expect({ retry: panel.has('task-retry-assign'), assign: panel.state('task-assign-send'), status: idleStatus(), busy: controls(panel).busy, pending: taskView().pending })
    .toEqual({ retry: false, assign: idle('Assign / send task'), status: idleStatus(), busy: 0, pending: {} })
})
