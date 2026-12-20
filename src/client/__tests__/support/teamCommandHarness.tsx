// Test support for team-pending-feedback slice 3: server frames go through
// the real protocol router (`createMessageRouter`, hazard M1), so results
// settle `teamCommandStore` and every applied frame stamps its rendering's
// observation exactly as in production. `Renderings` mounts one message's
// controls in all four renderings at once, each reading its own store: the
// Delivery row's, the Threads list's and the selected thread's
// `MailboxActions`, and Today's `DeliveryControl` while Today's accepted
// workspace data holds the delivery item.
import type { MutableRefObject } from 'react'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { ClientMessage, ServerMessage } from '@shared/types'
import type { MessageState, TeamMessage } from '@shared/team'
import type { AttentionItem, MorningSummary, TeamWorkspaceSnapshot } from '@shared/teamWorkspace'
import { createMessageRouter } from '../../protocol/messageRouter'
import type { MessageRouterDeps } from '../../protocol/types'
import { releaseStrandedWaits } from '../../protocol/connectionWaits'
import { useTeamCommandStore } from '../../stores/teamCommandStore'
import { useTeamMailboxStore } from '../../stores/teamMailboxStore'
import { useTeamMessageStore } from '../../stores/teamMessageStore'
import { routedTeamPath } from '../../utils/teamKeyAliases'
import { useTeamWorkspaceDataStore } from '../../stores/teamWorkspaceDataStore'
import { useChatStore } from '../../stores/chatStore'
import MailboxActions from '../../components/team/MailboxActions'
import { DeliveryControl } from '../../components/team/today/TodayInlineControls'

export const TEAM = 'dev'

export function createRouterHarness() {
  const transientErrors: string[] = []
  const emptyRef = <T,>(): MutableRefObject<T> => ({ current: undefined as unknown as T })
  const deps: MessageRouterDeps = {
    getConnectionEpoch: () => 1,
    sendClient: () => {},
    setTransientError: message => { transientErrors.push(message) },
    clearTransientError: () => {},
    openSessionFormPrefilled: () => {},
    setPendingHibernatingSession: () => {},
    pendingKills: { current: new Map() },
    pendingHibernateSelection: emptyRef(),
    pendingWakeSelection: emptyRef(),
    pendingWorktreeLaunch: emptyRef(),
    pendingChangeLaunch: emptyRef(),
  }
  const route = createMessageRouter(deps)
  return {
    transientErrors,
    /** Deliver server frames through the production router. */
    push: (...frames: ServerMessage[]) => act(() => { for (const frame of frames) route(frame) }),
    /**
     * The socket dropped and came back (the app's status handler), and each
     * open Threads list sent its keyed re-open, as a mounted view's effect does (D7b).
     */
    reconnect: () => act(() => {
      releaseStrandedWaits('disconnected'); releaseStrandedWaits('connected')
      const messages = useTeamMessageStore.getState()
      for (const [teamKey, view] of Object.entries(messages.views)) if (view.open) messages.beginOpen(teamKey)
    }),
  }
}

export function resetCommandStores(): void {
  useTeamCommandStore.setState({ entries: {}, seq: 0, observed: {} })
  useTeamMailboxStore.setState({ views: {}, handOffResults: {} })
  useTeamMessageStore.setState({ views: {} })
  useTeamWorkspaceDataStore.setState({ views: {}, seen: new Set(), approvalSaves: {} })
  useChatStore.setState({ sessions: {} })
}

export const message = (id: string, state: MessageState, extra: Partial<TeamMessage> = {}): TeamMessage => ({
  id, teamId: 'team', toKind: 'group', toId: 'devs', fromKind: 'agent', fromSession: 'lead', fromGroup: 'leads',
  originPath: '/repo', priority: 'normal', tags: [], threadId: 't-1', inReplyTo: null, hop: 1,
  body: `Body ${id}`, state, claimedBy: null, claimedAt: null, deliverAt: null,
  createdAt: '2026-10-13T10:00:00.000Z', pushedAt: null, deliveredAt: null, reason: null,
  possibleDuplicate: false, attachThread: false, taskId: null, taskRevision: null, claimCommit: null,
  parkedUntil: null, parkCount: 0, resumeMessageId: null, handoff: null, excludedProfile: null,
  ...extra,
})

/** Delivery's full replacement (the server omits cancelled and discarded rows). */
export const deliveryFrame = (rows: TeamMessage[], teamPath = TEAM): ServerMessage =>
  ({ type: 'team-mailbox-snapshot', teamPath, teamId: 'team', messages: rows })
/**
 * A Threads first page: a full replacement of the list, answering the open
 * the view (under the key the frame routes to) is waiting for (D7b).
 */
export const listFrame = (rows: TeamMessage[], teamPath = TEAM): ServerMessage => {
  const views = useTeamMessageStore.getState().views
  const requestId = views[routedTeamPath(teamPath, views)]?.openRequestId ?? undefined
  return {
    type: 'team-messages-snapshot', teamPath, teamId: 'team', filters: {},
    messages: rows, nextCursor: null, directory: [], tasks: [], threadSizes: {},
    ...(requestId !== undefined ? { requestId } : {}),
  }
}
/** A Threads change push, naming only these rows. */
export const listPush = (rows: TeamMessage[]): ServerMessage => ({ type: 'team-messages', teamPath: TEAM, teamId: 'team', messages: rows, directory: [] })
/** The selected thread's replacement. */
export const threadFrame = (rows: TeamMessage[], threadId = 't-1', teamPath = TEAM): ServerMessage =>
  ({ type: 'team-thread', teamPath, teamId: 'team', threadId, entries: rows.map(row => ({ message: row, events: [] })), directory: [] })

const summary = (): MorningSummary => ({
  since: '2026-10-14T00:00:00.000Z',
  completedResults: { items: [] }, capacityWaits: { items: [], runtimeOnly: true }, approvals: { items: [] },
  uncertainDeliveries: { items: [] }, finishedTurnsWithoutResult: { items: [] }, outbound: { items: [] },
  landings: { items: [] }, stops: { items: [] }, stallAlerts: { items: [] }, decisions: { items: [] }, overrides: { items: [] },
  leadRevisions: { items: [] }, leadPlanActions: { items: [] },
})
/** Today's uncertain-delivery attention item for a message. */
export const deliveryItem = (messageId: string): AttentionItem => ({
  id: `uncertain-delivery:${messageId}`, kind: 'uncertain-delivery', cause: 'Delivery uncertain',
  owner: { kind: 'session', id: 'dev-1', label: 'Dev one' }, impact: {}, nextAction: 'Retry',
  link: { kind: 'message', id: messageId }, requiresHuman: true,
})
export const workspaceSnapshot = (attention: AttentionItem[]): TeamWorkspaceSnapshot =>
  ({ tasks: [], attention, members: [], approvalDefault: null, autoRequestedBy: [], directory: [], summary: summary() })
/** An accepted full workspace frame (a change push; a slot with no full open accepts it). */
export const todayFrame = (attention: AttentionItem[], teamPath = TEAM): ServerMessage =>
  ({ type: 'team-workspace', teamPath, teamId: 'team', ...workspaceSnapshot(attention) })
/** An attention-only frame: Today's delivery item reads the full snapshot, so it observes nothing. */
export const attentionFrame = (attention: AttentionItem[]): ServerMessage =>
  ({ type: 'team-workspace-attention', teamPath: TEAM, teamId: 'team', attention })

export type Rendering = 'delivery' | 'threads-list' | 'threads-detail' | 'today'

/** Open the Threads list's store slot and its keyed open, as a mounted `TeamMessagesView` does (D7b). */
export function openThreadsList(teamPath = TEAM): void {
  useTeamMessageStore.getState().open(teamPath)
  useTeamMessageStore.getState().beginOpen(teamPath)
}

/** Open every rendering's store slot, as the mounted views do. */
export function openRenderings(threadId = 't-1', teamPath = TEAM): void {
  act(() => {
    useTeamMailboxStore.getState().open(teamPath)
    openThreadsList(teamPath)
    useTeamMessageStore.getState().select(teamPath, threadId)
    useTeamWorkspaceDataStore.getState().open(teamPath)
  })
}

/** M's controls in all four renderings, each from its own store's current data. */
export function Renderings({ messageId, sent, connected = true, teamPath = TEAM }: { messageId: string; sent: ClientMessage[]; connected?: boolean; teamPath?: string }) {
  const TEAM = teamPath
  const delivery = useTeamMailboxStore(state => state.views[TEAM]?.messages.find(row => row.id === messageId))
  const list = useTeamMessageStore(state => state.views[TEAM]?.messages.find(row => row.id === messageId))
  const detail = useTeamMessageStore(state => state.views[TEAM]?.thread?.find(entry => entry.message.id === messageId)?.message)
  const today = useTeamWorkspaceDataStore(state => state.views[TEAM]?.snapshot?.attention.some(item => item.link.id === messageId))
  const send = (next: ClientMessage) => { sent.push(next) }
  return <div>
    <div data-rendering="delivery">{delivery && <MailboxActions teamPath={TEAM} row={delivery} sendMessage={send} disabled={!connected} groups={['devs']} rendering="delivery" />}</div>
    <div data-rendering="threads-list">{list && <MailboxActions teamPath={TEAM} row={list} sendMessage={send} disabled={!connected} groups={['devs']} rendering="threads-list" />}</div>
    <div data-rendering="threads-detail">{detail && <MailboxActions teamPath={TEAM} row={detail} sendMessage={send} disabled={!connected} groups={['devs']} rendering="threads-detail" />}</div>
    <div data-rendering="today">{today && <DeliveryControl teamPath={TEAM} messageId={messageId} groups={['devs']} connected={connected} sendMessage={send} />}</div>
  </div>
}

export function mountRenderings(messageId: string, sent: ClientMessage[], teamPath = TEAM): TestRenderer.ReactTestRenderer {
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => { renderer = TestRenderer.create(<Renderings messageId={messageId} sent={sent} teamPath={teamPath} />) })
  return renderer
}

export const textOf = (node: ReactTestInstance | string): string =>
  typeof node === 'string' ? node : node.children.map(textOf).join('')

/** One button's observable state: its label, `disabled` and `aria-busy`. */
export interface ButtonState { label: string; disabled: boolean; busy: boolean }
export const buttonState = (node: ReactTestInstance): ButtonState =>
  ({ label: textOf(node), disabled: node.props.disabled === true, busy: node.props['aria-busy'] === 'true' })

const TODAY_ID: Record<string, string> = { 'mailbox-retry': 'today-retry', 'mailbox-discard': 'today-discard' }

/**
 * Buttons that carry no test id (the base DOM has none: Hand off and the chat
 * form's Allow, Deny, Submit answers and Wait for me) are found by name, keyed
 * by every label they can read.
 */
const NAMED: Record<string, string> = Object.fromEntries(Object.entries({
  'hand-off': ['Hand off', 'Handing off…', 'Handed off'],
  'submit-answers': ['Submit answers', 'Sending…', 'Answer sent'],
  'wait-for-me': ['Wait for me', 'Holding…', 'Holding'],
  'chat-allow': ['Allow', 'Approving…', 'Approved'],
  'chat-deny': ['Deny', 'Denying…', 'Denied'],
}).flatMap(([key, labels]) => labels.map(label => [label, key])))

/** A button's key: its test id, else its name's key. */
export const buttonKey = (node: ReactTestInstance): string | undefined =>
  typeof node.props['data-testid'] === 'string' ? node.props['data-testid'] as string : NAMED[textOf(node)]

/** The first button under `scope` with this key (test id or name key). */
export const findButton = (scope: ReactTestInstance, key: string): ReactTestInstance | undefined =>
  scope.findAll(node => node.type === 'button' && buttonKey(node) === key)[0]

/**
 * The part of a rendering slot that shows M's controls: the row actions for M
 * (`data-for-message`), or Today's attention item for M, expanded first when
 * collapsed (real hosts), else the slot's own `DeliveryControl` (this
 * harness). Null when the slot shows no controls for M.
 */
export function scopeToMessage(root: ReactTestInstance, rendering: Rendering, messageId = 'm'): ReactTestInstance | null {
  const host = root.findByProps({ 'data-rendering': rendering })
  if (rendering !== 'today') return host.findAll(node => typeof node.type === 'string' && node.props['data-for-message'] === messageId)[0] ?? null
  const itemOf = () => host.findAll(node => typeof node.type === 'string' && node.props['data-item-id'] === `uncertain-delivery:${messageId}`)[0]
  const item = itemOf()
  if (!item) return host.findAll(node => typeof node.type === 'string' && node.props['data-testid'] === 'today-delivery')[0] ?? null
  if (item.findAll(node => node.props['data-testid'] === 'today-delivery').length === 0) {
    const expand = item.findAll(node => node.type === 'button' && node.props['data-testid'] === 'attention-expand')[0]
    if (expand) act(() => { expand.props.onClick() })
  }
  return itemOf() ?? null
}

/** The buttons a rendering shows for M, by test id (Today's ids are mapped to the mailbox ones; the attention item's own expand and open buttons are not M's controls). */
export function renderingButtons(root: ReactTestInstance, rendering: Rendering): Record<string, ButtonState> {
  const scope = scopeToMessage(root, rendering)
  const out: Record<string, ButtonState> = {}
  if (!scope) return out
  for (const node of scope.findAll(node => node.type === 'button' && buttonKey(node) !== undefined && !['attention-expand', 'attention-action'].includes(buttonKey(node)!))) {
    const id = buttonKey(node)!
    const name = Object.entries(TODAY_ID).find(([, today]) => today === id)?.[0] ?? id
    out[name] = buttonState(node)
  }
  return out
}

/** The refusal alert a rendering shows for M, if any. */
export function renderingAlert(root: ReactTestInstance, rendering: Rendering): string | null {
  const alerts = scopeToMessage(root, rendering)?.findAll(node => node.type === 'p' && node.props.role === 'alert') ?? []
  return alerts.length === 0 ? null : alerts.map(textOf).join(' | ')
}

/** Click a rendering's button for M the way a user would (the handler runs whatever its disabled state). */
export function click(root: ReactTestInstance, rendering: Rendering, testId: string): void {
  const id = rendering === 'today' ? TODAY_ID[testId] ?? testId : testId
  const scope = scopeToMessage(root, rendering)!
  act(() => { findButton(scope, id)!.props.onClick() })
}

/** The mailbox command frames sent, with their request ids. */
const COMMANDS = new Set(['team-mailbox-cancel', 'team-mailbox-retry', 'team-mailbox-discard', 'team-mailbox-hand-off'])
export const mailboxSends = (sent: ClientMessage[]) => sent.filter(next => COMMANDS.has(next.type))
  .map(next => next as Extract<ClientMessage, { type: 'team-mailbox-cancel' | 'team-mailbox-retry' | 'team-mailbox-discard' }>)

export const okResult = (requestId: string, action: 'cancel' | 'retry' | 'discard' = 'retry', messageId = 'm'): ServerMessage =>
  ({ type: 'team-mailbox-result', teamPath: TEAM, requestId, messageId, action, ok: true })
export const refusedResult = (requestId: string, error: string, action: 'cancel' | 'retry' | 'discard' = 'retry', messageId = 'm'): ServerMessage =>
  ({ type: 'team-mailbox-result', teamPath: TEAM, requestId, messageId, action, ok: false, error })
