// team-pending-feedback property P-C (design.md "Properties", invariant I1):
// seeded sequences of 1–40 events over one mailbox target M, shown in all
// four renderings, and one chat question with an auto-answer deadline. Every
// server frame goes through the real protocol router into
// `teamCommandStore`; every click runs the rendered button's handler (or one
// captured earlier, after the data changed). After each event the rendered
// controls are compared with an independent model of D1 written here: a
// pending command locks every control; a success holds a rendering until a
// pre-result observation there showed the named transition or M's removal,
// or an observation of M there after the result; a refusal shows until the
// next click, hidden under a held success and cleared per rendering by an
// observation after the result showing M in another state than at the click;
// a send happens only from an idle, unheld control for an action the
// rendering's current data offers. A `hold:` entry never disables Submit
// answers.
import { afterEach, expect, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { ChatEvent, ChatPendingRequest } from '@shared/chat'
import type { MessageState } from '@shared/team'
import type { ClientMessage, ServerMessage } from '@shared/types'
import ChatRequests from '../components/chat/ChatRequests'
import { useChatStore } from '../stores/chatStore'
import { useTeamMailboxStore } from '../stores/teamMailboxStore'
import { useTeamMessageStore } from '../stores/teamMessageStore'
import { useTeamWorkspaceDataStore } from '../stores/teamWorkspaceDataStore'
import { propertyCases } from '../../server/__tests__/helpers/propertyCases'
import {
  Renderings, TEAM, attentionFrame, buttonState, createRouterHarness, deliveryFrame, deliveryItem, listFrame, listPush,
  message, openRenderings, resetCommandStores, textOf, threadFrame, todayFrame, type ButtonState, type Rendering,
} from './support/teamCommandHarness'

const SEED = 0x7e4d
const CASES = 500
const SESSION = 'chat-1'
const RENDERINGS: Rendering[] = ['delivery', 'threads-list', 'threads-detail', 'today']
type State = MessageState | null
type Action = 'cancel' | 'retry' | 'discard' | 'hand-off'
const BUTTON: Record<Action, string> = { cancel: 'mailbox-cancel', retry: 'mailbox-retry', discard: 'mailbox-discard', 'hand-off': 'hand-off' }
const TODAY_BUTTON: Record<string, string> = { 'today-retry': 'retry', 'today-discard': 'discard' }
const LABELS: Record<Action, [string, string, string]> = {
  cancel: ['Cancel', 'Cancelling…', 'Cancelled'], retry: ['Retry', 'Retrying…', 'Retried'],
  discard: ['Discard', 'Discarding…', 'Discarded'], 'hand-off': ['Hand off', 'Handing off…', 'Handed off'],
}
const STATES: State[] = ['queued', 'parked', 'dead', 'uncertain', 'cancelled', 'discarded', 'delivered', null]

/** D1's offers, written out from the design (Today: only M's uncertain-delivery item). */
function offers(rendering: Rendering, state: State): Action[] {
  if (state === null) return []
  if (rendering === 'today') return ['retry', 'discard', 'hand-off']
  if (state === 'parked') return ['cancel', 'hand-off']
  if (state === 'queued' || state === 'awaiting-request') return ['cancel']
  if (state === 'dead' || state === 'uncertain') return ['retry', 'discard']
  return []
}
/** D1's named successful transition, or M removed; Today only by removal; Hand off only where M showed parked at the click. */
function transition(rendering: Rendering, action: Action, state: State, atClick: State): boolean {
  if (state === null) return true
  if (rendering === 'today') return false
  return action === 'retry' ? state === 'queued' : action === 'cancel' ? state === 'cancelled'
    : action === 'discard' ? state === 'discarded' : atClick === 'parked' && state !== 'parked'
}

interface Success { action: Action; early: Set<Rendering>; after: Set<Rendering> }
interface Model {
  pending: { id: string; action: Action; from: State; atClick: Record<Rendering, State>; seen: Partial<Record<Rendering, State>> } | null
  successes: Success[]
  refusal: { error: string; action: Action; from: State; cleared: Set<Rendering> } | null
  lastId: string | null
  lastAction: Action
  chat: { id: string; phase: 'pending' | 'done' | 'refused' | 'idle'; error: string } | null
  hold: { id: string; phase: 'pending' | 'done' | 'refused' | 'idle'; error: string } | null
  inList: boolean
  deadline: boolean
  /** A hand-off success for M is stored: no later hand-off refusal shows (D3, H3). */
  handedOff: boolean
}

const heldIn = (model: Model, rendering: Rendering) => model.successes.filter(each => !each.early.has(rendering) && !each.after.has(rendering))

/** M's state in a rendering's store data, read here without production helpers. */
function dataOf(rendering: Rendering): State {
  const mailbox = useTeamMailboxStore.getState().views[TEAM]
  const messages = useTeamMessageStore.getState().views[TEAM]
  switch (rendering) {
    case 'delivery': return mailbox?.messages.find(row => row.id === 'm')?.state ?? null
    case 'threads-list': return messages?.messages.find(row => row.id === 'm')?.state ?? null
    case 'threads-detail': return messages?.thread?.find(entry => entry.message.id === 'm')?.message.state ?? null
    case 'today': return useTeamWorkspaceDataStore.getState().views[TEAM]?.snapshot?.attention.some(item => item.link.id === 'm') ? 'uncertain' : null
  }
}

/** What the model says a rendering shows: its buttons and its alerts. */
function expectedRendering(model: Model, rendering: Rendering) {
  const state = dataOf(rendering)
  const offered = offers(rendering, state)
  const held = heldIn(model, rendering)
  const buttons: Record<string, ButtonState> = {}
  for (const action of offered) {
    const [label, pendingLabel, doneLabel] = LABELS[action]
    const pending = model.pending?.action === action
    const done = !model.pending && held[0]?.action === action
    buttons[BUTTON[action]] = { label: pending ? pendingLabel : done ? doneLabel : label, disabled: model.pending !== null || held.length > 0, busy: pending }
  }
  const refusal = model.refusal
  const shown = offered.length > 0 && !model.pending && held.length === 0 && refusal !== null && !refusal.cleared.has(rendering)
    && (refusal.action !== 'hand-off' || (offered.includes('hand-off') && !model.handedOff))
  return { buttons, alerts: shown ? [refusal!.action === 'hand-off' ? refusal!.error : `Refused: ${refusal!.error}`] : [] }
}

function actualRendering(root: ReactTestInstance, rendering: Rendering) {
  const host = root.findByProps({ 'data-rendering': rendering })
  const buttons: Record<string, ButtonState> = {}
  for (const node of host.findAll(node => node.type === 'button' && typeof node.props['data-testid'] === 'string')) {
    const id = node.props['data-testid'] as string
    buttons[TODAY_BUTTON[id] ? BUTTON[TODAY_BUTTON[id] as Action] : id] = buttonState(node)
  }
  return { buttons, alerts: host.findAll(node => node.type === 'p' && node.props.role === 'alert').map(textOf) }
}

function expectedChat(model: Model) {
  if (!model.inList) return { buttons: {}, alerts: [] }
  const label = (entry: Model['chat'], idle: string, pending: string, done: string): ButtonState =>
    ({ label: entry?.phase === 'pending' ? pending : entry?.phase === 'done' ? done : idle, disabled: entry?.phase === 'pending' || entry?.phase === 'done', busy: entry?.phase === 'pending' })
  const buttons: Record<string, ButtonState> = { 'submit-answers': label(model.chat, 'Submit answers', 'Sending…', 'Answer sent') }
  if (model.deadline) buttons['wait-for-me'] = label(model.hold, 'Wait for me', 'Holding…', 'Holding')
  const alerts = [model.hold, model.chat].flatMap(entry => entry?.phase === 'refused' ? [`Refused: ${entry.error}`] : [])
  return { buttons, alerts }
}

function actualChat(root: ReactTestInstance) {
  const host = root.findByProps({ 'data-pane': 'chat' })
  const buttons: Record<string, ButtonState> = {}
  for (const node of host.findAll(node => node.type === 'button' && typeof node.props['data-testid'] === 'string')) buttons[node.props['data-testid'] as string] = buttonState(node)
  return { buttons, alerts: host.findAll(node => node.type === 'p' && node.props.role === 'alert').map(textOf) }
}

const deadline = { at: new Date(Date.now() + 3_600_000).toISOString(), answers: { 'Deploy?': { options: ['Go'] } } }
const question: ChatPendingRequest = { kind: 'question', requestId: 'q1', at: '2026-10-24T10:00:00.000Z', autoAnswer: deadline,
  questions: [{ question: 'Deploy?', header: 'Deploy', multiSelect: false, options: [{ label: 'Go' }, { label: 'Wait' }] }] }
let sequence = 0
const chatSnapshot = (): ServerMessage => ({
  type: 'chat-snapshot', sessionId: SESSION, profileId: 'default', status: 'waiting', throughSequence: 0, events: [], pendingRequests: [question],
  commands: { status: 'unavailable', commands: [] }, activity: null, contextUsage: null, usage: null, workers: [], backgroundTasks: [],
  notifications: [], model: null,
} as unknown as ServerMessage)
const chatEvent = (type: 'question_auto_answer_held' | 'request_resolved'): ServerMessage =>
  ({ type: 'chat-events', sessionId: SESSION, events: [{ id: `e${++sequence}`, sequence, at: '2026-10-24T10:00:01.000Z', type, requestId: 'q1', outcome: 'answered' } as unknown as ChatEvent] })

function Host({ sent }: { sent: ClientMessage[] }) {
  const requests = useChatStore(state => state.sessions[SESSION]?.pendingRequests ?? [])
  return <div>
    <Renderings messageId="m" sent={sent} />
    <div data-pane="chat"><ChatRequests requests={requests} sessionId={SESSION} sendMessage={next => { sent.push(next) }} disabled={false} /></div>
  </div>
}

/** mulberry32, as in src/server/__tests__/helpers/digestHarness.ts. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6D2B79F5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}

let renderer: TestRenderer.ReactTestRenderer | null = null
/** Compare one observation with the model; a mismatch names the whole event sequence. */
function same(trace: string[], actual: unknown, expected: unknown): void {
  if (!Bun.deepEquals(actual, expected)) {
    throw new Error(`${trace.join('\n')}\nactual:   ${JSON.stringify(actual)}\nexpected: ${JSON.stringify(expected)}`)
  }
  expect(actual).toEqual(expected as never)
}
afterEach(() => { if (renderer) act(() => renderer!.unmount()); renderer = null })

/** Fill every empty hand-off target and choose the answer, as a user would before clicking. */
function fill(root: ReactTestInstance): void {
  for (const input of root.findAll(node => node.type === 'input' && node.props['aria-label'] === 'Hand off target' && node.props.value === '')) {
    act(() => { input.props.onChange({ target: { value: 'devs' } }) })
  }
  const go = root.findAll(node => node.type === 'input' && node.props.name === 'q1-Deploy')[0]
  if (go && !go.props.checked) act(() => { go.props.onChange({ target: { checked: true } }) })
}

type Handler = { kind: 'mailbox'; rendering: Rendering; action: Action; run: () => void } | { kind: 'answer' | 'hold'; run: () => void }
function handlers(root: ReactTestInstance): Handler[] {
  const out: Handler[] = []
  for (const rendering of RENDERINGS) {
    const host = root.findByProps({ 'data-rendering': rendering })
    for (const node of host.findAll(node => node.type === 'button' && typeof node.props['data-testid'] === 'string')) {
      const id = node.props['data-testid'] as string
      const action = (TODAY_BUTTON[id] ?? Object.entries(BUTTON).find(([, button]) => button === id)?.[0]) as Action | undefined
      if (action) out.push({ kind: 'mailbox', rendering, action, run: node.props.onClick })
    }
  }
  const pane = root.findByProps({ 'data-pane': 'chat' })
  const form = pane.findAll(node => node.type === 'form')[0]
  const submit = form?.props.onSubmit as ((event: { preventDefault: () => void }) => void) | undefined
  if (submit) out.push({ kind: 'answer', run: () => submit({ preventDefault: () => {} }) })
  const wait = pane.findAll(node => node.type === 'button' && node.props['data-testid'] === 'wait-for-me')[0]
  if (wait) out.push({ kind: 'hold', run: wait.props.onClick })
  return out
}

test('P-C: 500 seeded sequences (seed 0x7e4d) of clicks, results, errors, reconnects, applied and untouched frames, held and resolved events, captured handlers and remounts keep every control to D1', () => {
  const next = mulberry32(SEED)
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!
  for (let index = 0; index < propertyCases(CASES); index++) {
    resetCommandStores()
    const h = createRouterHarness()
    const sent: ClientMessage[] = []
    const trace: string[] = [`case ${index}`]
    const start = pick(['queued', 'parked', 'dead', 'uncertain'] as const)
    openRenderings()
    sequence = 0
    h.push(deliveryFrame([message('m', start)]), listFrame([message('m', start)]), threadFrame([message('m', start)]),
      todayFrame(start === 'uncertain' ? [deliveryItem('m')] : []), chatSnapshot())
    const model: Model = { pending: null, successes: [], refusal: null, lastId: null, lastAction: 'retry', chat: null, hold: null, inList: true, deadline: true, handedOff: false }
    const mount = () => { act(() => { renderer = TestRenderer.create(<Host sent={sent} />) }); fill(renderer!.root) }
    mount()
    let captured: Handler[] = []
    let errors = 0
    const observe = (rendering: Rendering) => {
      const shown = dataOf(rendering)
      if (model.pending) model.pending.seen[rendering] = shown
      for (const success of model.successes) success.after.add(rendering)
      if (model.refusal && shown !== model.refusal.from) model.refusal.cleared.add(rendering)
    }
    const run = (handler: Handler) => {
      const before = sent.length
      const atClick = Object.fromEntries(RENDERINGS.map(each => [each, dataOf(each)])) as Record<Rendering, State>
      act(() => handler.run())
      const frames = sent.slice(before).filter(frame => 'requestId' in frame && frame.requestId !== undefined || 'clientRequestId' in frame && frame.clientRequestId !== undefined)
      if (handler.kind === 'mailbox') {
        const eligible = !model.pending && heldIn(model, handler.rendering).length === 0 && offers(handler.rendering, atClick[handler.rendering]).includes(handler.action)
        same(trace, frames.map(frame => frame.type), eligible ? [`team-mailbox-${handler.action}`] : [])
        if (eligible) {
          const id = (frames[0] as { requestId: string }).requestId
          model.pending = { id, action: handler.action, from: atClick[handler.rendering], atClick, seen: {} }
          model.refusal = null
          model.lastId = id
          model.lastAction = handler.action
        }
      } else {
        const entry = handler.kind === 'answer' ? model.chat : model.hold
        const eligible = model.inList && (handler.kind === 'answer' || model.deadline) && entry?.phase !== 'pending' && entry?.phase !== 'done'
        same(trace, frames.map(frame => frame.type), eligible ? [handler.kind === 'answer' ? 'chat-answer' : 'chat-question-hold'] : [])
        if (eligible) {
          const fresh = { id: (frames[0] as { clientRequestId: string }).clientRequestId, phase: 'pending' as const, error: '' }
          if (handler.kind === 'answer') model.chat = fresh
          else model.hold = fresh
        }
      }
    }
    const length = 1 + Math.floor(next() * 40)
    for (let step = 0; step < length; step++) {
      const kind = pick(['click', 'click', 'captured', 'capture', 'result', 'result', 'error', 'reconnect', 'frame', 'frame', 'frame',
        'untouched', 'untouched', 'untouched', 'reopen', 'chat-result', 'held', 'resolved', 'remount'] as const)
      const rendering = pick(RENDERINGS)
      const state = pick(STATES)
      trace.push(`${kind} ${rendering} ${state}`)
      if (kind === 'click') {
        const live = handlers(renderer!.root)
        if (live.length > 0) run(pick(live))
      } else if (kind === 'capture') {
        captured = handlers(renderer!.root)
      } else if (kind === 'captured') {
        if (captured.length > 0) run(pick(captured))
      } else if (kind === 'result') {
        const own = next() < 0.7 && model.lastId !== null
        const ok = next() < 0.6
        const requestId = own ? model.lastId! : 'another-id'
        const error = `E${++errors}`
        trace.push(`  ${own ? 'own' : 'other'} ${ok ? 'ok' : error}`)
        h.push(model.lastAction === 'hand-off'
          ? ok ? { type: 'team-mailbox-hand-off-result', teamPath: TEAM, messageId: 'm', ok: true, forwardedId: 'fwd', requestId }
            : { type: 'team-mailbox-hand-off-result', teamPath: TEAM, messageId: 'm', ok: false, error, requestId }
          : ok ? { type: 'team-mailbox-result', teamPath: TEAM, requestId, messageId: 'm', action: model.lastAction, ok: true }
            : { type: 'team-mailbox-result', teamPath: TEAM, requestId, messageId: 'm', action: model.lastAction, ok: false, error })
        if (model.lastAction === 'hand-off' && ok) model.handedOff = true
        const pending = model.pending
        if (pending && pending.id === requestId) {
          if (ok) {
            const early = new Set(RENDERINGS.filter(each => each in pending.seen && transition(each, pending.action, pending.seen[each]!, pending.atClick[each])))
            model.successes.unshift({ action: pending.action, early, after: new Set() })
          } else {
            model.refusal = { error, action: pending.action, from: pending.from, cleared: new Set() }
          }
          model.pending = null
        }
      } else if (kind === 'error') {
        h.push({ type: 'error', message: 'Message state changed; this action is no longer available' })
      } else if (kind === 'reconnect') {
        h.reconnect()
        model.pending = null
        for (const entry of [model.chat, model.hold]) if (entry?.phase === 'pending') entry.phase = 'idle'
      } else if (kind === 'frame') {
        const rows = (state === null ? [] : [message('m', state)]).concat(message('o', 'queued'))
        let covered = true
        if (rendering === 'delivery') h.push(deliveryFrame(rows))
        else if (rendering === 'threads-list' && state !== null && next() < 0.5) {
          // A push observes M only when M is in the list before or after it.
          const listed = dataOf('threads-list') !== null
          h.push(listPush([message('m', state)]))
          covered = listed || dataOf('threads-list') !== null
        } else if (rendering === 'threads-list') h.push(listFrame(rows))
        else if (rendering === 'threads-detail') h.push(threadFrame(rows))
        else h.push(todayFrame(state === 'uncertain' || (state !== null && next() < 0.3) ? [deliveryItem('m'), deliveryItem('o')] : [deliveryItem('o')]))
        if (covered) observe(rendering)
      } else if (kind === 'untouched') {
        const rows = state === null ? [] : [message('m', state)]
        h.push(pick([deliveryFrame(rows, 'other'), listPush([message('o', state ?? 'dead')]), attentionFrame(state === null ? [] : [deliveryItem('m')]),
          threadFrame(rows, 't-2'), todayFrame(state === null ? [] : [deliveryItem('m')], 'other')]))
      } else if (kind === 'reopen') {
        act(() => { useTeamMailboxStore.getState().close(TEAM); useTeamMailboxStore.getState().open(TEAM) })
        h.push(deliveryFrame(state === null ? [] : [message('m', state)]))
        observe('delivery')
      } else if (kind === 'chat-result') {
        const hold = next() < 0.5
        const entry = hold ? model.hold : model.chat
        const own = next() < 0.7 && entry !== null
        const ok = next() < 0.5
        const error = `E${++errors}`
        const clientRequestId = own ? entry!.id : 'another-id'
        trace.push(`  ${hold ? 'hold' : 'answer'} ${own ? 'own' : 'other'} ${ok ? 'ok' : error}`)
        h.push(ok ? { type: 'chat-request-result', sessionId: SESSION, requestId: 'q1', clientRequestId, action: hold ? 'hold' : 'answer', ok: true }
          : { type: 'chat-request-result', sessionId: SESSION, requestId: 'q1', clientRequestId, action: hold ? 'hold' : 'answer', ok: false, error })
        if (own && entry!.phase === 'pending') { entry!.phase = ok ? 'done' : 'refused'; entry!.error = error }
      } else if (kind === 'held') {
        if (model.inList && model.deadline) { h.push(chatEvent('question_auto_answer_held')); model.deadline = false; model.hold = null }
      } else if (kind === 'resolved') {
        if (model.inList) { h.push(chatEvent('request_resolved')); model.inList = false; model.chat = null; model.hold = null }
      } else {
        act(() => renderer!.unmount())
        mount()
      }
      fill(renderer!.root)
      for (const each of RENDERINGS) {
        same([...trace, each], actualRendering(renderer!.root, each), expectedRendering(model, each))
      }
      same([...trace, 'chat'], actualChat(renderer!.root), expectedChat(model))
    }
    act(() => renderer!.unmount())
    renderer = null
  }
})
