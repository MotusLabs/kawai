// Table C of quiet-tool-rows (design, "C — the expanded entry"), rows C10–C12:
// the fault cases bounded-chat-snapshot pinned as E14, E15 and E20, with the
// loading line in place of the preview. A stale download is aborted and its
// body discarded; a WebSocket reconnect keeps the one download; a result
// whose call is not loaded shows no body before it loads.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer'
import type { ChatEvent } from '@shared/chat'
import type { ClientMessage, ServerMessage, Session } from '@shared/types'
import ChatMessages from '../components/chat/ChatMessages'
import ChatSurface from '../components/chat/ChatSurface'
import { WebSocketManager } from '../hooks/useWebSocket'
import { useChatStore } from '../stores/chatStore'
import { entryOf, holdFetch, outputUrl, shownIn, streamingResponse, textOf, toggleEntry } from './support/toolOutputFetch'
import { installWebSocketBrowser, Socket } from './support/webSocketBrowser'

const sessionA = 'chat / a'
const sessionB = 'chat-b'
const eventId = 'result:/id'
const encoder = new TextEncoder()
const fullText = '\uFEFFfull😀€\r\n\u0001' + 'a'.repeat(5_000)
const otherText = fullText.replace('full', 'gone')
const bytes = encoder.encode(fullText)
const LOADING = `Loading output — ${Math.ceil(bytes.byteLength / 1024)} KB…`
const CALL_INPUT = JSON.stringify({}, null, 2)
const events = (paired = true): ChatEvent[] => {
  const base = { turnId: 'turn', at: '2026-10-17T00:00:00Z', sequence: 0, toolCallId: 'call' }
  const result = { ...base, type: 'tool_result' as const, id: eventId, output: '', outputElided: { totalBytes: bytes.byteLength } }
  return paired ? [{ ...base, type: 'tool_call', id: 'call', tool: 'Read', input: {} }, result] : [result]
}
const session = (id: string): Session => ({
  id, name: id, projectPath: '/tmp/fixture', kind: 'chat', status: 'waiting',
  source: 'managed', createdAt: 'now', lastActivity: 'now', approvalPolicy: 'manual',
})
const snapshot = (sessionId: string): Extract<ServerMessage, { type: 'chat-snapshot' }> => ({
  type: 'chat-snapshot', sessionId, profileId: 'default', status: 'waiting',
  events: events(), pendingRequests: [], throughSequence: 0, contextUsage: null,
  commands: { status: 'unavailable', commands: [] }, activity: null, usage: null,
  workers: [], backgroundTasks: [], notifications: [], model: null,
  historyStartId: 'call', historyHasOlder: false,
})

let renderer: ReactTestRenderer | undefined
let fetchDouble: ReturnType<typeof holdFetch> | undefined
beforeEach(() => { useChatStore.setState({ sessions: {}, pendingReveal: null }) })
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  fetchDouble?.restore()
  fetchDouble = undefined
  useChatStore.setState({ sessions: {}, pendingReveal: null })
})

const entry = () => entryOf(renderer!.root, 'call')
const toggle = (open: boolean) => act(() => toggleEntry(entry(), open))
/** The output bodies shown (the paired call's `{}` input excluded). */
const outputs = () => shownIn(entry()).pre.filter(text => text !== CALL_INPUT)

// @covers: chat-sessions › The full tool output is served byte for byte › A collapsed expansion is not adopted
test('C10 (E14): collapse, re-expand, chat switch, detach and unmount abort stale downloads, and no part shows', async () => {
  fetchDouble = holdFetch()
  const { requests, expected } = fetchDouble
  const sent: ClientMessage[] = []
  const sendMessage = (message: ClientMessage) => { sent.push(message) }
  const host = (id: string | null) => <main>{id && <ChatSurface session={session(id)}
    sendMessage={sendMessage} connectionStatus="connected" connectionEpoch={1} />}</main>
  act(() => {
    useChatStore.getState().snapshot(snapshot(sessionA))
    useChatStore.getState().snapshot(snapshot(sessionB))
    renderer = TestRenderer.create(host(sessionA))
  })
  expected.push(outputUrl(sessionA, eventId), outputUrl(sessionA, eventId))
  toggle(true)
  const firstBody = streamingResponse()
  await act(async () => { requests[0]!.resolve(firstBody.response) })
  toggle(false)
  expect(requests[0]!.signal.aborted).toBe(true)
  expect(shownIn(entry()).status).toEqual([])
  toggle(true)
  expect(requests).toHaveLength(2)
  expect(requests[1]!.signal).not.toBe(requests[0]!.signal)
  // The first request completes late: discarded, the loading line stays.
  await act(async () => { firstBody.push(encoder.encode(otherText)); firstBody.finish() })
  expect(outputs()).toEqual([])
  expect(shownIn(entry()).status).toEqual([LOADING])
  await act(async () => { requests[1]!.resolve(new Response(bytes)) })
  expect(outputs()).toEqual([fullText])

  expected.push(outputUrl(sessionA, eventId), outputUrl(sessionB, eventId), outputUrl(sessionA, eventId))
  act(() => renderer!.unmount())
  act(() => { renderer = TestRenderer.create(host(sessionA)) })
  toggle(true)
  // Chat switch: aborted; the late body never reaches the other chat's entry.
  await act(async () => { renderer!.update(host(sessionB)) })
  expect(requests[2]!.signal.aborted).toBe(true)
  expect(outputs()).toEqual([])
  await act(async () => { requests[2]!.resolve(new Response(bytes)) })
  expect(outputs()).toEqual([])
  expect(shownIn(entry()).status).toEqual([])
  // Detach: aborted.
  toggle(true)
  await act(async () => { renderer!.update(host(null)) })
  expect(sent).toContainEqual({ type: 'chat-detach', sessionId: sessionB })
  expect(requests[3]!.signal.aborted).toBe(true)
  await act(async () => { requests[3]!.resolve(new Response(bytes)) })

  // Unmount: aborted, and the late body updates nothing.
  act(() => { renderer!.update(<ChatMessages events={events(false)} sessionId={sessionA} />) })
  expect(outputs()).toEqual([])
  toggle(true)
  expect(shownIn(entry()).status).toEqual([LOADING])
  await act(async () => { renderer!.unmount() })
  expect(requests[4]!.signal.aborted).toBe(true)
  await act(async () => { requests[4]!.resolve(new Response(bytes)) })
  expect(requests).toHaveLength(5)
})

// @covers: chat-sessions › The full tool output is served byte for byte › A WebSocket reconnect does not restart the download
test('C11 (E15): a reconnect, replacement snapshot and successful resume verification keep one download', async () => {
  fetchDouble = holdFetch()
  const { requests, expected, logs } = fetchDouble
  expected.push(outputUrl(sessionA, eventId))
  const browser = installWebSocketBrowser()
  const manager = new WebSocketManager(browser.clock.now)
  const sendMessage = (message: ClientMessage) => { manager.send(message) }
  const unsubscribe = manager.subscribe(message => {
    if (message.type === 'chat-snapshot') useChatStore.getState().snapshot(message)
  })
  const unsubscribeStatus = manager.subscribeStatus((connectionStatus, _error, connectionEpoch) => {
    const render = <ChatSurface session={session(sessionA)} sendMessage={sendMessage}
      connectionStatus={connectionStatus} connectionEpoch={connectionEpoch} />
    if (renderer) renderer.update(render)
    else renderer = TestRenderer.create(render)
  })
  try {
    act(() => {
      manager.startLifecycleListeners()
      manager.connect()
      const first = Socket.sockets[0]!
      first.open()
      first.receive(JSON.stringify(snapshot(sessionA)))
    })
    toggle(true)
    const stream = streamingResponse()
    await act(async () => { requests[0]!.resolve(stream.response) })
    act(() => { Socket.sockets[0]!.close() })
    act(() => { browser.clock.advance(1_000) })
    act(() => {
      Socket.sockets[1]!.open()
      Socket.sockets[1]!.receive(JSON.stringify(snapshot(sessionA)))
    })
    act(() => {
      browser.visibility('hidden')
      browser.visibility('visible')
    })
    const current = Socket.sockets[1]!
    expect(current.sent.map(message => message.type)).toEqual(['chat-attach', 'ping'])
    act(() => {
      current.receive(JSON.stringify({ type: 'sessions', sessions: [] }))
      browser.clock.advance(1_500)
    })
    expect(logs).toContain('ws_verify_ok')
    expect(current.readyState).toBe(Socket.OPEN)
    expect(requests).toHaveLength(1)
    expect(requests[0]!.signal.aborted).toBe(false)
    expect(outputs()).toEqual([])
    expect(shownIn(entry()).status).toEqual([LOADING])
    await act(async () => { stream.push(bytes); stream.finish() })
    expect(outputs()).toEqual([fullText])
    expect(shownIn(entry()).status).toEqual([])
  } finally {
    unsubscribeStatus()
    unsubscribe()
    manager.stopLifecycleListeners()
    manager.disconnect()
    browser.restore()
  }
})

// @covers: chat-sessions › A late tool result never widens the window › A late result is shown with a marker
// @covers: chat-sessions › A late tool result never widens the window › Loading the call pairs it once
test('C12 (E20): a withheld result whose call is not loaded loads whole on expand, then pairs once with its call', async () => {
  const [call, result] = events()
  if (call?.type !== 'tool_call' || result?.type !== 'tool_result') throw new Error('Invalid result fixture')
  fetchDouble = holdFetch()
  fetchDouble.expected.push(outputUrl(sessionA, eventId))
  const late = { ...result, turnId: 'later' }
  const sent: ClientMessage[] = []
  const sendMessage = (message: ClientMessage) => { sent.push(message) }
  act(() => {
    useChatStore.getState().snapshot({
      ...snapshot(sessionA), events: [late], historyHasOlder: true, historyStartId: late.id,
    })
    renderer = TestRenderer.create(<ChatSurface session={session(sessionA)}
      sendMessage={sendMessage} connectionStatus="connected" connectionEpoch={1} />)
  })
  const rows = () => renderer!.root.findAllByType('details').filter(row => row.props['data-anchor-id'] === 'tool:call')
  expect(rows()).toHaveLength(1)
  expect(textOf(entry().findByType('summary'))).toBe('Tool resultCall not loaded')
  expect(shownIn(entry())).toEqual({ pre: [], status: [], retry: 0 })
  toggle(true)
  expect(shownIn(entry())).toEqual({ pre: [], status: [LOADING], retry: 0 })
  await act(async () => { fetchDouble!.requests[0]!.resolve(new Response(bytes)) })
  expect(outputs()).toEqual([fullText])
  act(() => { renderer!.root.findByProps({ 'data-testid': 'chat-load-earlier' }).props.onClick() })
  expect(sent.at(-1)).toEqual({ type: 'chat-history-page', sessionId: sessionA, beforeId: late.id })
  act(() => {
    useChatStore.getState().applyHistoryPage({
      type: 'chat-history-page', sessionId: sessionA, beforeId: late.id, events: [call], hasOlder: false,
    })
  })
  expect(rows()).toHaveLength(1)
  expect(textOf(entry().findByType('summary'))).toBe('Read')
  expect(textOf(entry())).not.toContain('Call not loaded')
  expect(useChatStore.getState().sessions[sessionA]!.events.map(event => event.id)).toEqual([call.id, late.id])
})
