import { expect, test } from 'bun:test'
import type { ChatEvent } from '../../shared/chat'
import type { ServerMessage } from '../../shared/types'
import { ChatConnections } from '../chat/ChatConnections'
import type { ChatSessionManager } from '../chat/ChatSessionManager'
import { ESCAPED_OUTPUT, ESCAPED_PREVIEW } from './helpers/boundedChatFixtures'

const sessionId = '00000000-0000-4000-8000-000000000001'
const cap = 262_144
const eventBase = (sequence: number, turnId = 'turn') => ({
  id: `event-${sequence}`, sequence, turnId, at: '2026-10-17T00:00:00Z',
})
const text = (sequence: number, turnId = 'turn', value = 'block'): Extract<ChatEvent, { type: 'assistant_text' }> =>
  ({ ...eventBase(sequence, turnId), type: 'assistant_text', messageId: 'm', text: value })
const result = (sequence: number): ChatEvent =>
  Object.freeze({ ...eventBase(sequence), type: 'tool_result', toolCallId: `tool-${sequence}`, output: ESCAPED_OUTPUT })
const wire = (events: ChatEvent[]) => ({ type: 'chat-events', sessionId, events })
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value))
type EventBatch = { events: ChatEvent[]; bytes: number }

async function batched(events: ChatEvent[]): Promise<{ immediate: EventBatch[]; all: EventBatch[] }> {
  const snapshot: Extract<ServerMessage, { type: 'chat-snapshot' }> = {
    type: 'chat-snapshot', sessionId, profileId: 'default', throughSequence: 0,
    events: [], pendingRequests: [], status: 'waiting', model: null,
    commands: { status: 'unavailable', commands: [] }, activity: null, contextUsage: null,
    usage: null, workers: [], backgroundTasks: [], notifications: [],
  }
  const manager = {
    whenRestored: async () => {},
    has(id: string) { expect(id).toBe(sessionId); return true },
    async loadHistory(id: string) { expect(id).toBe(sessionId) },
    getSnapshot(id: string, options: unknown) {
      expect(id).toBe(sessionId)
      expect(options).toEqual({})
      return snapshot
    },
    isArchived(id: string) { expect(id).toBe(sessionId); return true },
  } as unknown as ChatSessionManager
  const connections = new ChatConnections(manager)
  const all: EventBatch[] = []
  const flushed = Promise.withResolvers<void>()
  const connection = { send(message: ServerMessage) {
    if (message.type === 'chat-snapshot') {
      expect(message).toBe(snapshot)
      return
    }
    expect(message.type).toBe('chat-events')
    if (message.type !== 'chat-events') throw new Error('Expected a chat event batch')
    expect(message.sessionId).toBe(sessionId)
    const payload = JSON.stringify(message)
    const delivered = JSON.parse(payload) as Extract<ServerMessage, { type: 'chat-events' }>
    all.push({ events: delivered.events, bytes: Buffer.byteLength(payload) })
    if (delivered.events.some(event => event.id === events.at(-1)!.id)) flushed.resolve()
  } }
  try {
    await connections.handle(connection, { type: 'chat-attach', sessionId })
    for (const event of events) connections.publish(sessionId, event)
    const immediate = [...all]
    await flushed.promise
    return { immediate, all }
  } finally {
    connections.disconnect(connection)
    connections.stop()
  }
}

function envelopeCase(arrayBytes: number) {
  const first = text(1, 'turn', '漢'.repeat(42_000))
  const second = text(2)
  const events = [first, second]
  second.text += 'x'.repeat(arrayBytes - bytes(events))
  return events
}

const scenarios = [
  { id: 'E16', build: () => envelopeCase(262_062), sizes: [1, 1] },
  { id: 'E16a', build: () => envelopeCase(262_061), sizes: [2] },
  // Each elided result is 2,212 bytes as sent, so 118 fill a message: the byte cap binds before 128.
  { id: 'E16b same tick', build: () => Array.from({ length: 200 }, (_, i) => result(i + 1)), sizes: [118, 82] },
  {
    id: 'E16b after 125',
    build: () => [...Array.from({ length: 125 }, (_, i) => text(i + 1)), ...Array.from({ length: 200 }, (_, i) => result(i + 126))],
    sizes: [128, 118, 79],
  },
  {
    id: 'E17',
    build: () => [text(1), text(2, 'turn', 'x'.repeat(2_000_000)), text(3)],
    sizes: [1, 1, 1], oversizeIndex: 1,
  },
  {
    id: 'E18',
    build: () => [text(1, 'first'), text(2, 'first'), ...Array.from({ length: 130 }, (_, i) => text(i + 3, 'second'))],
    sizes: [2, 128, 2],
  },
]

// @covers: chat-sessions › Live chat event batches are bounded in size › A burst of large results is split
// @covers: chat-sessions › Live chat event batches are bounded in size › The envelope counts toward the size
// @covers: chat-sessions › Live chat event batches are bounded in size › A single oversized event is sent alone
test('E16–E18: live batches preserve the sequence and split by whole envelope bytes, count and turn', async () => {
  for (const row of scenarios) {
    const events = row.build()
    if (row.id === 'E16') {
      expect(bytes(events)).toBe(262_062)
      expect(bytes(wire(events))).toBe(262_145)
    }
    if (row.id === 'E16a') {
      expect(bytes(events)).toBe(262_061)
      expect(bytes(wire(events))).toBe(cap)
    }
    const { immediate, all } = await batched(events)
    expect(all.map(batch => batch.events.length), row.id).toEqual(row.sizes)
    if (row.id.startsWith('E16b')) {
      expect(immediate.map(batch => batch.events.length), row.id).toEqual(row.sizes.slice(0, -1))
    }
    for (const [i, batch] of all.entries()) {
      expect(batch.bytes > cap, row.id).toBe(i === row.oversizeIndex)
      if (batch.bytes > cap) expect(batch.events).toHaveLength(1)
    }
    const actual = all.flatMap(batch => batch.events)
    expect(actual.map(event => event.id), row.id).toEqual(events.map(event => event.id))
    for (const [i, event] of events.entries()) {
      expect(actual[i], row.id).toEqual(event.type === 'tool_result'
        ? { ...event, output: ESCAPED_PREVIEW, outputElided: { totalBytes: 2_000_000 } }
        : event)
    }
  }
}, 10_000)

// @covers: chat-sessions › Large tool call inputs are elided from delivered events › A large input keeps its header
// @covers: chat-sessions › Large tool call inputs are elided from delivered events › An approval shows its whole input
test('E22, E25 live: publish elides a long call input and sends a two-megabyte approval whole and alone', async () => {
  const input = { command: 'ls -la /tmp/x', content: 'a'.repeat(10_000) }
  const call: ChatEvent = Object.freeze({ ...eventBase(1), type: 'tool_call', toolCallId: 'long', tool: 'Bash', input })
  const approval: ChatEvent = Object.freeze({
    ...eventBase(2), type: 'approval_request', requestId: 'approval', tool: 'Write',
    input: { file_path: '/tmp/x', content: 'x'.repeat(2_000_000) },
  })
  const events = [call, approval, text(3)]
  const { all } = await batched(events)
  expect(all.map(batch => batch.events.length)).toEqual([1, 1, 1])
  expect(all.map(batch => batch.bytes > cap)).toEqual([false, true, false])
  const [deliveredCall, deliveredApproval] = all.flatMap(batch => batch.events)
  expect(deliveredCall).toEqual({
    ...call, input: { command: 'ls -la /tmp/x', content: 'a'.repeat(254) },
    inputElided: { totalBytes: bytes(input) },
  })
  expect(deliveredApproval).toEqual(approval)
  expect(call.type === 'tool_call' && call.input).toBe(input)
})
