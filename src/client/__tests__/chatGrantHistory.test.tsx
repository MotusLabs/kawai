// Table G rows G11 and G14 of quiet-tool-rows (design D5, "The mark and the
// loaded history"): the mark is a property of the client's loaded set. The
// client store merges a snapshot with an earlier page or a live batch, and
// the rendered transcript marks the call once both halves are loaded, in
// either order. G14 cuts the history with the real `historyWindow`.
import { afterEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { ChatEvent } from '@shared/chat'
import type { ServerMessage } from '@shared/types'
import ChatMessages from '../components/chat/ChatMessages'
import { useChatStore } from '../stores/chatStore'
import { historyWindow } from '../../server/chat/historyWindow'

const SESSION = 'chat-grant-history'
const AT = '2026-12-08T10:00:00.000Z'

const turnStarted = (turnId: string, sequence = 0): ChatEvent => ({ type: 'turn_started', id: `start-${turnId}`, sequence, at: AT, turnId })
const call = (toolCallId: string, sequence = 0): ChatEvent => ({
  type: 'tool_call', id: `call-${toolCallId}`, sequence, at: AT, turnId: 't1', toolCallId, tool: 'Bash', input: { command: 'ls' },
})
const result = (toolCallId: string, sequence = 0): ChatEvent => ({
  type: 'tool_result', id: `result-${toolCallId}`, sequence, at: AT, turnId: 't1', toolCallId, output: 'ok',
})
const grant = (toolCallId: string, sequence = 0): ChatEvent => ({
  type: 'request_resolved', id: `grant-${toolCallId}`, sequence, at: AT, requestId: `req-${toolCallId}`,
  outcome: 'allowed', decidedBy: 'policy', tool: 'Bash', toolCallId,
})
const text = (index: number, sequence = 0): ChatEvent => ({
  type: 'assistant_text', id: `text-${index}`, sequence, at: AT, turnId: 't1', messageId: `m-${index}`, text: `line ${index}`,
})

type Snapshot = Extract<ServerMessage, { type: 'chat-snapshot' }>
const snapshotOf = (events: ChatEvent[], throughSequence = 0, historyStartId = events[0]?.id ?? null): Snapshot => ({
  type: 'chat-snapshot', sessionId: SESSION, profileId: 'default', events, pendingRequests: [], status: 'waiting',
  throughSequence, historyHasOlder: true, historyStartId, commands: { status: 'unavailable', commands: [] }, activity: null,
  contextUsage: null, usage: null, model: null, workers: [], backgroundTasks: [], notifications: [],
})
const pageOf = (beforeId: string, events: ChatEvent[], hasOlder = false): Extract<ServerMessage, { type: 'chat-history-page' }> =>
  ({ type: 'chat-history-page', sessionId: SESSION, beforeId, events, hasOlder })

/** Claim the page the store would ask for and fold the reply, as the app does. */
const loadPage = (events: ChatEvent[], hasOlder = false) => {
  const request = useChatStore.getState().requestOlder(SESSION)
  expect(request).not.toBeNull()
  act(() => { useChatStore.getState().applyHistoryPage(pageOf(request!.beforeId, events, hasOlder)) })
  return request!.beforeId
}

const textOf = (node: ReactTestInstance): string =>
  node.children.map(child => typeof child === 'string' ? child : textOf(child)).join('')
const testIds = (root: ReactTestInstance, id: string) =>
  root.findAll(node => typeof node.type === 'string' && node.props['data-testid'] === id)
const rowsFor = (root: ReactTestInstance, toolCallId: string) =>
  root.findAll(node => node.type === 'details' && node.props['data-anchor-id'] === `tool:${toolCallId}`)

/** Render the store's loaded events and read the mark state of call `a`. */
const observe = () => {
  const events = useChatStore.getState().sessions[SESSION]?.events ?? []
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => { renderer = TestRenderer.create(<ChatMessages events={events} sessionId={SESSION} connected />) })
  const rows = rowsFor(renderer.root, 'a')
  const state = {
    rows: rows.length,
    marked: rows.flatMap(row => row.findAll(node => typeof node.type === 'string' && node.props['data-testid'] === 'tool-auto-approved')).map(textOf),
    standalone: testIds(renderer.root, 'auto-approved').length,
  }
  act(() => renderer.unmount())
  return state
}

afterEach(() => useChatStore.setState({ sessions: {}, closedAccountNotices: {} }))

describe('table G: the mark follows the loaded history (client store)', () => {
  // @covers: chat-sessions › Auto-approved activity is visible › Loading the missing half completes the mark
  test('G11 (a): a snapshot holds call a, then a page delivers its grant', () => {
    act(() => { useChatStore.getState().snapshot(snapshotOf([call('a'), result('a')])) })
    expect(observe()).toEqual({ rows: 1, marked: [], standalone: 0 })
    loadPage([turnStarted('t1'), grant('a')])
    expect(observe()).toEqual({ rows: 1, marked: ['Auto-approved'], standalone: 0 })
  })

  // @covers: chat-sessions › Auto-approved activity is visible › Loading the missing half completes the mark
  // @covers: chat-sessions › Auto-approved activity is visible › A grant arriving before its call is still marked
  test('G11 (b): a snapshot holds the grant, then a page delivers call a', () => {
    act(() => { useChatStore.getState().snapshot(snapshotOf([grant('a'), text(1)])) })
    expect(observe()).toEqual({ rows: 0, marked: [], standalone: 0 })
    loadPage([turnStarted('t1'), call('a')])
    expect(observe()).toEqual({ rows: 1, marked: ['Auto-approved'], standalone: 0 })
  })

  // @covers: chat-sessions › Auto-approved activity is visible › Loading the missing half completes the mark
  test('G11 (c): a snapshot holds call a, then a live batch delivers its grant', () => {
    act(() => { useChatStore.getState().snapshot(snapshotOf([call('a', 4)], 4)) })
    expect(observe()).toEqual({ rows: 1, marked: [], standalone: 0 })
    act(() => { useChatStore.getState().apply(SESSION, [grant('a', 5), result('a', 6)]) })
    expect(observe()).toEqual({ rows: 1, marked: ['Auto-approved'], standalone: 0 })
  })

  // @covers: chat-sessions › Auto-approved activity is visible › A grant arriving before its call is still marked
  test('G14: a grant before its call, cut from it by the real history window, marks the call once paged in', () => {
    const history = [turnStarted('t1'), grant('a'), call('a'), result('a'), ...Array.from({ length: 498 }, (_, index) => text(index))]
    const attach = historyWindow(history)
    expect(attach.events[0]!.id).toBe('call-a')
    expect(attach.events.map(event => event.id)).not.toContain('grant-a')
    expect(attach.hasOlder).toBe(true)
    act(() => { useChatStore.getState().snapshot(snapshotOf(attach.events, 0, attach.startId ?? undefined)) })
    expect(observe()).toEqual({ rows: 1, marked: [], standalone: 0 })
    const request = useChatStore.getState().requestOlder(SESSION)
    expect(request?.beforeId).toBe('call-a')
    const page = historyWindow(history, { beforeId: request!.beforeId })
    expect(page.events.map(event => event.id)).toContain('grant-a')
    act(() => { useChatStore.getState().applyHistoryPage(pageOf(request!.beforeId, page.events, page.hasOlder)) })
    expect(observe()).toEqual({ rows: 1, marked: ['Auto-approved'], standalone: 0 })
  })
})
