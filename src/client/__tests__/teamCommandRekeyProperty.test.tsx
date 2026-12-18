// team-pending-feedback D1 across a team key move (review finding F2, the
// Lead's ownership invariant, note-66f15f00): seeded sequences over one
// message M seen under an unresolved worktree key and the canonical key. Each
// of the three stores opens or closes its view under either key, frames reach
// each rendering under either key, Retry, Discard or Cancel is clicked
// through the rendered controls (at most one request in flight per key, so up
// to two in total),
// results arrive in either order, the connection drops, and the views move to
// the canonical key once, each store keeping its own view or the moved one.
// Every frame goes through the real protocol router. After each event the
// rendered controls under both keys are compared with a model written here,
// one record per request: an observation reaches every request of its key; a
// pending request locks every control, the newest pending click's button
// showing its pending label; a success holds a rendering until a pre-result
// observation there showed its action's transition or M's removal, or an
// observation of M there after the result, the newest held click's button
// showing its done label; the newest click's refusal shows unless an
// observation after it showed M in another state. The model reads the
// stores' data directly and imports no production rule beyond the base
// `mailboxCommandsFor` (the Lead's resolution, note-3699a159). On the move a
// rendering keeps the observations of the view its store kept; a release or
// clear earned before the move stays.
import { afterEach, expect, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { MessageState } from '@shared/team'
import type { ClientMessage, ServerMessage } from '@shared/types'
import { useTeamMailboxStore } from '../stores/teamMailboxStore'
import { useTeamMessageStore } from '../stores/teamMessageStore'
import { useTeamWorkspaceDataStore } from '../stores/teamWorkspaceDataStore'
import { rekeyTeamViewsForTests } from '../stores/teamViewMigration'
import { useTeamCommandStore } from '../stores/teamCommandStore'
import { clearTeamKeyAliases } from '../utils/teamKeyAliases'
import { mailboxCommandsFor } from '../components/team/MailboxActions'
import { propertyCases } from '../../server/__tests__/helpers/propertyCases'
import {
  Renderings, TEAM, buttonKey, buttonState, createRouterHarness, deliveryFrame, deliveryItem, listFrame, mailboxSends, message,
  okResult, refusedResult, resetCommandStores, textOf, threadFrame, todayFrame, type ButtonState, type Rendering,
} from './support/teamCommandHarness'

const SEED = 0xf2c1
const CASES = 200
const WT = 'wt'
type Key = typeof TEAM | typeof WT
type Store = 'mailbox' | 'messages' | 'today'
type State = MessageState | null
const RENDERINGS: Rendering[] = ['delivery', 'threads-list', 'threads-detail', 'today']
const STORE_OF: Record<Rendering, Store> = { delivery: 'mailbox', 'threads-list': 'messages', 'threads-detail': 'messages', today: 'today' }
const LABELS: Record<string, [string, string, string]> = {
  'mailbox-cancel': ['Cancel', 'Cancelling…', 'Cancelled'], 'mailbox-retry': ['Retry', 'Retrying…', 'Retried'],
  'mailbox-discard': ['Discard', 'Discarding…', 'Discarded'],
}
const TODAY_BUTTON: Record<string, string> = { 'today-retry': 'mailbox-retry', 'today-discard': 'mailbox-discard' }
type Action = 'retry' | 'discard' | 'cancel'
const ACTION_OF: Record<string, Action> = { 'mailbox-retry': 'retry', 'mailbox-discard': 'discard', 'mailbox-cancel': 'cancel' }
const DONE_STATE: Record<Action, MessageState> = { retry: 'queued', discard: 'discarded', cancel: 'cancelled' }

/** One request's record in the model: everything D1 needs, owned by that request alone. */
interface Request {
  id: string
  key: Key
  action: Action
  order: number
  from: State
  state: 'pending' | 'done' | 'refused' | 'idle'
  error: string
  resultTick: number
  seen: Partial<Record<Rendering, State>>
  released: Set<Rendering>
  cleared: Set<Rendering>
}

/** M's state in a rendering's data under `key`, read without production helpers. */
function dataOf(rendering: Rendering, key: Key): State {
  const messages = useTeamMessageStore.getState().views[key]
  switch (rendering) {
    case 'delivery': return useTeamMailboxStore.getState().views[key]?.messages.find(row => row.id === 'm')?.state ?? null
    case 'threads-list': return messages?.messages.find(row => row.id === 'm')?.state ?? null
    case 'threads-detail': return messages?.thread?.find(entry => entry.message.id === 'm')?.message.state ?? null
    case 'today': return useTeamWorkspaceDataStore.getState().views[key]?.snapshot?.attention.some(item => item.link.id === 'm') ? 'uncertain' : null
  }
}
const storeOpen = (store: Store, key: Key): boolean => store === 'mailbox' ? useTeamMailboxStore.getState().views[key]?.open === true
  : store === 'messages' ? useTeamMessageStore.getState().views[key]?.open === true : useTeamWorkspaceDataStore.getState().views[key] !== undefined
const offers = (rendering: Rendering, state: State): string[] => state === null ? []
  : rendering === 'today' ? ['mailbox-retry', 'mailbox-discard']
  : mailboxCommandsFor(state).map(type => type.replace('team-', ''))
/** The action's named transition, or M removed; Today only by removal. */
const transition = (rendering: Rendering, action: Action, state: State): boolean =>
  state === null || (rendering !== 'today' && state === DONE_STATE[action])

function expected(requests: Request[], rendering: Rendering, key: Key) {
  const offered = offers(rendering, dataOf(rendering, key))
  const own = requests.filter(each => each.key === key).sort((a, b) => b.order - a.order)
  const pending = own.find(each => each.state === 'pending')
  const held = own.filter(each => each.state === 'done' && !each.released.has(rendering))
  const buttons: Record<string, ButtonState> = {}
  for (const id of offered) {
    const [label, pendingLabel, doneLabel] = LABELS[id]!
    const busy = pending !== undefined && ACTION_OF[id] === pending.action
    const done = pending === undefined && held.length > 0 && ACTION_OF[id] === held[0]!.action
    buttons[id] = { label: busy ? pendingLabel : done ? doneLabel : label, disabled: pending !== undefined || held.length > 0, busy }
  }
  const newest = own[0]
  const alert = offered.length > 0 && !pending && held.length === 0 && newest?.state === 'refused' && !newest.cleared.has(rendering)
  return { buttons, alerts: alert ? [`Refused: ${newest.error}`] : [] }
}

function actual(root: ReactTestInstance, rendering: Rendering) {
  const host = root.findByProps({ 'data-rendering': rendering })
  const buttons: Record<string, ButtonState> = {}
  for (const node of host.findAll(node => node.type === 'button' && buttonKey(node) !== undefined)) {
    const id = TODAY_BUTTON[buttonKey(node)!] ?? buttonKey(node)!
    if (id in LABELS) buttons[id] = buttonState(node)
  }
  return { buttons, alerts: host.findAll(node => node.type === 'p' && node.props.role === 'alert').map(textOf) }
}

/** mulberry32, as in teamCommandProperty. */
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

const renderers: TestRenderer.ReactTestRenderer[] = []
afterEach(() => { for (const each of renderers.splice(0)) act(() => each.unmount()) })

function frameFor(rendering: Rendering, key: Key, state: State): ServerMessage {
  const rows = [...(state === null ? [] : [message('m', state)]), message('o', 'queued')]
  switch (rendering) {
    case 'delivery': return deliveryFrame(rows, key)
    case 'threads-list': return listFrame(rows, key)
    case 'threads-detail': return threadFrame(rows, 't-1', key)
    case 'today': return todayFrame(state === null ? [deliveryItem('o')] : [deliveryItem('m'), deliveryItem('o')], key)
  }
}
function setOpen(store: Store, key: Key, open: boolean): void {
  act(() => {
    if (store === 'mailbox') useTeamMailboxStore.getState()[open ? 'open' : 'close'](key)
    else if (store === 'messages') {
      if (open) { useTeamMessageStore.getState().open(key); useTeamMessageStore.getState().select(key, 't-1') } else useTeamMessageStore.getState().close(key)
    } else if (open) useTeamWorkspaceDataStore.getState().open(key)
    else useTeamWorkspaceDataStore.setState(state => { const views = { ...state.views }; delete views[key]; return { views } })
  })
}

test('F2 class: 200 seeded sequences (seed 0xf2c1) over the worktree and canonical keys, one rekey, up to one Retry, Discard or Cancel in flight per key, results in either order and reconnects keep every request\'s observations, releases and refusals to D1', () => {
  const next = mulberry32(SEED)
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!
  // Every case runs; the failing ones are listed together with their event traces.
  const failures: string[] = []
  for (let index = 0; index < propertyCases(CASES); index++) {
    try { runCase(index) } catch (error) { failures.push((error as Error).message.split('\n').slice(0, 60).join('\n')) }
    for (const each of renderers.splice(0)) act(() => each.unmount())
  }
  expect(failures).toEqual([])

  function runCase(index: number): void {
    resetCommandStores(); clearTeamKeyAliases()
    const h = createRouterHarness()
    const trace: string[] = [`case ${index}`]
    const requests: Request[] = []
    const lastObs: Record<Key, Partial<Record<Rendering, number>>> = { [TEAM]: {}, [WT]: {} } as Record<Key, Partial<Record<Rendering, number>>>
    let tick = 0, order = 0, errors = 0
    let keys: Key[] = [WT, TEAM]
    const sent: Record<Key, ClientMessage[]> = { [TEAM]: [], [WT]: [] } as Record<Key, ClientMessage[]>
    const roots: Partial<Record<Key, TestRenderer.ReactTestRenderer>> = {}
    for (const key of keys) {
      act(() => { roots[key] = TestRenderer.create(<Renderings messageId="m" sent={sent[key]} teamPath={key} />) })
      renderers.push(roots[key]!)
    }
    for (const store of ['mailbox', 'messages', 'today'] as const) setOpen(store, WT, true)
    const observe = (rendering: Rendering, key: Key) => {
      const shown = dataOf(rendering, key)
      lastObs[key][rendering] = ++tick
      for (const request of requests.filter(each => each.key === key)) {
        if (request.state === 'pending') request.seen[rendering] = shown
        if (request.state === 'done') request.released.add(rendering)
        if (request.state === 'refused' && shown !== request.from) request.cleared.add(rendering)
      }
    }
    // Start where Retry is offered: dead M (Today: its item) in every view under the worktree key, and in
    // each canonical view the case opens.
    for (const store of ['mailbox', 'messages', 'today'] as const) if (next() < 0.5) setOpen(store, TEAM, true)
    for (const key of keys) for (const rendering of RENDERINGS) {
      if (storeOpen(STORE_OF[rendering], key)) { h.push(frameFor(rendering, key, rendering === 'today' ? 'uncertain' : 'dead')); observe(rendering, key) }
    }
    // Two phases around the move (most cases move once): clicks weigh more before it, frames and results after.
    const before = 1 + Math.floor(next() * 10), after = 1 + Math.floor(next() * 16), moves = next() < 0.9
    const BEFORE = ['open', 'close', 'frame', 'frame', 'click', 'click', 'click', 'click', 'result', 'reconnect'] as const
    const AFTER = ['open', 'close', 'frame', 'frame', 'frame', 'click', 'click', 'result', 'result', 'result', 'reconnect'] as const
    for (let step = 0; step < before + 1 + after; step++) {
      const kind = step < before ? pick(BEFORE) : step === before ? (moves ? 'rekey' : 'frame') : pick(AFTER)
      const key = pick(keys)
      const rendering = pick(RENDERINGS)
      const store = pick(['mailbox', 'messages', 'today'] as const)
      const state = rendering === 'today' ? pick(['uncertain', null] as const)
        : pick(['dead', 'dead', 'queued', 'queued', null, 'cancelled', 'discarded'] as const)
      trace.push(`${kind} ${key} ${kind === 'open' || kind === 'close' ? store : rendering} ${state}`)
      if (kind === 'open') {
        if (!storeOpen(store, key)) setOpen(store, key, true)
      } else if (kind === 'close') {
        if (storeOpen(store, key)) setOpen(store, key, false)
      } else if (kind === 'frame') {
        if (storeOpen(STORE_OF[rendering], key)) { h.push(frameFor(rendering, key, state)); observe(rendering, key) }
      } else if (kind === 'click') {
        const host = roots[key]!.root.findByProps({ 'data-rendering': rendering })
        const buttons = host.findAll(node => node.type === 'button' && (TODAY_BUTTON[buttonKey(node) ?? ''] ?? buttonKey(node) ?? '') in ACTION_OF)
        if (buttons.length > 0) {
          const button = pick(buttons)
          const id = TODAY_BUTTON[buttonKey(button)!] ?? buttonKey(button)!
          trace.push(`  ${id}`)
          const before = mailboxSends(sent[key]).length
          const data = dataOf(rendering, key)
          act(() => { button.props.onClick() })
          const own = requests.filter(each => each.key === key)
          const eligible = !own.some(each => each.state === 'pending') && !own.some(each => each.state === 'done' && !each.released.has(rendering))
            && offers(rendering, data).includes(id)
          const frames = mailboxSends(sent[key]).slice(before)
          if (frames.length !== (eligible ? 1 : 0)) throw new Error(`${trace.join('\n')}\nsent ${frames.length}, eligible ${eligible}`)
          if (eligible) requests.push({ id: frames[0]!.requestId!, key, action: ACTION_OF[id]!, order: ++order, from: data, state: 'pending', error: '', resultTick: 0, seen: {}, released: new Set(), cleared: new Set() })
        }
      } else if (kind === 'result') {
        const open = requests.filter(each => each.state === 'pending' || (each.state === 'idle' && next() < 0.3))
        if (open.length > 0) {
          const request = pick(open)
          const ok = next() < 0.55
          const error = `E${++errors}`
          trace.push(`  ${request.id.slice(0, 6)} ${ok ? 'ok' : error}`)
          h.push(ok ? okResult(request.id, request.action) : refusedResult(request.id, error, request.action))
          if (request.state === 'pending') {
            request.resultTick = ++tick
            if (ok) {
              request.state = 'done'
              for (const each of RENDERINGS) if (each in request.seen && transition(each, request.action, request.seen[each]!)) request.released.add(each)
            } else { request.state = 'refused'; request.error = error }
          }
        }
      } else if (kind === 'reconnect') {
        h.reconnect()
        for (const request of requests) if (request.state === 'pending') request.state = 'idle'
      } else if (keys.length === 2) {
        // The move: each store keeps the canonical view when it has one, else takes the moved one.
        const source = Object.fromEntries(RENDERINGS.map(each => [each, storeOpen(STORE_OF[each], TEAM) ? TEAM : WT])) as Record<Rendering, Key>
        act(() => { rekeyTeamViewsForTests(WT, TEAM) })
        for (const request of requests) {
          const side = request.key
          for (const each of RENDERINGS) {
            if (source[each] === side) continue
            delete request.seen[each]
            if (request.state === 'done' && (lastObs[source[each]][each] ?? 0) > request.resultTick) request.released.add(each)
          }
          request.key = TEAM
        }
        lastObs[TEAM] = Object.fromEntries(RENDERINGS.flatMap(each => lastObs[source[each]][each] === undefined ? [] : [[each, lastObs[source[each]][each]!]]))
        keys = [TEAM]
      }
      for (const each of keys) for (const rendering of RENDERINGS) {
        const got = actual(roots[each]!.root, rendering), want = expected(requests, rendering, each)
        if (!Bun.deepEquals(got, want)) {
          throw new Error(`${trace.join('\n')}\n${each} ${rendering}\nactual:   ${JSON.stringify(got)}\nexpected: ${JSON.stringify(want)}\nmodel: ${JSON.stringify(requests, (_, v) => v instanceof Set ? [...v] : v)}\nstore: ${JSON.stringify(useTeamCommandStore.getState().entries)}`)
        }
      }
    }
  }
})
