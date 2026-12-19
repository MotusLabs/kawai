// team-pending-feedback design D9: the client router accepts the correlated
// result frames of a keyed mailbox command (D2), a keyed chat request (D4)
// and a keyed Metrics Refresh (D10). The mailbox and chat results settle
// only `teamCommandStore` (slice 3, teamCommand*.test.tsx), and a refresh
// result settles only the metrics store's `refresh` entry (slice 6,
// teamPendingMetricsRefresh.test.tsx). Whatever `ok` they carry, they run no
// action of the other view stores below, send nothing and never reach the
// error banner: a refusal shows where its own control shows it, not as an
// untagged error.
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import type { MutableRefObject } from 'react'
import type { ServerMessage } from '@shared/types'
import { createMessageRouter } from '../protocol/messageRouter'
import type { MessageRouterDeps } from '../protocol/types'
import { useChatDebugStore } from '../stores/chatDebugStore'
import { useChatStore } from '../stores/chatStore'
import { useMetricsStore } from '../stores/metricsStore'
import { useSessionStore } from '../stores/sessionStore'
import { useTeamMailboxStore } from '../stores/teamMailboxStore'
import { useTeamMessageStore } from '../stores/teamMessageStore'

const frames: ServerMessage[] = [
  { type: 'team-mailbox-result', teamPath: '/repo', requestId: 'req-1', messageId: 'msg-1', action: 'cancel', ok: true },
  { type: 'team-mailbox-result', teamPath: '/repo', requestId: 'req-1', messageId: 'msg-1', action: 'retry', ok: false, error: 'Cannot retry: the recipient session no longer exists' },
  { type: 'team-mailbox-result', teamPath: '/repo', requestId: 'req-1', messageId: 'msg-1', action: 'discard', ok: false, error: 'Message does not belong to this team' },
  { type: 'chat-request-result', sessionId: 'chat-1', requestId: 'req-a', clientRequestId: 'client-1', action: 'approval', ok: true },
  { type: 'chat-request-result', sessionId: 'chat-1', requestId: 'req-a', clientRequestId: 'client-1', action: 'answer', ok: false, error: 'No pending question' },
  { type: 'chat-request-result', sessionId: 'chat-1', requestId: 'req-a', clientRequestId: 'client-1', action: 'hold', ok: false, error: 'Unknown chat session chat-1' },
]
/** The keyed Refresh's answers (D10): they run the metrics store's `applyRefreshResult` and nothing else. */
const refreshResults: ServerMessage[] = [
  { type: 'process-metrics-refresh-result', teamPath: '/repo', requestId: 'req-1', ok: true },
  { type: 'process-metrics-refresh-result', teamPath: '/repo', requestId: 'req-1', ok: false, error: 'unknown-team: /nowhere' },
  { type: 'process-metrics-refresh-result', teamPath: '/repo', requestId: 'req-1', ok: false, error: 'Superseded by a newer metrics request', superseded: true },
]

/** A store's state read as its actions; a result frame must run none of them. */
type Actions = Record<string, () => unknown>
type Spy = ReturnType<typeof spyOn<Actions, string>>
/** The stores a result frame could be misrouted to. */
const stores = [useSessionStore, useChatStore, useChatDebugStore, useTeamMailboxStore, useTeamMessageStore, useMetricsStore]
/** Each store's state as it was, read again at the assertion; unknown, so the six states compare as one type. */
let watched: { store: unknown; read: () => unknown; state: unknown; names: string[]; spies: Spy[] }[]
/** What the router asked of its deps; a result frame asks nothing. */
let effects: { transientErrors: string[]; sent: unknown[]; cleared: number }
let deps: MessageRouterDeps

beforeEach(() => {
  const emptyRef = <T,>(): MutableRefObject<T> => ({ current: undefined as unknown as T })
  effects = { transientErrors: [], sent: [], cleared: 0 }
  deps = {
    getConnectionEpoch: () => 1,
    sendClient: message => { effects.sent.push(message) },
    setTransientError: message => { effects.transientErrors.push(message) },
    clearTransientError: () => { effects.cleared += 1 },
    openSessionFormPrefilled: () => {},
    setPendingHibernatingSession: () => {},
    pendingKills: { current: new Map() },
    pendingHibernateSelection: emptyRef(),
    pendingWakeSelection: emptyRef(),
    pendingWorktreeLaunch: emptyRef(),
    pendingChangeLaunch: emptyRef(),
  }
  watched = stores.map(useStore => {
    const state: unknown = useStore.getState()
    const actions = state as Actions
    const names = Object.keys(actions).filter(key => typeof actions[key] === 'function')
    const spies = names.map(key => spyOn(actions, key))
    return { store: useStore, read: () => useStore.getState(), state, names, spies }
  })
})

afterEach(() => {
  for (const { spies } of watched) for (const spy of spies) spy.mockRestore()
})

test('the router accepts each correlated result frame and ignores it', () => {
  // The watch found actions in every store; an empty watch would pass by itself.
  for (const { spies } of watched) expect(spies.length).toBeGreaterThan(0)

  const route = createMessageRouter(deps)
  for (const frame of frames) route(frame)

  for (const { read, state, spies } of watched) {
    // No action ran, and the store still hands out the very state object it did.
    for (const spy of spies) expect(spy).not.toHaveBeenCalled()
    expect(read()).toBe(state)
  }
  expect(effects).toEqual({ transientErrors: [], sent: [], cleared: 0 })
})

test('a keyed Refresh result reaches the metrics store alone, and changes nothing while no Refresh waits', () => {
  for (const { spies } of watched) expect(spies.length).toBeGreaterThan(0)

  const route = createMessageRouter(deps)
  for (const frame of refreshResults) route(frame)

  for (const { store, read, state, names, spies } of watched) {
    // Only the metrics store's own settlement ran, once per frame; every other store ran nothing.
    const ran = names.filter((_, index) => spies[index]!.mock.calls.length > 0)
    expect(ran).toEqual(store === useMetricsStore ? ['applyRefreshResult'] : [])
    // An idle entry ignores each result: the store still hands out the very state object it did.
    expect(read()).toBe(state)
  }
  expect(effects).toEqual({ transientErrors: [], sent: [], cleared: 0 })
})
