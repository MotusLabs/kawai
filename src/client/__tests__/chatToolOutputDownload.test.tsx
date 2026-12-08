import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import type { ChatEvent } from '@shared/chat'
import type { ClientMessage, ServerMessage, Session } from '@shared/types'
import ChatMessages from '../components/chat/ChatMessages'
import ChatSurface from '../components/chat/ChatSurface'
import { WebSocketManager } from '../hooks/useWebSocket'
import { useChatStore } from '../stores/chatStore'
import { installWebSocketBrowser, Socket } from './support/webSocketBrowser'

const sessionA = 'chat / a'
const sessionB = 'chat-b'
const eventId = 'result:/id'
const fullText = '\uFEFFpreview😀€\r\n\u0001'
const otherText = fullText.replace('preview', 'another')
const preview = '\uFEFFpreview'
const encoder = new TextEncoder()
const bytes = encoder.encode(fullText)
const events = (paired = true): ChatEvent[] => {
  const base = { turnId: 'turn', at: '2026-10-17T00:00:00Z', sequence: 0, toolCallId: 'call' }
  const result = {
    ...base, type: 'tool_result' as const, id: eventId, output: preview,
    outputElided: { totalBytes: bytes.byteLength },
  }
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
let restoreFetch: (() => void) | undefined
beforeEach(() => { useChatStore.setState({ sessions: {}, pendingReveal: null }) })
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  restoreFetch?.()
  useChatStore.setState({ sessions: {}, pendingReveal: null })
})

function fakeFetch() {
  const requests: Array<{
    signal: AbortSignal
    resolve: (response: Response) => void
    reject: (error: Error) => void
  }> = []
  const logs: string[] = []
  const expected: string[] = []
  const spy = spyOn(globalThis, 'fetch').mockImplementation(Object.assign(
    (input: RequestInfo | URL, init?: RequestInit) => {
      if (input === '/api/client-log') {
        expect(init?.method).toBe('POST')
        logs.push(JSON.parse(String(init?.body)).event)
        return Promise.resolve(new Response(null, { status: 204 }))
      }
      const expectedSession = expected[requests.length]
      expect(expectedSession).toBeDefined()
      expect(input).toBe(`/api/chat/sessions/${encodeURIComponent(expectedSession!)}/tool-output/${encodeURIComponent(eventId)}`)
      expect(init?.method ?? 'GET').toBe('GET')
      expect(init?.signal).toBeInstanceOf(AbortSignal)
      const response = Promise.withResolvers<Response>()
      requests.push({ signal: init!.signal!, resolve: response.resolve, reject: response.reject })
      // Deliberately ignore abort at this boundary so stale settlements are exercised.
      return response.promise
    },
    { preconnect: () => { throw new Error('Unexpected preconnect') } },
  ))
  restoreFetch = () => spy.mockRestore()
  return { requests, logs, expected }
}

function details(): ReactTestInstance {
  return renderer!.root.findAllByType('details').find(row => row.props['data-anchor-id'] === 'tool:call')!
}
function toggle(open: boolean) {
  act(() => {
    const target = { open }
    details().props.onToggle({ currentTarget: target, target })
  })
}
const output = () => details().findAllByType('pre').at(-1)?.children.join('')
const textOf = (node: ReactTestInstance): string =>
  node.children.map(child => typeof child === 'string' ? child : textOf(child)).join('')

function streamingResponse() {
  let stream!: ReadableStreamDefaultController<Uint8Array>
  const response = new Response(new ReadableStream<Uint8Array>({ start: controller => { stream = controller } }))
  return { response, push: (part: Uint8Array) => stream.enqueue(part), finish: () => stream.close() }
}

const variants = [
  { id: 'leading BOM', reply: 'complete', expected: fullText },
  { id: 'one byte short', reply: 'short', expected: preview, status: 'Retry' },
  { id: 'HTTP 404', reply: 'missing', expected: preview, status: 'Full output unavailable' },
  { id: 'network error', reply: 'network', expected: preview, status: 'Retry' },
] as const

// @covers: chat-sessions › Large tool outputs are elided from delivered events › A large result opens as a preview
// @covers: chat-sessions › The full tool output is served byte for byte › The full output on request
// @covers: chat-sessions › The full tool output is served byte for byte › Text is preserved exactly
// @covers: chat-sessions › The full tool output is served byte for byte › The full output is unavailable
test('E13: expansion preserves BOM, awaits a whole body, and keeps the preview on unavailable output or retry', async () => {
  const { requests, expected } = fakeFetch()
  for (const [variant, row] of variants.entries()) {
    const index = requests.length
    expected.push(sessionA)
    act(() => { renderer = TestRenderer.create(<ChatMessages events={events(variant % 2 === 0)} sessionId={sessionA} />) })
    expect(textOf(details().findByType('summary')), row.id).toContain('Output shortened')
    expect(requests, row.id).toHaveLength(index)
    toggle(true)
    expect(requests, row.id).toHaveLength(index + 1)
    const request = requests[index]!
    expect(output(), row.id).toBe(preview)

    if (row.reply === 'complete') {
      const stream = streamingResponse()
      await act(async () => {
        request.resolve(stream.response)
        stream.push(bytes.slice(0, 2))
      })
      expect(output(), row.id).toBe(preview)
      await act(async () => { stream.push(bytes.slice(2)); stream.finish() })
    } else {
      await act(async () => {
        if (row.reply === 'short') request.resolve(new Response(bytes.slice(0, -1)))
        else if (row.reply === 'missing') request.resolve(new Response(null, { status: 404 }))
        else request.reject(new Error('offline'))
      })
    }
    expect(output(), row.id).toBe(row.expected)
    if ('status' in row) expect(textOf(details()), row.id).toContain(row.status)
    if (row.reply === 'short') {
      const retry = details().findAllByType('button').find(button => textOf(button) === 'Retry')!
      expect(retry).toBeDefined()
      expected.push(sessionA)
      act(() => retry.props.onClick())
      expect(requests).toHaveLength(index + 2)
      await act(async () => { requests[index + 1]!.resolve(new Response(bytes)) })
      expect(output()).toBe(fullText)
    }
    act(() => renderer!.unmount())
  }
})

// @covers: chat-sessions › The full tool output is served byte for byte › A collapsed expansion is not adopted
test('E14: collapse, re-expand, chat switch, detach and unmount abort stale downloads', async () => {
  const { requests, expected } = fakeFetch()
  const sent: ClientMessage[] = []
  const sendMessage = (message: ClientMessage) => { sent.push(message) }
  const host = (id: string | null) => <main>{id && <ChatSurface session={session(id)}
    sendMessage={sendMessage} connectionStatus="connected" connectionEpoch={1} />}</main>
  act(() => {
    useChatStore.getState().snapshot(snapshot(sessionA))
    useChatStore.getState().snapshot(snapshot(sessionB))
    renderer = TestRenderer.create(host(sessionA))
  })
  expected.push(sessionA, sessionA)
  toggle(true)
  const firstBody = streamingResponse()
  await act(async () => { requests[0]!.resolve(firstBody.response) })
  toggle(false)
  expect(requests[0]!.signal.aborted).toBe(true)
  toggle(true)
  expect(requests).toHaveLength(2)
  expect(requests[1]!.signal).not.toBe(requests[0]!.signal)
  await act(async () => { firstBody.push(encoder.encode(otherText)); firstBody.finish() })
  expect(output()).toBe(preview)
  await act(async () => { requests[1]!.resolve(new Response(bytes)) })
  expect(output()).toBe(fullText)

  expected.push(sessionA, sessionB, sessionA)
  act(() => renderer!.unmount())
  act(() => { renderer = TestRenderer.create(host(sessionA)) })
  toggle(true)
  await act(async () => { renderer!.update(host(sessionB)) })
  expect(requests[2]!.signal.aborted).toBe(true)
  expect(output()).toBe(preview)
  await act(async () => { requests[2]!.resolve(new Response(bytes)) })
  expect(output()).toBe(preview)
  toggle(true)
  await act(async () => { renderer!.update(host(null)) })
  expect(sent).toContainEqual({ type: 'chat-detach', sessionId: sessionB })
  expect(requests[3]!.signal.aborted).toBe(true)
  await act(async () => { requests[3]!.resolve(new Response(bytes)) })

  act(() => { renderer!.update(<ChatMessages events={events(false)} sessionId={sessionA} />) })
  expect(output()).toBe(preview)
  toggle(true)
  await act(async () => { renderer!.unmount() })
  expect(requests[4]!.signal.aborted).toBe(true)
  await act(async () => { requests[4]!.resolve(new Response(bytes)) })
})

// @covers: chat-sessions › The full tool output is served byte for byte › A WebSocket reconnect does not restart the download
test('E15: a reconnect, replacement snapshot and successful resume verification keep one download', async () => {
  const { requests, expected, logs } = fakeFetch()
  expected.push(sessionA)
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
    expect(output()).toBe(preview)
    await act(async () => { stream.push(bytes); stream.finish() })
    expect(output()).toBe(fullText)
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
test('E20, W18: a standalone result marks its missing call until older history pairs that call once', () => {
  const [call, result] = events()
  if (call?.type !== 'tool_call' || result?.type !== 'tool_result') throw new Error('Invalid result fixture')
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
  expect(textOf(details().findByType('summary'))).toContain('Call not loaded')
  expect(output()).toBe(preview)
  act(() => { renderer!.root.findByProps({ 'data-testid': 'chat-load-earlier' }).props.onClick() })
  expect(sent.at(-1)).toEqual({ type: 'chat-history-page', sessionId: sessionA, beforeId: late.id })
  act(() => {
    useChatStore.getState().applyHistoryPage({
      type: 'chat-history-page', sessionId: sessionA, beforeId: late.id, events: [call], hasOlder: false,
    })
  })
  const cards = renderer!.root.findAllByType('details').filter(row => row.props['data-anchor-id'] === 'tool:call')
  expect(cards).toHaveLength(1)
  expect(textOf(cards[0]!.findByType('summary'))).toContain('Read')
  expect(textOf(cards[0]!)).not.toContain('Call not loaded')
  expect(output()).toBe(preview)
  expect(useChatStore.getState().sessions[sessionA]!.events.map(event => event.id)).toEqual([call.id, late.id])
})

// @covers: chat-sessions › Large tool call inputs are elided from delivered events › The full input on request
test('E27: an elided call keeps its preview header through a short body, an invalid body and Retry, then adopts only the whole JSON input', async () => {
  // The header comes from the command, which the server cut: the full
  // command would read differently, so a header recomputed from the
  // downloaded input is visible.
  const fullInput = { command: `echo ${'x'.repeat(400)} && ls`, content: 'a'.repeat(10_000) }
  const cutInput = { command: fullInput.command.slice(0, 254), content: 'a'.repeat(254) }
  const body = encoder.encode(JSON.stringify(fullInput))
  const call: ChatEvent = {
    turnId: 'turn', at: '2026-10-17T00:00:00Z', sequence: 0, toolCallId: 'call',
    type: 'tool_call', id: 'call:/input', tool: 'Bash', input: cutInput,
    inputElided: { totalBytes: body.byteLength },
  }
  const requests: Array<{ url: unknown; signal: AbortSignal; resolve: (response: Response) => void }> = []
  const spy = spyOn(globalThis, 'fetch').mockImplementation(Object.assign(
    (input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal)
      const response = Promise.withResolvers<Response>()
      requests.push({ url: input, signal: init!.signal!, resolve: response.resolve })
      return response.promise
    },
    { preconnect: () => { throw new Error('Unexpected preconnect') } },
  ))
  restoreFetch = () => spy.mockRestore()
  const shown = () => details().findAllByType('pre').at(-1)?.children.join('')
  const header = () => textOf(details().findByType('summary'))
  const retry = () => details().findAllByType('button').filter(button => textOf(button) === 'Retry')
  const cutText = JSON.stringify(cutInput, null, 2)

  act(() => { renderer = TestRenderer.create(<ChatMessages events={[call]} sessionId={sessionA} />) })
  const preview = header()
  expect(preview).toContain(cutInput.command)
  expect(preview).not.toContain(fullInput.command)
  expect(preview).toContain(`Input shortened — ${Math.ceil(body.byteLength / 1024)} KB total`)
  expect(shown()).toBe(cutText)
  toggle(true)
  expect(requests).toHaveLength(1)
  expect(requests[0]!.url).toBe(`/api/chat/sessions/${encodeURIComponent(sessionA)}/tool-output/${encodeURIComponent('call:/input')}`)

  const failures = [
    { id: 'one byte short', reply: () => new Response(body.slice(0, -1)) },
    { id: 'not JSON at the full length', reply: () => new Response('x'.repeat(body.byteLength)) },
  ]
  for (const [index, row] of failures.entries()) {
    await act(async () => { requests[index]!.resolve(row.reply()) })
    expect(shown(), row.id).toBe(cutText)
    expect(header(), row.id).toBe(preview)
    expect(retry(), row.id).toHaveLength(1)
    act(() => retry()[0]!.props.onClick())
    expect(requests, row.id).toHaveLength(index + 2)
    expect(requests[index]!.signal.aborted, row.id).toBe(true)
  }
  await act(async () => { requests[2]!.resolve(new Response(body)) })
  expect(shown()).toBe(JSON.stringify(fullInput, null, 2))
  expect(header()).toBe(preview)
  expect(header()).not.toContain(fullInput.command)
  expect(retry()).toHaveLength(0)
})
