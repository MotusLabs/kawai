// Row TD8 of team-workspace-redesign/design.md (D3, D5): Today's stuck-rework
// item expands in place to its control — a decision note sent with Send as
// task mail to the agent holding the task (`team-message-send`), Take over in
// chat (selects that agent's chat), and Let it continue, the human's
// acknowledgement through the rework store (`team-workspace-rework-ack`).
// Refusals of either render inline; the writes are disabled while
// disconnected. Mounted through TodayView, as the Today area does.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { ClientMessage, ServerMessage } from '@shared/types'
import type { AttentionItem, MorningSummary, TeamTaskRow, TeamWorkspaceSnapshot } from '@shared/teamWorkspace'
import TodayView from '../components/team/today/TodayView'
import { useSessionStore } from '../stores/sessionStore'
import { useTeamReworkStore } from '../stores/teamReworkStore'
import { useTeamWorkspaceDataStore } from '../stores/teamWorkspaceDataStore'

const TEAM = '/repo'
const summary = (): MorningSummary => ({
  since: '2026-10-14T00:00:00.000Z',
  completedResults: { items: [] }, capacityWaits: { items: [], runtimeOnly: true }, approvals: { items: [] },
  uncertainDeliveries: { items: [] }, finishedTurnsWithoutResult: { items: [] }, outbound: { items: [] },
  landings: { items: [] }, stops: { items: [] }, stallAlerts: { items: [] }, decisions: { items: [] }, overrides: { items: [] }, leadRevisions: { items: [] }, leadPlanActions: { items: [] },
})
const row = {
  id: 't-1', title: 'Export', status: 'active', stage: 'in-review', accountable: { kind: 'session', id: 'dev-1', label: 'Dev one' },
  groupId: null, worktree: null, waitingReason: null, needsReevaluation: false, acknowledgement: null, nextAction: null,
  requiresHuman: true, stageSince: '2026-10-14T00:00:00.000Z', reworkRounds: 3, planId: null, reworkStuck: true,
} as unknown as TeamTaskRow
const stuck: AttentionItem = {
  id: 'rework-stuck:t-1', kind: 'rework-stuck', cause: 'Sent back 3 times', owner: { kind: 'human', id: null, label: 'You' },
  impact: {}, nextAction: 'Make the call', link: { kind: 'task', id: 't-1' }, requiresHuman: true,
} as unknown as AttentionItem
const snapshot = (): TeamWorkspaceSnapshot =>
  ({ tasks: [row], attention: [stuck], members: [], approvalDefault: null, autoRequestedBy: [], directory: [], summary: summary() }) as never

let sent: ClientMessage[] = []
const listeners = new Set<(message: ServerMessage) => void>()
const subscribe = (listener: (message: ServerMessage) => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
const push = (message: ServerMessage) => act(() => { for (const listener of Array.from(listeners)) listener(message) })
let renderer: TestRenderer.ReactTestRenderer | null = null
const originalFetch = globalThis.fetch

beforeEach(() => {
  sent = []; listeners.clear()
  globalThis.fetch = (async () => Response.json({ groups: [], errors: [] })) as unknown as typeof fetch
})
afterEach(() => {
  if (renderer) act(() => renderer!.unmount())
  renderer = null
  globalThis.fetch = originalFetch
  useTeamReworkStore.setState({ thresholds: {}, acks: {} })
  useTeamWorkspaceDataStore.setState({ views: {}, seen: new Set() })
  useSessionStore.setState({ selectedSessionId: null })
})

const element = (connected: boolean) => <TodayView teamKey={TEAM} snapshot={snapshot()} navigate={() => {}}
  sendMessage={message => { sent.push(message) }} subscribe={subscribe} connected={connected} connectionEpoch={0} sessions={[]} groups={[]} />
const one = (testId: string) => renderer!.root.findAll(node => node.props['data-testid'] === testId && typeof node.type === 'string')[0]!
const textOf = (node: TestRenderer.ReactTestInstance | string): string => typeof node === 'string' ? node : node.children.map(textOf).join('')
const commands = () => sent.filter(message => !message.type.endsWith('-open') && !message.type.endsWith('-close'))
const mountExpanded = (connected = true) => {
  act(() => { renderer = TestRenderer.create(element(connected)) })
  act(() => {
    renderer!.root.find(node => node.props['data-item-id'] === stuck.id && typeof node.type === 'string')
      .findAll(node => node.props['data-testid'] === 'attention-expand')[0]!.props.onClick()
  })
}

// @covers: team-workspace › A task stuck in rework needs the human › Stuck actions address the task
test('TD8: a stuck task sends the decision note to its agent, acknowledges with Let it continue, opens the agent\'s chat, and shows refusals inline', () => {
  mountExpanded()
  expect(textOf(one('today-rework'))).toContain('Sent back 3 times')
  act(() => { one('today-rework-note').props.onChange({ target: { value: 'Split the export into two PRs' } }) })
  act(() => { one('today-rework-send').props.onClick() })
  const send = commands()[0] as Extract<ClientMessage, { type: 'team-message-send' }>
  expect({ ...send, requestId: undefined }).toEqual({ type: 'team-message-send', teamPath: TEAM, requestId: undefined,
    body: 'Split the export into two PRs', taskId: 't-1', to: { kind: 'session', id: 'dev-1' } })
  push({ type: 'team-message-send-result', requestId: send.requestId, error: 'Session dev-1 is gone' } as never)
  expect(textOf(one('today-refusal'))).toContain('Session dev-1 is gone')
  // Let it continue acknowledges the current round count, with the note.
  act(() => { one('today-rework-continue').props.onClick() })
  const ack = commands()[1] as Extract<ClientMessage, { type: 'team-workspace-rework-ack' }>
  expect({ ...ack, commandId: undefined }).toEqual({ type: 'team-workspace-rework-ack', teamPath: TEAM, commandId: undefined,
    taskId: 't-1', rounds: 3, note: 'Split the export into two PRs' })
  expect(one('today-rework-continue').props.disabled).toBe(true)
  // Take over in chat selects the agent's chat.
  act(() => { one('today-rework-take-over').props.onClick() })
  expect(useSessionStore.getState().selectedSessionId).toBe('dev-1')
  expect(commands()).toHaveLength(2)
})

test('TD8: a refused acknowledgement renders inline, and disconnected Today disables Send and Let it continue', () => {
  mountExpanded()
  act(() => { one('today-rework-continue').props.onClick() })
  const ack = commands()[0] as Extract<ClientMessage, { type: 'team-workspace-rework-ack' }>
  act(() => { useTeamReworkStore.getState().applyAckResult({ type: 'team-workspace-rework-ack-result', teamPath: TEAM,
    commandId: ack.commandId, ok: false, error: 'rounds changed since the item was raised' } as never) })
  expect(textOf(one('today-refusal'))).toContain('rounds changed since the item was raised')
  act(() => renderer!.unmount())
  renderer = null
  mountExpanded(false)
  expect(one('today-rework-send').props.disabled).toBe(true)
  expect(one('today-rework-continue').props.disabled).toBe(true)
})
