// team-pending-feedback fix round 2 (findings-8493dcb8 F4; Lead notes
// 67faa6a0 and 4e9f81fa, rule M1): a Metrics command whose outcome is
// unknown — waiting, or released by a lost connection — keeps its command id
// until its own result, wherever a team-key move put it on its slot: behind
// the view it moved onto, or behind another record's refusal. No move, drop,
// other record's result or refusal removes it. So the same payload sent again
// carries the id its first frame did, whichever key sent it first, and the
// server records one command, not a duplicate. Arming a slot with a payload
// none of its records holds is the base's re-mint: a new id takes the slot
// alone, and a record still owed stays. A refusal is presentation: it stays
// while only released records join its slot, and a moved wait takes the slot
// as a new click would. The Team page's real host is mounted
// (`support/pendingMetricsHost.tsx`): the migration runs through its real
// entry; every frame goes through the real protocol router
// (`createMessageRouter`, hazard M1).
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { closedMetricsView, useMetricsStore } from '../stores/metricsStore'
import { useTeamLocationStore } from '../hooks/useTeamLocation'
import { snapshotFrame } from './support/pendingMetricsSnapshot'
import { AT, TEAM, WORKTREE, workflow, type Command } from './support/pendingMetricsFixtures'
import {
  byTestId, buttonState, discover, elsewhere, expectWorking, find, go, insightsAt, lastCommand, metricsView, mount, plain, push, reply,
  restorePendingPage, resetPendingPage, status, submit, textOf, typeInto,
} from './support/pendingMetricsHost'

const MAIN = insightsAt(TEAM)
const WORKTREE_PAGE = insightsAt(WORKTREE)
const E_A = 'The server refused the request sent at the main checkout.'
const E_B = 'The server refused the request sent under the worktree key.'
/** Command A goes out at the main checkout, command B under the worktree key; their payloads differ. */
const A = { title: 'Model trial A', zone: 'Europe/Berlin' }
const B = { title: 'Model trial B', zone: 'America/New_York' }

beforeEach(() => { resetPendingPage() })
afterEach(() => { restorePendingPage() })

const recordButton = () => byTestId('experiment-record')
const saveButton = () => byTestId('workflow-settings-save')
const saveAlerts = () => find('workflow-settings-error').map(textOf)
/** The slot `name` of the merged view. */
const slotOf = (name: string) => metricsView()!.commands[name]
/** Record an experiment titled `title` at the page's current key: the command it sent. */
const recordWith = (title: string): Command => {
  typeInto(byTestId('experiments'), 'Title', title)
  submit(recordButton())
  const command = lastCommand()
  expect(command).toMatchObject({ type: 'process-experiment', action: 'record' })
  expectWorking(byTestId('experiments'))
  return command
}
/** Save the workflow settings with this time zone at the page's current key: the command it sent. */
const saveWith = (zone: string): Command => {
  typeInto(byTestId('workflow-settings'), 'Time zone', zone)
  submit(saveButton())
  const command = lastCommand()
  expect(command).toMatchObject({ type: 'process-workflow-settings', timeZone: zone })
  expectWorking(byTestId('workflow-settings'))
  return command
}
const recordEither = (which: 'A' | 'B') => recordWith(which === 'A' ? A.title : B.title)
const saveEither = (which: 'A' | 'B') => saveWith(which === 'A' ? A.zone : B.zone)
/** The connection drops and returns: every owed command is released, keeping its id. */
const released = () => { status('disconnected'); status('connected') }
/** The main checkout's Metrics view with the workflow snapshot shown, its settings form ready. */
const showMain = () => { mount(MAIN); push(snapshotFrame(TEAM, AT, { workflow })) }
/** The worktree key's Metrics page, after the page was mounted: the snapshot answers its open. */
const showWorktree = () => { go(WORKTREE_PAGE); push(snapshotFrame(WORKTREE, AT, { workflow })) }

type Order = 'A first' | 'B first'
interface Sent { main: Command; worktree: Command }
const STEPS: Record<Order, Array<{ at: string; which: 'A' | 'B' }>> = {
  'A first': [{ at: TEAM, which: 'A' }, { at: WORKTREE, which: 'B' }],
  'B first': [{ at: WORKTREE, which: 'B' }, { at: TEAM, which: 'A' }],
}
/**
 * `send('A')` at the main checkout and `send('B')` under the worktree key, in `order`, both
 * waiting; the discovery then merges the views — after a lost connection when `releasedFirst`.
 */
function sentOnBothKeys(order: Order, send: (which: 'A' | 'B') => Command, releasedFirst = false): Sent {
  const sent = { main: undefined, worktree: undefined } as Partial<Sent>
  STEPS[order].forEach((step, index) => {
    if (index === 0) mount(insightsAt(step.at)); else go(insightsAt(step.at))
    push(snapshotFrame(step.at, AT, { workflow }))
    sent[step.at === TEAM ? 'main' : 'worktree'] = send(step.which)
  })
  if (releasedFirst) released()
  discover()
  expect(useTeamLocationStore.getState().location).toMatchObject({ teamKey: TEAM, tab: 'insights' })
  expect(Object.keys(useMetricsStore.getState().views)).toEqual([TEAM])
  return sent as Sent
}

// ---- both keys' commands, released by a lost connection, then sent again --------------------

// @covers: team-command-feedback › A lost connection releases pending controls › Reconnect releases a pending control
test('F4: Record A at the main checkout and Record B under the worktree key (A first), both waiting; the discovery merges the views; the connection drops and returns; A is sent again unchanged and answered, then B unchanged → each frame carries its own command id', () => {
  const { main, worktree } = sentOnBothKeys('A first', recordEither)
  released()
  expect(buttonState(recordButton())).toEqual(plain('Record'))
  expect(find('experiment-record-error')).toHaveLength(0)
  const againA = recordWith(A.title)
  expect(againA).toMatchObject({ teamPath: TEAM, commandId: main.commandId })
  // The retry keeps B's released record on the slot beside it.
  expect(slotOf('experiment:new')).toMatchObject({ commandId: main.commandId, busy: true, origin: 'record', also: [{ commandId: worktree.commandId, busy: false, error: null }] })
  reply(againA)
  const againB = recordWith(B.title)
  expect(againB).toMatchObject({ teamPath: TEAM, commandId: worktree.commandId })
})

// @covers: team-command-feedback › A lost connection releases pending controls › Reconnect releases a pending control
test('F4: Record B under the worktree key and Record A at the main checkout (B first), both waiting; the discovery merges the views; the connection drops and returns; B is sent again unchanged and answered, then A unchanged → each frame carries its own command id', () => {
  const { main, worktree } = sentOnBothKeys('B first', recordEither)
  released()
  expect(buttonState(recordButton())).toEqual(plain('Record'))
  expect(find('experiment-record-error')).toHaveLength(0)
  const againB = recordWith(B.title)
  expect(againB).toMatchObject({ teamPath: TEAM, commandId: worktree.commandId })
  // B's record sits behind A's on the merged slot: the retry finds it there and keeps A's beside.
  expect(slotOf('experiment:new')).toMatchObject({ commandId: worktree.commandId, busy: true, origin: 'record', also: [{ commandId: main.commandId, busy: false, error: null }] })
  reply(againB)
  const againA = recordWith(A.title)
  expect(againA).toMatchObject({ teamPath: TEAM, commandId: main.commandId })
})

// @covers: team-command-feedback › A lost connection releases pending controls › Reconnect releases a pending control
test('F4: Record A at the main checkout and Record B under the worktree key (A first), both waiting; the connection drops and returns before the discovery merges the views; B is sent again unchanged and answered, then A unchanged → each frame carries its own command id', () => {
  const { main, worktree } = sentOnBothKeys('A first', recordEither, true)
  expect(buttonState(recordButton())).toEqual(plain('Record'))
  expect(find('experiment-record-error')).toHaveLength(0)
  // Both were released under their own keys; the move carried B's released record onto the main checkout's slot.
  const againB = recordWith(B.title)
  expect(againB).toMatchObject({ teamPath: TEAM, commandId: worktree.commandId })
  reply(againB)
  const againA = recordWith(A.title)
  expect(againA).toMatchObject({ teamPath: TEAM, commandId: main.commandId })
})

// @covers: team-command-feedback › A lost connection releases pending controls › Reconnect releases a pending control
test('F4: Record B under the worktree key and Record A at the main checkout (B first), both waiting; the connection drops and returns before the discovery merges the views; B is sent again unchanged and answered, then A unchanged → each frame carries its own command id', () => {
  const { main, worktree } = sentOnBothKeys('B first', recordEither, true)
  expect(buttonState(recordButton())).toEqual(plain('Record'))
  expect(find('experiment-record-error')).toHaveLength(0)
  const againB = recordWith(B.title)
  expect(againB).toMatchObject({ teamPath: TEAM, commandId: worktree.commandId })
  expect(slotOf('experiment:new')).toMatchObject({ commandId: worktree.commandId, busy: true, origin: 'record', also: [{ commandId: main.commandId, busy: false, error: null }] })
  reply(againB)
  const againA = recordWith(A.title)
  expect(againA).toMatchObject({ teamPath: TEAM, commandId: main.commandId })
})

// ---- a released id behind another record's refusal ---------------------------------------------

// @covers: team-command-feedback › A lost connection releases pending controls › Reconnect releases a pending control
test('F4: Save A at the main checkout is released by a lost connection; Save B is sent under the worktree key; the discovery merges the views and B is refused E_B; A is sent again unchanged → the frame carries A\'s own command id and E_B waits behind the retry', () => {
  showMain()
  const main = saveWith(A.zone)
  released()
  expect(buttonState(saveButton())).toEqual(plain('Save'))
  expect(saveAlerts()).toEqual([])
  showWorktree()
  const worktree = saveWith(B.zone)
  discover()
  expectWorking(byTestId('workflow-settings'))
  reply(worktree, E_B, WORKTREE)
  expect(saveAlerts()).toEqual([E_B])
  // B's refusal leads the slot; A's released record stays behind it with its id.
  expect(slotOf('settings')).toMatchObject({ commandId: worktree.commandId, busy: false, error: E_B, also: [{ commandId: main.commandId, busy: false, error: null }] })
  const againA = saveWith(A.zone)
  expect(againA).toMatchObject({ teamPath: TEAM, commandId: main.commandId })
  // A retry is not a re-mint: B's refusal leaves the form only while A waits, and is back after A's result.
  expect(saveAlerts()).toEqual([])
  expectWorking(byTestId('workflow-settings'))
  reply(againA)
  expect(buttonState(saveButton())).toEqual(plain('Save'))
  expect(saveAlerts()).toEqual([E_B])
  // B's own record still answers for B.
  expect(saveWith(B.zone)).toMatchObject({ teamPath: TEAM, commandId: worktree.commandId })
})

test("F4: Save B under the worktree key is released by a lost connection and Save A waits at the main checkout; the discovery merges the views and A is refused E_A; B is sent again unchanged → the frame carries B's own command id", () => {
  mount(WORKTREE_PAGE)
  push(snapshotFrame(WORKTREE, AT, { workflow }))
  const worktree = saveWith(B.zone)
  released()
  go(MAIN)
  push(snapshotFrame(TEAM, AT, { workflow }))
  const main = saveWith(A.zone)
  discover()
  expect(useTeamLocationStore.getState().location).toMatchObject({ teamKey: TEAM, tab: 'insights' })
  expectWorking(byTestId('workflow-settings'))
  reply(main, E_A)
  expect(saveAlerts()).toEqual([E_A])
  expect(slotOf('settings')).toMatchObject({ commandId: main.commandId, busy: false, error: E_A, also: [{ commandId: worktree.commandId, busy: false, error: null }] })
  const againB = saveWith(B.zone)
  expect(againB).toMatchObject({ teamPath: TEAM, commandId: worktree.commandId })
  expect(slotOf('settings')).toMatchObject({ commandId: worktree.commandId, busy: true, origin: 'save', also: [{ commandId: main.commandId, error: E_A }] })
})

// ---- a released record moves onto a view that already exists under the new key --------------

// @covers: team-command-feedback › A lost connection releases pending controls › Reconnect releases a pending control
test('F4: Save B under the worktree key is released by a lost connection before the discovery moves it onto the main checkout\'s view, which has no Save of its own; B is sent again unchanged → the frame carries B\'s own command id', () => {
  showMain()
  go(elsewhere)
  showWorktree()
  const worktree = saveWith(B.zone)
  released()
  expect(buttonState(saveButton())).toEqual(plain('Save'))
  expect(saveAlerts()).toEqual([])
  discover()
  expect(Object.keys(useMetricsStore.getState().views)).toEqual([TEAM])
  expect(buttonState(saveButton())).toEqual(plain('Save'))
  expect(saveAlerts()).toEqual([])
  expect(saveWith(B.zone)).toMatchObject({ teamPath: TEAM, commandId: worktree.commandId })
})

test('F4: Save refused E_A at the main checkout; a Save under the worktree key is released by a lost connection; the discovery merges the views → E_A stays under the form, and the worktree key\'s Save sent again carries its own command id', () => {
  showMain()
  const main = saveWith(A.zone)
  reply(main, E_A)
  expect(saveAlerts()).toEqual([E_A])
  showWorktree()
  const worktree = saveWith(B.zone)
  released()
  expect(buttonState(saveButton())).toEqual(plain('Save'))
  discover()
  expect(useTeamLocationStore.getState().location).toMatchObject({ teamKey: TEAM, tab: 'insights' })
  // Only a released record joined: the refusal the form already showed is presentation and stays.
  expect(saveAlerts()).toEqual([E_A])
  expect(slotOf('settings')).toMatchObject({ commandId: main.commandId, busy: false, error: E_A, also: [{ commandId: worktree.commandId, busy: false, error: null }] })
  const againB = saveWith(B.zone)
  expect(againB).toMatchObject({ teamPath: TEAM, commandId: worktree.commandId })
  expect(saveAlerts()).toEqual([])
  reply(againB)
  expect(saveAlerts()).toEqual([E_A])
})

// ---- a re-mint, and two records with one payload ----------------------------------------------

test('F4: Record A and Record B, released by a lost connection on the merged view; a Record of another definition is sent → a new command id takes the slot alone, as a re-mint does, and A\'s and B\'s leave it', () => {
  const { main, worktree } = sentOnBothKeys('A first', recordEither, true)
  const fresh = recordWith('Model trial C')
  expect(fresh.commandId).not.toBe(main.commandId)
  expect(fresh.commandId).not.toBe(worktree.commandId)
  expect(slotOf('experiment:new')).toMatchObject({ commandId: fresh.commandId, busy: true, origin: 'record' })
  expect(slotOf('experiment:new')!.also).toBeUndefined()
  reply(fresh)
  expect(slotOf('experiment:new')).toBeUndefined()
  // A re-entered after the re-mint is a new command too.
  expect(recordWith(A.title).commandId).not.toBe(main.commandId)
})

test('F4: the same Save is released at the main checkout by a lost connection and refused E_B under the worktree key after the discovery merges the views; it is sent again → the frame carries the released command\'s id, the one whose outcome is unknown', () => {
  showMain()
  const main = saveWith(A.zone)
  released()
  showWorktree()
  const worktree = saveWith(A.zone)
  expect(worktree.commandId).not.toBe(main.commandId)
  discover()
  reply(worktree, E_B, WORKTREE)
  expect(saveAlerts()).toEqual([E_B])
  expect(saveWith(A.zone)).toMatchObject({ teamPath: TEAM, commandId: main.commandId })
  // The retry waits alone on the form; B's refusal is not lost behind it.
  expect(saveAlerts()).toEqual([])
  expect(slotOf('settings')).toMatchObject({ commandId: main.commandId, busy: true, also: [{ commandId: worktree.commandId, error: E_B }] })
  reply(lastCommand(), E_A)
  // Two refusals on the slot: the one that settled last leads, as with two waits.
  expect(saveAlerts()).toEqual([E_A])
  expect(slotOf('settings')).toMatchObject({ commandId: main.commandId, error: E_A, also: [{ commandId: worktree.commandId, error: E_B }] })
})

// ---- the store's rule for a record still owed ------------------------------------------------
// No control arms a busy slot (its guard disables it), so both branches are read at the store.

const owed = (commandId: string, zone: string) => ({ commandId, payload: JSON.stringify({ timeZone: zone }), busy: true, error: null, origin: 'save' })

test('F4: two Saves owed on one slot; the store is asked for a third payload → a new command id leads and both owed records stay; asked again for an owed record\'s payload → that record\'s id, the other owed record still beside', () => {
  useMetricsStore.setState({ views: { [TEAM]: { ...closedMetricsView(), commands: { settings: { ...owed('cmd-a', A.zone), also: [owed('cmd-b', B.zone)] } } } } })
  const minted = useMetricsStore.getState().arm(TEAM, 'settings', { timeZone: 'Asia/Tokyo' }, 'save')
  expect(minted).not.toBe('cmd-a')
  expect(minted).not.toBe('cmd-b')
  expect(slotOf('settings')).toMatchObject({ commandId: minted, busy: true, origin: 'save', also: [{ commandId: 'cmd-a', busy: true }, { commandId: 'cmd-b', busy: true }] })
  // The record already owed keeps its id and place; nothing else leaves.
  expect(useMetricsStore.getState().arm(TEAM, 'settings', { timeZone: A.zone }, 'save')).toBe('cmd-a')
  expect(slotOf('settings')).toMatchObject({ commandId: 'cmd-a', busy: true, origin: 'save', also: [{ commandId: minted, busy: true }, { commandId: 'cmd-b', busy: true }] })
  // Each settles on its own result alone.
  useMetricsStore.getState().applyResult({ type: 'process-proposal-result', teamPath: TEAM, commandId: minted, kind: 'workflow-settings' })
  expect(slotOf('settings')).toMatchObject({ commandId: 'cmd-a', busy: true, also: [{ commandId: 'cmd-b', busy: true }] })
})
