export const LIVE_CHAT = 'chat-bounded-live'
export const DEBUG_CHAT = 'chat-bounded-debug'
export const ARCHIVED_CHAT = 'chat-bounded-archive'
export const MISSING_CHAT = 'chat-bounded-missing-transcript'
export const WORKSPACE_CHAT = 'chat-bounded-workspace'
export const BUSY_CHAT = 'chat-bounded-busy'
export const COLD_CWD_CHAT = 'chat-bounded-cold-cwd'
export const PAIRED_CHAT = 'chat-bounded-cross-turn-pair'
export const ESCAPED_OUTPUT = '\u0001'.repeat(2_000_000)
export const ESCAPED_PREVIEW = '\u0001'.repeat(10_922)
export const SEARCH_TAIL = 'needle beyond the fixture preview'
export const REPLAY_OUTPUTS = [
  'a'.repeat(2_000_000), '\uFEFF' + 'b'.repeat(100_000), '\uD800' + 'c'.repeat(70_000),
  '\uFEFF😀€\r\n\u0000\t', ESCAPED_OUTPUT,
]
