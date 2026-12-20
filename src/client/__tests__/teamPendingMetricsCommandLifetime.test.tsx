// team-pending-feedback fix round 1 (findings-c7488214 F1; Lead note
// da4c2b34): a Metrics command's guard lives in `metricsStore`, not in its
// control's mount (design.md D1). While connected it survives the view's own
// resubscription — a window or slice change closes and reopens the view — and
// leaving the tab; and a collapse, a switch or a leave that unmounts the
// control. Shown again before its result, the control that sent reads
// "Working…", disabled and busy, and its slot's other controls stay disabled
// without the label (A2, I1). A dropped connection releases it through
// `releaseStrandedWaits` whichever view is mounted, keeping its command id so
// a resend replays, with no refusal. The Refresh wait behaves the same, and
// the window and slice switch stay usable while it waits (R4). The Team page's
// real host is mounted (`support/pendingMetricsHost.tsx`): every frame goes
// through the real protocol router (`createMessageRouter`, hazard M1).
import { afterEach, beforeEach, expect, test } from 'bun:test'
import type { ClientMessage } from '@shared/types'
import { useMetricsStore } from '../stores/metricsStore'
import { snapshotFrame } from './support/pendingMetricsSnapshot'
import { AT, TEAM, incident, recommendation, report, workflow, type Command } from './support/pendingMetricsFixtures'
import {
  alerts, answer, byTestId, button, buttonState, cards, card, choose, click, commands, elsewhere, expectWorking, field, find, go, insightsAt,
  lastCommand, lastRefresh, metricsView, mount, plain, push, refreshResult, refreshes, restorePendingPage, resetPendingPage, sentMessages, status,
  submit, tagged, textOf, typeInto,
} from './support/pendingMetricsHost'

const METRICS = insightsAt(TEAM)
const REPORT = { teamKey: TEAM, tab: 'insights', window: '7d', id: 'r-1' } as const
const REFRESHING = { label: 'Refreshing…', disabled: true, busy: true }
const REFRESH_IDLE = { label: 'Refresh', disabled: false, busy: false }
/** The Metrics view's own frames (open and close) sent since `from`. */
const metricsFrames = (from: number): ClientMessage[] => sentMessages().slice(from).filter(next => next.type.startsWith('process-metrics-'))
/** The newest Metrics view frame. */
const lastMetricsFrame = (): ClientMessage => sentMessages().filter(next => next.type.startsWith('process-metrics-')).at(-1)!
const record = () => byTestId('experiment-record')
const title = () => field(byTestId('experiments'), 'Title')
const save = () => byTestId('workflow-settings-save')
const timeZone = () => field(byTestId('workflow-settings'), 'Time zone')

beforeEach(() => { resetPendingPage() })
afterEach(() => { restorePendingPage() })

// ---- a window or slice change while connected: the view closes and reopens -------------------

/** What the page offers while a command waits; each resubscribes the view. */
interface Switch {
  /** The control that stays usable. */
  usable: string
  use: () => void
  /** The open the resubscription sends. */
  asked: Record<string, unknown>
}
const WINDOW: Switch = {
  usable: 'metrics-window-3d', use: () => click(byTestId('metrics-window-3d')),
  asked: { type: 'process-metrics-open', teamPath: TEAM, window: '3d', slice: null },
}
const SLICE: Switch = {
  usable: 'metrics-slice', use: () => choose(byTestId('metrics-slice'), 'group'),
  asked: { type: 'process-metrics-open', teamPath: TEAM, window: '7d', slice: { kind: 'group' } },
}

/** A form's one command: its fields disable with it and keep what was typed across the change. */
interface Form {
  name: string
  /** The command frame's type. */
  type: Command['type']
  slot: string
  origin: string
  label: string
  scope: string
  control: () => ReturnType<typeof byTestId>
  arm: () => void
  /** Its fields while the command waits (`true`) and after its result. */
  own: (waiting: boolean) => void
}
const RECORD: Form = {
  name: 'Record', type: 'process-experiment', slot: 'experiment:new', origin: 'record', label: 'Record', scope: 'experiments', control: record,
  arm: () => { typeInto(byTestId('experiments'), 'Title', 'Model trial'); submit(record()) },
  own: waiting => {
    expect(title().props.disabled).toBe(waiting)
    if (waiting) expect(title().props.value).toBe('Model trial')
  },
}
const SAVE: Form = {
  name: 'Save', type: 'process-workflow-settings', slot: 'settings', origin: 'save', label: 'Save', scope: 'workflow-settings', control: save,
  arm: () => { typeInto(byTestId('workflow-settings'), 'Time zone', 'Europe/Berlin'); submit(save()) },
  own: waiting => {
    expect(timeZone().props.disabled).toBe(waiting)
    if (waiting) expect(timeZone().props.value).toBe('Europe/Berlin')
  },
}

/** The switch is usable; it really resubscribes: one close, then one open for the new request. */
function resubscribes(switcher: Switch): void {
  expect(byTestId(switcher.usable).props.disabled).toBe(false)
  const before = sentMessages().length
  switcher.use()
  expect(metricsFrames(before).map(next => next.type)).toEqual(['process-metrics-close', 'process-metrics-open'])
  expect(metricsFrames(before)[1]).toMatchObject(switcher.asked)
}

/** A form's command is pending; the switch resubscribes the view; the same command stays owed until its result. */
function formKeepsGuard(form: Form, switcher: Switch): void {
  mount(METRICS)
  push(snapshotFrame(TEAM, AT, { workflow }))
  form.arm()
  const command = lastCommand()
  expect(command.type).toBe(form.type)
  expectWorking(byTestId(form.scope))
  form.own(true)
  resubscribes(switcher)
  // The guard outlived it: the same command, still owed, on the slot the control reads.
  expect(metricsView()!.commands[form.slot]).toMatchObject({ commandId: command.commandId, busy: true, origin: form.origin })
  expectWorking(byTestId(form.scope))
  form.own(true)
  // Exactly one command was sent; its result alone opens the form again.
  expect(commands()).toHaveLength(1)
  answer()
  expect(buttonState(form.control())).toEqual(plain(form.label))
  form.own(false)
}

test('F1: Record pending; the window changes while connected → the view resubscribes, and Record keeps "Working…" and disabled until its result', () => {
  formKeepsGuard(RECORD, WINDOW)
})
test('F1: Record pending; the slice changes while connected → the view resubscribes, and Record keeps "Working…" and disabled until its result', () => {
  formKeepsGuard(RECORD, SLICE)
})
test('F1: Save pending; the window changes while connected → the view resubscribes, and Save keeps "Working…" and disabled until its result', () => {
  formKeepsGuard(SAVE, WINDOW)
})
test('F1: Save pending; the slice changes while connected → the view resubscribes, and Save keeps "Working…" and disabled until its result', () => {
  formKeepsGuard(SAVE, SLICE)
})

/** Stop is pending on the recorded experiment; the switch resubscribes the view; it and its siblings stay closed until the result. */
function stopKeepsGuard(switcher: Switch): void {
  mount(METRICS)
  push(snapshotFrame(TEAM, AT, { workflow }))
  click(byTestId('experiment-stop'))
  const command = lastCommand()
  // Exactly one command is sent; Stop alone reads the pending label, disabled and busy.
  expect(commands()).toEqual([command])
  expect(command).toMatchObject({ type: 'process-experiment', action: 'stop', experimentId: 'exp-1' })
  expectWorking(byTestId('experiment'))
  expect(buttonState(byTestId('experiment-complete'))).toEqual(plain('Complete', true))
  expect(buttonState(byTestId('experiment-link'))).toEqual(plain('Link member', true))
  resubscribes(switcher)
  // The guard outlived it: Stop reads its label again; Complete and Link member stay disabled, without it.
  expect(metricsView()!.commands['experiment:exp-1']).toMatchObject({ commandId: command.commandId, busy: true, origin: 'stop' })
  expectWorking(byTestId('experiment'))
  expect(buttonState(byTestId('experiment-complete'))).toEqual(plain('Complete', true))
  expect(buttonState(byTestId('experiment-link'))).toEqual(plain('Link member', true))
  expect(commands()).toEqual([command])
  answer()
  expect(buttonState(byTestId('experiment-stop'))).toEqual(plain('Stop'))
  expect(buttonState(byTestId('experiment-complete'))).toEqual(plain('Complete'))
}

// @covers: team-command-feedback › A Team command control shows its request in flight › A click marks the control pending
test('F1: Stop pending; the window changes while connected → the view resubscribes, Stop keeps "Working…", and Complete and Link member stay disabled until the result', () => {
  stopKeepsGuard(WINDOW)
})
// @covers: team-command-feedback › A Team command control shows its request in flight › A click marks the control pending
test('F1: Stop pending; the slice changes while connected → the view resubscribes, Stop keeps "Working…", and Complete and Link member stay disabled until the result', () => {
  stopKeepsGuard(SLICE)
})

// ---- leaving the tab --------------------------------------------------------------------------
test('F1: Record pending; the Metrics tab is left for Today and reopened → Record reads "Working…" again, with its fields disabled, until its result', () => {
  mount(METRICS)
  push(snapshotFrame(TEAM, AT, { workflow }))
  typeInto(byTestId('experiments'), 'Title', 'Model trial')
  submit(record())
  const command = lastCommand()
  // Leaving the tab unmounts the view, and its subscription closes.
  go(elsewhere)
  expect(find('metrics-view')).toHaveLength(0)
  expect(lastMetricsFrame()).toMatchObject({ type: 'process-metrics-close', teamPath: TEAM })
  expect(metricsView()!.open).toBe(false)
  // The guard outlived the control: back on the tab the form mounts again and reads it.
  go(METRICS)
  expect(lastMetricsFrame()).toMatchObject({ type: 'process-metrics-open', teamPath: TEAM })
  expect(metricsView()!.commands['experiment:new']).toMatchObject({ commandId: command.commandId, busy: true, origin: 'record' })
  expectWorking(byTestId('experiments'))
  expect(title().props.disabled).toBe(true)
  expect(commands()).toHaveLength(1)
  answer()
  expect(buttonState(record())).toEqual(plain('Record'))
  expect(title().props.disabled).toBe(false)
})

// ---- Refresh: the switch stays usable while it waits (R4, through the page) -------------------

// @covers: team-command-feedback › Metrics Refresh answers with its own result › A superseded refresh releases quietly
test('R4 through the Team page: Refresh pending; the window radio and the slice select are used → the view resubscribes, Refresh stays "Refreshing…" until its superseded result, then is enabled with no alert', () => {
  mount(METRICS)
  click(byTestId('metrics-refresh'))
  const { requestId } = lastRefresh()!
  expect(lastRefresh()).toMatchObject({ teamPath: TEAM, window: '7d', slice: null, requestId })
  // The switch stays usable while Refresh waits; each change resubscribes the view.
  expect(byTestId('metrics-window-3d').props.disabled).toBe(false)
  expect(byTestId('metrics-slice').props.disabled).toBe(false)
  let before = sentMessages().length
  click(byTestId('metrics-window-3d'))
  expect(metricsFrames(before).map(next => next.type)).toEqual(['process-metrics-close', 'process-metrics-open'])
  expect(buttonState(byTestId('metrics-refresh'))).toEqual(REFRESHING)
  // A snapshot for the new window does not settle it, nor does a second activation send anything.
  push(snapshotFrame(TEAM, '2026-12-19T10:00:02.000Z', { window: '3d' }))
  expect(textOf(byTestId('metrics-computed-at'))).not.toBe('Loading…')
  expect(buttonState(byTestId('metrics-refresh'))).toEqual(REFRESHING)
  click(byTestId('metrics-refresh'))
  expect(refreshes()).toHaveLength(1)
  before = sentMessages().length
  choose(byTestId('metrics-slice'), 'group')
  expect(metricsFrames(before).map(next => next.type)).toEqual(['process-metrics-close', 'process-metrics-open'])
  expect(buttonState(byTestId('metrics-refresh'))).toEqual(REFRESHING)
  // The server answers the superseded refresh: enabled, with no refusal.
  refreshResult(requestId, { ok: false, error: 'Superseded by a newer metrics request', superseded: true })
  expect(buttonState(byTestId('metrics-refresh'))).toEqual(REFRESH_IDLE)
  expect(alerts(byTestId('metrics-controls'))).toEqual([])
})

// ---- the control unmounts: a collapse, a switch, a leave --------------------------------------

/** The disclosure of the recommendation `id`. */
const disclosure = (id: string) => tagged('advice-row', 'data-recommendation', id).findByType('button')
const decide = (decision: string) => byTestId(`advice-decide-${decision}`)

test('F1: Accept pending on an opened recommendation; the disclosure collapses it → shown again before the result, Accept reads "Working…" and its siblings stay disabled', () => {
  mount(METRICS)
  push(snapshotFrame(TEAM, AT, { recommendations: [incident], workflow }))
  click(disclosure('rec-1'))
  click(decide('accepted'))
  const command = lastCommand()
  expect(command).toMatchObject({ type: 'process-advice-decide', recommendationId: 'rec-1', decision: 'accepted' })
  expectWorking(byTestId('advice-decisions'))
  // Collapsing unmounts the panel; the wait stays in the store.
  click(disclosure('rec-1'))
  expect(find('advice-decisions')).toHaveLength(0)
  expect(metricsView()!.commands['advice:rec-1']).toMatchObject({ commandId: command.commandId, busy: true, origin: 'accepted' })
  // Shown again before the result: the control that sent reads its label; its siblings disable without it.
  click(disclosure('rec-1'))
  expectWorking(byTestId('advice-decisions'))
  expect(buttonState(decide('rejected'))).toEqual(plain('Reject v2', true))
  expect(buttonState(decide('deferred'))).toEqual(plain('Defer v2', true))
  expect(field(byTestId('advice-decisions'), 'Decision reason').props.disabled).toBe(true)
  expect(commands()).toHaveLength(1)
  answer()
  expect(buttonState(decide('accepted'))).toEqual(plain('Accept v2'))
  expect(buttonState(decide('rejected'))).toEqual(plain('Reject v2'))
})

test('F1: Accept pending on rec-1; rec-2 is opened in its place → back on rec-1 before the result, Accept reads "Working…" and its siblings stay disabled', () => {
  mount(METRICS)
  push(snapshotFrame(TEAM, AT, { recommendations: [incident, recommendation('rec-2')], workflow }))
  click(disclosure('rec-1'))
  click(decide('accepted'))
  const command = lastCommand()
  // Another recommendation's panel is its own: nothing on it reads the pending label; rec-1's wait stays in the store.
  click(disclosure('rec-2'))
  expect(buttonState(decide('accepted'))).toEqual(plain('Accept v2'))
  expect(metricsView()!.commands['advice:rec-1']).toMatchObject({ commandId: command.commandId, busy: true, origin: 'accepted' })
  click(disclosure('rec-1'))
  expectWorking(byTestId('advice-decisions'))
  expect(buttonState(decide('rejected'))).toEqual(plain('Reject v2', true))
  expect(buttonState(decide('deferred'))).toEqual(plain('Defer v2', true))
  expect(commands()).toHaveLength(1)
  answer()
  expect(buttonState(decide('accepted'))).toEqual(plain('Accept v2'))
})

test('F1: Accept pending on a report card; All reports leaves the report → the report is reopened before the result, and the card reads "Working…" again', () => {
  mount(REPORT)
  push(snapshotFrame(TEAM, AT, { reports: [report] }))
  click(button(card('p-new'), 'Accept'))
  const command = lastCommand()
  expectWorking(card('p-new'))
  // All reports unmounts the report, and its cards with it.
  click(button(byTestId('report-detail'), '← All reports'))
  expect(find('report-detail')).toHaveLength(0)
  expect(cards('p-new')).toHaveLength(0)
  expect(metricsView()!.commands['decide:p-new']).toMatchObject({ commandId: command.commandId, busy: true, origin: 'accepted' })
  // The report again, from the list: the card that sent reads its label; its siblings disable without it.
  click(tagged('report-row', 'data-report', 'r-1').findByType('button'))
  expectWorking(card('p-new'))
  expect(buttonState(button(card('p-new'), 'Reject'))).toEqual(plain('Reject', true))
  expect(commands()).toHaveLength(1)
  answer()
  expect(buttonState(button(card('p-new'), 'Accept'))).toEqual(plain('Accept'))
  expect(buttonState(button(card('p-new'), 'Reject'))).toEqual(plain('Reject'))
})

/** The server's answer to the report r-1 opened by id: the slice's report. */
const reportDetail = () => push({ type: 'process-report-detail', teamPath: TEAM, teamId: `${TEAM}/.git`, reportId: 'r-1', report })

test('F1: Accept pending on a report card of a report opened by id; All reports leaves the report → opened by id again before the result, the card reads "Working…" again', () => {
  mount(REPORT)
  push(snapshotFrame(TEAM, AT))
  expect(sentMessages().filter(next => next.type === 'process-report-open')).toEqual([{ type: 'process-report-open', teamPath: TEAM, reportId: 'r-1' }])
  reportDetail()
  click(button(card('p-new'), 'Accept'))
  const command = lastCommand()
  expectWorking(card('p-new'))
  // A report opened by id is left through a store action: the view forgets that report, and nothing else.
  const before = sentMessages().length
  click(button(byTestId('report-detail'), '← All reports'))
  expect(sentMessages().slice(before).filter(next => next.type.startsWith('process-report-'))).toEqual([{ type: 'process-report-close', teamPath: TEAM, reportId: 'r-1' }])
  expect(metricsView()!.opened).toEqual({})
  expect(metricsView()!.commands['decide:p-new']).toMatchObject({ commandId: command.commandId, busy: true, origin: 'accepted' })
  // Opened by id again, before the result: the card that sent reads its label; its siblings disable without it.
  go(REPORT)
  reportDetail()
  expectWorking(card('p-new'))
  expect(buttonState(button(card('p-new'), 'Reject'))).toEqual(plain('Reject', true))
  expect(commands()).toHaveLength(1)
  answer()
  expect(buttonState(button(card('p-new'), 'Accept'))).toEqual(plain('Accept'))
})

// ---- a lost connection releases the guard -----------------------------------------------------

/** Record pending on the page, with its command sent. */
const armRecord = () => {
  mount(METRICS)
  push(snapshotFrame(TEAM, AT, { workflow }))
  typeInto(byTestId('experiments'), 'Title', 'Model trial')
  submit(record())
  expectWorking(byTestId('experiments'))
  return lastCommand()
}
const released = (command: { commandId: string }) => {
  // Enabled, not busy, no refusal; the command id stays, so a resend replays.
  expect(buttonState(record())).toEqual(plain('Record'))
  expect(title().props.disabled).toBe(false)
  expect(alerts(byTestId('experiments'))).toEqual([])
  expect(metricsView()!.commands['experiment:new']).toMatchObject({ commandId: command.commandId, busy: false })
}

// @covers: team-command-feedback › A lost connection releases pending controls › Reconnect releases a pending control
test('F1: Record pending with the Metrics tab shown; the connection drops and returns → Record is enabled, not busy and shows no refusal, and a new Record replays its command id', () => {
  const command = armRecord()
  // The release comes with the drop, whichever view is mounted.
  status('disconnected')
  expect(metricsView()!.commands['experiment:new']).toMatchObject({ commandId: command.commandId, busy: false })
  status('connected')
  released(command)
  // The lost result settles nothing: a new Record reuses the command id the first one sent.
  submit(record())
  expect(commands()).toHaveLength(2)
  expect(commands()[1]!.commandId).toBe(command.commandId)
})

// @covers: team-command-feedback › A lost connection releases pending controls › Reconnect releases a pending control
test('F1: Record pending with the Metrics tab left; the connection drops and returns → back on the tab, Record is enabled, not busy and shows no refusal', () => {
  const command = armRecord()
  go(elsewhere)
  status('disconnected')
  status('connected')
  go(METRICS)
  released(command)
  expect(commands()).toHaveLength(1)
})

// @covers: team-command-feedback › A lost connection releases pending controls › Reconnect releases a pending control
test('F1: Record waits for two teams; the connection drops and returns → both slots are released, each keeping its command id and showing no refusal', () => {
  const command = armRecord()
  // Another team's slot is armed for its wait alone; no control of it is mounted here.
  const other = useMetricsStore.getState().arm('dev-other', 'experiment:new', { title: 'Other team' }, 'record')
  expect(useMetricsStore.getState().views['dev-other']!.commands['experiment:new']).toMatchObject({ commandId: other, busy: true })
  status('disconnected')
  expect(metricsView()!.commands['experiment:new']).toMatchObject({ commandId: command.commandId, busy: false, error: null })
  expect(metricsView('dev-other')!.commands['experiment:new']).toMatchObject({ commandId: other, busy: false, error: null })
  status('connected')
  released(command)
})
