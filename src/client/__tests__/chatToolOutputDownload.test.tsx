// Table C of quiet-tool-rows (design, "C — the expanded entry"), rows C1–C9,
// rendered through `ChatMessages` over a fake `fetch`: a payload delivered
// whole opens with no request; a withheld one shows a loading line naming its
// size, then only its whole body, or Retry, or "Full output unavailable",
// never a part. A withheld input with no handle reads the bare tool name.
// C10–C12 (the fault cases) are in chatToolOutputDownloadFaults.test.tsx, and
// the search reveal of a withheld result in chatToolOutputReveal.test.tsx.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer'
import type { ChatEvent } from '@shared/chat'
import ChatMessages from '../components/chat/ChatMessages'
import { useChatStore } from '../stores/chatStore'
import { entryOf, holdFetch, outputUrl, shownIn, streamingResponse, textOf, toggleEntry } from './support/toolOutputFetch'

const SESSION = 'chat / c'
const base = { turnId: 'turn', at: '2026-10-17T00:00:00Z', sequence: 0 }
const encoder = new TextEncoder()
// 10,000 UTF-8 bytes: a byte order mark, multi-byte and control characters, then padding.
const head = '\uFEFFpreview😀€\r\n\u0001'
const fullText = head + 'a'.repeat(10_000 - encoder.encode(head).byteLength)
const bytes = encoder.encode(fullText)

type ToolCall = Extract<ChatEvent, { type: 'tool_call' }>
type ToolResult = Extract<ChatEvent, { type: 'tool_result' }>
const bashCall = (id = 'call'): ToolCall => ({ ...base, type: 'tool_call', id: `event-${id}`, toolCallId: id, tool: 'Bash', input: { command: 'ls' } })
const elidedResult = (id = 'call'): ToolResult => ({
  ...base, type: 'tool_result', id: `result-${id}`, toolCallId: id, output: '', outputElided: { totalBytes: bytes.byteLength },
})
// T6's call as delivered: the input withheld, its raw path handle beside it.
const writeInput = { file_path: '/p/a.txt', content: 'a'.repeat(10_000) }
const writeBody = encoder.encode(JSON.stringify(writeInput))
const elidedWrite = (totalBytes = writeBody.byteLength): ToolCall => ({
  ...base, type: 'tool_call', id: 'event-write', toolCallId: 'write', tool: 'Write', input: null,
  inputElided: { totalBytes }, handle: { text: '/p/a.txt', path: true },
})

let renderer: ReactTestRenderer | undefined
let fetchDouble: ReturnType<typeof holdFetch> | undefined
beforeEach(() => { useChatStore.setState({ sessions: {}, pendingReveal: null }) })
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  fetchDouble?.restore()
  fetchDouble = undefined
})

const render = (events: ChatEvent[], projectPath?: string) => {
  act(() => { renderer = TestRenderer.create(<ChatMessages events={events} sessionId={SESSION} {...(projectPath ? { projectPath } : {})} />) })
}
const entry = (id = 'call') => entryOf(renderer!.root, id)
const open = (id = 'call', state = true) => act(() => toggleEntry(entry(id), state))
const summaryOf = (id = 'call') => textOf(entry(id).findByType('summary'))
const LOADING = 'Loading output — 10 KB…'

// @covers: chat-sessions › Large tool outputs are elided from delivered events › A small result opens without a request
test('C1: a result and call delivered whole open with no request', () => {
  fetchDouble = holdFetch()
  render([bashCall(), { ...base, type: 'tool_result', id: 'result-call', toolCallId: 'call', output: 'total 0' }])
  open()
  expect(shownIn(entry())).toEqual({ pre: [JSON.stringify({ command: 'ls' }, null, 2), 'total 0'], status: [], retry: 0 })
  expect(fetchDouble.spy).not.toHaveBeenCalled()
})

// @covers: chat-sessions › The full tool output is served byte for byte › Loading names the size
test('C2: a withheld 10,000-byte output shows only the loading line while pending', () => {
  fetchDouble = holdFetch()
  fetchDouble.expected.push(outputUrl(SESSION, 'result-call'))
  render([bashCall(), elidedResult()])
  expect(fetchDouble.requests).toHaveLength(0)
  open()
  expect(fetchDouble.requests).toHaveLength(1)
  expect(shownIn(entry())).toEqual({ pre: [JSON.stringify({ command: 'ls' }, null, 2)], status: [LOADING], retry: 0 })
})

// @covers: chat-sessions › The full tool output is served byte for byte › The full output on request
// @covers: chat-sessions › The full tool output is served byte for byte › Text is preserved exactly
test('C3: the whole body replaces the loading line, byte for byte, and no part shows before it', async () => {
  fetchDouble = holdFetch()
  fetchDouble.expected.push(outputUrl(SESSION, 'result-call'))
  render([bashCall(), elidedResult()])
  open()
  const stream = streamingResponse()
  await act(async () => {
    fetchDouble!.requests[0]!.resolve(stream.response)
    stream.push(bytes.slice(0, 2_000))
  })
  expect(shownIn(entry()).pre).toHaveLength(1)
  expect(shownIn(entry()).status).toEqual([LOADING])
  await act(async () => { stream.push(bytes.slice(2_000)); stream.finish() })
  expect(shownIn(entry())).toEqual({ pre: [JSON.stringify({ command: 'ls' }, null, 2), fullText], status: [], retry: 0 })
  expect(shownIn(entry()).pre[1]!.startsWith('\uFEFF')).toBe(true)
})

const C4 = [
  { id: 'one byte short', reply: (request: { resolve: (r: Response) => void }) => request.resolve(new Response(bytes.slice(0, -1))) },
  { id: 'one byte long', reply: (request: { resolve: (r: Response) => void }) => request.resolve(new Response(encoder.encode(fullText + 'a'))) },
  { id: 'network error', reply: (request: { reject: (e: Error) => void }) => request.reject(new Error('offline')) },
] as const

// @covers: chat-sessions › The full tool output is served byte for byte › A failed download offers Retry
test('C4: a short body, a long body and a network error each show Retry and no part, and Retry asks again', async () => {
  for (const row of C4) {
    fetchDouble = holdFetch()
    fetchDouble.expected.push(outputUrl(SESSION, 'result-call'), outputUrl(SESSION, 'result-call'))
    render([bashCall(), elidedResult()])
    open()
    await act(async () => { row.reply(fetchDouble!.requests[0]! as never) })
    expect(shownIn(entry()), row.id).toEqual({ pre: [JSON.stringify({ command: 'ls' }, null, 2)], status: [], retry: 1 })
    const retry = entry().findAllByType('button').find(button => textOf(button) === 'Retry')!
    act(() => retry.props.onClick())
    expect(fetchDouble.requests, row.id).toHaveLength(2)
    expect(shownIn(entry()).status, row.id).toEqual([LOADING])
    await act(async () => { fetchDouble!.requests[1]!.resolve(new Response(bytes)) })
    expect(shownIn(entry()).pre[1], row.id).toBe(fullText)
    act(() => renderer!.unmount())
    renderer = undefined
    fetchDouble.restore()
  }
  fetchDouble = undefined
})

// @covers: chat-sessions › The full tool output is served byte for byte › The full output is unavailable
test('C5: a 404 shows "Full output unavailable" and no part of the body', async () => {
  fetchDouble = holdFetch()
  fetchDouble.expected.push(outputUrl(SESSION, 'result-call'))
  render([bashCall(), elidedResult()])
  open()
  await act(async () => { fetchDouble!.requests[0]!.resolve(new Response(null, { status: 404 })) })
  expect(shownIn(entry())).toEqual({ pre: [JSON.stringify({ command: 'ls' }, null, 2)], status: ['Full output unavailable'], retry: 0 })
})

// @covers: chat-sessions › Large tool call inputs are elided from delivered events › A large input keeps its header
// @covers: chat-sessions › Large tool call inputs are elided from delivered events › The full input on request
// @covers: chat-sessions › Collapsed tool entries show a short handle › A withheld input keeps its handle
test('C6: a withheld Write input keeps its relative handle and shows the whole input once it arrives', async () => {
  fetchDouble = holdFetch()
  fetchDouble.expected.push(outputUrl(SESSION, 'event-write'))
  render([elidedWrite()], '/p')
  expect(summaryOf('write')).toBe('Write(a.txt)')
  open('write')
  expect(shownIn(entry('write'))).toEqual({ pre: [], status: [`Loading input — ${Math.ceil(writeBody.byteLength / 1024)} KB…`], retry: 0 })
  await act(async () => { fetchDouble!.requests[0]!.resolve(new Response(writeBody)) })
  expect(shownIn(entry('write'))).toEqual({ pre: [JSON.stringify(writeInput, null, 2)], status: [], retry: 0 })
  expect(summaryOf('write')).toBe('Write(a.txt)')
})

// @covers: chat-sessions › Large tool call inputs are elided from delivered events › The full input on request
// @covers: chat-sessions › The full tool output is served byte for byte › A failed download offers Retry
test('C7: an input body that is not JSON or one byte short shows Retry and no input, and Retry loads the whole input', async () => {
  const rows = [
    { id: 'not JSON at the expected length', body: encoder.encode('x'.repeat(writeBody.byteLength)) },
    { id: 'one byte short', body: writeBody.slice(0, -1) },
  ]
  for (const row of rows) {
    const url = outputUrl(SESSION, 'event-write')
    fetchDouble = holdFetch()
    fetchDouble.expected.push(url, url)
    render([elidedWrite()], '/p')
    open('write')
    await act(async () => { fetchDouble!.requests[0]!.resolve(new Response(row.body)) })
    expect(shownIn(entry('write')), row.id).toEqual({ pre: [], status: [], retry: 1 })
    const retry = entry('write').findAllByType('button').find(button => textOf(button) === 'Retry')!
    act(() => retry.props.onClick())
    expect(fetchDouble.requests.map(request => request.url), row.id).toEqual([url, url])
    const loading = `Loading input — ${Math.ceil(writeBody.byteLength / 1024)} KB…`
    expect(shownIn(entry('write')), row.id).toEqual({ pre: [], status: [loading], retry: 0 })
    await act(async () => { fetchDouble!.requests[1]!.resolve(new Response(writeBody)) })
    expect(shownIn(entry('write')), row.id).toEqual({ pre: [JSON.stringify(writeInput, null, 2)], status: [], retry: 0 })
    act(() => renderer!.unmount())
    renderer = undefined
    fetchDouble.restore()
  }
  fetchDouble = undefined
})

// @covers: chat-sessions › The full tool output is served byte for byte › A result that arrives while expanded
test('C8: a withheld result that arrives while its entry is open starts one download with no toggle', () => {
  fetchDouble = holdFetch()
  fetchDouble.expected.push(outputUrl(SESSION, 'result-call'))
  render([bashCall()])
  open()
  expect(fetchDouble.requests).toHaveLength(0)
  // The open <details> keeps its state across the update, as in the browser.
  act(() => { renderer!.update(<ChatMessages events={[bashCall(), elidedResult()]} sessionId={SESSION} />) })
  expect(fetchDouble.requests.map(request => request.url)).toEqual([outputUrl(SESSION, 'result-call')])
  expect(shownIn(entry()).status).toEqual([LOADING])
})

// @covers: chat-sessions › Collapsed tool entries show a short handle › A large payload adds nothing to the collapsed entry
// @covers: chat-sessions › Large tool outputs are elided from delivered events › A large result is delivered without its output
test('C9: collapsed entries with a withheld output or input read exactly their label', () => {
  fetchDouble = holdFetch()
  render([bashCall(), elidedResult(), elidedWrite()], '/p')
  expect(summaryOf()).toBe('Bash(ls)')
  expect(summaryOf('write')).toBe('Write(a.txt)')
  for (const id of ['call', 'write']) {
    expect(summaryOf(id)).not.toContain('KB')
    expect(summaryOf(id).toLowerCase()).not.toContain('shortened')
  }
  expect(fetchDouble.spy).not.toHaveBeenCalled()
})

// T9's call as delivered: an unknown tool's input withheld with no handle beside it.
const elidedUnknown = (): ToolCall => ({
  ...base, type: 'tool_call', id: 'event-probe', toolCallId: 'probe', tool: 'mcp__lab__probe', input: null,
  inputElided: { totalBytes: 6_321 },
})

// @covers: chat-sessions › Large tool call inputs are elided from delivered events › A large input with no usable handle
test('handle-less input: a withheld unknown-tool input with no handle reads the bare tool name, collapsed and expanded', () => {
  fetchDouble = holdFetch()
  fetchDouble.expected.push(outputUrl(SESSION, 'event-probe'))
  render([elidedUnknown()], '/p')
  expect(summaryOf('probe')).toBe('mcp__lab__probe')
  expect(fetchDouble.requests).toHaveLength(0)
  open('probe')
  expect(summaryOf('probe')).toBe('mcp__lab__probe')
  expect(shownIn(entry('probe'))).toEqual({ pre: [], status: ['Loading input — 7 KB…'], retry: 0 })
})
