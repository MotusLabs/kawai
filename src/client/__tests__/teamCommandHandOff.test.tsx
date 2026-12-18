// team-pending-feedback D3, table H rows H1–H5: hand-off results kept per
// team and message, a refusal never replacing a stored success; Hand off's
// pending and done labels through the message's command target; and the
// Checkpoint 1 advisories (note-212fb698): Hand off's early release needs
// the rendering to have shown M parked, a rekey moves the command state with
// the views, and a correlated hand-off refusal follows D1's visibility rule.
// Frames go through the real protocol router.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { ClientMessage, ServerMessage } from '@shared/types'
import MailboxActions from '../components/team/MailboxActions'
import { useTeamMailboxStore } from '../stores/teamMailboxStore'
import { rekeyTeamViewsForTests } from '../stores/teamViewMigration'
import {
  TEAM, buttonState, click, findButton, createRouterHarness, deliveryFrame, deliveryItem, listFrame, listPush, mailboxSends, message,
  mountRenderings, okResult, openRenderings, refusedResult, renderingAlert, renderingButtons, resetCommandStores, textOf, todayFrame,
  type ButtonState,
} from './support/teamCommandHarness'

let h: ReturnType<typeof createRouterHarness>
let sent: ClientMessage[]
let renderer: TestRenderer.ReactTestRenderer | null

beforeEach(() => { resetCommandStores(); h = createRouterHarness(); sent = []; renderer = null; openRenderings() })
afterEach(() => { if (renderer) act(() => renderer!.unmount()) })

const handOffResult = (messageId: string, ok: boolean, requestId?: string, teamPath = TEAM): ServerMessage => ok
  ? { type: 'team-mailbox-hand-off-result', teamPath, messageId, ok: true, forwardedId: `fwd-${messageId}`, ...(requestId ? { requestId } : {}) }
  : { type: 'team-mailbox-hand-off-result', teamPath, messageId, ok: false, error: `E for ${messageId}`, ...(requestId ? { requestId } : {}) }

/** What a rendering's hand-off form shows: "Handed off", its alert, or nothing. */
function handOffShown(rendering: 'delivery' | 'today'): { done: boolean; alert: string | null } {
  const form = renderer!.root.findByProps({ 'data-rendering': rendering }).findByProps({ 'data-testid': 'parked-hand-off' })
  const done = form.findAll(node => node.type === 'p' && node.props.role === 'status').map(textOf)
  const alerts = form.findAll(node => node.type === 'p' && node.props.role === 'alert').map(textOf)
  return { done: done.includes('Handed off'), alert: alerts[0] ?? null }
}
const typeTarget = (rendering: 'delivery' | 'today', value = 'devs') => act(() => {
  renderer!.root.findByProps({ 'data-rendering': rendering }).findByProps({ 'aria-label': 'Hand off target' }).props.onChange({ target: { value } })
})
const handOffButton = (rendering: 'delivery' | 'today') =>
  buttonState(findButton(renderer!.root.findByProps({ 'data-rendering': rendering }).findByProps({ 'data-testid': 'parked-hand-off' }), 'hand-off')!)

type HRow = { stored: 'none' | 'ok' | 'refused'; applied: 'ok' | 'refused'; requestId?: string; done: boolean; alert: string | null }
/** One table H row: the stored result for M, then the applied one, then what Delivery's hand-off form shows. */
function hRow(row: HRow): void {
  h.push(deliveryFrame([message('m', 'parked')]))
  renderer = mountRenderings('m', sent)
  if (row.stored !== 'none') h.push(handOffResult('m', row.stored === 'ok'))
  h.push(handOffResult('m', row.applied === 'ok', row.requestId))
  expect(handOffShown('delivery')).toEqual({ done: row.done, alert: row.alert })
}

test('H1: none stored, ok:true applied: "Handed off"', () => hRow({ stored: 'none', applied: 'ok', done: true, alert: null }))
test('H2: none stored, ok:false E applied: E shown', () => hRow({ stored: 'none', applied: 'refused', done: false, alert: 'E for m' }))
// @covers: team-command-feedback › Hand off echoes its request and keeps an earlier success › A later refusal keeps the success
test('H3: ok:true stored, ok:false E applied: "Handed off" stays, E not shown', () => hRow({ stored: 'ok', applied: 'refused', done: true, alert: null }))
test('H3 (keyed): ok:true stored, a correlated ok:false for another request id: "Handed off" stays, no alert', () =>
  hRow({ stored: 'ok', applied: 'refused', requestId: 'some-other-id', done: true, alert: null }))
// @covers: team-command-feedback › Hand off echoes its request and keeps an earlier success › A later refusal keeps the success
test('H3 (matched): ok:true stored, Hand off again after the release, and its own correlated ok:false E: "Handed off" stays, E not shown', () => {
  h.push(deliveryFrame([message('m', 'parked')]))
  renderer = mountRenderings('m', sent)
  typeTarget('delivery')
  click(renderer.root, 'delivery', 'hand-off')
  h.push(handOffResult('m', true, mailboxSends(sent)[0]!.requestId))
  // A full replacement still showing M parked releases the button; "Handed off" stays.
  h.push(deliveryFrame([message('m', 'parked')]))
  expect(handOffButton('delivery')).toEqual({ label: 'Hand off', disabled: false, busy: false })
  click(renderer.root, 'delivery', 'hand-off')
  expect(mailboxSends(sent)).toHaveLength(2)
  h.push(handOffResult('m', false, mailboxSends(sent)[1]!.requestId))
  expect(handOffShown('delivery')).toEqual({ done: true, alert: null })
  expect(handOffButton('delivery')).toEqual({ label: 'Hand off', disabled: false, busy: false })
})
test('H4: ok:false stored, ok:true applied: "Handed off"', () => hRow({ stored: 'refused', applied: 'ok', done: true, alert: null }))

// @covers: team-command-feedback › Hand off echoes its request and keeps an earlier success › Results for different messages are independent
test('H5: ok:true for M, then ok:false E for N ≠ M: M reads "Handed off", N shows E', () => {
  h.push(deliveryFrame([message('m', 'parked'), message('n', 'parked')]))
  renderer = mountRenderings('m', sent)
  h.push(handOffResult('m', true), handOffResult('n', false))
  expect(handOffShown('delivery')).toEqual({ done: true, alert: null })
  expect(useTeamMailboxStore.getState().handOffResults[TEAM]?.n).toMatchObject({ ok: false, error: 'E for n' })
  act(() => renderer!.unmount())
  renderer = mountRenderings('n', sent)
  expect(handOffShown('delivery')).toEqual({ done: false, alert: 'E for n' })
})

test('a hand-off result is kept with Delivery closed and shows on Today\'s form', () => {
  act(() => { useTeamMailboxStore.getState().close(TEAM) })
  h.push(todayFrame([deliveryItem('m')]), handOffResult('m', true))
  renderer = mountRenderings('m', sent)
  expect(handOffShown('today')).toEqual({ done: true, alert: null })
})

// @covers: team-command-feedback › Hand off echoes its request and keeps an earlier success › A hand-off success shows inline
test('Hand off: pending "Handing off…" disabled and busy, Cancel disabled; done "Handed off" with the form\'s status; plain once released', () => {
  h.push(deliveryFrame([message('m', 'parked')]))
  renderer = mountRenderings('m', sent)
  typeTarget('delivery')
  click(renderer.root, 'delivery', 'hand-off')
  expect(sent.filter(next => next.type === 'team-mailbox-hand-off')).toEqual([{ type: 'team-mailbox-hand-off', teamPath: TEAM, messageId: 'm', requestId: expect.any(String), target: { kind: 'group', id: 'devs' } }])
  expect(handOffButton('delivery')).toEqual({ label: 'Handing off…', disabled: true, busy: true })
  expect(renderingButtons(renderer.root, 'delivery')['mailbox-cancel']).toEqual({ label: 'Cancel', disabled: true, busy: false })
  h.push(handOffResult('m', true, mailboxSends(sent)[0]!.requestId))
  expect(handOffButton('delivery')).toEqual({ label: 'Handed off', disabled: true, busy: false })
  expect(handOffShown('delivery')).toEqual({ done: true, alert: null })
  // Released by Delivery's next snapshot still showing M parked (no transition observed before the result).
  h.push(deliveryFrame([message('m', 'parked')]))
  expect(handOffButton('delivery')).toEqual({ label: 'Hand off', disabled: false, busy: false })
})

test('advisory 1: Today hands off uncertain M; a Threads push of the same uncertain M before the result does not release Threads early', () => {
  h.push(todayFrame([deliveryItem('m')]), listFrame([message('m', 'uncertain')]))
  renderer = mountRenderings('m', sent)
  typeTarget('today')
  click(renderer.root, 'today', 'hand-off')
  h.push(listPush([message('m', 'uncertain')]))
  h.push(handOffResult('m', true, mailboxSends(sent)[0]!.requestId))
  // Threads never showed M parked: uncertain is not the hand-off's transition there; it stays held.
  expect(renderingButtons(renderer.root, 'threads-list')).toEqual({
    'mailbox-retry': { label: 'Retry', disabled: true, busy: false },
    'mailbox-discard': { label: 'Discard', disabled: true, busy: false },
  })
  h.push(listPush([message('m', 'uncertain')]))
  expect(renderingButtons(renderer.root, 'threads-list')['mailbox-retry']).toEqual({ label: 'Retry', disabled: false, busy: false })
})

test('advisory 2: a rekey while a Retry is in flight moves its entry, observations and hand-off results to the new key', () => {
  act(() => { useTeamMailboxStore.getState().open('wt') })
  h.push(deliveryFrame([message('m', 'dead')], 'wt'), handOffResult('m', true, undefined, 'wt'))
  const local: ClientMessage[] = []
  let old!: TestRenderer.ReactTestRenderer
  act(() => {
    old = TestRenderer.create(<MailboxActions teamPath="wt" row={message('m', 'dead')} sendMessage={next => { local.push(next) }}
      disabled={false} groups={[]} rendering="delivery" />)
  })
  act(() => { old.root.findByProps({ 'data-testid': 'mailbox-retry', type: 'button' }).props.onClick() })
  act(() => old.unmount())
  act(() => { useTeamMailboxStore.getState().close(TEAM); rekeyTeamViewsForTests('wt', TEAM) })
  renderer = mountRenderings('m', sent)
  expect(renderingButtons(renderer.root, 'delivery')['mailbox-retry']).toEqual({ label: 'Retrying…', disabled: true, busy: true })
  // The result names the old key; it settles by id and the held success shows under the new key.
  h.push(okResult(mailboxSends(local)[0]!.requestId!, 'retry'))
  expect(renderingButtons(renderer.root, 'delivery')['mailbox-retry']).toEqual({ label: 'Retried', disabled: true, busy: false })
  expect(useTeamMailboxStore.getState().handOffResults[TEAM]?.m?.ok).toBe(true)
})

test('rekey collision: a Retry in flight under the old key keeps its pending entry over a stale refusal under the new key; a success held on either side stays held until the kept data shows M after its result; a stored hand-off success wins', () => {
  type Case = { name: string; canonical: 'refused' | 'held'; moved: 'pending' | 'refused'; movedDataFirst?: boolean; expected: ButtonState }
  const cases: Case[] = [
    { name: 'stale refusal, Retry in flight', canonical: 'refused', moved: 'pending', expected: { label: 'Retrying…', disabled: true, busy: true } },
    // Delivery keeps the moved view, replaced after the canonical success: D1 releases it there.
    { name: 'held success, moved data after its result, newer refusal', canonical: 'held', moved: 'refused', expected: { label: 'Retry', disabled: false, busy: false } },
    { name: 'held success, moved data before its result, newer refusal', canonical: 'held', moved: 'refused', movedDataFirst: true, expected: { label: 'Retried', disabled: true, busy: false } },
  ]
  for (const row of cases) {
    resetCommandStores(); openRenderings(); sent = []
    // Under the canonical key: a Retry on dead M, refused or held (no canonical data for M since its result).
    h.push(deliveryFrame([message('m', 'dead')]))
    renderer = mountRenderings('m', sent)
    click(renderer.root, 'delivery', 'mailbox-retry')
    if (row.movedDataFirst) {
      act(() => { useTeamMailboxStore.getState().open('wt') })
      h.push(deliveryFrame([message('m', 'dead')], 'wt'))
    }
    h.push(row.canonical === 'refused' ? refusedResult(mailboxSends(sent)[0]!.requestId!, 'stale') : okResult(mailboxSends(sent)[0]!.requestId!))
    h.push(handOffResult('m', false, 'old-hand-off'))
    act(() => renderer!.unmount()); renderer = null
    act(() => { useTeamMailboxStore.getState().close(TEAM) })
    // Under the unresolved worktree key: M opened, a Retry sent, its hand-off success stored.
    act(() => { useTeamMailboxStore.getState().open('wt') })
    if (!row.movedDataFirst) h.push(deliveryFrame([message('m', 'dead')], 'wt'))
    h.push(handOffResult('m', true, undefined, 'wt'))
    const local: ClientMessage[] = []
    let old!: TestRenderer.ReactTestRenderer
    act(() => {
      old = TestRenderer.create(<MailboxActions teamPath="wt" row={message('m', 'dead')} sendMessage={next => { local.push(next) }}
        disabled={false} groups={[]} rendering="delivery" />)
    })
    act(() => { old.root.findByProps({ 'data-testid': 'mailbox-retry', type: 'button' }).props.onClick() })
    if (row.moved === 'refused') h.push(refusedResult(mailboxSends(local)[0]!.requestId!, 'newer refusal'))
    act(() => old.unmount())
    // The worktree view moves to the canonical key (none is open there): Delivery's observations move with it.
    act(() => { rekeyTeamViewsForTests('wt', TEAM) })
    renderer = mountRenderings('m', sent)
    expect([row.name, renderingButtons(renderer.root, 'delivery')['mailbox-retry']]).toEqual([row.name, row.expected])
    expect([row.name, useTeamMailboxStore.getState().handOffResults[TEAM]?.m?.ok]).toEqual([row.name, true])
    if (row.moved === 'pending') {
      h.push(okResult(mailboxSends(local)[0]!.requestId!))
      expect(renderingButtons(renderer.root, 'delivery')['mailbox-retry']).toEqual({ label: 'Retried', disabled: true, busy: false })
    }
    act(() => renderer!.unmount()); renderer = null
  }
})

test('advisory 3: on Today a refused Hand off, then a successful Retry with no fresh Today data: "Retried" held and no stale alert', () => {
  h.push(todayFrame([deliveryItem('m')]))
  renderer = mountRenderings('m', sent)
  typeTarget('today')
  click(renderer.root, 'today', 'hand-off')
  h.push(handOffResult('m', false, mailboxSends(sent)[0]!.requestId))
  expect(handOffShown('today')).toEqual({ done: false, alert: 'E for m' })
  click(renderer.root, 'today', 'mailbox-retry')
  expect(handOffShown('today')).toEqual({ done: false, alert: null })
  h.push(okResult(mailboxSends(sent)[1]!.requestId!))
  expect(renderingButtons(renderer.root, 'today')['mailbox-retry']).toEqual({ label: 'Retried', disabled: true, busy: false })
  expect(handOffShown('today')).toEqual({ done: false, alert: null })
  expect(renderingAlert(renderer.root, 'today')).toBeNull()
})
