import { expect, spyOn, test } from 'bun:test'
import type { ServerWebSocket } from 'bun'
import { Hono } from 'hono'
import type { ServerMessage } from '../../shared/types'
import { SessionRegistry } from '../SessionRegistry'
import { logger } from '../logger'
import { ConnectionHub } from '../ws/ConnectionHub'
import { compressFor } from '../ws/compression'
import { createServerFetch, createWebSocketHandlers, type WebSocketHandlerDeps } from '../ws/socketHandlers'
import type { WSData } from '../ws/wsTypes'
import { openRawWebSocket } from './helpers/rawWebSocket'

const MiB = 1024 * 1024
const testLimit = MiB
type Socket = ServerWebSocket<WSData>

function handlersFor(hub: ConnectionHub, handleMessage: WebSocketHandlerDeps['handleMessage'] = () => {}) {
  return createWebSocketHandlers({
    hub, registry: new SessionRegistry(), terminal: {},
    remote: { getHostStatuses: () => [] },
    workspaceCoordinator: { getSnapshot: () => null },
    chatConnections: {},
    existingChatPeer: () => undefined,
    handleMessage,
  } as unknown as WebSocketHandlerDeps)
}

function captureWarnings() {
  const warn = spyOn(logger, 'warn').mockImplementation(() => {})
  return {
    calls: () => warn.mock.calls,
    restore: () => warn.mockRestore(),
  }
}

const terminalFrame: ServerMessage = { type: 'terminal-output', sessionId: 'terminal', data: 'pending' }
const pong: ServerMessage = { type: 'pong', seq: 42 }

function fakeSocket() {
  let dropped: ServerMessage['type'] | undefined
  let closeCount = 0
  const sent: ServerMessage[] = []
  const socket: Pick<Socket, 'send' | 'getBufferedAmount' | 'terminate' | 'close' | 'data'> = {
    send(payload) {
      expect(typeof payload).toBe('string')
      const message = JSON.parse(payload as string) as ServerMessage
      sent.push(message)
      // Zero does not itself close this double. Only the hub can close it.
      return message.type === dropped ? 0 : Buffer.byteLength(payload as string)
    },
    getBufferedAmount: () => 321,
    terminate() { closeCount++ },
    close() { closeCount++ },
    data: { connectionId: 'fake', terminal: { dispose: async () => {} }, outputCoalescer: null } as WSData,
  }
  return {
    ws: socket as Socket, sent, chooseDrop: (type: ServerMessage['type']) => { dropped = type },
    closeCount: () => closeCount,
  }
}

test('B1: the production socket handler enables Bun close at the named 16 MiB limit', () => {
  const handlers = handlersFor(new ConnectionHub())
  expect(Reflect.get(handlers, 'closeOnBackpressureLimit')).toBe(true)
  expect(Reflect.get(handlers, 'backpressureLimit')).toBe(16 * MiB)
})

const routes = [
  { route: 'direct send', type: 'pong', coalesced: false },
  { route: 'ordered send', type: 'pong', coalesced: true },
  { route: 'broadcast', type: 'pong', coalesced: true },
  { route: 'scheduled terminal output', type: 'terminal-output', coalesced: true },
  { route: 'terminal drain before ordered send', type: 'terminal-output', coalesced: true },
  { route: 'terminal drain before broadcast', type: 'terminal-output', coalesced: true },
] as const

test('B3: every direct, broadcast and coalesced zero status is logged and closes the socket', async () => {
  for (const row of routes) {
    const warning = captureWarnings()
    const hub = new ConnectionHub()
    const { ws, sent, chooseDrop, closeCount } = fakeSocket()
    const received: unknown[] = []
    const handlers = handlersFor(hub, (_socket, message) => received.push(message))
    if (row.coalesced) handlers.open(ws)
    sent.length = 0
    chooseDrop(row.type)
    try {
      if (row.type === 'terminal-output') hub.send(ws, terminalFrame)
      switch (row.route) {
        case 'direct send':
        case 'ordered send':
        case 'terminal drain before ordered send': hub.send(ws, pong); break
        case 'broadcast':
        case 'terminal drain before broadcast': hub.broadcast(pong); break
        case 'scheduled terminal output': await Bun.sleep(10); break
      }
      const expected = row.type === 'terminal-output' ? terminalFrame : pong
      expect(sent, row.route).toEqual([expected])
      expect(closeCount(), row.route).toBe(1)
      const dropped = warning.calls().find(([event]) => event === 'ws_send_dropped')
      expect(dropped?.[1], row.route).toMatchObject({
        type: row.type, bytes: Buffer.byteLength(JSON.stringify(expected)), bufferedAmount: 321,
      })
      hub.send(ws, { type: 'pong', seq: 43 })
      handlers.message(ws, 'after rejection')
      expect(sent, row.route).toEqual([expected])
      expect(received, row.route).toEqual([])
      expect(closeCount(), row.route).toBe(1)
      handlers.close(ws)
      hub.send(ws, { type: 'pong', seq: 44 })
      handlers.message(ws, 'after close')
      expect(sent, row.route).toEqual([expected])
      expect(received, row.route).toEqual([])
      expect(closeCount(), row.route).toBe(1)
    } finally {
      handlers.close(ws)
      warning.restore()
    }
  }
})

test('B6: an accepted crossing frame leaves the socket open until the first rejected send', () => {
  const warning = captureWarnings()
  const hub = new ConnectionHub()
  const { ws, closeCount } = fakeSocket()
  const handlers = handlersFor(hub)
  let bufferedAmount = 16 * MiB - 2
  const attempts: ServerMessage[] = []
  ws.getBufferedAmount = () => bufferedAmount
  ws.send = (payload) => {
    const message = JSON.parse(String(payload)) as ServerMessage
    attempts.push(message)
    if (attempts.length === 1) {
      bufferedAmount += 10
      return -1
    }
    // The native close path may clear the byte count before send returns.
    bufferedAmount = 0
    return 0
  }
  hub.sockets.add(ws)
  try {
    hub.send(ws, pong)
    expect(attempts).toEqual([pong])
    expect(closeCount()).toBe(0)
    expect(warning.calls()).toEqual([['ws_backpressure_limit', {
      connectionId: 'fake', type: 'pong', bytes: Buffer.byteLength(JSON.stringify(pong)),
      bufferedAmount: 16 * MiB + 8, compress: false,
    }]])
    hub.send(ws, { type: 'pong', seq: 43 })
    expect(closeCount()).toBe(1)
    hub.send(ws, { type: 'pong', seq: 44 })
    expect(attempts).toEqual([pong, { type: 'pong', seq: 43 }])
    handlers.close(ws)
    const close = warning.calls().find(([event]) => event === 'ws_backpressure_close')
    expect(close?.[1]).toMatchObject({ bufferedAmount: 16 * MiB + 8 })
  } finally {
    warning.restore()
  }
})

function sequenceMessages(messages: string[]) {
  return messages.flatMap(payload => {
    const message = JSON.parse(payload) as ServerMessage
    if (message.type !== 'error') return []
    const sequence = /^sequence:(\d+):/.exec(message.message)
    return sequence ? [Number(sequence[1])] : []
  })
}

async function waitFor(condition: () => boolean, description: string, ms = 2_500) {
  const deadline = Date.now() + ms
  while (!condition()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${description}`)
    await Bun.sleep(5)
  }
}

// @covers: terminal-streaming › Outbound messages are never silently dropped › A slow client reaches the limit
// @covers: terminal-streaming › Outbound messages are never silently dropped › Below the limit nothing changes
// @covers: terminal-streaming › Outbound messages are never silently dropped › Other connections are unaffected
test('B2, B4–B5, OW5: the production hub closes a stalled Bun client with a contiguous prefix and leaves its sibling open', async () => {
  const hub = new ConnectionHub({ backpressureLimit: testLimit })
  const warning = captureWarnings()
  const observed: Array<{ before: number; after: number; status: number }> = []
  let burstFinished = false
  const count = 48
  const payload = 'x'.repeat(256 * 1024)
  const handlers = handlersFor(hub, (ws, command) => {
    if (command === 'below') {
      for (let seq = 1; seq <= 5; seq++) hub.send(ws, { type: 'pong', seq })
    } else if (command === 'burst') {
      for (let seq = 0; seq < count; seq++) hub.send(ws, { type: 'error', message: `sequence:${seq}:${payload}` })
      burstFinished = true
    } else if (command === 'after') {
      hub.send(ws, { type: 'error', message: `sequence:${count}:marker` })
    }
  })
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0, fetch: createServerFetch(new Hono()),
    websocket: {
      ...handlers,
      open(ws: Socket) {
        ws.data.terminal = { dispose: async () => {} } as WSData['terminal']
        const send = ws.send.bind(ws)
        ws.send = (...args) => {
          const sample = typeof args[0] === 'string' && args[0].includes('"message":"sequence:')
          const before = sample ? ws.getBufferedAmount() : 0
          const status = send(...args)
          if (sample) observed.push({ before, after: ws.getBufferedAmount(), status })
          return status
        }
        handlers.open(ws)
      },
    },
  })
  let raw: Awaited<ReturnType<typeof openRawWebSocket>> | undefined
  let sibling: WebSocket | undefined
  try {
    const client = await openRawWebSocket(server.port!)
    raw = client
    const rawPongs = () => client.messages
      .map(text => JSON.parse(text) as ServerMessage)
      .flatMap(message => message.type === 'pong' ? [message.seq] : [])
    client.send('below')
    await waitFor(() => rawPongs().length === 5, 'five below-limit messages')
    expect(rawPongs()).toEqual([1, 2, 3, 4, 5])
    expect(client.isClosed()).toBe(false)
    const siblingPongs: number[] = []
    const second = new WebSocket(`ws://127.0.0.1:${server.port}/ws`)
    sibling = second
    second.addEventListener('message', event => {
      const message = JSON.parse(String(event.data)) as ServerMessage
      if (message.type === 'pong' && typeof message.seq === 'number') siblingPongs.push(message.seq)
    })
    await waitFor(() => second.readyState === WebSocket.OPEN, 'sibling connection')
    client.pause()
    client.send('burst')
    await waitFor(() => burstFinished, 'synchronous burst')
    client.resume()
    // If both close mechanisms are disabled, resuming drains the accepted
    // prefix and the additional send demonstrates a gap on the open socket.
    await waitFor(() => client.isClosed() || sequenceMessages(client.messages).length > 0, 'readable accepted prefix or close')
    if (!client.isClosed() && !warning.calls().some(([event]) => event === 'ws_backpressure_close')) {
      await waitFor(() => client.isClosed() || sequenceMessages(client.messages).length >= observed.filter(item => item.status !== 0).length, 'accepted frames to drain')
      if (!client.isClosed()) {
        client.send('after')
        await waitFor(() => client.isClosed() || sequenceMessages(client.messages).includes(count), 'post-drain marker or close')
        expect(sequenceMessages(client.messages), 'post-drain marker on a socket that dropped frames').not.toContain(count)
      }
    }
    // The server can log its close while accepted frames are still arriving.
    await waitFor(() => client.isClosed(), 'backpressure close')
    const prefix = sequenceMessages(client.messages)
    expect(prefix, 'all received sequences before close').toEqual(Array.from({ length: prefix.length }, (_, i) => i))
    expect(prefix.length).toBeGreaterThan(0)
    const limit = warning.calls().find(([event]) => event === 'ws_backpressure_close')
    const amount = (limit?.[1] as { bufferedAmount: number } | undefined)?.bufferedAmount
    expect(typeof amount).toBe('number')
    if (typeof amount !== 'number') throw new Error('Backpressure close lacked the buffer sample')
    expect(amount).toBeGreaterThan(testLimit)
    const firstRejected = observed.findIndex(item => item.status === 0)
    expect(firstRejected).toBeGreaterThan(0)
    expect(observed[firstRejected - 1]!.after).toBe(amount)
    expect(observed.slice(0, firstRejected).some(item => item.status === -1 && item.after > testLimit)).toBe(true)
    expect(prefix.every(sequence => sequence < firstRejected)).toBe(true)
    expect(warning.calls().map(([event]) => event)).toEqual([
      'ws_backpressure_limit', 'ws_send_dropped', 'ws_backpressure_close',
    ])
    expect(warning.calls()[0]?.[1]).toMatchObject({
      type: 'error', bufferedAmount: amount, bytes: Buffer.byteLength(JSON.stringify({
        type: 'error', message: `sequence:${firstRejected - 1}:${payload}`,
      })),
    })

    hub.broadcast({ type: 'pong', seq: 444 })
    await waitFor(() => siblingPongs.length > 0, 'sibling broadcast after close')
    expect(siblingPongs).toEqual([444])
    expect(second.readyState).toBe(WebSocket.OPEN)
  } finally {
    raw?.destroy()
    sibling?.close()
    await server.stop(true)
    warning.restore()
  }
}, 12_000)

function errorAtBytes(bytes: number): ServerMessage {
  const envelope = Buffer.byteLength(JSON.stringify({ type: 'error', message: '' }))
  const padding = bytes - envelope
  return { type: 'error', message: 'é'.repeat(Math.floor(padding / 2)) + 'x'.repeat(padding % 2) }
}

const largeChatSnapshot: Extract<ServerMessage, { type: 'chat-snapshot' }> = {
  type: 'chat-snapshot', sessionId: 'fixture', profileId: 'default', events: [
    { type: 'assistant_text', text: 'x'.repeat(500 * 1024), sequence: 1, id: 'text', at: '2026-10-17T00:00:00.000Z', turnId: 'turn', messageId: 'message' },
  ], pendingRequests: [], status: 'waiting', throughSequence: 1,
  commands: { status: 'ready', commands: [] }, activity: null, contextUsage: null, model: null, usage: null,
  workers: [], backgroundTasks: [], notifications: [],
}

// @covers: terminal-streaming › WebSocket compression applies to large non-terminal messages › Large chat snapshot compressed by default
// @covers: terminal-streaming › WebSocket compression applies to large non-terminal messages › Compression off by default
// @covers: terminal-streaming › WebSocket compression applies to large non-terminal messages › The threshold is decided in encoded bytes
// @covers: terminal-streaming › WebSocket compression applies to large non-terminal messages › Compression enabled explicitly
// @covers: terminal-streaming › WebSocket compression applies to large non-terminal messages › Compression disabled explicitly
// @covers: terminal-streaming › WebSocket compression applies to large non-terminal messages › Client without compression support
// @covers: terminal-streaming › WebSocket compression applies to large non-terminal messages › A client sends a compressed message after negotiation
test('C1–C6 and OW2: the real Bun send routes pass explicit flags and produce the negotiated frame bits', async () => {
  const largeOutput: ServerMessage = { ...terminalFrame, data: 'x'.repeat(64 * 1024) }
  const exact = errorAtBytes(16_384)
  const under = errorAtBytes(16_383)
  const small = errorAtBytes(2_048)
  expect(Buffer.byteLength(JSON.stringify(exact))).toBe(16_384)
  expect(JSON.stringify(exact).length).toBeLessThan(16_384)
  expect(Buffer.byteLength(JSON.stringify(under))).toBe(16_383)
  const ordered = largeChatSnapshot
  const ready: ServerMessage = { type: 'terminal-ready', sessionId: 'terminal' }
  const terminalError: ServerMessage = { type: 'terminal-error', sessionId: 'terminal', code: 'ERR_NOT_READY', message: 'x'.repeat(64 * 1024), retryable: true }
  const expected = [exact, under, exact, small, largeOutput, ordered, ready, terminalError, largeOutput].map(message => JSON.stringify(message))
  const largeFlags = [true, false, true, false, false, true, false, false, false]
  for (const [id, mode, offer, negotiated] of [
    ['C1', 'off', true, false], ['C2', 'large', false, false], ['C2', 'all', false, false],
    ['C3', 'all', true, true], ['C4–C6', 'large', true, true],
  ] as const) {
    const hub = new ConnectionHub({ wsDeflate: mode })
    const calls: unknown[][] = []
    const handlers = handlersFor(hub, (ws, command) => {
      expect(command).toBe('exercise compression')
      hub.broadcast(exact)
      hub.broadcast(under)
      const coalescer = ws.data.outputCoalescer
      expect(coalescer).not.toBeNull()
      ws.data.outputCoalescer = null
      hub.send(ws, exact)
      hub.send(ws, small)
      ws.data.outputCoalescer = coalescer
      hub.send(ws, largeOutput)
      hub.send(ws, ordered)
      hub.send(ws, ready)
      hub.send(ws, terminalError)
      hub.send(ws, largeOutput)
    })
    const server = Bun.serve({
      hostname: '127.0.0.1', port: 0, fetch: createServerFetch(new Hono()),
      websocket: { ...handlers, open(ws: Socket) {
        ws.data.terminal = { dispose: async () => {} } as WSData['terminal']
        const send = ws.send.bind(ws)
        ws.send = (...args) => { calls.push(args); return send(...args) }
        handlers.open(ws)
      } },
    })
    let peer: Awaited<ReturnType<typeof openRawWebSocket>> | undefined
    try {
      peer = await openRawWebSocket(server.port!, offer)
      expect(peer.negotiated, id).toBe(negotiated)
      await waitFor(() => peer!.frames.some(frame => frame.text.includes('"type":"agent-sessions"')), `${id} initial frames`)
      const settled = peer.frames.length
      calls.length = 0
      peer.send('exercise compression', negotiated)
      await waitFor(() => peer!.frames.length >= settled + expected.length, `${id} route frames`, 4_000)
      const policy = mode === 'large' ? largeFlags : expected.map(() => mode === 'all')
      expect(calls, id).toEqual(expected.map((text, index) => [text, policy[index]]))
      expect(peer.frames.slice(settled).map(({ text, compressed }) => [text, compressed]), id)
        .toEqual(expected.map((text, index) => [text, negotiated && policy[index]]))
    } finally {
      peer?.destroy()
      await server.stop(true)
    }
  }
})

test('C4/C6: noneligible routes avoid counting bytes and the short lengths stay plain', () => {
  const neverMeasure = () => { throw new Error('Unneeded encoded length') }
  for (const type of ['terminal-output', 'terminal-ready', 'terminal-error', 'terminal-attach'] as const) {
    expect(compressFor('large', type, neverMeasure)).toBe(false)
  }
  for (const size of [0, 1, 2_048, 16_383]) expect(compressFor('large', 'error', () => size)).toBe(false)
  expect(compressFor('all', 'error', neverMeasure)).toBe(true)
  expect(compressFor('off', 'error', neverMeasure)).toBe(false)
})
