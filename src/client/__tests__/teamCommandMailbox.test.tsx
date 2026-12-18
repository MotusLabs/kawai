// team-pending-feedback table C, rows C1–C11 and C15 (design.md D1): a
// mailbox command's pending, held, refused and released states, driven by
// server frames through the real protocol router into `teamCommandStore`.
// C1, C3 and C4 render `MailboxActions` in Conversations › Delivery (the
// production host); the other rows mount one message's controls in every
// rendering from the real stores (`Renderings`). Rows C12–C20 are in
// teamCommandRelease.test.tsx.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { ClientMessage } from '@shared/types'
import type { MessageState } from '@shared/team'
import ConversationsView from '../components/team/ConversationsView'
import { useTeamWorkspaceStore } from '../stores/teamWorkspaceStore'
import { mailboxTarget, useTeamCommandStore } from '../stores/teamCommandStore'
import type { MailboxEntry } from '../stores/mailboxRenderings'
import {
  TEAM, buttonState, click, createRouterHarness, deliveryFrame, deliveryItem, listPush, mailboxSends, message, mountRenderings,
  okResult, openRenderings, refusedResult, renderingAlert, renderingButtons, resetCommandStores, textOf, todayFrame,
} from './support/teamCommandHarness'

let h: ReturnType<typeof createRouterHarness>
let sent: ClientMessage[]
let renderer: TestRenderer.ReactTestRenderer | null

beforeEach(() => { resetCommandStores(); useTeamWorkspaceStore.setState({ views: {} }); h = createRouterHarness(); sent = []; renderer = null })
afterEach(() => { if (renderer) act(() => renderer!.unmount()) })

const requestIdOf = (index = -1) => mailboxSends(sent).at(index)!.requestId!

describe('Delivery through the real router (production host)', () => {
  function mountDelivery() {
    act(() => {
      useTeamWorkspaceStore.getState().open(TEAM)
      renderer = TestRenderer.create(<ConversationsView teamKey={TEAM} sub="delivery" selectedId={undefined}
        sendMessage={next => { sent.push(next) }} connected connectionEpoch={0} sessions={[]} groups={[{ id: 'devs', label: 'Devs' }]} navigate={() => {}} />)
    })
    h.push(deliveryFrame([message('m', 'dead')]))
  }
  /** Delivery with M queued; a user expands its collapsed non-action sections. */
  function mountQueued() {
    mountDelivery()
    h.push(deliveryFrame([message('m', 'queued')]))
    for (const toggle of renderer!.root.findAll(node => node.type === 'button' && String(node.props['data-testid']).startsWith('mailbox-section-toggle-')
      && node.props['aria-expanded'] === false)) act(() => { toggle.props.onClick() })
  }
  const deliveryButton = (id: string) => buttonState(renderer!.root.findByProps({ 'data-testid': id, type: 'button' }))
  const alerts = () => renderer!.root.findAll(node => node.type === 'p' && node.props.role === 'alert').map(textOf)

  // @covers: team-command-feedback › A Team command control shows its request in flight › A click marks the control pending
  test('C1: none or idle, M dead: click Retry sends one frame with a fresh correlation id; Retry disabled, busy, "Retrying…"; Discard disabled, not busy', () => {
    mountDelivery()
    act(() => { renderer!.root.findByProps({ 'data-testid': 'mailbox-retry', type: 'button' }).props.onClick() })
    expect(mailboxSends(sent)).toEqual([{ type: 'team-mailbox-retry', teamPath: TEAM, messageId: 'm', requestId: expect.any(String) }])
    expect((useTeamCommandStore.getState().entries[mailboxTarget(TEAM, 'm')] as MailboxEntry | undefined)?.records.at(-1)?.requestId).toBe(requestIdOf())
    expect(deliveryButton('mailbox-retry')).toEqual({ label: 'Retrying…', disabled: true, busy: true })
    expect(deliveryButton('mailbox-discard')).toEqual({ label: 'Discard', disabled: true, busy: false })
    // A second message's command gets its own fresh id.
    h.push(deliveryFrame([message('m', 'dead'), message('n', 'dead')]))
    act(() => { renderer!.root.findAll(node => node.props['data-testid'] === 'mailbox-retry' && node.type === 'button')[1]!.props.onClick() })
    expect(new Set(mailboxSends(sent).map(next => next.requestId)).size).toBe(2)
  })

  // @covers: team-command-feedback › A settled success holds until its target changes › A result before the data holds the old controls
  test('C3: pending Retry (id R), Delivery still shows M dead: result R ok holds Retry "Retried" and Discard plain, all disabled, nothing busy, no alert', () => {
    mountDelivery()
    act(() => { renderer!.root.findByProps({ 'data-testid': 'mailbox-retry', type: 'button' }).props.onClick() })
    h.push(okResult(requestIdOf()))
    expect(deliveryButton('mailbox-retry')).toEqual({ label: 'Retried', disabled: true, busy: false })
    expect(deliveryButton('mailbox-discard')).toEqual({ label: 'Discard', disabled: true, busy: false })
    expect(alerts()).toEqual([])
    // Clicking either held control sends no frame and shows no alert.
    act(() => { renderer!.root.findByProps({ 'data-testid': 'mailbox-retry', type: 'button' }).props.onClick() })
    act(() => { renderer!.root.findByProps({ 'data-testid': 'mailbox-discard', type: 'button' }).props.onClick() })
    expect(mailboxSends(sent)).toHaveLength(1)
    expect(alerts()).toEqual([])
  })

  test('C4: pending Retry (id R), M still dead: result R ok:false E re-enables Retry and Discard and the alert reads E', () => {
    mountDelivery()
    act(() => { renderer!.root.findByProps({ 'data-testid': 'mailbox-retry', type: 'button' }).props.onClick() })
    h.push(refusedResult(requestIdOf(), 'Cannot retry: the recipient session no longer exists'))
    expect(deliveryButton('mailbox-retry')).toEqual({ label: 'Retry', disabled: false, busy: false })
    expect(deliveryButton('mailbox-discard')).toEqual({ label: 'Discard', disabled: false, busy: false })
    expect(alerts()).toEqual(['Refused: Cannot retry: the recipient session no longer exists'])
    // The refusal came from the result alone, never the error banner.
    expect(h.transientErrors).toEqual([])
  })

  // @covers: team-command-feedback › Refusals come from the correlated result and show inline › A refusal shows inline
  test('Cancel refused: pending Cancel on queued M, its own result ok:false E re-enables Cancel and the alert under it reads E', () => {
    mountQueued()
    act(() => { renderer!.root.findByProps({ 'data-testid': 'mailbox-cancel', type: 'button' }).props.onClick() })
    expect(mailboxSends(sent)).toEqual([{ type: 'team-mailbox-cancel', teamPath: TEAM, messageId: 'm', requestId: expect.any(String) }])
    expect(deliveryButton('mailbox-cancel')).toEqual({ label: 'Cancelling…', disabled: true, busy: true })
    h.push(refusedResult(requestIdOf(), 'Message is already delivered', 'cancel'))
    expect(deliveryButton('mailbox-cancel')).toEqual({ label: 'Cancel', disabled: false, busy: false })
    expect(alerts()).toEqual(['Refused: Message is already delivered'])
    expect(h.transientErrors).toEqual([])
  })

  // @covers: team-command-feedback › Refusals come from the correlated result and show inline › An untagged error is not a refusal
  test('Cancel and an untagged error: pending Cancel on queued M stays "Cancelling…" and busy, with no refusal', () => {
    mountQueued()
    act(() => { renderer!.root.findByProps({ 'data-testid': 'mailbox-cancel', type: 'button' }).props.onClick() })
    h.push({ type: 'error', message: 'Message state changed; this action is no longer available' })
    expect(deliveryButton('mailbox-cancel')).toEqual({ label: 'Cancelling…', disabled: true, busy: true })
    expect(alerts()).toEqual([])
  })
})

describe('table C through the router, every rendering mounted', () => {
  beforeEach(() => {
    openRenderings()
    h.push(deliveryFrame([message('m', 'dead')]))
    renderer = mountRenderings('m', sent)
  })
  const delivery = () => renderingButtons(renderer!.root, 'delivery')

  // @covers: team-command-feedback › A Team command control shows its request in flight › A second activation while pending sends nothing
  test('C2: pending: the click handler runs again: no frame, state unchanged', () => {
    click(renderer!.root, 'delivery', 'mailbox-retry')
    const before = useTeamCommandStore.getState().entries[mailboxTarget(TEAM, 'm')]
    click(renderer!.root, 'delivery', 'mailbox-retry')
    click(renderer!.root, 'delivery', 'mailbox-discard')
    expect(mailboxSends(sent)).toHaveLength(1)
    expect(useTeamCommandStore.getState().entries[mailboxTarget(TEAM, 'm')]).toBe(before!)
    expect(useTeamCommandStore.getState().beginMailbox(TEAM, 'm', 'retry', 'delivery')).toBeNull()
    expect(delivery()['mailbox-retry']).toEqual({ label: 'Retrying…', disabled: true, busy: true })
  })

  // @covers: team-command-feedback › A Team command control shows its request in flight › A result for another request leaves the control pending
  test('C5: pending (id R): a result R′ ≠ R of any outcome leaves it unchanged', () => {
    click(renderer!.root, 'delivery', 'mailbox-retry')
    h.push(okResult('other-id'), refusedResult('other-id', 'nope'))
    expect(delivery()['mailbox-retry']).toEqual({ label: 'Retrying…', disabled: true, busy: true })
    expect(renderingAlert(renderer!.root, 'delivery')).toBeNull()
  })

  // @covers: team-command-feedback › A settled success holds until its target changes › A later refusal does not replace the success
  test('C6: a result or refusal for a held / released id, or any ok:false from an older id, is ignored', () => {
    click(renderer!.root, 'delivery', 'mailbox-retry')
    const first = requestIdOf()
    h.push(okResult(first))
    h.push(refusedResult(first, 'late refusal'), okResult(first))
    expect(delivery()['mailbox-retry']).toEqual({ label: 'Retried', disabled: true, busy: false })
    expect(renderingAlert(renderer!.root, 'delivery')).toBeNull()
    // Released by Delivery's next snapshot (M dead again): the released controls stay as they are.
    h.push(deliveryFrame([message('m', 'dead')]))
    h.push(refusedResult(first, 'late refusal'))
    expect(delivery()['mailbox-retry']).toEqual({ label: 'Retry', disabled: false, busy: false })
    expect(renderingAlert(renderer!.root, 'delivery')).toBeNull()
    // A new command: a refusal from the older id neither settles it nor shows.
    click(renderer!.root, 'delivery', 'mailbox-discard')
    h.push(refusedResult(first, 'older refusal', 'retry'))
    expect(delivery()['mailbox-discard']).toEqual({ label: 'Discarding…', disabled: true, busy: true })
    expect(renderingAlert(renderer!.root, 'delivery')).toBeNull()
  })

  test('C8: pending: an untagged error frame leaves it unchanged with no alert', () => {
    click(renderer!.root, 'delivery', 'mailbox-retry')
    h.push({ type: 'error', message: 'Message state changed; this action is no longer available' })
    expect(delivery()['mailbox-retry']).toEqual({ label: 'Retrying…', disabled: true, busy: true })
    expect(renderingAlert(renderer!.root, 'delivery')).toBeNull()
  })

  // @covers: team-command-feedback › A lost connection releases pending controls › Reconnect releases a pending control
  test('C9: pending: the connection drops and reconnects: idle, normal eligibility, no alert', () => {
    click(renderer!.root, 'delivery', 'mailbox-discard')
    h.reconnect()
    expect(delivery()).toEqual({
      'mailbox-retry': { label: 'Retry', disabled: false, busy: false },
      'mailbox-discard': { label: 'Discard', disabled: false, busy: false },
    })
    expect(renderingAlert(renderer!.root, 'delivery')).toBeNull()
  })

  // @covers: team-command-feedback › A lost connection releases pending controls › Reconnect keeps a held success until the data
  test('C10: success held in Delivery: reconnect with the re-open snapshot held keeps it held; the applied snapshot releases to current controls', () => {
    click(renderer!.root, 'delivery', 'mailbox-retry')
    h.push(okResult(requestIdOf()))
    h.reconnect()
    expect(delivery()['mailbox-retry']).toEqual({ label: 'Retried', disabled: true, busy: false })
    h.push(deliveryFrame([message('m', 'queued')]))
    expect(delivery()).toEqual({ 'mailbox-cancel': { label: 'Cancel', disabled: false, busy: false } })
  })

  // @covers: team-command-feedback › Refusals come from the correlated result and show inline › A new click clears the refusal
  test('C11: refused: a click clears the alert and is as C1', () => {
    click(renderer!.root, 'delivery', 'mailbox-retry')
    h.push(refusedResult(requestIdOf(), 'E'))
    expect(renderingAlert(renderer!.root, 'delivery')).toBe('Refused: E')
    click(renderer!.root, 'delivery', 'mailbox-retry')
    expect(renderingAlert(renderer!.root, 'delivery')).toBeNull()
    expect(mailboxSends(sent)).toHaveLength(2)
    expect(requestIdOf(-1)).not.toBe(requestIdOf(0))
    expect(delivery()).toEqual({
      'mailbox-retry': { label: 'Retrying…', disabled: true, busy: true },
      'mailbox-discard': { label: 'Discard', disabled: true, busy: false },
    })
  })

  test('C15: pending Retry: only the visible siblings are disabled, with no pending label (Hand off too when M is parked)', () => {
    click(renderer!.root, 'delivery', 'mailbox-retry')
    expect(delivery()['mailbox-discard']).toEqual({ label: 'Discard', disabled: true, busy: false })
    // A parked message: Cancel pending, Hand off (a target typed) disabled with its plain label.
    h.reconnect()
    h.push(deliveryFrame([message('m', 'parked')]))
    const target = renderer!.root.findByProps({ 'data-rendering': 'delivery' }).findByProps({ 'aria-label': 'Hand off target' })
    act(() => { target.props.onChange({ target: { value: 'devs' } }) })
    expect(delivery()['hand-off']).toEqual({ label: 'Hand off', disabled: false, busy: false })
    click(renderer!.root, 'delivery', 'mailbox-cancel')
    expect(delivery()).toEqual({
      'hand-off': { label: 'Hand off', disabled: true, busy: false },
      'mailbox-cancel': { label: 'Cancelling…', disabled: true, busy: true },
    })
  })

  test('the Threads list push for another row does not count as an observation of M', () => {
    h.push({ type: 'team-messages-snapshot', teamPath: TEAM, teamId: 'team', filters: {}, messages: [message('m', 'dead')], nextCursor: null, directory: [], tasks: [], threadSizes: {} })
    click(renderer!.root, 'threads-list', 'mailbox-retry')
    h.push(okResult(requestIdOf()))
    h.push(listPush([message('other', 'delivered')]))
    expect(renderingButtons(renderer!.root, 'threads-list')['mailbox-retry']).toEqual({ label: 'Retried', disabled: true, busy: false })
  })
})

describe('V2: each mailbox control\'s labels, disabled and aria-busy (D8)', () => {
  /** One control's plain, pending (disabled, busy) and done labels, then plain again after fresh data. */
  function labels(rendering: 'delivery' | 'today', state: MessageState, button: string, [plain, pending, done]: [string, string, string]): void {
    openRenderings()
    const frame = () => rendering === 'today' ? todayFrame([deliveryItem('m')]) : deliveryFrame([message('m', state)])
    h.push(frame())
    renderer = mountRenderings('m', sent)
    const shown = () => renderingButtons(renderer!.root, rendering)[button]
    expect(shown()).toEqual({ label: plain, disabled: false, busy: false })
    click(renderer.root, rendering, button)
    expect(shown()).toEqual({ label: pending, disabled: true, busy: true })
    h.push(okResult(requestIdOf()))
    expect(shown()).toEqual({ label: done, disabled: true, busy: false })
    h.push(frame())
    expect(shown()).toEqual({ label: plain, disabled: false, busy: false })
  }
  test('delivery Cancel: "Cancelling…" disabled and busy while pending, "Cancelled" while done, "Cancel" after', () =>
    labels('delivery', 'queued', 'mailbox-cancel', ['Cancel', 'Cancelling…', 'Cancelled']))
  test('delivery Retry: "Retrying…" disabled and busy while pending, "Retried" while done, "Retry" after', () =>
    labels('delivery', 'dead', 'mailbox-retry', ['Retry', 'Retrying…', 'Retried']))
  test('delivery Discard: "Discarding…" disabled and busy while pending, "Discarded" while done, "Discard" after', () =>
    labels('delivery', 'dead', 'mailbox-discard', ['Discard', 'Discarding…', 'Discarded']))
  test('today Retry: "Retrying…" disabled and busy while pending, "Retried" while done, "Retry" after', () =>
    labels('today', 'uncertain', 'mailbox-retry', ['Retry', 'Retrying…', 'Retried']))
  test('today Discard: "Discarding…" disabled and busy while pending, "Discarded" while done, "Discard" after', () =>
    labels('today', 'uncertain', 'mailbox-discard', ['Discard', 'Discarding…', 'Discarded']))
})
