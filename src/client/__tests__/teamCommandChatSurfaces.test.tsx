// One chat request rendered by two surfaces (team-pending-feedback D1 "Chat
// request", invariant I1; review finding F6): the chat pane renders the
// session transcript's pending list, Today renders its accepted full
// workspace frame, and both share the request's `chat:` entry. Each surface's
// send-time guard reads its own data, but no surface's data change may unlock
// a control the other surface still renders: a pending entry leaves only by
// its result or a reconnect, and a settled one retires only once no loaded
// list (the transcript, an accepted Today snapshot) lists the request. Frames
// go through the real protocol router; each surface renders only while its
// own data lists the request, as in production.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { ChatPendingRequest } from '@shared/chat'
import type { AttentionDetail } from '@shared/teamWorkspace'
import type { ClientMessage, ServerMessage } from '@shared/types'
import ChatRequests from '../components/chat/ChatRequests'
import { ApprovalControl } from '../components/team/today/TodayInlineControls'
import { useChatStore } from '../stores/chatStore'
import { useTeamWorkspaceDataStore } from '../stores/teamWorkspaceDataStore'
import { chatTarget, useTeamCommandStore } from '../stores/teamCommandStore'
import {
  TEAM, buttonState, createRouterHarness, deliveryItem, findButton, resetCommandStores, textOf, todayFrame, type ButtonState,
} from './support/teamCommandHarness'

const SESSION = 'chat-1'
let h: ReturnType<typeof createRouterHarness>
let sent: ClientMessage[]
let renderer: TestRenderer.ReactTestRenderer | null

beforeEach(() => { resetCommandStores(); h = createRouterHarness(); sent = []; renderer = null })
afterEach(() => { if (renderer) act(() => renderer!.unmount()) })

const approval: ChatPendingRequest = { kind: 'approval', requestId: 'a1', tool: 'Bash', input: { command: 'ls' }, at: '2026-10-24T10:00:00.000Z' }
const detail: Extract<AttentionDetail, { kind: 'approval' }> = { kind: 'approval', sessionId: SESSION, requestId: 'a1', tool: 'Bash', command: 'ls', truncated: false }
const transcript = (pendingRequests: ChatPendingRequest[]): ServerMessage => ({
  type: 'chat-snapshot', sessionId: SESSION, profileId: 'default', status: 'waiting', throughSequence: 0, events: [], pendingRequests,
  commands: { status: 'unavailable', commands: [] }, activity: null, contextUsage: null, usage: null, workers: [], backgroundTasks: [],
  notifications: [], model: null,
} as unknown as ServerMessage)
const today = (listed: boolean): ServerMessage =>
  todayFrame(listed ? [{ ...deliveryItem('x'), id: `approval:${SESSION}:a1`, kind: 'approval', link: { kind: 'chat', id: SESSION }, detail }] : [])
const result = (clientRequestId: string, error?: string): ServerMessage => error === undefined
  ? { type: 'chat-request-result', sessionId: SESSION, requestId: 'a1', clientRequestId, action: 'approval', ok: true }
  : { type: 'chat-request-result', sessionId: SESSION, requestId: 'a1', clientRequestId, action: 'approval', ok: false, error }

const NO_REQUESTS: ChatPendingRequest[] = []
/** Both surfaces, each rendered only while its own data lists the request. */
function Surfaces() {
  const paneRequests = useChatStore(state => state.sessions[SESSION]?.pendingRequests ?? NO_REQUESTS)
  const todayLists = useTeamWorkspaceDataStore(state => state.views[TEAM]?.snapshot?.attention
    .some(item => item.detail !== undefined && 'requestId' in item.detail && item.detail.requestId === 'a1') ?? false)
  const send = (next: ClientMessage) => { sent.push(next) }
  return <>
    <div data-surface="pane"><ChatRequests requests={paneRequests} sessionId={SESSION} sendMessage={send} disabled={false} /></div>
    <div data-surface="today">{todayLists && <ApprovalControl teamPath={TEAM} detail={detail} connected sendMessage={send} />}</div>
  </>
}
type Surface = 'pane' | 'today'
const APPROVE: Record<Surface, string> = { pane: 'chat-allow', today: 'today-approve' }
const surfaceOf = (surface: Surface) => renderer!.root.findByProps({ 'data-surface': surface })
const approveButton = (surface: Surface): ButtonState | null => {
  const node = findButton(surfaceOf(surface), APPROVE[surface])
  return node ? buttonState(node) : null
}
const alertOf = (surface: Surface) => surfaceOf(surface).findAll(node => node.type === 'p' && node.props.role === 'alert').map(textOf)[0] ?? null
const clickApprove = (surface: Surface) => act(() => { findButton(surfaceOf(surface), APPROVE[surface])!.props.onClick() })
const approvals = () => sent.filter(next => next.type === 'chat-approval') as Array<ClientMessage & { clientRequestId: string }>
const entry = () => useTeamCommandStore.getState().entries[chatTarget(SESSION, 'a1')]

/** What a surface still rendering the request shows while the entry is in `state`. */
const SHOWN: Record<'pending' | 'done' | 'refused', ButtonState> = {
  pending: { label: 'Approving…', disabled: true, busy: true },
  done: { label: 'Approved', disabled: true, busy: false },
  refused: { label: 'Allow', disabled: false, busy: false },
}

type Row = { begin: Surface; state: 'pending' | 'done' | 'refused'; firstDrop: 'own' | 'other'; otherLoaded: boolean }
const ROWS: Row[] = (['today', 'pane'] as const).flatMap(begin => (['pending', 'done', 'refused'] as const).flatMap(state => [
  // The reviewer's reproduction first: Today pending, Today's frame drops the request, the transcript still lists it.
  { begin, state, firstDrop: 'own', otherLoaded: true },
  { begin, state, firstDrop: 'other', otherLoaded: true },
  { begin, state, firstDrop: 'own', otherLoaded: false },
] satisfies Row[]))

function load(surface: Surface, listed: boolean): void {
  if (surface === 'pane') h.push(transcript(listed ? [approval] : []))
  else h.push(today(listed))
}

// Reproduction (fails on be21d0e5): `test.failing` until the F6/F7 correction lands, then `test`.
test.failing('F6: one chat request on the chat pane and Today: no surface\'s data change unlocks or retires an entry the other still renders; a pending entry leaves only by its result; a settled one retires once no loaded list lists the request', () => {
  const mismatches: unknown[] = []
  const check = (name: string, step: string, actual: unknown, wanted: unknown) => {
    if (!Bun.deepEquals(actual, wanted)) mismatches.push({ row: name, step, actual, wanted })
  }
  for (const row of ROWS) {
    const name = JSON.stringify(row)
    resetCommandStores(); sent = []
    const other: Surface = row.begin === 'pane' ? 'today' : 'pane'
    act(() => { useTeamWorkspaceDataStore.getState().open(TEAM) })
    load(row.begin, true)
    if (row.otherLoaded) load(other, true)
    act(() => { renderer = TestRenderer.create(<Surfaces />) })
    clickApprove(row.begin)
    check(name, 'first send', approvals().length, 1)
    const id = approvals()[0]?.clientRequestId ?? ''
    if (row.state === 'done') h.push(result(id))
    if (row.state === 'refused') h.push(result(id, 'E'))
    // The first list drops the request; the other surface, when it still renders it, keeps the shared state.
    const dropped: Surface = row.firstDrop === 'own' ? row.begin : other
    const kept: Surface = dropped === row.begin ? other : row.begin
    load(dropped, false)
    const keptRenders = row.otherLoaded || kept === row.begin
    if (keptRenders) {
      check(name, 'kept button', approveButton(kept), kept === 'today'
        ? { ...SHOWN[row.state], label: SHOWN[row.state].label === 'Allow' ? 'Approve once' : SHOWN[row.state].label } : SHOWN[row.state])
      check(name, 'kept alert', alertOf(kept), row.state === 'refused' ? 'Refused: E' : null)
      clickApprove(kept)
      check(name, 'kept click', approvals().length, row.state === 'refused' ? 2 : 1)
      // Only the last list to drop it retires a settled entry.
      check(name, 'entry before last drop', entry()?.state, row.state === 'refused' ? 'pending' : row.state)
      load(kept, false)
    }
    if (row.state === 'pending' || (row.state === 'refused' && keptRenders)) {
      // A pending entry stays until its result, then retires with no list left.
      check(name, 'pending until result', entry()?.state, 'pending')
      h.push(result(approvals().at(-1)?.clientRequestId ?? ''))
    }
    check(name, 'retired', entry(), undefined)
    act(() => renderer!.unmount()); renderer = null
  }
  expect(mismatches).toEqual([])
})

// Reproduction (fails on be21d0e5): `test.failing` until the F6/F7 correction lands, then `test`.
test.failing('F6: a reconnect releases a pending chat entry on both surfaces; it retires once no loaded list lists the request', () => {
  for (const begin of ['today', 'pane'] as const) {
    resetCommandStores(); sent = []
    act(() => { useTeamWorkspaceDataStore.getState().open(TEAM) })
    load('pane', true); load('today', true)
    act(() => { renderer = TestRenderer.create(<Surfaces />) })
    clickApprove(begin)
    load(begin === 'today' ? 'today' : 'pane', false)
    h.reconnect()
    const kept: Surface = begin === 'today' ? 'pane' : 'today'
    expect([begin, approveButton(kept)]).toEqual([begin, { label: kept === 'today' ? 'Approve once' : 'Allow', disabled: false, busy: false }])
    expect([begin, entry()?.state]).toEqual([begin, 'idle'])
    load(kept, false)
    expect([begin, entry() === undefined]).toEqual([begin, true])
    act(() => renderer!.unmount()); renderer = null
  }
})

// Reproduction (fails on be21d0e5): `test.failing` until the F6/F7 correction lands, then `test`.
test.failing('F6: both lists drop the request before its result, then one lists it again: the pending lock survives the gap on either surface', () => {
  const mismatches: unknown[] = []
  for (const begin of ['today', 'pane'] as const) for (const restored of ['today', 'pane'] as const) for (const end of ['ok', 'refused'] as const) {
    const name = JSON.stringify({ begin, restored, end })
    resetCommandStores(); sent = []
    act(() => { useTeamWorkspaceDataStore.getState().open(TEAM) })
    load('pane', true); load('today', true)
    act(() => { renderer = TestRenderer.create(<Surfaces />) })
    clickApprove(begin)
    load('pane', false); load('today', false)
    load(restored, true)
    const shown = approveButton(restored)
    if (!Bun.deepEquals(shown, SHOWN.pending)) mismatches.push({ name, step: 'restored', shown })
    clickApprove(restored)
    if (approvals().length !== 1) mismatches.push({ name, step: 'captured click', sends: approvals().length })
    h.push(result(approvals()[0]!.clientRequestId, end === 'ok' ? undefined : 'E'))
    // Settled while a list holds the request: done stays locked; a refusal reopens it there with its alert.
    const after = approveButton(restored)
    const wanted = end === 'ok' ? SHOWN.done : { ...SHOWN.refused, label: restored === 'today' ? 'Approve once' : 'Allow' }
    if (!Bun.deepEquals(after, wanted)) mismatches.push({ name, step: 'settled', after })
    load(restored, false)
    if (entry() !== undefined) mismatches.push({ name, step: 'retired', entry: entry() })
    act(() => renderer!.unmount()); renderer = null
  }
  expect(mismatches).toEqual([])
})
