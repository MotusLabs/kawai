// team-pending-feedback review finding F1 (findings-93f4f2a6; Lead decision
// note-d28ae4d4): ReworkControl Send pending under a worktree team key and
// under the main key at once, then the production key migration merges the
// two `rework:` entries. Every request keeps its record and settles only on
// its own result; Send stays locked (a third note sends nothing) until both
// settle, then shows a refusal if any (the later one), else "Note sent.". A
// reconnect releases both, and a resend reuses the commandId of the record
// whose payload it repeats (D5). The real Today control renders each key in
// turn, and every result goes through the real protocol router.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { ClientMessage } from '@shared/types'
import type { AttentionItem, TeamTaskRow, TeamWorkspaceSnapshot } from '@shared/teamWorkspace'
import TodayView from '../components/team/today/TodayView'
import { rekeyTeamViewsForTests } from '../stores/teamViewMigration'
import { clearTeamKeyAliases } from '../utils/teamKeyAliases'
import { buttonState, createRouterHarness, resetCommandStores, textOf, workspaceSnapshot } from './support/teamCommandHarness'

type Send = Extract<ClientMessage, { type: 'team-message-send' }>

const WORKTREE = '/repo/.wt-feat'
const MAIN = '/repo'
const row = {
  id: 't-1', title: 'Export', status: 'active', stage: 'in-review', accountable: { kind: 'session', id: 'dev-1', label: 'Dev one' },
  groupId: null, worktree: null, waitingReason: null, needsReevaluation: false, acknowledgement: null, nextAction: null,
  requiresHuman: true, stageSince: '2026-10-14T00:00:00.000Z', reworkRounds: 3, planId: null, reworkStuck: true,
} as unknown as TeamTaskRow
const stuck = {
  id: 'rework-stuck:t-1', kind: 'rework-stuck', cause: 'Sent back 3 times', owner: { kind: 'human', id: null, label: 'You' },
  impact: {}, nextAction: 'Make the call', link: { kind: 'task', id: 't-1' }, requiresHuman: true,
} as unknown as AttentionItem
const snapshot: TeamWorkspaceSnapshot = { ...workspaceSnapshot([stuck]), tasks: [row] }

let h: ReturnType<typeof createRouterHarness>
let sent: ClientMessage[]
let renderer: TestRenderer.ReactTestRenderer | null
const originalFetch = globalThis.fetch

beforeEach(() => {
  resetCommandStores(); clearTeamKeyAliases(); h = createRouterHarness(); sent = []; renderer = null
  globalThis.fetch = (async () => Response.json({ groups: [], errors: [] })) as unknown as typeof fetch
})
afterEach(() => {
  if (renderer) act(() => renderer!.unmount())
  globalThis.fetch = originalFetch
  clearTeamKeyAliases()
})

const element = (teamKey: string) => <TodayView teamKey={teamKey} snapshot={snapshot} navigate={() => {}}
  sendMessage={next => { sent.push(next) }} connected connectionEpoch={0} sessions={[]} groups={[]} />
const byTestId = (id: string): ReactTestInstance | undefined =>
  renderer!.root.findAll(node => node.props['data-testid'] === id && typeof node.type === 'string')[0]
const reworkSend = () => byTestId('today-rework-send')!
const reworkAlert = () => byTestId('today-rework')!.findAll(node => node.type === 'p' && node.props.role === 'alert').map(textOf)
const type = (text: string) => act(() => { byTestId('today-rework-note')!.props.onChange({ target: { value: text } }) })
const clickSend = () => act(() => { reworkSend().props.onClick() })
const sends = () => sent.filter(next => next.type === 'team-message-send') as Send[]
const result = (send: Send, error: string | null) =>
  h.push({ type: 'team-message-send-result', teamPath: send.teamPath, requestId: send.requestId, ...(error === null ? {} : { error }) })

/** Note A pending under the worktree key, note B under the main key, then the key move: both live in one entry. */
function twoPendingMerged(): { a: Send; b: Send } {
  act(() => { renderer = TestRenderer.create(element(WORKTREE)) })
  act(() => {
    renderer!.root.find(node => node.props['data-item-id'] === stuck.id && typeof node.type === 'string')
      .findAll(node => node.props['data-testid'] === 'attention-expand')[0]!.props.onClick()
  })
  type('Note A')
  clickSend()
  act(() => { renderer!.update(element(MAIN)) })
  type('Note B')
  clickSend()
  const [a, b] = sends() as [Send, Send]
  expect([a.teamPath, b.teamPath]).toEqual([WORKTREE, MAIN])
  act(() => { rekeyTeamViewsForTests(WORKTREE, MAIN) })
  expect(buttonState(reworkSend())).toEqual({ label: 'Sending…', disabled: true, busy: true })
  return { a, b }
}

type Outcome = null | string
type Row = { name: string; first: 'a' | 'b'; a: Outcome; b: Outcome; label: string; disabled: boolean; alert: string[] }
const ROWS: Record<string, Row> = {
  okOk: { name: 'A ok, then B ok', first: 'a', a: null, b: null, label: 'Note sent.', disabled: true, alert: [] },
  okOkReversed: { name: 'B ok, then A ok', first: 'b', a: null, b: null, label: 'Note sent.', disabled: true, alert: [] },
  refusedOk: { name: 'A refused, then B ok', first: 'a', a: 'A refused', b: null, label: 'Send', disabled: false, alert: ['Refused: A refused'] },
  okRefused: { name: 'B ok, then A refused', first: 'b', a: 'A refused', b: null, label: 'Send', disabled: false, alert: ['Refused: A refused'] },
  refusedRefused: { name: 'A refused, then B refused', first: 'a', a: 'A refused', b: 'B refused', label: 'Send', disabled: false, alert: ['Refused: B refused'] },
  refusedRefusedReversed: { name: 'B refused, then A refused', first: 'b', a: 'A refused', b: 'B refused', label: 'Send', disabled: false, alert: ['Refused: A refused'] },
}

/** One row: the first result leaves Send locked (a third note sends nothing); the second shows the decided outcome. */
function settleInOrder(each: Row) {
  const { a, b } = twoPendingMerged()
  const [first, second] = each.first === 'a' ? [[a, each.a], [b, each.b]] as const : [[b, each.b], [a, each.a]] as const
  result(first[0], first[1])
  expect(buttonState(reworkSend())).toEqual({ label: 'Sending…', disabled: true, busy: true })
  type('Note C')
  clickSend()
  expect(sends()).toHaveLength(2)
  result(second[0], second[1])
  expect(buttonState(reworkSend())).toEqual({ label: each.label, disabled: each.disabled, busy: false })
  expect(reworkAlert()).toEqual(each.alert)
}

test('F1 rekey collision: two pending Sends merge; A ok, then B ok → locked until both settle, then "Note sent."', () => settleInOrder(ROWS.okOk!))
test('F1 rekey collision: two pending Sends merge; B ok, then A ok → locked until both settle, then "Note sent."', () => settleInOrder(ROWS.okOkReversed!))
test('F1 rekey collision: two pending Sends merge; A refused, then B ok → locked until both settle, then "Send" with Refused: A refused', () => settleInOrder(ROWS.refusedOk!))
test('F1 rekey collision: two pending Sends merge; B ok, then A refused → locked until both settle, then "Send" with Refused: A refused', () => settleInOrder(ROWS.okRefused!))
test('F1 rekey collision: two pending Sends merge; A refused, then B refused → locked until both settle, then "Send" with Refused: B refused', () => settleInOrder(ROWS.refusedRefused!))
test('F1 rekey collision: two pending Sends merge; B refused, then A refused → locked until both settle, then "Send" with Refused: A refused', () => settleInOrder(ROWS.refusedRefusedReversed!))

/** After the merge the connection drops; resending one of the two notes reuses that note's own commandId. */
function resendAfterReconnect(resend: 'Note A' | 'Note B') {
  const { a, b } = twoPendingMerged()
  h.reconnect()
  type(resend)
  expect(buttonState(reworkSend())).toEqual({ label: 'Send', disabled: false, busy: false })
  expect(reworkAlert()).toEqual([])
  clickSend()
  const again = sends()[2]!
  expect(again.commandId).toBe((resend === 'Note A' ? a : b).commandId!)
  // The stranded requests' late answers match nothing: the resend stays pending.
  result(a, null)
  result(b, 'late')
  expect(buttonState(reworkSend())).toEqual({ label: 'Sending…', disabled: true, busy: true })
  result(again, null)
  expect(buttonState(reworkSend())).toEqual({ label: 'Note sent.', disabled: true, busy: false })
}

test('F1 rekey collision: two pending Sends merge; the connection drops → Send is enabled, and resending Note A reuses its own commandId', () => resendAfterReconnect('Note A'))
test('F1 rekey collision: two pending Sends merge; the connection drops → Send is enabled, and resending Note B reuses its own commandId', () => resendAfterReconnect('Note B'))
