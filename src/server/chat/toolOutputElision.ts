// Delivery of large tool payloads (bounded-chat-snapshot D2, quiet-tool-rows
// D1, D2). A tool_result output or a tool_call input whose serialized size is
// over its limit is withheld: the output is delivered as `''` with
// `outputElided`, the input as `null` with `inputElided` and, when the tool
// has one, its raw handle cut to 256 serialized bytes. The client loads the
// whole payload over HTTP on expand. Stored events are never modified; other
// event types (approval requests included) pass through as is.
import type { ChatEvent } from '../../shared/chat'
import { toolCallHandle } from '../../shared/toolCallHandle'

/** One downloadable full payload (D3): result output as text, call input as JSON. */
export interface ToolOutputDocument {
  kind: 'text' | 'json'
  body: string
}

/** Inclusive limit on a delivered output's serialized string value. */
export const TOOL_OUTPUT_MAX_BYTES = 2_048
/** Inclusive limit on a delivered tool_call input's serialized size. */
export const TOOL_INPUT_MAX_BYTES = 2_048
/** Inclusive limit on the serialized handle text of a withheld input. */
export const TOOL_HANDLE_MAX_BYTES = 256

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
  if (cutString(event.output, TOOL_OUTPUT_MAX_BYTES) === null) return event
  return { ...event, output: '', outputElided: { totalBytes: Buffer.byteLength(event.output) } }
}

export function elideToolInput(event: ChatEvent): ChatEvent {
  if (event.type !== 'tool_call') return event
  const serialized = JSON.stringify(event.input) as string | undefined
  if (serialized === undefined || Buffer.byteLength(serialized) <= TOOL_INPUT_MAX_BYTES) return event
  const handle = toolCallHandle(event.tool, event.input)
  return {
    ...event,
    input: null,
    inputElided: { totalBytes: Buffer.byteLength(serialized) },
    ...(handle ? { handle: { text: cutString(handle.text, TOOL_HANDLE_MAX_BYTES) ?? handle.text, path: handle.path } } : {}),
  }
}

/** Both withholdings, applied on every delivery route (snapshot, page, live). */
export function elideToolEvent(event: ChatEvent): ChatEvent {
  return elideToolInput(elideToolOutput(event))
}
