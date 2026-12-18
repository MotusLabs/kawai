// team-pending-feedback table QC (design.md D1 "Chat request", D4) and the
// chat request controls' labels (D8): Allow/Deny, Submit answers and Wait for
// me in the chat form, Approve once/Deny on Today. The chat pane renders
// `ChatRequests` from the chat store's pending list, as ChatSurface does;
// transcripts, held events and `chat-request-result` frames go through the
// real protocol router.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { ChatEvent, ChatPendingRequest } from '@shared/chat'
import type { AttentionDetail } from '@shared/teamWorkspace'
import type { ClientMessage, ServerMessage } from '@shared/types'
import ChatRequests from '../components/chat/ChatRequests'
import { ApprovalControl } from '../components/team/today/TodayInlineControls'
import { useChatStore } from '../stores/chatStore'
import { useTeamWorkspaceDataStore } from '../stores/teamWorkspaceDataStore'
import { chatTarget, holdTarget, useTeamCommandStore, type ChatCommandEntry } from '../stores/teamCommandStore'
import { TEAM, buttonState, createRouterHarness, deliveryItem, findButton, resetCommandStores, textOf, todayFrame } from './support/teamCommandHarness'

const SESSION = 'chat-1'
let h: ReturnType<typeof createRouterHarness>
let sent: ClientMessage[]
let renderer: TestRenderer.ReactTestRenderer | null

beforeEach(() => { resetCommandStores(); h = createRouterHarness(); sent = []; renderer = null })
afterEach(() => { if (renderer) act(() => renderer!.unmount()) })

const deadline = { at: new Date(Date.now() + 95_000).toISOString(), answers: { 'Deploy?': { options: ['Go'] } } }
const question: ChatPendingRequest = { kind: 'question', requestId: 'q1', at: '2026-10-24T10:00:00.000Z', autoAnswer: deadline,
  questions: [{ question: 'Deploy?', header: 'Deploy', multiSelect: false, options: [{ label: 'Go' }, { label: 'Wait' }] }] }
const approval: ChatPendingRequest = { kind: 'approval', requestId: 'a1', tool: 'Bash', input: { command: 'ls' }, at: '2026-10-24T10:00:00.000Z' }

let sequence = 0
const snapshot = (pendingRequests: ChatPendingRequest[]): ServerMessage => ({
  type: 'chat-snapshot', sessionId: SESSION, profileId: 'default', status: 'waiting', throughSequence: sequence, events: [], pendingRequests,
  commands: { status: 'unavailable', commands: [] }, activity: null, contextUsage: null, usage: null, workers: [], backgroundTasks: [],
  notifications: [], model: null,
} as unknown as ServerMessage)
const event = (body: { type: 'question_auto_answer_held' | 'request_resolved'; requestId: string; outcome?: string }): ServerMessage =>
  ({ type: 'chat-events', sessionId: SESSION, events: [{ id: `e${++sequence}`, sequence, at: '2026-10-24T10:00:01.000Z', ...body } as unknown as ChatEvent] })
const result = (clientRequestId: string, requestId: string, action: 'approval' | 'answer' | 'hold', error?: string): ServerMessage => error === undefined
  ? { type: 'chat-request-result', sessionId: SESSION, requestId, clientRequestId, action, ok: true }
  : { type: 'chat-request-result', sessionId: SESSION, requestId, clientRequestId, action, ok: false, error }

/** The chat pane: the session's pending list from the chat store, as ChatSurface renders it. */
function ChatPane() {
  const requests = useChatStore(state => state.sessions[SESSION]?.pendingRequests ?? [])
  return <ChatRequests requests={requests} sessionId={SESSION} sendMessage={next => { sent.push(next) }} disabled={false} />
}
const mountPane = (pending: ChatPendingRequest[]) => {
  sequence = 0
  h.push(snapshot(pending))
  act(() => { renderer = TestRenderer.create(<ChatPane />) })
}
/** A button by test id, or by name where the base DOM has no test id (`findButton`). */
const byTestId = (id: string): ReactTestInstance | undefined => findButton(renderer!.root, id)
const button = (id: string) => buttonState(byTestId(id)!)
const alerts = () => renderer!.root.findAll(node => node.type === 'p' && node.props.role === 'alert').map(textOf)
const sentOf = (type: string) => sent.filter(next => next.type === type) as Array<ClientMessage & { clientRequestId?: string }>
const chooseGo = () => act(() => {
  renderer!.root.findAll(node => node.type === 'input' && node.props.name === 'q1-Deploy')[0]!.props.onChange({ target: { checked: true } })
})
const submit = () => act(() => { renderer!.root.findByType('form').props.onSubmit({ preventDefault: () => {} }) })
const waitForMe = () => act(() => { byTestId('wait-for-me')!.props.onClick() })
const approvalDetail: Extract<AttentionDetail, { kind: 'approval' }> = { kind: 'approval', sessionId: SESSION, requestId: 'a1', tool: 'Bash', command: 'ls', truncated: false }
/** An accepted full Today frame for the team, listing the approval when `listed`. */
const todayApproval = (listed: boolean): ServerMessage =>
  todayFrame(listed ? [{ ...deliveryItem('x'), id: `approval:${SESSION}:a1`, kind: 'approval', link: { kind: 'chat', id: SESSION }, detail: approvalDetail }] : [])
const mountToday = () => act(() => {
  renderer = TestRenderer.create(<ApprovalControl teamPath={TEAM} detail={approvalDetail} connected sendMessage={next => { sent.push(next) }} />)
})

// @covers: team-command-feedback › Chat request commands answer with a correlated result › A hold does not block the answer
test('QC1: Wait for me pending or done; answers filled; Submit answers is enabled and sends one chat-answer with its own clientRequestId', () => {
  for (const holdState of ['pending', 'done'] as const) {
    resetCommandStores(); sent = []
    mountPane([question])
    waitForMe()
    const holdId = sentOf('chat-question-hold')[0]!.clientRequestId!
    if (holdState === 'done') h.push(result(holdId, 'q1', 'hold'))
    chooseGo()
    expect(button('submit-answers')).toEqual({ label: 'Submit answers', disabled: false, busy: false })
    submit()
    const answers = sentOf('chat-answer')
    expect(answers).toEqual([{ type: 'chat-answer', sessionId: SESSION, requestId: 'q1', answers: { 'Deploy?': { options: ['Go'] } }, clientRequestId: expect.any(String) }])
    expect(answers[0]!.clientRequestId).not.toBe(holdId)
    expect((useTeamCommandStore.getState().entries[holdTarget(SESSION, 'q1')] as ChatCommandEntry | undefined)?.state).toBe(holdState)
    act(() => renderer!.unmount()); renderer = null
  }
})

// @covers: team-command-feedback › Chat request commands answer with a correlated result › The held event before the hold result
test('QC2: Wait for me pending; the held event removes the deadline; then the hold result ok: the hold entry is retired at the held event; the result matches nothing; Submit answers stays usable', () => {
  mountPane([question])
  waitForMe()
  const holdId = sentOf('chat-question-hold')[0]!.clientRequestId!
  h.push(event({ type: 'question_auto_answer_held', requestId: 'q1' }))
  expect(useTeamCommandStore.getState().entries[holdTarget(SESSION, 'q1')]).toBeUndefined()
  expect(byTestId('wait-for-me')).toBeUndefined()
  h.push(result(holdId, 'q1', 'hold'))
  expect(useTeamCommandStore.getState().entries[holdTarget(SESSION, 'q1')]).toBeUndefined()
  chooseGo()
  expect(button('submit-answers')).toEqual({ label: 'Submit answers', disabled: false, busy: false })
})

// @covers: team-command-feedback › Chat request commands answer with a correlated result › Wait for me shows its pending state
test('QC3: Wait for me pending ("Holding…", busy); hold result ok: "Holding" until the held event, then the deadline line is gone; Submit answers usable throughout', () => {
  mountPane([question])
  waitForMe()
  expect(button('wait-for-me')).toEqual({ label: 'Holding…', disabled: true, busy: true })
  chooseGo()
  expect(button('submit-answers').disabled).toBe(false)
  h.push(result(sentOf('chat-question-hold')[0]!.clientRequestId!, 'q1', 'hold'))
  expect(button('wait-for-me')).toEqual({ label: 'Holding', disabled: true, busy: false })
  expect(button('submit-answers').disabled).toBe(false)
  h.push(event({ type: 'question_auto_answer_held', requestId: 'q1' }))
  expect(renderer!.root.findAll(node => node.props['data-testid'] === 'auto-answer-deadline')).toHaveLength(0)
  expect(button('submit-answers').disabled).toBe(false)
})

test('QC4: Approve once done; the request leaves the pending list: the entry is retired; a refusal for that request arriving later shows nothing', () => {
  // Today: its pending list is the accepted workspace frame; a frame omitting the request retires the entry.
  act(() => { useTeamWorkspaceDataStore.getState().open(TEAM) })
  h.push(todayApproval(true))
  mountToday()
  act(() => { byTestId('today-approve')!.props.onClick() })
  const id = sentOf('chat-approval')[0]!.clientRequestId!
  h.push(result(id, 'a1', 'approval'))
  expect(button('today-approve')).toEqual({ label: 'Approved', disabled: true, busy: false })
  h.push(todayApproval(false))
  expect(useTeamCommandStore.getState().entries[chatTarget(SESSION, 'a1')]).toBeUndefined()
  expect(button('today-approve')).toEqual({ label: 'Approve once', disabled: false, busy: false })
  h.push(result(id, 'a1', 'approval', 'No pending approval with id a1'))
  expect(alerts()).toEqual([])
  act(() => renderer!.unmount()); renderer = null
  // The chat pane: the transcript's pending list; the request's resolution retires the entry.
  mountPane([approval])
  act(() => { byTestId('chat-allow')!.props.onClick() })
  const paneId = sentOf('chat-approval')[1]!.clientRequestId!
  h.push(result(paneId, 'a1', 'approval'))
  expect(button('chat-allow')).toEqual({ label: 'Approved', disabled: true, busy: false })
  h.push(event({ type: 'request_resolved', requestId: 'a1', outcome: 'allowed' }))
  expect(useTeamCommandStore.getState().entries[chatTarget(SESSION, 'a1')]).toBeUndefined()
  h.push(result(paneId, 'a1', 'approval', 'No pending approval with id a1'))
  expect(alerts()).toEqual([])
})

test('Today reads only its accepted workspace frame, never a cached transcript: (a) a stale transcript without the request and Today listing it: Approve once sends one keyed approval; (b) a transcript listing it and a full Today frame that drops it: the captured handler sends nothing', () => {
  const cases = [
    { name: 'a', transcript: [] as ChatPendingRequest[], todayAfterCapture: true, sends: 1 },
    { name: 'b', transcript: [approval], todayAfterCapture: false, sends: 0 },
  ]
  for (const row of cases) {
    resetCommandStores(); sent = []; sequence = 0
    h.push(snapshot(row.transcript))
    act(() => { useTeamWorkspaceDataStore.getState().open(TEAM) })
    h.push(todayApproval(true))
    mountToday()
    expect([row.name, button('today-approve')]).toEqual([row.name, { label: 'Approve once', disabled: false, busy: false }])
    const approve = byTestId('today-approve')!.props.onClick as () => void
    h.push(todayApproval(row.todayAfterCapture))
    act(() => approve())
    expect([row.name, sentOf('chat-approval')]).toEqual([row.name, row.sends === 1
      ? [{ type: 'chat-approval', sessionId: SESSION, requestId: 'a1', decision: 'allow', clientRequestId: expect.any(String) }] : []])
    // A transcript change never retires Today's entry: only Today's own frame does.
    if (row.sends === 1) {
      h.push(snapshot([]))
      expect([row.name, button('today-approve')]).toEqual([row.name, { label: 'Approving…', disabled: true, busy: true }])
    }
    act(() => renderer!.unmount()); renderer = null
  }
})

test('plain labels: each chat request control reads its plain label, enabled, before a click and after its refusal (Approve once, Today Deny, Allow, Deny, Submit answers, Wait for me)', () => {
  act(() => { useTeamWorkspaceDataStore.getState().open(TEAM) })
  h.push(todayApproval(true))
  mountToday()
  const todayPlain = { 'today-approve': { label: 'Approve once', disabled: false, busy: false }, 'today-deny': { label: 'Deny', disabled: false, busy: false } }
  expect({ 'today-approve': button('today-approve'), 'today-deny': button('today-deny') }).toEqual(todayPlain)
  for (const [index, id] of (['today-approve', 'today-deny'] as const).entries()) {
    act(() => { byTestId(id)!.props.onClick() })
    h.push(result(sentOf('chat-approval')[index]!.clientRequestId!, 'a1', 'approval', `E${index}`))
    expect({ 'today-approve': button('today-approve'), 'today-deny': button('today-deny') }).toEqual(todayPlain)
    expect(alerts()).toEqual([`Refused: E${index}`])
  }
  act(() => renderer!.unmount()); renderer = null
  resetCommandStores(); sent = []
  mountPane([approval])
  const panePlain = { 'chat-allow': { label: 'Allow', disabled: false, busy: false }, 'chat-deny': { label: 'Deny', disabled: false, busy: false } }
  expect({ 'chat-allow': button('chat-allow'), 'chat-deny': button('chat-deny') }).toEqual(panePlain)
  for (const [index, id] of (['chat-allow', 'chat-deny'] as const).entries()) {
    act(() => { byTestId(id)!.props.onClick() })
    h.push(result(sentOf('chat-approval')[index]!.clientRequestId!, 'a1', 'approval', `E${index}`))
    expect({ 'chat-allow': button('chat-allow'), 'chat-deny': button('chat-deny') }).toEqual(panePlain)
  }
  act(() => renderer!.unmount()); renderer = null
  resetCommandStores(); sent = []
  mountPane([question])
  expect(button('wait-for-me')).toEqual({ label: 'Wait for me', disabled: false, busy: false })
  waitForMe()
  h.push(result(sentOf('chat-question-hold')[0]!.clientRequestId!, 'q1', 'hold', 'E-hold'))
  expect(button('wait-for-me')).toEqual({ label: 'Wait for me', disabled: false, busy: false })
  chooseGo()
  expect(button('submit-answers')).toEqual({ label: 'Submit answers', disabled: false, busy: false })
  submit()
  h.push(result(sentOf('chat-answer')[0]!.clientRequestId!, 'q1', 'answer', 'E-answer'))
  expect(button('submit-answers')).toEqual({ label: 'Submit answers', disabled: false, busy: false })
})

// @covers: team-command-feedback › Chat request commands answer with a correlated result › An answer is refused
test('chat form: Allow pending "Approving…" (Deny disabled, plain), done "Approved"; a refusal shows inline and leaves both plain; Deny "Denying…"/"Denied"', () => {
  mountPane([approval])
  act(() => { byTestId('chat-allow')!.props.onClick() })
  expect(button('chat-allow')).toEqual({ label: 'Approving…', disabled: true, busy: true })
  expect(button('chat-deny')).toEqual({ label: 'Deny', disabled: true, busy: false })
  h.push(result(sentOf('chat-approval')[0]!.clientRequestId!, 'a1', 'approval', 'E'))
  expect(button('chat-allow')).toEqual({ label: 'Allow', disabled: false, busy: false })
  expect(alerts()).toEqual(['Refused: E'])
  act(() => { byTestId('chat-deny')!.props.onClick() })
  expect(alerts()).toEqual([])
  expect(button('chat-deny')).toEqual({ label: 'Denying…', disabled: true, busy: true })
  h.push(result(sentOf('chat-approval')[1]!.clientRequestId!, 'a1', 'approval'))
  expect(button('chat-deny')).toEqual({ label: 'Denied', disabled: true, busy: false })
  expect(button('chat-allow')).toEqual({ label: 'Allow', disabled: true, busy: false })
  // Submit answers: "Sending…", then refused inline, then "Answer sent".
  act(() => renderer!.unmount()); renderer = null
  mountPane([question])
  chooseGo(); submit()
  expect(button('submit-answers')).toEqual({ label: 'Sending…', disabled: true, busy: true })
  h.push(result(sentOf('chat-answer')[0]!.clientRequestId!, 'q1', 'answer', 'No pending question with id q1'))
  expect(button('submit-answers')).toEqual({ label: 'Submit answers', disabled: false, busy: false })
  expect(alerts()).toEqual(['Refused: No pending question with id q1'])
  submit()
  h.push(result(sentOf('chat-answer')[1]!.clientRequestId!, 'q1', 'answer'))
  expect(button('submit-answers')).toEqual({ label: 'Answer sent', disabled: true, busy: false })
})

// @covers: team-command-feedback › A settled success holds until its target changes › Success holds the control
// @covers: team-command-feedback › Chat request commands answer with a correlated result › An approval succeeds
test('Today: Approve once pending "Approving…" busy, Deny disabled; its own ok result holds both disabled reading "Approved", no refusal; Deny reads "Denying…"/"Denied"', () => {
  const detail: Extract<AttentionDetail, { kind: 'approval' }> = { kind: 'approval', sessionId: SESSION, requestId: 'a1', tool: 'Bash', command: 'ls', truncated: false }
  // No transcript for the session: Today's accepted workspace frame is the data that offers the request.
  act(() => { useTeamWorkspaceDataStore.getState().open(TEAM) })
  h.push(todayFrame([{ ...deliveryItem('x'), id: `approval:${SESSION}:a1`, kind: 'approval', link: { kind: 'chat', id: SESSION }, detail }]))
  act(() => { renderer = TestRenderer.create(<ApprovalControl teamPath={TEAM} detail={detail} connected sendMessage={next => { sent.push(next) }} />) })
  act(() => { byTestId('today-approve')!.props.onClick() })
  expect(sentOf('chat-approval')).toEqual([{ type: 'chat-approval', sessionId: SESSION, requestId: 'a1', decision: 'allow', clientRequestId: expect.any(String) }])
  expect(button('today-approve')).toEqual({ label: 'Approving…', disabled: true, busy: true })
  expect(button('today-deny')).toEqual({ label: 'Deny', disabled: true, busy: false })
  h.push(result('another-id', 'a1', 'approval', 'not mine'))
  expect(button('today-approve').busy).toBe(true)
  h.push(result(sentOf('chat-approval')[0]!.clientRequestId!, 'a1', 'approval'))
  expect(button('today-approve')).toEqual({ label: 'Approved', disabled: true, busy: false })
  expect(button('today-deny')).toEqual({ label: 'Deny', disabled: true, busy: false })
  expect(alerts()).toEqual([])
  // A fresh request: Deny's labels.
  act(() => { useTeamCommandStore.setState({ entries: {} }) })
  act(() => { byTestId('today-deny')!.props.onClick() })
  expect(button('today-deny')).toEqual({ label: 'Denying…', disabled: true, busy: true })
  h.push(result(sentOf('chat-approval')[1]!.clientRequestId!, 'a1', 'approval'))
  expect(button('today-deny')).toEqual({ label: 'Denied', disabled: true, busy: false })
})

test('a reconnect releases a pending chat request control with no alert', () => {
  mountPane([approval])
  act(() => { byTestId('chat-allow')!.props.onClick() })
  h.reconnect()
  expect(button('chat-allow')).toEqual({ label: 'Allow', disabled: false, busy: false })
  expect(alerts()).toEqual([])
})

test('a captured Submit answers or Wait for me handler sends nothing once the request left the pending list or lost its deadline (I1)', () => {
  mountPane([question])
  chooseGo()
  const submitHandler = renderer!.root.findByType('form').props.onSubmit as (event: { preventDefault: () => void }) => void
  const waitHandler = byTestId('wait-for-me')!.props.onClick as () => void
  h.push(event({ type: 'question_auto_answer_held', requestId: 'q1' }))
  act(() => waitHandler())
  expect(sentOf('chat-question-hold').filter(next => next.clientRequestId !== undefined)).toEqual([])
  h.push(event({ type: 'request_resolved', requestId: 'q1', outcome: 'answered' }))
  act(() => submitHandler({ preventDefault: () => {} }))
  expect(sentOf('chat-answer')).toEqual([])
})

test('Today with no transcript: a captured Approve once handler sends nothing once the accepted workspace frame omits the request (I1)', () => {
  const detail: Extract<AttentionDetail, { kind: 'approval' }> = { kind: 'approval', sessionId: SESSION, requestId: 'a1', tool: 'Bash', command: 'ls', truncated: false }
  act(() => { useTeamWorkspaceDataStore.getState().open(TEAM) })
  h.push(todayFrame([{ ...deliveryItem('x'), id: `approval:${SESSION}:a1`, kind: 'approval', link: { kind: 'chat', id: SESSION }, detail }]))
  act(() => { renderer = TestRenderer.create(<ApprovalControl teamPath={TEAM} detail={detail} connected sendMessage={next => { sent.push(next) }} />) })
  const approve = byTestId('today-approve')!.props.onClick as () => void
  h.push(todayFrame([]))
  act(() => approve())
  expect(sentOf('chat-approval')).toEqual([])
})
