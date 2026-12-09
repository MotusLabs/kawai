// Table T of quiet-tool-rows (design, "T — delivery"), rows T1–T3, T5–T11 and
// T13 against `elideToolEvent`: an over-limit output is delivered empty, an
// over-limit input as `null` with its raw handle, everything else whole and
// as the same object. T4 and T12 run through the real bootstrap in
// boundedChatProduction.test.ts.
import { expect, test } from 'bun:test'
import type { ChatEvent } from '../../shared/chat'
import { elideToolEvent } from '../chat/toolOutputElision'

type ToolResult = Extract<ChatEvent, { type: 'tool_result' }>
type ToolCall = Extract<ChatEvent, { type: 'tool_call' }>
const base = { sequence: 42, at: '2026-10-17T00:00:00Z', turnId: 'turn', toolCallId: 'call' }
const result = (output: string): ToolResult => ({ ...base, id: 'result-event', type: 'tool_result', output, isError: true })
const call = (tool: string, input: unknown): ToolCall => ({ ...base, id: 'call-event', type: 'tool_call', tool, input })
const serializedBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value))
const deepFreeze = <T,>(value: T): T => {
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) deepFreeze(item)
    Object.freeze(value)
  }
  return value
}
const atLimitCommand = () => {
  const prefix = serializedBytes({ command: '' })
  return { command: 'a'.repeat(2_048 - prefix) }
}
const manyKeys = () => Object.fromEntries(Array.from({ length: 300 }, (_, index) => [`k${String(index).padStart(3, '0')}`, 'v'.repeat(18)]))

type Row = {
  id: string
  event: () => ChatEvent
  /** The delivered event is the stored object itself. */
  same?: true
  check?: (delivered: ChatEvent, stored: ChatEvent) => void
}

const withheldOutput = (totalBytes: number) => (delivered: ChatEvent, stored: ChatEvent) => {
  expect(delivered).toEqual({ ...stored, output: '', outputElided: { totalBytes } } as ChatEvent)
}
const withheldInput = (handle: ToolCall['handle']) => (delivered: ChatEvent, stored: ChatEvent) => {
  const original = (stored as ToolCall).input
  expect(delivered).toEqual({
    ...stored, input: null, inputElided: { totalBytes: serializedBytes(original) }, ...(handle ? { handle } : {}),
  } as ChatEvent)
  expect(Object.hasOwn(delivered, 'handle')).toBe(handle !== undefined)
}

const T: Row[] = [
  { id: 'T1', event: () => result('a'.repeat(2_046)), same: true },
  { id: 'T2', event: () => result('a'.repeat(2_047)), check: withheldOutput(2_047) },
  { id: 'T3', event: () => result('\u0001'.repeat(400)), check: withheldOutput(400) },
  { id: 'T5', event: () => call('Bash', atLimitCommand()), same: true },
  {
    id: 'T6', event: () => call('Write', { file_path: '/p/a.txt', content: 'a'.repeat(10_000) }),
    check: withheldInput({ text: '/p/a.txt', path: true }),
  },
  { id: 'T7', event: () => call('Bash', { command: 'a'.repeat(5_000) }), check: withheldInput({ text: 'a'.repeat(254), path: false }) },
  {
    id: 'T8', event: () => call('Bash', { command: '€'.repeat(1_000) }),
    check(delivered, stored) {
      withheldInput({ text: '€'.repeat(84), path: false })(delivered, stored)
      const text = (delivered as ToolCall).handle!.text
      expect(serializedBytes(text)).toBe(254)
      expect(new TextDecoder().decode(new TextEncoder().encode(text))).not.toContain('�')
    },
  },
  { id: 'T9', event: () => call('mcp__fixture__tool', manyKeys()), check: withheldInput(undefined) },
  { id: 'T10', event: () => call('Read', { file_path: '   ', other: 'x'.repeat(10_000) }), check: withheldInput(undefined) },
  {
    id: 'T11 approval',
    event: () => ({ ...base, id: 'approval', type: 'approval_request', requestId: 'approval', tool: 'Write', input: { file_path: '/p/a.txt', content: 'x'.repeat(2_000_000) } }),
    same: true,
  },
  { id: 'T11 assistant', event: () => ({ ...base, id: 'answer', type: 'assistant_text', messageId: 'answer', text: 'x'.repeat(2_000_000) }), same: true },
  ...['constructor', 'toString', '__proto__', 'hasOwnProperty'].flatMap((tool): Row[] => [
    { id: `T13 ${tool} large`, event: () => call(tool, { file_path: '/p/a.txt', description: 'd', blob: 'x'.repeat(3_000) }), check: withheldInput(undefined) },
    { id: `T13 ${tool} small`, event: () => call(tool, { a: 'b'.repeat(11) }), same: true },
  ]),
]

const runRow = ({ id, event, same, check }: Row) => {
  const stored = deepFreeze(event())
  const copy = structuredClone(stored)
  const delivered = elideToolEvent(stored)
  if (same) expect(delivered, id).toBe(stored)
  else {
    expect(delivered, id).not.toBe(stored)
    check!(delivered, stored)
  }
  // The stored event is never modified.
  expect(stored, id).toEqual(copy)
}

// @covers: chat-sessions › Large tool outputs are elided from delivered events › An output at the limit is delivered whole
test('T1: an output serialized to exactly 2,048 bytes is delivered whole as the same object', () => {
  expect(serializedBytes('a'.repeat(2_046))).toBe(2_048)
  runRow(T[0]!)
})

// @covers: chat-sessions › Large tool outputs are elided from delivered events › A large result is delivered without its output
test('T2: an output one byte over the limit is delivered empty with its full size', () => runRow(T[1]!))

// @covers: chat-sessions › Large tool outputs are elided from delivered events › Escaped characters count as sent
test('T3: 400 control characters serialize over the limit and are withheld', () => {
  expect(serializedBytes('\u0001'.repeat(400))).toBe(2_402)
  runRow(T[2]!)
})

// @covers: chat-sessions › Large tool call inputs are elided from delivered events › An input at the limit is delivered whole
test('T5: an input serialized to exactly 2,048 bytes is delivered whole with no handle', () => {
  expect(serializedBytes(atLimitCommand())).toBe(2_048)
  runRow(T[3]!)
})

// @covers: chat-sessions › Large tool call inputs are elided from delivered events › A large input keeps its header
test('T6: a withheld Write input carries its raw absolute path handle', () => runRow(T[4]!))

test('T7: a long Bash command handle is cut to 256 serialized bytes', () => runRow(T[5]!))

test('T8: a multi-byte handle is cut on a character boundary', () => runRow(T[6]!))

// T7 and T8 hold for a cut by raw UTF-8 bytes too; escaped characters do not.
// Each tab serializes to two bytes, so 126 of them after "x" fill the budget.
test('T7/T8 boundary: an escaped handle is cut by its serialized bytes, not its raw ones', () => {
  const command = 'x' + '\t'.repeat(400) + 'z'
  runRow({
    id: 'escaped handle',
    event: () => call('Bash', { command, other: 'y'.repeat(3_000) }),
    check(delivered, stored) {
      withheldInput({ text: 'x' + '\t'.repeat(126), path: false })(delivered, stored)
      expect(serializedBytes((delivered as ToolCall).handle!.text)).toBe(255)
    },
  })
})

// @covers: chat-sessions › Large tool call inputs are elided from delivered events › An input of many short values is withheld
// @covers: chat-sessions › Large tool call inputs are elided from delivered events › A large input with no usable handle
test('T9: an unknown tool input of 300 short values is withheld with no handle', () => {
  expect(serializedBytes(manyKeys())).toBeGreaterThan(2_048)
  runRow(T[7]!)
})

test('T10: a blank designated field gives no handle, whatever other fields hold', () => runRow(T[8]!))

// @covers: chat-sessions › Large tool call inputs are elided from delivered events › An approval shows its whole input
test('T11: an approval request and an assistant message of 2 MB pass through as the same object', () => {
  runRow(T[9]!)
  runRow(T[10]!)
})

// @covers: chat-sessions › Collapsed tool entries show a short handle › A tool name that matches a built-in property is unknown
test('T13: inherited property names are unknown tools: no throw, no handle, small inputs whole', () => {
  const rows = T.slice(11)
  expect(rows).toHaveLength(8)
  for (const row of rows) runRow(row)
})
