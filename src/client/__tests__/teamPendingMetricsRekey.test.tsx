// team-pending-feedback fix round 1 (findings-c7488214 F2; Lead note
// da4c2b34): a view's team key moves when the workspace snapshot reports its
// repository (`teamViewMigration`): a Metrics view opened under a worktree's
// path moves to the main checkout's key, and the page follows. The waits it
// holds — the keyed Refresh and the busy command slots — move with it, also
// onto a view that already exists under the new key, and settle only on their
// own result, which names the key the request was sent under (the router's
// team-key alias sends it to the merged view), or on a lost connection
// (A3, I1). With a wait on both keys each keeps its own: Refresh and a slot
// read pending until the last one settles, and a refusal shows then — the
// one that settled last. A wait that already settled is not settled again: a
// result arriving twice settles nothing, and the other wait stays owed. The
// view under the new key keeps its own data; a refusal the moved view had
// already shown does not travel, and the new key's own earlier refusal yields
// to a moved wait, as it would to a new click (a command a lost connection
// released stays, with the id a resend replays). The page's real host is
// mounted and the migration runs through its real entry
// (`support/pendingMetricsHost.tsx`): a workspace snapshot naming the
// repository moves every view, as in the app; every frame goes through the
// real protocol router (`createMessageRouter`, hazard M1).
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { useMetricsStore } from '../stores/metricsStore'
import { useTeamLocationStore } from '../hooks/useTeamLocation'
import { snapshotFrame } from './support/pendingMetricsSnapshot'
import { AT, TEAM, WORKTREE, workflow, type Command } from './support/pendingMetricsFixtures'
import {
  OK, alerts, byTestId, buttonState, click, commands, discover, elsewhere, expectWorking, field, find, go, insightsAt, lastCommand, lastRefresh,
  metricsView, mount, plain, push, refreshResult, refreshes, refused, reply, restorePendingPage, resetPendingPage, status, submit, textOf, typeInto,
  type RefreshResult,
} from './support/pendingMetricsHost'

type Tab = 'insights' | 'today'
const MAIN = insightsAt(TEAM)
const WORKTREE_PAGE = insightsAt(WORKTREE)
const REFRESHING = { label: 'Refreshing…', disabled: true, busy: true }
const REFRESH_IDLE = { label: 'Refresh', disabled: false, busy: false }

beforeEach(() => { resetPendingPage() })
afterEach(() => { restorePendingPage() })

const refresh = () => byTestId('metrics-refresh')
const refreshState = () => buttonState(refresh())
const refreshAlerts = () => alerts(byTestId('metrics-controls'))
const save = () => byTestId('workflow-settings-save')
const timeZone = () => field(byTestId('workflow-settings'), 'Time zone')
const saveAlerts = () => find('workflow-settings-error').map(textOf)
/** A Refresh wait that is still owed. */
const waiting = (requestId: string) => ({ requestId, state: 'pending' as const, error: null })

/** The main checkout's Metrics view, visited and left: it stays, closed and idle, with the workflow snapshot shown. */
function visitMain(): void {
  mount(MAIN)
  push(snapshotFrame(TEAM, AT, { workflow }))
  go(elsewhere)
  expect(metricsView()!.open).toBe(false)
  expect(metricsView()!.refresh).toEqual({ requestId: null, state: 'idle', error: null })
}
/** The same team under its worktree key, its path not yet mapped to the main checkout: the Metrics tab is shown there. */
function openWorktree(): void {
  go(WORKTREE_PAGE)
  push(snapshotFrame(WORKTREE, AT, { workflow }))
  expect(metricsView(WORKTREE)!.open).toBe(true)
}
/** The discovery moved the page and its Metrics view to the main checkout's key, and nowhere else. */
function expectMoved(tab: Tab = 'insights'): void {
  expect(useTeamLocationStore.getState().location).toMatchObject({ teamKey: TEAM, tab })
  expect(Object.keys(useMetricsStore.getState().views)).toEqual([TEAM])
}
/** Refresh pending under the worktree key, on the page: its request id. */
function refreshAtWorktree(): string {
  click(refresh())
  const { requestId } = lastRefresh()!
  expect(lastRefresh()).toMatchObject({ teamPath: WORKTREE, requestId })
  expect(refreshState()).toEqual(REFRESHING)
  return requestId
}
/** Save pending with this time zone at the page's current key: the command it sent. */
function saveWith(zone: string): Command {
  typeInto(byTestId('workflow-settings'), 'Time zone', zone)
  submit(save())
  const command = lastCommand()
  expect(command).toMatchObject({ type: 'process-workflow-settings', timeZone: zone })
  expectWorking(byTestId('workflow-settings'))
  return command
}

// ---- a Refresh pending under the worktree key moves onto the idle main-checkout view -----------

// @covers: team-command-feedback › Metrics Refresh answers with its own result › Refresh settles on its own result
test('F2: Refresh pending under the worktree key; the discovery rekeys the page onto the idle main-checkout view → Refresh stays "Refreshing…" through a snapshot until its own result', () => {
  visitMain()
  openWorktree()
  const requestId = refreshAtWorktree()
  discover()
  expectMoved()
  // The wait moved with the view: the same request id is still owed on the main checkout's view.
  expect(metricsView()!.refresh).toEqual(waiting(requestId))
  expect(refreshState()).toEqual(REFRESHING)
  // The rekeyed view's open is answered with a snapshot: it does not settle the wait, and a second activation sends nothing.
  push(snapshotFrame(TEAM, '2026-12-19T10:00:03.000Z'))
  expect(textOf(byTestId('metrics-computed-at'))).not.toBe('Loading…')
  expect(refreshState()).toEqual(REFRESHING)
  click(refresh())
  expect(refreshes()).toHaveLength(1)
  // The result names the key the request was sent under; the router sends it to the moved view.
  refreshResult(requestId, OK, WORKTREE)
  expect(refreshState()).toEqual(REFRESH_IDLE)
  expect(refreshAlerts()).toEqual([])
})

// @covers: team-command-feedback › Metrics Refresh answers with its own result › A refused refresh shows inline
test('F2: Refresh pending under the worktree key; the discovery rekeys the page onto the idle main-checkout view → its refusal still shows inline', () => {
  visitMain()
  openWorktree()
  const requestId = refreshAtWorktree()
  discover()
  expectMoved()
  expect(refreshState()).toEqual(REFRESHING)
  refreshResult(requestId, refused('Metrics are unavailable for this team.'), WORKTREE)
  expect(refreshState()).toEqual(REFRESH_IDLE)
  expect(refreshAlerts()).toEqual(['Metrics are unavailable for this team.'])
})

test('F2: Refresh pending under the worktree key with the Metrics tab left; the discovery moves the view → the Metrics tab at the main checkout reads "Refreshing…" until its result', () => {
  visitMain()
  openWorktree()
  const requestId = refreshAtWorktree()
  go({ teamKey: WORKTREE, tab: 'today' })
  expect(metricsView(WORKTREE)!.open).toBe(false)
  expect(metricsView(WORKTREE)!.refresh).toEqual(waiting(requestId))
  discover()
  expectMoved('today')
  expect(metricsView()!.refresh).toEqual(waiting(requestId))
  go(MAIN)
  expect(refreshState()).toEqual(REFRESHING)
  refreshResult(requestId, OK, WORKTREE)
  expect(refreshState()).toEqual(REFRESH_IDLE)
})

// ---- a wait on both keys: each settles alone ---------------------------------------------------

interface Waits { main: string; worktree: string }
interface Step { which: 'main' | 'worktree'; result: RefreshResult }
const step = (which: 'main' | 'worktree', result: RefreshResult): Step => ({ which, result })
/** Two refusal texts, one per key's request, so a test can tell which refusal shows. */
const E1 = 'The server refused the request sent at the main checkout.'
const E2 = 'The server refused the request sent under the worktree key.'

/** Refresh waits at the main checkout and under the worktree key; the discovery then merges the views. */
function refreshOnBothKeys(): Waits {
  visitMain()
  go(MAIN)
  click(refresh())
  const main = lastRefresh()!.requestId
  go(elsewhere)
  openWorktree()
  const worktree = refreshAtWorktree()
  expect(worktree).not.toBe(main)
  discover()
  expectMoved()
  // Both waits are owed on the one view now: the main checkout's leads, the worktree key's beside it.
  expect(metricsView()!.refresh).toEqual({ ...waiting(main), also: [waiting(worktree)] })
  expect(refreshState()).toEqual(REFRESHING)
  return { main, worktree }
}
/** Settle both waits in this order; Refresh waits until the second. Returns the alerts shown at the end. */
function settleBoth(ids: Waits, first: Step, second: Step): string[] {
  const settle = (at: Step) => refreshResult(ids[at.which], at.result, at.which === 'main' ? TEAM : WORKTREE)
  settle(first)
  // One settled: the other is still owed, so Refresh still waits and shows no refusal yet.
  expect(refreshState()).toEqual(REFRESHING)
  expect(refreshAlerts()).toEqual([])
  click(refresh())
  expect(refreshes()).toHaveLength(2)
  settle(second)
  // The last one settled: enabled, with the refusal that settled last, or none.
  expect(refreshState()).toEqual(REFRESH_IDLE)
  return refreshAlerts()
}

test("F2: Refresh waits at the main checkout and under the worktree key; the discovery merges the views; the main checkout's is answered ok, then the worktree key's is answered ok → Refresh is enabled with no alert", () => {
  expect(settleBoth(refreshOnBothKeys(), step('main', OK), step('worktree', OK))).toEqual([])
})
test("F2: Refresh waits at the main checkout and under the worktree key; the discovery merges the views; the main checkout's is answered ok, then the worktree key's is refused E2 → E2 shows inline", () => {
  expect(settleBoth(refreshOnBothKeys(), step('main', OK), step('worktree', refused(E2)))).toEqual([E2])
})
test("F2: Refresh waits at the main checkout and under the worktree key; the discovery merges the views; the worktree key's is refused E2, then the main checkout's is answered ok → E2 shows inline", () => {
  expect(settleBoth(refreshOnBothKeys(), step('worktree', refused(E2)), step('main', OK))).toEqual([E2])
})
test("F2: Refresh waits at the main checkout and under the worktree key; the discovery merges the views; the main checkout's is refused E1, then the worktree key's is answered ok → E1 shows inline", () => {
  expect(settleBoth(refreshOnBothKeys(), step('main', refused(E1)), step('worktree', OK))).toEqual([E1])
})
test("F2: Refresh waits at the main checkout and under the worktree key; the discovery merges the views; the worktree key's is answered ok, then the main checkout's is refused E1 → E1 shows inline", () => {
  expect(settleBoth(refreshOnBothKeys(), step('worktree', OK), step('main', refused(E1)))).toEqual([E1])
})
test("F2: Refresh waits at the main checkout and under the worktree key; the discovery merges the views; both are refused, the worktree key's last → E2 shows inline", () => {
  expect(settleBoth(refreshOnBothKeys(), step('main', refused(E1)), step('worktree', refused(E2)))).toEqual([E2])
})
test("F2: Refresh waits at the main checkout and under the worktree key; the discovery merges the views; both are refused, the main checkout's last → E1 shows inline", () => {
  expect(settleBoth(refreshOnBothKeys(), step('worktree', refused(E2)), step('main', refused(E1)))).toEqual([E1])
})

// A wait that already settled is not settled again: its result, arriving twice, settles nothing, and the other wait stays owed.
test("F2: Refresh waits at the main checkout and under the worktree key; the discovery merges the views; the worktree key's is answered ok and the same result arrives again → Refresh still waits, and the main checkout's own result alone ends it", () => {
  const ids = refreshOnBothKeys()
  refreshResult(ids.worktree, OK, WORKTREE)
  expect(refreshState()).toEqual(REFRESHING)
  refreshResult(ids.worktree, OK, WORKTREE)
  expect(refreshState()).toEqual(REFRESHING)
  expect(refreshAlerts()).toEqual([])
  refreshResult(ids.main, OK)
  expect(refreshState()).toEqual(REFRESH_IDLE)
  expect(refreshAlerts()).toEqual([])
})

test("F2: Refresh waits at the main checkout and under the worktree key; the discovery merges the views; the worktree key's is refused E2 and the same refusal arrives again → Refresh still waits with no alert, and the main checkout's ok ends it with E2 inline", () => {
  const ids = refreshOnBothKeys()
  refreshResult(ids.worktree, refused(E2), WORKTREE)
  refreshResult(ids.worktree, refused(E2), WORKTREE)
  expect(refreshState()).toEqual(REFRESHING)
  expect(refreshAlerts()).toEqual([])
  refreshResult(ids.main, OK)
  expect(refreshState()).toEqual(REFRESH_IDLE)
  expect(refreshAlerts()).toEqual([E2])
})

// @covers: team-command-feedback › A lost connection releases pending controls › Reconnect releases a pending control
test('F2: Refresh waits on both keys and the views are merged; the connection drops and returns → Refresh is enabled, not busy and shows no refusal', () => {
  const ids = refreshOnBothKeys()
  status('disconnected')
  expect(metricsView()!.refresh).toEqual({ requestId: null, state: 'idle', error: null })
  status('connected')
  expect(refreshState()).toEqual(REFRESH_IDLE)
  expect(refreshAlerts()).toEqual([])
  // The released waits do not come back: their late results change nothing, and Refresh can be clicked again.
  refreshResult(ids.main, OK)
  refreshResult(ids.worktree, OK, WORKTREE)
  expect(refreshState()).toEqual(REFRESH_IDLE)
  click(refresh())
  expect(refreshes()).toHaveLength(3)
})

// ---- the new key's own view keeps its data ------------------------------------------------------

test('F2: Refresh refused under the worktree key; the discovery rekeys the page onto the idle main-checkout view → the main checkout shows its own state: Refresh enabled with no alert', () => {
  visitMain()
  openWorktree()
  const requestId = refreshAtWorktree()
  refreshResult(requestId, refused(E2), WORKTREE)
  expect(refreshAlerts()).toEqual([E2])
  discover()
  expectMoved()
  expect(refreshState()).toEqual(REFRESH_IDLE)
  expect(refreshAlerts()).toEqual([])
  // A new Refresh at the main checkout is a new wait.
  click(refresh())
  expect(refreshes()).toHaveLength(2)
  expect(lastRefresh()!.teamPath).toBe(TEAM)
})

test("F2: Refresh refused at the main checkout and pending under the worktree key; the discovery merges the views → Refresh waits, and the main checkout's earlier refusal does not return after the result", () => {
  visitMain()
  go(MAIN)
  click(refresh())
  refreshResult(lastRefresh()!.requestId, refused(E1))
  expect(refreshAlerts()).toEqual([E1])
  go(elsewhere)
  openWorktree()
  const requestId = refreshAtWorktree()
  discover()
  expectMoved()
  // The moved wait took the entry, as a new click would have.
  expect(metricsView()!.refresh).toEqual(waiting(requestId))
  expect(refreshState()).toEqual(REFRESHING)
  expect(refreshAlerts()).toEqual([])
  refreshResult(requestId, OK, WORKTREE)
  expect(refreshState()).toEqual(REFRESH_IDLE)
  expect(refreshAlerts()).toEqual([])
})

// ---- command slots ----------------------------------------------------------------------------

test('F2: Record pending under the worktree key; the discovery rekeys the page onto an existing main-checkout view → Record reads "Working…" again until its result', () => {
  visitMain()
  openWorktree()
  typeInto(byTestId('experiments'), 'Title', 'Model trial')
  submit(byTestId('experiment-record'))
  const command = lastCommand()
  expect(command).toMatchObject({ type: 'process-experiment', action: 'record', teamPath: WORKTREE })
  discover()
  expectMoved()
  // The form shown belongs to the main checkout's view; the slot that moved into it is still owed.
  expect(metricsView()!.commands['experiment:new']).toMatchObject({ commandId: command.commandId, busy: true, origin: 'record' })
  expectWorking(byTestId('experiments'))
  expect(commands()).toHaveLength(1)
  reply(command, undefined, WORKTREE)
  expect(buttonState(byTestId('experiment-record'))).toEqual(plain('Record'))
  expect(metricsView()!.commands['experiment:new']).toBeUndefined()
})

interface Commands { main: Command; worktree: Command }
interface SlotStep { which: 'main' | 'worktree'; refusal?: string }
const slotStep = (which: 'main' | 'worktree', refusal?: string): SlotStep => ({ which, refusal })

/** Save waits at the main checkout and under the worktree key; the discovery then merges the views. */
function saveOnBothKeys(): Commands {
  visitMain()
  go(MAIN)
  const main = saveWith('Europe/Berlin')
  go(elsewhere)
  openWorktree()
  const worktree = saveWith('Europe/Berlin')
  expect(worktree.commandId).not.toBe(main.commandId)
  discover()
  expectMoved()
  // The slot keeps both commands, the main checkout's first; the form shown (the main checkout's) reads it.
  const owed = (command: Command) => ({ commandId: command.commandId, payload: expect.any(String), busy: true, error: null, origin: 'save' })
  expect(metricsView()!.commands.settings).toEqual({ ...owed(main), also: [owed(worktree)] })
  expectWorking(byTestId('workflow-settings'))
  expect(timeZone().props.disabled).toBe(true)
  return { main, worktree }
}
/** Settle both commands in this order; the form stays closed until the second. Returns the alerts shown at the end. */
function settleSlot(ids: Commands, first: SlotStep, second: SlotStep): string[] {
  const settle = (at: SlotStep) => reply(at.which === 'main' ? ids.main : ids.worktree, at.refusal, at.which === 'main' ? TEAM : WORKTREE)
  settle(first)
  // One settled: the other is still owed, so Save keeps its label and the form shows no refusal yet.
  expectWorking(byTestId('workflow-settings'))
  expect(saveAlerts()).toEqual([])
  settle(second)
  expect(buttonState(save())).toEqual(plain('Save'))
  expect(timeZone().props.disabled).toBe(false)
  return saveAlerts()
}

test("F2: Save waits at the main checkout and under the worktree key; the discovery merges the views; the worktree key's is answered ok, then the main checkout's is refused E1 → E1 shows under the form", () => {
  expect(settleSlot(saveOnBothKeys(), slotStep('worktree'), slotStep('main', E1))).toEqual([E1])
})
test("F2: Save waits at the main checkout and under the worktree key; the discovery merges the views; the main checkout's is refused E1, then the worktree key's is answered ok → E1 shows under the form", () => {
  expect(settleSlot(saveOnBothKeys(), slotStep('main', E1), slotStep('worktree'))).toEqual([E1])
})
test("F2: Save waits at the main checkout and under the worktree key; the discovery merges the views; the worktree key's is refused E2, then the main checkout's is answered ok → E2 shows under the form", () => {
  expect(settleSlot(saveOnBothKeys(), slotStep('worktree', E2), slotStep('main'))).toEqual([E2])
})
test("F2: Save waits at the main checkout and under the worktree key; the discovery merges the views; both are answered ok → Save is enabled with no alert", () => {
  expect(settleSlot(saveOnBothKeys(), slotStep('worktree'), slotStep('main'))).toEqual([])
})
test("F2: Save waits at the main checkout and under the worktree key; the discovery merges the views; both are refused, the worktree key's last → E2 shows under the form", () => {
  expect(settleSlot(saveOnBothKeys(), slotStep('main', E1), slotStep('worktree', E2))).toEqual([E2])
})
test("F2: Save waits at the main checkout and under the worktree key; the discovery merges the views; both are refused, the main checkout's last → E1 shows under the form", () => {
  expect(settleSlot(saveOnBothKeys(), slotStep('worktree', E2), slotStep('main', E1))).toEqual([E1])
})

// A command that already settled is not settled again: its result, arriving twice, settles nothing, and the other command stays owed.
test("F2: Save waits at the main checkout and under the worktree key; the discovery merges the views; the worktree key's is answered ok and the same result arrives again → Save still waits, and the main checkout's own result alone opens the form", () => {
  const ids = saveOnBothKeys()
  reply(ids.worktree, undefined, WORKTREE)
  expectWorking(byTestId('workflow-settings'))
  reply(ids.worktree, undefined, WORKTREE)
  expectWorking(byTestId('workflow-settings'))
  expect(saveAlerts()).toEqual([])
  reply(ids.main)
  expect(buttonState(save())).toEqual(plain('Save'))
  expect(saveAlerts()).toEqual([])
})

test('F2: Save refused under the worktree key; the discovery rekeys the page onto an existing main-checkout view → the form shows its own state: Save enabled with no refusal', () => {
  visitMain()
  openWorktree()
  const command = saveWith('Europe/Berlin')
  reply(command, E2, WORKTREE)
  expect(saveAlerts()).toEqual([E2])
  discover()
  expectMoved()
  // The refusal described the dropped view's data: it does not travel onto the existing view's form.
  expect(metricsView()!.commands.settings).toBeUndefined()
  expect(buttonState(save())).toEqual(plain('Save'))
  expect(saveAlerts()).toEqual([])
  // A new Save at the main checkout is a new command.
  saveWith('Europe/Berlin')
  expect(lastCommand()!.commandId).not.toBe(command.commandId)
})

/** Save settled at the main checkout (`after`), then Save pending under the worktree key; the discovery then merges the views. */
function settledThenMoved(after: (main: Command) => void): Commands {
  visitMain()
  go(MAIN)
  const main = saveWith('Europe/Berlin')
  after(main)
  go(elsewhere)
  openWorktree()
  const worktree = saveWith('Europe/Berlin')
  discover()
  expectMoved()
  return { main, worktree }
}

test("F2: Save refused at the main checkout and pending under the worktree key; the discovery merges the views → Save waits, and the main checkout's earlier refusal does not return after the result", () => {
  const ids = settledThenMoved(main => {
    reply(main, E1)
    expect(saveAlerts()).toEqual([E1])
  })
  // The moved command took the slot, as a new click would have: the main checkout's refusal left it.
  expect(metricsView()!.commands.settings).toMatchObject({ commandId: ids.worktree.commandId, busy: true, origin: 'save' })
  expect(metricsView()!.commands.settings!.also).toBeUndefined()
  expectWorking(byTestId('workflow-settings'))
  expect(saveAlerts()).toEqual([])
  reply(ids.worktree, undefined, WORKTREE)
  expect(buttonState(save())).toEqual(plain('Save'))
  expect(saveAlerts()).toEqual([])
  expect(metricsView()!.commands.settings).toBeUndefined()
})

test("F2: Save refused at the main checkout and pending under the worktree key; the discovery merges the views; the worktree key's is refused E2 → E2 alone shows under the form", () => {
  const ids = settledThenMoved(main => {
    reply(main, E1)
    expect(saveAlerts()).toEqual([E1])
  })
  reply(ids.worktree, E2, WORKTREE)
  expect(buttonState(save())).toEqual(plain('Save'))
  expect(saveAlerts()).toEqual([E2])
  expect(metricsView()!.commands.settings).toMatchObject({ commandId: ids.worktree.commandId, busy: false, error: E2 })
  expect(metricsView()!.commands.settings!.also).toBeUndefined()
})

test("F2: Save released at the main checkout by a lost connection and pending under the worktree key; the discovery merges the views; the worktree key's is answered ok → Save is enabled with no refusal, and a new Save replays the main checkout's command id", () => {
  const ids = settledThenMoved(() => {
    status('disconnected')
    status('connected')
    expect(buttonState(save())).toEqual(plain('Save'))
    expect(saveAlerts()).toEqual([])
  })
  expectWorking(byTestId('workflow-settings'))
  expect(saveAlerts()).toEqual([])
  reply(ids.worktree, undefined, WORKTREE)
  expect(buttonState(save())).toEqual(plain('Save'))
  expect(saveAlerts()).toEqual([])
  // The main checkout's released command stays in the slot with its id, so a resend replays it.
  expect(metricsView()!.commands.settings).toMatchObject({ commandId: ids.main.commandId, busy: false, error: null })
  expect(saveWith('Europe/Berlin').commandId).toBe(ids.main.commandId)
})

// @covers: team-command-feedback › A lost connection releases pending controls › Reconnect releases a pending control
test("F2: Save waits at the main checkout and under the worktree key and the views are merged; the connection drops and returns → Save is enabled with no refusal, and a new Save replays the main checkout's command id", () => {
  const ids = saveOnBothKeys()
  status('disconnected')
  // Both owed commands are released; the slot keeps the main checkout's id, the first one owed.
  expect(metricsView()!.commands.settings).toMatchObject({ commandId: ids.main.commandId, busy: false, error: null })
  status('connected')
  expect(buttonState(save())).toEqual(plain('Save'))
  expect(timeZone().props.disabled).toBe(false)
  expect(saveAlerts()).toEqual([])
  // The lost results settle nothing: the form shown is the main checkout's (it mounted again with that view's
  // settings), and a Save of the same payload reuses the command id the main checkout's sent.
  const resent = saveWith('Europe/Berlin')
  expect(commands()).toHaveLength(3)
  expect(resent.commandId).toBe(ids.main.commandId)
})
