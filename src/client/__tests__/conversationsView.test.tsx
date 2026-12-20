// Conversations (team-workspace-redesign D6, CV1–CV3): every thread message
// shows its delivery state in words; a held or dead-lettered message in a
// thread offers the Mailbox's own actions — the one `MailboxActions`
// component the Delivery rows render — which send the Mailbox's existing
// command (with its request id) and show its correlated refusal inline
// (team-pending-feedback D1, through the real router); **Delivery issues** keeps only the
// threads holding a held, dead-lettered, or uncertain message.
import { afterEach, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { ClientMessage, ServerMessage } from '@shared/types'
import type { MessageState, TeamMessage } from '@shared/team'
import ConversationsView from '../components/team/ConversationsView'
import MailboxActions, { mailboxCommandsFor } from '../components/team/MailboxActions'
import { deliveryLabel, hasDeliveryIssue } from '../components/team/deliveryState'
import { useTeamMessageStore } from '../stores/teamMessageStore'
import { useTeamMailboxStore } from '../stores/teamMailboxStore'
import { useTeamCommandStore } from '../stores/teamCommandStore'
import { useTeamWorkspaceStore } from '../stores/teamWorkspaceStore'
import { createRouterHarness, resetCommandStores } from './support/teamCommandHarness'
import type { ConversationSubView, TeamLocation } from '../utils/teamLocation'

afterEach(() => {
  resetCommandStores()
  useTeamWorkspaceStore.setState({ views: {} })
})

const message = (id: string, state: MessageState, extra: Partial<TeamMessage> = {}): TeamMessage => ({
  id, teamId: 'team', toKind: 'group', toId: 'devs', fromKind: 'agent', fromSession: 'lead', fromGroup: 'leads',
  originPath: '/repo', priority: 'normal', tags: [], threadId: id, inReplyTo: null, hop: 1,
  body: `Body ${id}`, state, claimedBy: state === 'uncertain' ? 'dev' : null, claimedAt: null, deliverAt: null,
  createdAt: '2026-10-13T10:00:00.000Z', pushedAt: null, deliveredAt: null, reason: null,
  possibleDuplicate: false, attachThread: false, taskId: null, taskRevision: null, claimCommit: null,
  parkedUntil: null, parkCount: 0, resumeMessageId: null, handoff: null, excludedProfile: null,
  ...extra,
})
/** The answer to the open the mounted view sent: the server echoes its id (D7b). */
const snapshot = (messages: TeamMessage[]): Extract<ServerMessage, { type: 'team-messages-snapshot' }> => ({
  type: 'team-messages-snapshot', teamPath: 'dev', teamId: 'team', filters: {},
  messages, nextCursor: null, directory: [], tasks: [], threadSizes: {},
  requestId: useTeamMessageStore.getState().views.dev?.openRequestId ?? undefined,
})
const textOf = (node: TestRenderer.ReactTestInstance | string): string =>
  typeof node === 'string' ? node : node.children.map(textOf).join('')

function mount(sub: ConversationSubView, sent: ClientMessage[], navigated: TeamLocation[] = []) {
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => {
    useTeamWorkspaceStore.getState().open('dev')
    renderer = TestRenderer.create(<ConversationsView teamKey="dev" sub={sub} selectedId={undefined}
      sendMessage={next => sent.push(next)} connected connectionEpoch={0}
      sessions={[]} groups={[{ id: 'devs', label: 'Devs' }]} navigate={location => navigated.push(location)} />)
  })
  return renderer
}
const threadIds = (renderer: TestRenderer.ReactTestRenderer) =>
  renderer.root.findAllByProps({ 'data-testid': 'thread-row' }).map(row => row.props['data-thread-id'])

/** The rows whose `MailboxActions` (the one shared component) renders buttons. */
const withButtons = (renderer: TestRenderer.ReactTestRenderer) => renderer.root.findAllByType(MailboxActions)
  .filter(node => node.findAllByProps({ 'data-testid': 'mailbox-actions' }).length > 0).map(node => node.props.row.id as string)

const STATES: MessageState[] = ['queued', 'claimed', 'spawning', 'awaiting-request', 'delivered', 'uncertain', 'dead', 'parked', 'forwarded', 'cancelled', 'discarded']

test('CV1: each thread message shows its delivery state as text', () => {
  const sent: ClientMessage[] = []
  const renderer = mount('threads', sent)
  act(() => { useTeamMessageStore.getState().applySnapshot(snapshot(STATES.map(state => message(`m-${state}`, state)))) })
  const shown = renderer.root.findAllByProps({ 'data-testid': 'message-delivery' })
  expect(shown).toHaveLength(STATES.length)
  for (const node of shown) {
    const text = textOf(node)
    expect(text).toBe(deliveryLabel(node.props['data-state']))
    // Words, never the raw enum of a state whose name is not already a word.
    expect(text).not.toMatch(/^(queued|claimed|spawning|awaiting-request|dead|parked)$/)
  }
  expect(deliveryLabel('dead')).toBe('Dead letter')
  expect(deliveryLabel('delivered')).toBe('Delivered')
  expect(deliveryLabel('queued')).toBe('Pending')
  expect(deliveryLabel('uncertain')).toBe('Uncertain')
  act(() => renderer.unmount())
})

// @covers: team-workspace › Conversations holds threads and delivery operations › Retry from the thread
test('CV2: Retry and Discard on a held message in a thread send the Mailbox’s existing command, and a refusal renders inline', () => {
  const sent: ClientMessage[] = []
  const router = createRouterHarness()
  const renderer = mount('threads', sent)
  act(() => { useTeamMessageStore.getState().applySnapshot(snapshot([message('held', 'uncertain'), message('fine', 'delivered')])) })
  // The thread renders the Delivery rows' own component, not a copy.
  expect(withButtons(renderer)).toEqual(['held'])
  act(() => { renderer.root.findByProps({ 'data-testid': 'mailbox-retry', type: 'button' }).props.onClick() })
  const commands = sent.filter(next => next.type.startsWith('team-mailbox-'))
  expect(commands).toEqual([{ type: 'team-mailbox-retry', teamPath: 'dev', messageId: 'held', requestId: expect.any(String) }])
  // Its correlated refusal shows under the buttons.
  const requestId = (commands[0] as { requestId: string }).requestId
  router.push({ type: 'team-mailbox-result', teamPath: 'dev', requestId, messageId: 'held', action: 'retry', ok: false, error: 'Message held is no longer uncertain' })
  expect(textOf(renderer.root.findByProps({ 'data-testid': 'today-refusal' }))).toContain('no longer uncertain')
  // The retried delivery comes back marked as a possible duplicate.
  act(() => { useTeamMessageStore.getState().applySnapshot(snapshot([message('held', 'delivered', { possibleDuplicate: true }), message('fine', 'delivered')])) })
  expect(renderer.root.findAllByProps({ 'data-testid': 'message-possible-duplicate' })).toHaveLength(1)
  expect(renderer.root.findAllByType(MailboxActions).filter(node => node.props.row.id === 'held')
    .flatMap(node => node.findAllByProps({ 'data-testid': 'mailbox-retry' }))).toHaveLength(0)
  act(() => renderer.unmount())

  // Discard on a dead letter sends the Mailbox's discard.
  const discarded: ClientMessage[] = []
  const again = mount('threads', discarded)
  act(() => { useTeamMessageStore.getState().applySnapshot(snapshot([message('dead', 'dead')])) })
  act(() => { again.root.findByProps({ 'data-testid': 'mailbox-discard', type: 'button' }).props.onClick() })
  expect(discarded.filter(next => next.type.startsWith('team-mailbox-'))).toEqual([{ type: 'team-mailbox-discard', teamPath: 'dev', messageId: 'dead', requestId: expect.any(String) }])
  act(() => again.unmount())
})

// @covers: team-workspace › Conversations holds threads and delivery operations › Delivery retains all operations and routing
test('CV2: Delivery renders the same MailboxActions on its rows, through the real mailbox store', () => {
  const sent: ClientMessage[] = []
  const renderer = mount('delivery', sent)
  expect(sent).toContainEqual({ type: 'team-mailbox-open', teamPath: 'dev' })
  act(() => {
    useTeamMailboxStore.getState().apply({ type: 'team-mailbox-snapshot', teamPath: 'dev', teamId: 'team',
      messages: [message('d1', 'dead'), message('p1', 'parked')] })
  })
  expect(withButtons(renderer).sort()).toEqual(['d1', 'p1'])
  act(() => { renderer.root.findAllByProps({ 'data-testid': 'mailbox-retry', type: 'button' })[0]!.props.onClick() })
  expect(sent.at(-1)).toEqual({ type: 'team-mailbox-retry', teamPath: 'dev', messageId: 'd1', requestId: expect.any(String) })
  act(() => renderer.unmount())
  expect(sent.at(-1)).toEqual({ type: 'team-mailbox-close', teamPath: 'dev' })
})

test('a parked message in a thread offers the Mailbox’s Hand off and Cancel', () => {
  const sent: ClientMessage[] = []
  const renderer = mount('threads', sent)
  act(() => { useTeamMessageStore.getState().applySnapshot(snapshot([message('p', 'parked')])) })
  const handOff = renderer.root.findByProps({ 'data-testid': 'parked-hand-off' })
  act(() => { handOff.findByProps({ 'aria-label': 'Hand off target' }).props.onChange({ target: { value: 'devs' } }) })
  act(() => { handOff.findByType('button').props.onClick() })
  expect(sent.at(-1)).toEqual({ type: 'team-mailbox-hand-off', teamPath: 'dev', messageId: 'p', requestId: expect.any(String), target: { kind: 'group', id: 'devs' } })
  // Hand off is pending on the message's target; the connection drop releases it, then Cancel sends.
  act(() => { useTeamCommandStore.getState().dropPending() })
  act(() => { renderer.root.findByProps({ 'data-testid': 'mailbox-cancel', type: 'button' }).props.onClick() })
  expect(sent.at(-1)).toEqual({ type: 'team-mailbox-cancel', teamPath: 'dev', messageId: 'p', requestId: expect.any(String) })
  act(() => renderer.unmount())
})

test('the Mailbox commands follow the message state', () => {
  expect(mailboxCommandsFor('queued')).toEqual(['team-mailbox-cancel'])
  expect(mailboxCommandsFor('parked')).toEqual(['team-mailbox-cancel'])
  expect(mailboxCommandsFor('awaiting-request')).toEqual(['team-mailbox-cancel'])
  expect(mailboxCommandsFor('dead')).toEqual(['team-mailbox-retry', 'team-mailbox-discard'])
  expect(mailboxCommandsFor('uncertain')).toEqual(['team-mailbox-retry', 'team-mailbox-discard'])
  for (const state of ['claimed', 'spawning', 'delivered', 'forwarded', 'cancelled', 'discarded'] as const) expect(mailboxCommandsFor(state)).toEqual([])
})

// @covers: team-workspace › Conversations holds threads and delivery operations › Delivery issues filter
test('CV3: Delivery issues keeps only threads with a held, dead-lettered, or uncertain message', () => {
  const sent: ClientMessage[] = []
  const renderer = mount('threads', sent)
  // Six threads, one holding a dead letter; a queued-only thread is pending, not an issue.
  act(() => {
    useTeamMessageStore.getState().applySnapshot(snapshot([
      message('t1', 'delivered'), message('t2', 'queued'), message('t3', 'claimed'),
      message('t4', 'dead'), message('t5', 'cancelled'), message('t6', 'awaiting-request'),
    ]))
  })
  expect(threadIds(renderer).sort()).toEqual(['t1', 't2', 't3', 't4', 't5', 't6'])
  const toggle = () => renderer.root.findByProps({ 'data-testid': 'messages-delivery-issues' })
  expect(toggle().props['aria-pressed']).toBe(false)
  act(() => { toggle().props.onClick() })
  expect(toggle().props['aria-pressed']).toBe(true)
  expect(threadIds(renderer)).toEqual(['t4'])
  // The filter is kept with the team's view state.
  expect(useTeamWorkspaceStore.getState().views.dev?.tabs.messages.filters.deliveryIssues).toBe(true)
  act(() => { toggle().props.onClick() })
  expect(threadIds(renderer)).toHaveLength(6)
  act(() => renderer.unmount())
})

test('CV3: the issue states are held, dead-lettered, and uncertain only', () => {
  for (const state of STATES) {
    expect(hasDeliveryIssue([{ state }])).toBe(state === 'parked' || state === 'dead' || state === 'uncertain')
  }
})

test('the sub-view switch navigates to the other sub-view', () => {
  const navigated: TeamLocation[] = []
  const renderer = mount('threads', [], navigated)
  act(() => { renderer.root.findByProps({ 'data-testid': 'conversations-sub-delivery' }).props.onClick() })
  expect(navigated).toEqual([{ teamKey: 'dev', tab: 'conversations', sub: 'delivery' }])
  act(() => renderer.unmount())
})

// @covers: team-workspace › Conversations holds threads and delivery operations › Delivery sections lead with actions
test('Delivery leads with Held for review, expanded, while Queued (2) and Scheduled (3) start collapsed', () => {
  const sent: ClientMessage[] = []
  const renderer = mount('delivery', sent)
  const later = new Date(Date.now() + 3_600_000).toISOString()
  act(() => {
    useTeamMailboxStore.getState().apply({ type: 'team-mailbox-snapshot', teamPath: 'dev', teamId: 'team', messages: [
      message('held', 'uncertain'), message('q1', 'queued'), message('q2', 'queued'),
      message('s1', 'queued', { deliverAt: later }), message('s2', 'queued', { deliverAt: later }), message('s3', 'queued', { deliverAt: later }),
    ] })
  })
  const sections = renderer.root.findAll(node => typeof node.type === 'string' && node.props['data-mailbox-section'] !== undefined)
    .map(node => node.props['data-mailbox-section'] as string)
  expect(sections[0]).toBe('Held for review')
  const toggle = (key: string) => renderer.root.findByProps({ 'data-testid': `mailbox-section-toggle-${key}` })
  const count = (key: string) => textOf(renderer.root.findByProps({ 'data-testid': `mailbox-section-count-${key}` }))
  expect(toggle('Held for review').props['aria-expanded']).toBe(true)
  expect([toggle('Queued').props['aria-expanded'], toggle('Scheduled').props['aria-expanded']]).toEqual([false, false])
  expect([count('Queued'), count('Scheduled')]).toEqual(['2 messages', '3 messages'])
  expect(withButtons(renderer)).toEqual(['held'])
  const actions = renderer.root.findByProps({ 'data-testid': 'mailbox-actions' })
  expect(actions.findAll(node => typeof node.type === 'string' && node.type === 'button').map(node => textOf(node))).toEqual(['Retry', 'Discard'])
  act(() => renderer.unmount())
})
