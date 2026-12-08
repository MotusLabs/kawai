// Size the delivered JSON string without first serializing a large output.
import type { ChatEvent } from '../../shared/chat'

export const TOOL_OUTPUT_MAX_BYTES = 65_536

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

export function elideToolOutput(event: ChatEvent): ChatEvent {
  if (event.type !== 'tool_result') return event
  const { output } = event
  let bytes = 2 // JSON quotes.
  let end = 0
  // String iteration keeps valid surrogate pairs together.
  for (const character of output) {
    bytes += jsonCharacterBytes(character.codePointAt(0)!)
    if (bytes > TOOL_OUTPUT_MAX_BYTES) {
      return { ...event, output: output.slice(0, end), outputElided: { totalBytes: Buffer.byteLength(output) } }
    }
    end += character.length
  }
  return event
}
