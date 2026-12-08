// Delivery previews of large tool payloads (bounded-chat-snapshot D2). A
// tool_result output, or each long string value of a tool_call input, is cut
// to the longest prefix whose JSON string value fits its UTF-8 byte limit.
// Stored events are never modified; other event types pass through as is.
import type { ChatEvent } from '../../shared/chat'

/** One downloadable full payload (D3): result output as text, call input as JSON. */
export interface ToolOutputDocument {
  kind: 'text' | 'json'
  body: string
}

/** Inclusive limit on a delivered output's serialized string value. */
export const TOOL_OUTPUT_MAX_BYTES = 2_048
/** Inclusive limit on a tool_call input's serialized size before its strings are cut. */
export const TOOL_INPUT_MAX_BYTES = 2_048
/** Inclusive limit on each serialized string value of an elided input. */
export const TOOL_INPUT_STRING_MAX_BYTES = 256

function jsonCharacterBytes(code: number): number {
  switch (code) {
    case 0x22: // quote
    case 0x5c: // backslash
    case 0x08: // backspace
    case 0x09: // tab
    case 0x0a: // newline
    case 0x0c: // form feed
    case 0x0d: // carriage return
      return 2
  }
  // JSON.stringify writes remaining controls and lone surrogates as \uXXXX.
  if (code < 0x20 || (code >= 0xd800 && code <= 0xdfff)) return 6
  if (code < 0x80) return 1
  if (code < 0x800) return 2
  return code < 0x10000 ? 3 : 4
}

/** The longest prefix whose JSON string value is within `limit` bytes, or null when the whole fits. */
function cutString(value: string, limit: number): string | null {
  let bytes = 2 // JSON quotes.
  let end = 0
  // String iteration keeps valid surrogate pairs together.
  for (const character of value) {
    bytes += jsonCharacterBytes(character.codePointAt(0)!)
    if (bytes > limit) return value.slice(0, end)
    end += character.length
  }
  return null
}

export function elideToolOutput(event: ChatEvent): ChatEvent {
  if (event.type !== 'tool_result') return event
  const output = cutString(event.output, TOOL_OUTPUT_MAX_BYTES)
  if (output === null) return event
  return { ...event, output, outputElided: { totalBytes: Buffer.byteLength(event.output) } }
}

/** A copy with every long string value cut, or the same value when nothing needed a cut. */
function cutInputStrings(value: unknown): unknown {
  if (typeof value === 'string') return cutString(value, TOOL_INPUT_STRING_MAX_BYTES) ?? value
  if (Array.isArray(value)) {
    const items = value.map(cutInputStrings)
    return items.some((item, index) => item !== value[index]) ? items : value
  }
  if (value === null || typeof value !== 'object') return value
  let changed = false
  const entries = Object.entries(value).map(([key, item]) => {
    const cut = cutInputStrings(item)
    if (cut !== item) changed = true
    return [key, cut] as const
  })
  return changed ? Object.fromEntries(entries) : value
}

export function elideToolInput(event: ChatEvent): ChatEvent {
  if (event.type !== 'tool_call') return event
  const serialized = JSON.stringify(event.input) as string | undefined
  if (serialized === undefined || Buffer.byteLength(serialized) <= TOOL_INPUT_MAX_BYTES) return event
  const input = cutInputStrings(event.input)
  if (input === event.input) return event
  return { ...event, input, inputElided: { totalBytes: Buffer.byteLength(serialized) } }
}

/** Both previews, applied on every delivery route (snapshot, page, live). */
export function elideToolEvent(event: ChatEvent): ChatEvent {
  return elideToolInput(elideToolOutput(event))
}
