import { expect, test } from 'bun:test'
import type { ChatEvent } from '../../shared/chat'
import { elideToolOutput } from '../chat/toolOutputElision'

type ToolResult = Extract<ChatEvent, { type: 'tool_result' }>
const base = { id: 'output', sequence: 42, at: '2026-10-17T00:00:00Z', turnId: 'turn', toolCallId: 'call' }
const result = (output: string): ToolResult => ({ ...base, type: 'tool_result', output, isError: true })
const serializedBytes = (value: string) => Buffer.byteLength(JSON.stringify(value))

const cases = [
  { id: 'E1', output: 'a'.repeat(65_534), kept: 65_534, bytes: 65_536 },
  { id: 'E2', output: 'a'.repeat(65_535), kept: 65_534, bytes: 65_536, total: 65_535 },
  { id: 'E3', output: 'a'.repeat(65_533) + '€more', kept: 65_533, bytes: 65_535, total: 65_540 },
  { id: 'E4', output: 'a'.repeat(65_530) + '😀b', kept: 65_532, bytes: 65_536, total: 65_535 },
  { id: 'E7 U+0001', output: '\u0001'.repeat(2_000_000), kept: 10_922, bytes: 65_534, total: 2_000_000 },
  ...['"', '\\', '\n'].map(character => ({
    id: `E7 ${JSON.stringify(character)}`, output: character.repeat(40_000), kept: 32_767,
    bytes: 65_536, total: 40_000,
  })),
  { id: 'E8 BOM', output: '\uFEFF' + 'a'.repeat(100_000), kept: 65_532, bytes: 65_536, total: 100_003 },
  { id: 'E8 surrogate', output: '\uD800' + 'a'.repeat(70_000), kept: 65_529, bytes: 65_536, total: 70_003 },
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
    { ...base, type: 'tool_call', tool: 'Edit', input: { text: large } },
    { ...base, type: 'assistant_text', messageId: 'answer', text: large },
  ]
  for (const event of events) expect(elideToolOutput(event)).toBe(event)
})
