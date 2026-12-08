import { expect, test } from 'bun:test'
import type { ChatEvent } from '../../shared/chat'
import { toolCallDetail } from '../../client/components/chat/toolCallLabel'
import { elideToolEvent, elideToolInput, elideToolOutput } from '../chat/toolOutputElision'

type ToolResult = Extract<ChatEvent, { type: 'tool_result' }>
const base = { id: 'output', sequence: 42, at: '2026-10-17T00:00:00Z', turnId: 'turn', toolCallId: 'call' }
const result = (output: string): ToolResult => ({ ...base, type: 'tool_result', output, isError: true })
const serializedBytes = (value: string) => Buffer.byteLength(JSON.stringify(value))

const cases = [
  { id: 'E1', output: 'a'.repeat(2_046), kept: 2_046, bytes: 2_048 },
  { id: 'E2', output: 'a'.repeat(2_047), kept: 2_046, bytes: 2_048, total: 2_047 },
  { id: 'E3', output: 'a'.repeat(2_045) + '€more', kept: 2_045, bytes: 2_047, total: 2_052 },
  { id: 'E4', output: 'a'.repeat(2_042) + '😀b', kept: 2_044, bytes: 2_048, total: 2_047 },
  { id: 'E7 U+0001', output: '\u0001'.repeat(2_000_000), kept: 341, bytes: 2_048, total: 2_000_000 },
  ...['"', '\\', '\n'].map(character => ({
    id: `E7 ${JSON.stringify(character)}`, output: character.repeat(40_000), kept: 1_023,
    bytes: 2_048, total: 40_000,
  })),
  { id: 'E8 BOM', output: '\uFEFF' + 'a'.repeat(100_000), kept: 2_044, bytes: 2_048, total: 100_003 },
  { id: 'E8 surrogate', output: '\uD800' + 'a'.repeat(70_000), kept: 2_041, bytes: 2_048, total: 70_003 },
]

// @covers: chat-sessions › Large tool outputs are elided from delivered events › An output at the limit is delivered whole
// @covers: chat-sessions › Large tool outputs are elided from delivered events › Escaped characters count as sent
// @covers: chat-sessions › Large tool outputs are elided from delivered events › Non-ASCII output is cut on a character boundary
test('E1–E4, E7–E8: elision is the longest JSON UTF-8 prefix at a character boundary', () => {
  for (const { id, output, kept, bytes, total } of cases) {
    const stored = Object.freeze(result(output))
    const delivered = elideToolOutput(stored)
    expect(delivered.type, id).toBe('tool_result')
    if (delivered.type !== 'tool_result') throw new Error(`${id}: result changed type`)
    expect(delivered.output, id).toBe(output.slice(0, kept))
    expect(serializedBytes(delivered.output), id).toBe(bytes)
    if (total === undefined) {
      expect(delivered, id).toBe(stored)
      expect(delivered.outputElided, id).toBeUndefined()
    } else {
      expect(delivered, id).not.toBe(stored)
      expect(delivered, id).toEqual({ ...stored, output: output.slice(0, kept), outputElided: { totalBytes: total } })
      expect(stored.output, id).toBe(output)
      expect(stored.outputElided, id).toBeUndefined()
    }
    if (id === 'E3') expect(new TextDecoder().decode(new TextEncoder().encode(delivered.output))).not.toContain('\uFFFD')
  }
})

test('E5: a two-megabyte field on any other event is delivered unchanged', () => {
  const large = 'x'.repeat(2_000_000)
  const events: ChatEvent[] = [
    { ...base, type: 'approval_request', requestId: 'approval', tool: 'Edit', input: { text: large } },
    { ...base, type: 'assistant_text', messageId: 'answer', text: large },
  ]
  for (const event of events) {
    expect(elideToolOutput(event)).toBe(event)
    expect(elideToolInput(event)).toBe(event)
    expect(elideToolEvent(event)).toBe(event)
  }
})

type ToolCall = Extract<ChatEvent, { type: 'tool_call' }>
const call = (input: unknown, tool = 'Bash'): ToolCall => ({ ...base, id: 'call-event', type: 'tool_call', tool, input })
const deepFreeze = <T,>(value: T): T => {
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) deepFreeze(item)
    Object.freeze(value)
  }
  return value
}

// @covers: chat-sessions › Large tool call inputs are elided from delivered events › An input at the limit is delivered whole
test('E21, E24: an input at the limit, or one with no long string value, is delivered as the same object', () => {
  const prefix = Buffer.byteLength(JSON.stringify({ command: '' }))
  const atLimit = deepFreeze(call({ command: 'a'.repeat(2_048 - prefix) }))
  expect(Buffer.byteLength(JSON.stringify(atLimit.input))).toBe(2_048)
  expect(elideToolInput(atLimit)).toBe(atLimit)
  expect(elideToolEvent(atLimit)).toBe(atLimit)
  // One byte over the limit with a long value is cut: the limit is inclusive, not exclusive.
  const over = call({ command: 'a'.repeat(2_049 - prefix) })
  expect((elideToolInput(over) as ToolCall).inputElided).toEqual({ totalBytes: 2_049 })

  const keys = Object.fromEntries(Array.from({ length: 300 }, (_, index) => [`k${index}`, 'v'.repeat(18)]))
  for (const value of Object.values(keys)) expect(Buffer.byteLength(JSON.stringify(value))).toBe(20)
  const manyShort = deepFreeze(call(keys))
  expect(Buffer.byteLength(JSON.stringify(manyShort.input))).toBeGreaterThan(2_048)
  expect(elideToolInput(manyShort)).toBe(manyShort)
  expect((elideToolInput(manyShort) as ToolCall).inputElided).toBeUndefined()
})

// @covers: chat-sessions › Large tool call inputs are elided from delivered events › A large input keeps its header
test('E22: a long value is cut to 256 serialized bytes while the short header field and the detail stay', () => {
  const input = { command: 'ls -la /tmp/x', content: 'a'.repeat(10_000) }
  const stored = deepFreeze(call(input))
  const delivered = elideToolEvent(stored) as ToolCall
  expect(delivered).not.toBe(stored)
  expect(delivered.input).toEqual({ command: 'ls -la /tmp/x', content: 'a'.repeat(254) })
  expect(Buffer.byteLength(JSON.stringify((delivered.input as { content: string }).content))).toBe(256)
  expect(delivered.inputElided).toEqual({ totalBytes: Buffer.byteLength(JSON.stringify(input)) })
  expect(stored.input).toEqual(input)
  expect(stored.inputElided).toBeUndefined()
  expect(Object.keys(delivered.input as object)).toEqual(['command', 'content'])
  for (const tool of ['Bash', 'Write']) {
    const full = toolCallDetail(tool, input, '/tmp')
    expect(toolCallDetail(tool, delivered.input, '/tmp'), tool).toBe(full)
  }
  expect(toolCallDetail('Bash', delivered.input)).toBe('ls -la /tmp/x')
})

test('E23: every nested string value is cut on a character boundary; other values, arrays and key order stay', () => {
  const edit = () => ({ old: 'é'.repeat(1_000), new: '€'.repeat(1_000) })
  const input = { edits: [edit(), edit(), edit()], n: 7, flag: true, x: null }
  const stored = deepFreeze(call(input, 'MultiEdit'))
  const delivered = elideToolInput(stored) as ToolCall
  const cut = delivered.input as typeof input
  expect(Object.keys(cut)).toEqual(['edits', 'n', 'flag', 'x'])
  expect(cut.edits).toHaveLength(3)
  for (const item of cut.edits) {
    expect(Object.keys(item)).toEqual(['old', 'new'])
    expect(item.old).toBe('é'.repeat(127))
    expect(Buffer.byteLength(JSON.stringify(item.old))).toBe(256)
    expect(item.new).toBe('€'.repeat(84))
    expect(Buffer.byteLength(JSON.stringify(item.new))).toBe(254)
  }
  expect([cut.n, cut.flag, cut.x]).toEqual([7, true, null])
  expect(delivered.inputElided).toEqual({ totalBytes: Buffer.byteLength(JSON.stringify(input)) })
  expect(stored.input).toEqual(input)
  // A string input is one such value; an escape or a surrogate pair is never split.
  const text = deepFreeze(call('😀'.repeat(1_000)))
  expect((elideToolInput(text) as ToolCall).input).toBe('😀'.repeat(63))
  const escapes = deepFreeze(call({ a: '\u0001'.repeat(1_000), b: [['"'.repeat(1_000)]] }))
  const escaped = (elideToolInput(escapes) as ToolCall).input as { a: string; b: string[][] }
  expect(escaped.a).toBe('\u0001'.repeat(42))
  expect(escaped.b[0]![0]).toBe('"'.repeat(127))
})

// @covers: chat-sessions › Large tool call inputs are elided from delivered events › An approval shows its whole input
test('E25: an approval request with a two-megabyte input is never elided', () => {
  const approval: ChatEvent = deepFreeze({
    ...base, type: 'approval_request', requestId: 'approval', tool: 'Write',
    input: { file_path: '/tmp/x', content: 'x'.repeat(2_000_000) },
  })
  expect(elideToolEvent(approval)).toBe(approval)
})
