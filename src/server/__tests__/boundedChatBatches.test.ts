// Live chat event batches (bounded-chat-snapshot E16–E18) and table B of
// quiet-tool-rows (D7): a burst of results delivered whole at the limit makes
// the byte cap bind before the 128-event count; a burst of withheld results
// is delivered empty and splits by count alone.
import { expect, test } from 'bun:test'
import type { ChatEvent } from '../../shared/chat'
import type { ServerMessage } from '../../shared/types'
import { ChatConnections } from '../chat/ChatConnections'
import type { ChatSessionManager } from '../chat/ChatSessionManager'

const sessionId = '00000000-0000-4000-8000-000000000001'
const cap = 262_144
const eventBase = (sequence: number, turnId = 'turn') => ({
  id: `event-${sequence}`, sequence, turnId, at: '2026-10-17T00:00:00Z',
})
const text = (sequence: number, turnId = 'turn', value = 'block'): Extract<ChatEvent, { type: 'assistant_text' }> =>
  ({ ...eventBase(sequence, turnId), type: 'assistant_text', messageId: 'm', text: value })
const result = (sequence: number, output: string): ChatEvent =>
  Object.freeze({ ...eventBase(sequence), type: 'tool_result', toolCallId: `tool-${sequence}`, output })
// Delivered whole at the limit: 2,046 ASCII characters serialize to 2,048 bytes.
const atLimit = 'a'.repeat(2_046)
// Withheld: two million control characters, each a six-byte escape.
const escaped = '\u0001'.repeat(2_000_000)
const wire = (events: ChatEvent[]) => ({ type: 'chat-events', sessionId, events })
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value))
const turnOf = (event: ChatEvent) => 'turnId' in event ? event.turnId : undefined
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

type Row = { id: string; build: () => ChatEvent[]; sizes: number[]; oversizeIndex?: number; immediate?: true; expected?: (event: ChatEvent) => ChatEvent }

const burst = (from: number, output: string) => Array.from({ length: 200 }, (_, i) => result(from + i, output))
const scenarios: Row[] = [
  { id: 'E16', build: () => envelopeCase(262_062), sizes: [1, 1] },
  { id: 'E16a', build: () => envelopeCase(262_061), sizes: [2] },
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
// Each whole result is 2,174 bytes in the events array, so 120 fill a
// 262,144-byte message with its envelope: the byte cap binds before 128.
// The literals are checked against the fixture's sizes in B1.
const B: Row[] = [
  { id: 'B1 same tick', build: () => burst(1, atLimit), sizes: [120, 80], immediate: true },
  {
    id: 'B1 after 125',
    build: () => [...Array.from({ length: 125 }, (_, i) => text(i + 1)), ...burst(126, atLimit)],
    sizes: [128, 120, 77], immediate: true,
  },
  {
    id: 'B2 same tick', build: () => burst(1, escaped), sizes: [128, 72], immediate: true,
    expected: event => ({ ...event, output: '', outputElided: { totalBytes: 2_000_000 } } as ChatEvent),
  },
]

async function check(row: Row) {
  const events = row.build()
  const { immediate, all } = await batched(events)
  expect(all.map(batch => batch.events.length), row.id).toEqual(row.sizes)
  if (row.immediate) expect(immediate.map(batch => batch.events.length), row.id).toEqual(row.sizes.slice(0, -1))
  for (const [i, batch] of all.entries()) {
    expect(batch.bytes > cap, row.id).toBe(i === row.oversizeIndex)
    if (batch.bytes > cap) expect(batch.events).toHaveLength(1)
  }
  const actual = all.flatMap(batch => batch.events)
  expect(actual.map(event => event.id), row.id).toEqual(events.map(event => event.id))
  for (const [i, event] of events.entries()) expect(actual[i], row.id).toEqual(row.expected?.(event) ?? event)
  return { events, all }
}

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
    await check(row)
  }
}, 10_000)

// @covers: chat-sessions › Live chat event batches are bounded in size › A burst of large results is split
test('B1: results delivered whole at the limit split before 128 events because the next would not fit', async () => {
  expect(bytes(result(1, atLimit))).toBe(2_174)
  // The greedy fill the literals assume: whole messages within the cap, 128 at most, one turn.
  const fill = (events: ChatEvent[]) => {
    const sizes: number[] = []
    let batch: ChatEvent[] = []
    for (const event of events) {
      if (batch.length && (batch.length === 128 || turnOf(batch[0]!) !== turnOf(event) || bytes(wire([...batch, event])) > cap)) {
        sizes.push(batch.length)
        batch = []
      }
      batch.push(event)
    }
    return [...sizes, batch.length]
  }
  for (const row of B.slice(0, 2)) {
    expect(fill(row.build()), row.id).toEqual(row.sizes)
    const { all } = await check(row)
    const results = all.filter(batch => batch.events.every(event => event.type === 'tool_result'))
    // Some message ends before 128 events and before a turn boundary, and its next event would not fit.
    const bound = all.findIndex((batch, index) => batch.events.length < 128 && index < all.length - 1 &&
      turnOf(batch.events.at(-1)!) === turnOf(all[index + 1]!.events[0]!) &&
      bytes(wire([...batch.events, all[index + 1]!.events[0]!])) > cap)
    expect(bound, row.id).toBeGreaterThanOrEqual(0)
    expect(results.length, row.id).toBeGreaterThan(0)
    for (const batch of all) expect(batch.bytes, row.id).toBeLessThanOrEqual(cap)
  }
}, 10_000)

// @covers: chat-sessions › Live chat event batches are bounded in size › A burst of elided results splits by count
test('B2: two hundred withheld results are delivered empty in messages of 128 and 72', async () => {
  const { all } = await check(B[2]!)
  for (const batch of all) expect(batch.bytes).toBeLessThanOrEqual(cap)
}, 10_000)

// @covers: chat-sessions › Large tool call inputs are elided from delivered events › A large input keeps its header
// @covers: chat-sessions › Large tool call inputs are elided from delivered events › An approval shows its whole input
test('E22, E25 live: publish withholds a long call input with its handle and sends a two-megabyte approval whole and alone', async () => {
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
    ...call, input: null, inputElided: { totalBytes: bytes(input) }, handle: { text: 'ls -la /tmp/x', path: false },
  })
  expect(deliveredApproval).toEqual(approval)
  expect(call.type === 'tool_call' && call.input).toBe(input)
})
