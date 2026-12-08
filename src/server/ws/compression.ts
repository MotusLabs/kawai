import type { ServerMessage } from '../../shared/types'

export type WsDeflateMode = 'off' | 'all' | 'large'
type FrameType = ServerMessage['type'] | 'terminal-attach'

const LARGE_FRAME_BYTES = 16_384
const TERMINAL_TYPES = new Set<FrameType>([
  'terminal-output', 'terminal-ready', 'terminal-error', 'terminal-attach',
])

/** Only eligible frames need a UTF-8 byte count. */
export function compressFor(mode: WsDeflateMode, type: FrameType, encodedLength: () => number): boolean {
  if (mode !== 'large') return mode === 'all'
  return !TERMINAL_TYPES.has(type) && encodedLength() >= LARGE_FRAME_BYTES
}
