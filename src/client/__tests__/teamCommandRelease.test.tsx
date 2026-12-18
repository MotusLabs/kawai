// team-pending-feedback table C, rows C7, C12–C14 and C16–C20 (design.md
// D1, "Success", "Earlier successes", "Refusals"): how each rendering of one
// message releases a held success — at the result when its data since the
// click showed the transition or removal, else at its first observation of
// the message after the result — in both orders of result and data, per
// rendering, and never by a frame that leaves the message untouched. Frames go
// through the real protocol router; every rendering is mounted at once from
// its own store, twice over: the harness's `Renderings`, and the real row
// renderers (OW2, `support/realHosts.tsx`: Delivery's `TeamMailboxView` rows,
// `TeamMessagesView`'s list rows and selected-thread detail, and Today's
// `DeliveryControl` in `TodayView` from accepted workspace frames).
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { ClientMessage, ServerMessage } from '@shared/types'
import type { TeamMessage } from '@shared/team'
import {
  attentionFrame, click, createRouterHarness, deliveryFrame, deliveryItem, listFrame, listPush,
  mailboxSends, message, mountRenderings, okResult, openRenderings, refusedResult, renderingAlert, renderingButtons,
  resetCommandStores, scopeToMessage, threadFrame, todayFrame, type ButtonState, type Rendering,
} from './support/teamCommandHarness'
import { mountRealHosts } from './support/realHosts'

const HOSTS = [
  { name: 'harness renderings', mount: mountRenderings },
  { name: 'real row renderers (OW2)', mount: mountRealHosts },
]

let h: ReturnType<typeof createRouterHarness>
let sent: ClientMessage[]
let renderer: TestRenderer.ReactTestRenderer | null

beforeEach(() => { resetCommandStores(); h = createRouterHarness(); sent = []; renderer = null; openRenderings() })
afterEach(() => { if (renderer) act(() => renderer!.unmount()) })

const lastId = () => mailboxSends(sent).at(-1)!.requestId!
const buttons = (rendering: Parameters<typeof renderingButtons>[1]) => renderingButtons(renderer!.root, rendering)
const PLAIN = { disabled: false, busy: false }
const HELD_RETRY = {
  'mailbox-retry': { label: 'Retried', disabled: true, busy: false },
  'mailbox-discard': { label: 'Discard', disabled: true, busy: false },
}
const FRESH_DEAD = {
  'mailbox-retry': { label: 'Retry', ...PLAIN },
  'mailbox-discard': { label: 'Discard', ...PLAIN },
}

for (const host of HOSTS) describe(host.name, () => {
  // @covers: team-command-feedback › A settled success holds until its target changes › The next snapshot releases the control
  test('C7: Retry on dead M in Delivery, result R ok first: held until the Delivery snapshot; at it Cancel is enabled (M queued) / the row is gone (M omitted)', () => {
    for (const next of ['queued', 'omitted'] as const) {
      resetCommandStores(); openRenderings(); sent = []
      h.push(deliveryFrame([message('m', 'dead')]))
      renderer = host.mount('m', sent)
      click(renderer.root, 'delivery', 'mailbox-retry')
      h.push(okResult(lastId()))
      expect(buttons('delivery')).toEqual(HELD_RETRY)
      h.push(deliveryFrame(next === 'queued' ? [message('m', 'queued')] : []))
      expect(buttons('delivery')).toEqual(next === 'queued' ? { 'mailbox-cancel': { label: 'Cancel', ...PLAIN } } : {})
      act(() => renderer!.unmount()); renderer = null
    }
  })

  // @covers: team-command-feedback › Mailbox commands answer with a correlated result › A snapshot before the result keeps the control pending
  test('C12: pending Retry on dead M; before R Delivery applies (a) M queued, (b) M removed, (c) M uncertain; then result R ok', () => {
    const cases: { name: string; rows: TeamMessage[]; pending: Record<string, { label: string; disabled: boolean; busy: boolean }>; atResult: Record<string, { label: string; disabled: boolean; busy: boolean }> }[] = [
      { name: 'a', rows: [message('m', 'queued')], pending: { 'mailbox-cancel': { label: 'Cancel', disabled: true, busy: false } },
        atResult: { 'mailbox-cancel': { label: 'Cancel', ...PLAIN } } },
      { name: 'b', rows: [], pending: {}, atResult: {} },
      { name: 'c', rows: [message('m', 'uncertain')],
        pending: { 'mailbox-retry': { label: 'Retrying…', disabled: true, busy: true }, 'mailbox-discard': { label: 'Discard', disabled: true, busy: false } },
        atResult: HELD_RETRY },
    ]
    for (const row of cases) {
      resetCommandStores(); openRenderings(); sent = []
      h.push(deliveryFrame([message('m', 'dead')]))
      renderer = host.mount('m', sent)
      click(renderer.root, 'delivery', 'mailbox-retry')
      h.push(deliveryFrame(row.rows))
      expect([row.name, buttons('delivery')]).toEqual([row.name, row.pending])
      h.push(okResult(lastId()))
      expect([row.name, buttons('delivery')]).toEqual([row.name, row.atResult])
      expect(renderingAlert(renderer.root, 'delivery')).toBeNull()
      if (row.name === 'c') {
        // (c) stays held until an observation after R.
        h.push(deliveryFrame([message('m', 'uncertain')]))
        expect(buttons('delivery')).toEqual(FRESH_DEAD)
      }
      act(() => renderer!.unmount()); renderer = null
    }
  })

  // @covers: team-command-feedback › A settled success holds until its target changes › A message dead again shows fresh controls
  test('C13: Retry ok held on stale dead M (no observation since the click): the first applicable frame after R shows M dead again: released, Retry and Discard enabled with plain labels', () => {
    h.push(deliveryFrame([message('m', 'dead')]))
    renderer = host.mount('m', sent)
    click(renderer.root, 'delivery', 'mailbox-retry')
    h.push(okResult(lastId()))
    expect(buttons('delivery')).toEqual(HELD_RETRY)
    h.push(deliveryFrame([message('m', 'dead')]))
    expect(buttons('delivery')).toEqual(FRESH_DEAD)
  })

  test('C14: refused (fromState s): an observation of M after the result in s keeps the alert, in s′ ≠ s or without M clears it; an untouched frame keeps it', () => {
    // The list's data for M lags (uncertain) while Delivery shows the click's state (dead): an untouched
    // frame counted as an observation would clear the list's alert, since uncertain ≠ fromState.
    h.push(deliveryFrame([message('m', 'dead')]), listFrame([message('m', 'uncertain'), message('other', 'dead')]))
    renderer = host.mount('m', sent)
    click(renderer.root, 'delivery', 'mailbox-retry')
    h.push(refusedResult(lastId(), 'E'))
    expect(renderingAlert(renderer.root, 'delivery')).toBe('Refused: E')
    expect(renderingAlert(renderer.root, 'threads-list')).toBe('Refused: E')
    // A frame that leaves M untouched (a push of another row) keeps the list's alert.
    h.push(listPush([message('other', 'uncertain')]))
    expect(renderingAlert(renderer.root, 'threads-list')).toBe('Refused: E')
    // Delivery observes M still dead: kept.
    h.push(deliveryFrame([message('m', 'dead')]))
    expect(renderingAlert(renderer.root, 'delivery')).toBe('Refused: E')
    // Delivery observes M uncertain: cleared there only, and latched when M returns to dead.
    h.push(deliveryFrame([message('m', 'uncertain')]))
    expect(renderingAlert(renderer.root, 'delivery')).toBeNull()
    expect(renderingAlert(renderer.root, 'threads-list')).toBe('Refused: E')
    h.push(deliveryFrame([message('m', 'dead')]))
    expect(renderingAlert(renderer.root, 'delivery')).toBeNull()
    // The list observes the message gone (a fresh first page without it): cleared, and latched
    // when M returns in the click's state.
    h.push(listFrame([message('other', 'dead')]))
    expect(renderingAlert(renderer.root, 'threads-list')).toBeNull()
    h.push(listFrame([message('m', 'dead'), message('other', 'dead')]))
    expect(renderingAlert(renderer.root, 'threads-list')).toBeNull()
    // Delivery likewise: a snapshot without M clears its alert for good. A fresh refusal shows first.
    click(renderer.root, 'delivery', 'mailbox-retry')
    h.push(refusedResult(lastId(), 'E2'))
    expect(renderingAlert(renderer.root, 'delivery')).toBe('Refused: E2')
    h.push(deliveryFrame([]))
    h.push(deliveryFrame([message('m', 'dead')]))
    expect(renderingAlert(renderer.root, 'delivery')).toBeNull()
  })

  test('C16: pending; unmount; the result arrives; mount again with (a) stale data: held done label as C3; (b) data already showing the transition: current controls enabled', () => {
    h.push(deliveryFrame([message('m', 'dead')]))
    renderer = host.mount('m', sent)
    click(renderer.root, 'delivery', 'mailbox-retry')
    act(() => renderer!.unmount()); renderer = null
    h.push(okResult(lastId()))
    renderer = host.mount('m', sent)
    expect(buttons('delivery')).toEqual(HELD_RETRY)
    act(() => renderer!.unmount()); renderer = null
    // (b): the snapshot showing the transition applied while unmounted.
    resetCommandStores(); openRenderings(); sent = []
    h.push(deliveryFrame([message('m', 'dead')]))
    renderer = host.mount('m', sent)
    click(renderer.root, 'delivery', 'mailbox-retry')
    act(() => renderer!.unmount()); renderer = null
    h.push(okResult(lastId()), deliveryFrame([message('m', 'queued')]))
    renderer = host.mount('m', sent)
    if (host.mount === mountRealHosts) {
      // The real Delivery view disables its rows while it reloads, until the open's reply snapshot.
      expect(buttons('delivery')).toEqual({ 'mailbox-cancel': { label: 'Cancel', disabled: true, busy: false } })
      h.push(deliveryFrame([message('m', 'queued')]))
    }
    expect(buttons('delivery')).toEqual({ 'mailbox-cancel': { label: 'Cancel', ...PLAIN } })
  })

  // @covers: team-command-feedback › A settled success holds until its target changes › A message dead again in Threads shows fresh controls
  test('C17: Retry from Threads, list and detail both showing dead M: (a) a list push after R releases the list only; (b) a detail replacement after R releases the detail only; (c) a push for another row only holds both', () => {
    const start = () => {
      resetCommandStores(); openRenderings(); sent = []
      h.push(listFrame([message('m', 'dead'), message('other', 'dead')]), threadFrame([message('m', 'dead')]))
      renderer = host.mount('m', sent)
      click(renderer.root, 'threads-list', 'mailbox-retry')
      h.push(okResult(lastId()))
      expect(buttons('threads-list')).toEqual(HELD_RETRY)
      expect(buttons('threads-detail')).toEqual(HELD_RETRY)
    }
    start()
    h.push(listPush([message('m', 'dead')]))
    expect(buttons('threads-list')).toEqual(FRESH_DEAD)
    expect(buttons('threads-detail')).toEqual(HELD_RETRY)
    act(() => renderer!.unmount())
    start()
    h.push(threadFrame([message('m', 'dead')]))
    expect(buttons('threads-detail')).toEqual(FRESH_DEAD)
    expect(buttons('threads-list')).toEqual(HELD_RETRY)
    act(() => renderer!.unmount())
    start()
    h.push(listPush([message('other', 'uncertain')]))
    expect(buttons('threads-list')).toEqual(HELD_RETRY)
    expect(buttons('threads-detail')).toEqual(HELD_RETRY)
  })

  // @covers: team-command-feedback › A settled success holds until its target changes › A delivery item that returns to Today shows fresh controls
  test('C18: Retry from Today on uncertain M: (a) the first full frame after R omits M: item gone; (b) it still shows M: released; (c) later a fresh full frame shows M uncertain again: enabled; (d) an attention-only frame: no change', () => {
    const start = () => {
      resetCommandStores(); openRenderings(); sent = []
      h.push(todayFrame([deliveryItem('m')]))
      renderer = host.mount('m', sent)
      click(renderer.root, 'today', 'mailbox-retry')
      expect(mailboxSends(sent).at(-1)?.type).toBe('team-mailbox-retry')
      h.push(okResult(lastId()))
      expect(buttons('today')['mailbox-retry']).toEqual({ label: 'Retried', disabled: true, busy: false })
    }
    start()
    // (d) attention-only (even omitting M) changes nothing.
    h.push(attentionFrame([]))
    expect(buttons('today')['mailbox-retry']).toEqual({ label: 'Retried', disabled: true, busy: false })
    // (a) then (c).
    h.push(todayFrame([]))
    expect(buttons('today')).toEqual({})
    h.push(todayFrame([deliveryItem('m')]))
    expect(buttons('today')['mailbox-retry']).toEqual({ label: 'Retry', ...PLAIN })
    expect(buttons('today')['mailbox-discard']).toEqual({ label: 'Discard', ...PLAIN })
    act(() => renderer!.unmount())
    // (b) a coalesced full frame still showing M releases.
    start()
    h.push(todayFrame([deliveryItem('m')]))
    expect(buttons('today')['mailbox-retry']).toEqual({ label: 'Retry', ...PLAIN })
    expect(buttons('today')['mailbox-discard']).toEqual({ label: 'Discard', ...PLAIN })
  })

  // @covers: team-command-feedback › A settled success holds until its target changes › Another view's release does not unlock a stale view
  test('C19: success held in Delivery (stale) and released in Threads: (a) a Threads frame or another team\'s Delivery frame keeps Delivery held; (b) a new command from Threads keeps Delivery held for the old success; (c) Delivery\'s snapshot after R releases it', () => {
    h.push(deliveryFrame([message('m', 'dead')]), listFrame([message('m', 'dead')]))
    renderer = host.mount('m', sent)
    click(renderer.root, 'delivery', 'mailbox-retry')
    h.push(okResult(lastId()))
    h.push(listPush([message('m', 'dead')]))
    expect(buttons('threads-list')).toEqual(FRESH_DEAD)
    // (a)
    h.push(listFrame([message('m', 'dead')]), deliveryFrame([message('m', 'queued')], 'other-team'))
    expect(buttons('delivery')).toEqual(HELD_RETRY)
    // (b) a new command from Threads, refused: Delivery still holds the old success with no alert.
    click(renderer.root, 'threads-list', 'mailbox-discard')
    expect(mailboxSends(sent)).toHaveLength(2)
    h.push(refusedResult(lastId(), 'stale', 'discard'))
    expect(buttons('delivery')).toEqual(HELD_RETRY)
    expect(renderingAlert(renderer.root, 'delivery')).toBeNull()
    expect(renderingAlert(renderer.root, 'threads-list')).toBe('Refused: stale')
    // A stale Delivery handler sends nothing while its success is held.
    click(renderer.root, 'delivery', 'mailbox-retry')
    expect(mailboxSends(sent)).toHaveLength(2)
    // (c)
    h.push(deliveryFrame([message('m', 'dead')]))
    expect(buttons('delivery')).toEqual(FRESH_DEAD)
  })

  // @covers: team-command-feedback › A Team command control shows its request in flight › A row that changes before the result keeps the guard
  // @covers: team-command-feedback › A settled success holds until its target changes › Data before the result releases at the result
  test('C20: Retry pending from Threads (id R); a push showing M queued arrives before R: plain disabled Cancel; at R Cancel enabled with no further frame; the old Retry handler sends nothing', () => {
    h.push(listFrame([message('m', 'dead')]))
    renderer = host.mount('m', sent)
    const oldRetry = scopeToMessage(renderer!.root, 'threads-list')!.findByProps({ 'data-testid': 'mailbox-retry', type: 'button' }).props.onClick as () => void
    act(() => oldRetry())
    h.push(listPush([message('m', 'queued')]))
    expect(buttons('threads-list')).toEqual({ 'mailbox-cancel': { label: 'Cancel', disabled: true, busy: false } })
    h.push(okResult(lastId()))
    expect(buttons('threads-list')).toEqual({ 'mailbox-cancel': { label: 'Cancel', ...PLAIN } })
    act(() => oldRetry())
    expect(mailboxSends(sent)).toHaveLength(1)
  })

  test('both orders of result and data in every rendering: Retry held or pending until the transition (Today: the item\'s removal), then fresh controls', () => {
    const transition: Record<Rendering, () => ServerMessage> = {
      delivery: () => deliveryFrame([message('m', 'queued')]),
      'threads-list': () => listPush([message('m', 'queued')]),
      'threads-detail': () => threadFrame([message('m', 'queued')]),
      today: () => todayFrame([]),
    }
    const after = (rendering: Rendering): Record<string, ButtonState> => rendering === 'today' ? {} : { 'mailbox-cancel': { label: 'Cancel', ...PLAIN } }
    for (const rendering of ['delivery', 'threads-list', 'threads-detail', 'today'] as const) {
      for (const order of ['data first', 'result first'] as const) {
        resetCommandStores(); openRenderings(); sent = []
        const start = rendering === 'today' ? 'uncertain' : 'dead'
        h.push(deliveryFrame([message('m', start)]), listFrame([message('m', start)]), threadFrame([message('m', start)]),
          todayFrame(rendering === 'today' ? [deliveryItem('m')] : []))
        renderer = host.mount('m', sent)
        click(renderer.root, rendering, 'mailbox-retry')
        const label = [rendering, order]
        if (order === 'data first') {
          h.push(transition[rendering]())
          const pending: Record<string, ButtonState> = rendering === 'today' ? {} : { 'mailbox-cancel': { label: 'Cancel', disabled: true, busy: false } }
          expect([...label, buttons(rendering)]).toEqual([...label, pending])
          h.push(okResult(lastId()))
        } else {
          h.push(okResult(lastId()))
          const held: Record<string, ButtonState> = rendering === 'today'
            ? { ...HELD_RETRY, 'hand-off': { label: 'Hand off', disabled: true, busy: false } } : HELD_RETRY
          expect([...label, buttons(rendering)]).toEqual([...label, held])
          h.push(transition[rendering]())
        }
        expect([...label, buttons(rendering)]).toEqual([...label, after(rendering)])
        expect([...label, renderingAlert(renderer.root, rendering)]).toEqual([...label, null])
        if (rendering === 'today') {
          // The item returns: its controls are fresh in either order.
          h.push(todayFrame([deliveryItem('m')]))
          const { 'mailbox-retry': retry, 'mailbox-discard': discard } = buttons('today')
          expect([...label, { 'mailbox-retry': retry, 'mailbox-discard': discard }]).toEqual([...label, FRESH_DEAD])
        }
        expect(mailboxSends(sent)).toHaveLength(1)
        act(() => renderer!.unmount()); renderer = null
      }
    }
  })
})
