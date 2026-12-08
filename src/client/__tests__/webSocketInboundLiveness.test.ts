import { expect, spyOn, test } from 'bun:test'
import type { ServerMessage } from '@shared/types'
import { WebSocketManager } from '../hooks/useWebSocket'

import { installWebSocketBrowser, Socket } from './support/webSocketBrowser'

const snapshot = JSON.stringify({ type: 'chat-snapshot', sessionId: 'fixture', events: [] })
const sessions = JSON.stringify({ type: 'sessions', sessions: [] })
const table = [
  { id: 'H1', ping: 'heartbeat', inbound: 'silence', keep: false },
  { id: 'H2', ping: 'heartbeat', inbound: 'snapshot at 9 s', keep: true },
  { id: 'H3', ping: 'heartbeat', inbound: 'matching pong', keep: true },
  { id: 'H4', ping: 'heartbeat', inbound: 'stale pong', keep: true },
  { id: 'H5', ping: 'resume', inbound: 'sessions before deadline', keep: true },
  { id: 'H6', ping: 'resume', inbound: 'silence', keep: false },
  { id: 'H7', ping: 'heartbeat', inbound: 'malformed at 9 s', keep: true },
  { id: 'H8', ping: 'heartbeat', inbound: 'stale socket', keep: false },
  { id: 'H8 resume variant', ping: 'resume', inbound: 'stale socket', keep: false },
] as const

// @covers: terminal-streaming › Any inbound message proves the connection alive › A dead socket still reconnects
// @covers: terminal-streaming › Any inbound message proves the connection alive › A slow transfer keeps the connection
// @covers: terminal-streaming › Any inbound message proves the connection alive › Resume verification accepts any message
test('H1–H8: only timely inbound activity on the current socket keeps it connected', () => {
  let browser: ReturnType<typeof installWebSocketBrowser> | undefined
  const logs: string[] = []
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(input).toBe('/api/client-log')
      expect(init?.method).toBe('POST')
      logs.push(JSON.parse(String(init?.body)).event)
      return new Response(null, { status: 204 })
    },
    { preconnect: () => { throw new Error('Unexpected preconnect') } },
  ))
  try {
    for (const row of table) {
      browser?.restore()
      browser = installWebSocketBrowser()
      const { clock, visibility } = browser
      logs.length = 0
      const manager = new WebSocketManager(clock.now)
      const messages: ServerMessage[] = []
      const statuses: string[] = []
      manager.subscribe(message => { messages.push(message) })
      manager.subscribeStatus(status => { statuses.push(status) })
      manager.startLifecycleListeners()
      manager.connect()
      let socket = Socket.sockets[0]!
      socket.open()
      const staleMessage = socket.onmessage!
      if (row.inbound === 'stale socket') {
        socket.close()
        clock.advance(1_000)
        socket = Socket.sockets[1]!
        socket.open()
      }
      const socketCount = Socket.sockets.length
      if (row.ping === 'resume') {
        visibility('hidden')
        visibility('visible')
      } else {
        clock.advance(20_000)
      }
      const ping = socket.sent.at(-1)!
      expect(ping.type, row.id).toBe('ping')
      const deadline = row.ping === 'resume' ? 1_500 : 10_000
      const messageAt = row.ping === 'resume' ? 1_000 : 9_000
      clock.advance(messageAt)
      switch (row.inbound) {
        case 'snapshot at 9 s': socket.receive(snapshot); break
        case 'matching pong': socket.receive(JSON.stringify({ type: 'pong', seq: ping.seq })); break
        case 'stale pong': socket.receive(JSON.stringify({ type: 'pong', seq: ping.seq - 1 })); break
        case 'sessions before deadline': socket.receive(sessions); break
        case 'malformed at 9 s': socket.receive('{invalid'); break
        case 'stale socket': staleMessage({ data: sessions }); break
        case 'silence': break
      }
      expect(socket.readyState, `${row.id} before deadline`).toBe(Socket.OPEN)
      clock.advance(deadline - messageAt)
      expect(socket.readyState, row.id).toBe(row.keep ? Socket.OPEN : Socket.CLOSED)
      expect(statuses.at(-1), row.id).toBe(row.keep ? 'connected' : 'reconnecting')
      expect(messages.map(message => message.type), row.id).toEqual(
        row.inbound === 'snapshot at 9 s' ? ['chat-snapshot'] :
          row.inbound === 'sessions before deadline' ? ['sessions'] : [],
      )
      if (row.keep) {
        clock.advance(row.ping === 'resume' ? 4_500 : 10_000)
        expect(Socket.sockets.length, row.id).toBe(socketCount)
        expect(socket.sent.at(-1), row.id).toEqual({ type: 'ping', seq: ping.seq + 1 })
      } else {
        expect(logs, row.id).toContain(row.ping === 'resume' ? 'ws_verify_timeout' : 'ws_pong_timeout')
        clock.advance(row.ping === 'resume' ? 750 : 1_000)
        expect(Socket.sockets.length, row.id).toBe(socketCount + 1)
      }
      manager.disconnect()
    }
  } finally {
    fetch.mockRestore()
    browser?.restore()
  }
})

// @covers: terminal-streaming › Any inbound message proves the connection alive › Only a matching pong measures the round trip
test('H9–H10: only an armed matching pong contributes to the measured resume deadline', () => {
  for (const row of [
    { id: 'H9 verified', reply: true },
    { id: 'H9 silent', reply: false },
    { id: 'H10 session update', other: sessions, reply: false },
    { id: 'H10 stale pong', other: JSON.stringify({ type: 'pong', seq: 1 }), reply: false },
    { id: 'H10 malformed', other: '{invalid', reply: false },
  ]) {
    const browser = installWebSocketBrowser()
    const clock = browser.clock
    const manager = new WebSocketManager(clock.now)
    try {
      manager.connect()
      const socket = Socket.sockets[0]!
      socket.open()
      manager.startLifecycleListeners()
      clock.advance(20_000)
      const heartbeat = socket.sent.at(-1)!
      expect(heartbeat.type, row.id).toBe('ping')
      clock.advance(1_200)
      socket.receive(JSON.stringify({ type: 'pong', seq: heartbeat.seq }))
      if (row.other) {
        clock.advance(18_800)
        expect(socket.sent.at(-1)?.seq, row.id).toBe(heartbeat.seq + 1)
        clock.advance(6_000)
        socket.receive(row.other)
      }
      const last = socket.sent.at(-1)!
      browser.visibility('hidden')
      browser.visibility('visible')
      expect(socket.sent.at(-1), row.id).toEqual({ type: 'ping', seq: last.seq + 1 })
      clock.advance(3_000)
      expect(manager.getStatus(), row.id).toBe('connected')
      if (row.reply) socket.receive(sessions)
      clock.advance(599)
      expect(socket.readyState, row.id).toBe(Socket.OPEN)
      clock.advance(1)
      expect(manager.getStatus(), row.id).toBe(row.reply ? 'connected' : 'reconnecting')
      expect(socket.readyState, row.id).toBe(row.reply ? Socket.OPEN : Socket.CLOSED)
    } finally {
      manager.stopLifecycleListeners()
      manager.disconnect()
      browser.restore()
    }
  }
})
