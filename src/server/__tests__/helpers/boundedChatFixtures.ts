export const LIVE_CHAT = 'chat-bounded-live'
export const DEBUG_CHAT = 'chat-bounded-debug'
export const ARCHIVED_CHAT = 'chat-bounded-archive'
export const MISSING_CHAT = 'chat-bounded-missing-transcript'
export const WORKSPACE_CHAT = 'chat-bounded-workspace'
export const BUSY_CHAT = 'chat-bounded-busy'
export const COLD_CWD_CHAT = 'chat-bounded-cold-cwd'
export const PAIRED_CHAT = 'chat-bounded-cross-turn-pair'
export const INPUT_CHAT = 'chat-bounded-tool-input'
export const T12_CHAT = 'chat-bounded-t12'
export const ESCAPED_OUTPUT = '\u0001'.repeat(2_000_000)
/** The live burst: eight call/result pairs with a large text after the fourth, so the byte cap fires the overflow send (withheld pairs are a few hundred bytes each). */
export const BURST_SIZE = 8
export const BURST_TEXT = 'w'.repeat(261_000)
/** Each burst call's input: quiet-tool-rows T6's Write, withheld with its path handle. */
export const BURST_INPUT = { file_path: '/p/a.txt', content: 'a'.repeat(10_000) }
/** Each burst result's output (T4): 2,097,152 ASCII characters. */
export const BURST_OUTPUT = 'a'.repeat(2_097_152)
/** T12's stored pair: a Write with BURST_INPUT whose result is T2's, 2,047 ASCII characters, one byte over the limit. */
export const T2_OUTPUT = 'a'.repeat(2_047)
export const SEARCH_TAIL = 'needle beyond the fixture preview'
export const REPLAY_OUTPUTS = [
  'a'.repeat(2_000_000), '\uFEFF' + 'b'.repeat(100_000), '\uD800' + 'c'.repeat(70_000),
  '\uFEFF😀€\r\n\u0000\t', ESCAPED_OUTPUT,
]
/** E22's call input: a short header field and one long value. */
export const LONG_INPUT = { command: 'ls -la /tmp/x', content: 'a'.repeat(10_000) }
/** An unmatched call whose replay raises an approval card with this whole input (E25). */
export const APPROVAL_INPUT = { file_path: '/tmp/x', content: 'x'.repeat(2_000_000) }
