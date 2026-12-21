// @reads: src/server/__tests__/helpers/boundedChatApp.ts, src/server/bootstrap.ts
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ChatEvent } from '../../shared/chat'
import type { ClientMessage, ServerMessage } from '../../shared/types'
import type { SessionSearchResponse } from '../../shared/sessionSearch'
import {
  APPROVAL_INPUT, ARCHIVED_CHAT, BURST_INPUT, BURST_OUTPUT, BURST_SIZE, BURST_TEXT, BUSY_CHAT, COLD_CWD_CHAT, DEBUG_CHAT, ESCAPED_OUTPUT,
  INPUT_CHAT, LIVE_CHAT, LONG_INPUT, MISSING_CHAT, PAIRED_CHAT, REPLAY_OUTPUTS, SEARCH_TAIL, T12_CHAT, T2_OUTPUT, WORKSPACE_CHAT,
} from './helpers/boundedChatFixtures'
import { fixtureTmuxSocketEnv } from './helpers/fixtureTmuxSocket'

type Message<K extends ServerMessage['type']> = Extract<ServerMessage, { type: K }>
type ToolResult = Extract<ChatEvent, { type: 'tool_result' }>
type ToolCall = Extract<ChatEvent, { type: 'tool_call' }>
type Frame = { raw: string; message: ServerMessage }

let child: ReturnType<typeof Bun.spawn> | undefined
let root: string
let port: number
const peers = new Set<WebSocket>()

beforeAll(async () => {
  root = mkdtempSync(path.join(os.tmpdir(), 'kawai-bounded-chat-'))
  const ready = Promise.withResolvers<number>()
  const proc = Bun.spawn([process.execPath, path.join(import.meta.dir, 'helpers', 'boundedChatApp.ts'), root], {
    env: {
      ...process.env,
      HOME: root, XDG_CONFIG_HOME: root, CODEX_HOME: path.join(root, 'codex'),
      CLAUDE_CONFIG_DIR: path.join(root, 'claude'), KAWAI_DB_PATH: path.join(root, 'chat.db'),
      LOG_FILE: path.join(root, 'server.log'), KAWAI_LOG_POLL_MS: '0',
      KAWAI_REMOTE_HOSTS: '', KAWAI_CHAT_ENV: '', KAWAI_WS_DEFLATE: 'false',
      KAWAI_PROJECT_DIR: root, PORT: '4040', HOSTNAME: '127.0.0.1',
      TMUX_SESSION: 'bounded-chat-fixture', TLS_CERT: '', TLS_KEY: '',
      NODE_ENV: 'test',
      // The startup listing asks tmux over this env (runTmux → sanitizedTmuxEnv); keep it off the host socket,
      // including any TMUX/TMUX_TMPDIR the suite process inherited.
      ...fixtureTmuxSocketEnv(root),
    },
    stdout: 'ignore', stderr: 'pipe',
    ipc(message) {
      if (message && typeof message === 'object' && 'port' in message && typeof message.port === 'number') {
        ready.resolve(message.port)
      }
    },
  })
  child = proc
  const stderr = new Response(proc.stderr).text()
  port = await Promise.race([
    ready.promise,
    proc.exited.then(async code => { throw new Error(`Fixture server exited ${code}: ${await stderr}`) }),
  ])
  const restored = await fetch(url('/api/chat/sessions/archived'))
  expect(restored.status).toBe(200)
  expect((await restored.json() as { rows: Array<{ id: string }> }).rows.map(row => row.id)).toContain(ARCHIVED_CHAT)
}, 15_000)

afterAll(async () => {
  for (const peer of peers) peer.close()
  if (child) {
    child.kill('SIGTERM')
    const stopped = await Promise.race([child.exited.then(() => true), Bun.sleep(2_000).then(() => false)])
    if (!stopped) child.kill('SIGKILL')
    await child.exited
  }
  if (root) rmSync(root, { recursive: true, force: true })
})

const url = (pathname: string) => `http://127.0.0.1:${port}${pathname}`
const outputUrl = (sessionId: string, eventId: string) =>
  url(`/api/chat/sessions/${encodeURIComponent(sessionId)}/tool-output/${encodeURIComponent(eventId)}`)
const toolResults = (events: ChatEvent[]) => events.filter((event): event is ToolResult => event.type === 'tool_result')
const toolCalls = (events: ChatEvent[]) => events.filter((event): event is ToolCall => event.type === 'tool_call')

async function openPeer() {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`)
  peers.add(socket)
  const frames: Frame[] = []
  socket.addEventListener('message', ({ data }) => {
    if (typeof data !== 'string') throw new Error('Unexpected binary server frame')
    frames.push({ message: JSON.parse(data) as ServerMessage, raw: data })
  })
  function send(message: ClientMessage) { socket.send(JSON.stringify(message)) }
  async function wait<K extends ServerMessage['type']>(
    type: K,
    check: (message: Message<K>) => boolean = () => true,
    since = 0,
  ): Promise<Message<K>> {
    const deadline = Date.now() + 4_500
    while (Date.now() < deadline && socket.readyState !== WebSocket.CLOSED) {
      const match = frames.slice(since).find(({ message }) => message.type === type && check(message as Message<K>))
      if (match) return match.message as Message<K>
      await Bun.sleep(5)
    }
    throw new Error(`Missing ${type}; received ${frames.slice(since).map(frame => frame.message.type).join(', ')}`)
  }
  await wait('sessions')
  return { frames, send, wait }
}

async function expectOutput(sessionId: string, eventId: string, original: string) {
  const response = await fetch(outputUrl(sessionId, eventId))
  expect(response.status, eventId).toBe(200)
  const expected = Buffer.from(new TextEncoder().encode(original))
  expect(response.headers.get('content-type'), eventId).toBe('text/plain; charset=utf-8')
  expect(response.headers.get('cache-control'), eventId).toBe('no-store')
  expect(response.headers.get('content-length'), eventId).toBe(String(expected.byteLength))
  const body = Buffer.from(await response.arrayBuffer())
  expect(body.byteLength, eventId).toBe(expected.byteLength)
  expect(body.equals(expected), eventId).toBe(true)
}

// The I1 check: no frame carries a run of 2,049 bytes of a withheld payload.
const carriesPayload = (frames: Frame[]) => frames.some(frame => frame.raw.includes('a'.repeat(2_049)))
const withheldWrite = { input: null, inputElided: { totalBytes: Buffer.byteLength(JSON.stringify(BURST_INPUT)) }, handle: { text: '/p/a.txt', path: true } }

// @covers: chat-sessions › Large tool outputs are elided from delivered events › A large result is delivered without its output
// @covers: chat-sessions › Large tool outputs are elided from delivered events › A live result is elided like history
// @covers: chat-sessions › Large tool outputs are elided from delivered events › Search still finds elided text
// @covers: chat-sessions › The full tool output is served byte for byte › Expanding keeps the WebSocket free
// @covers: chat-sessions › The full tool output is served byte for byte › Another chat's result is not served
// @covers: chat-sessions › Large tool call inputs are elided from delivered events › A large input keeps its header
test('T4: real bootstrap withholds the same outputs and inputs on overflow, flush, attach and history page, with full payloads only on HTTP', async () => {
  const watcher = await openPeer()
  watcher.send({ type: 'chat-attach', sessionId: LIVE_CHAT })
  await watcher.wait('chat-snapshot', message => message.sessionId === LIVE_CHAT)
  const start = watcher.frames.length
  watcher.send({ type: 'chat-send', sessionId: LIVE_CHAT, text: 'large fixture burst' })
  await watcher.wait('chat-events', message => message.sessionId === LIVE_CHAT &&
    message.events.some(event => event.type === 'turn_completed'), start)
  const liveFrames = watcher.frames.slice(start).filter(({ message }) => message.type === 'chat-events')
  const batches = liveFrames.map(frame => (frame.message as Message<'chat-events'>).events)
  // The overflow send (first message) and the scheduled flush (last message) both carry pairs.
  expect(batches.length).toBeGreaterThan(1)
  for (const batch of [batches[0]!, batches.at(-1)!]) {
    expect(toolResults(batch).some(event => event.toolCallId.startsWith('live-write-'))).toBe(true)
    expect(toolCalls(batch).some(event => event.toolCallId.startsWith('live-write-'))).toBe(true)
  }
  const delivered = toolResults(batches.flat())
  const burst = delivered
  expect(burst.map(event => event.toolCallId)).toEqual(Array.from({ length: BURST_SIZE }, (_, i) => `live-write-${i}`))
  for (const event of burst) {
    expect(event.output).toBe('')
    expect(event.outputElided).toEqual({ totalBytes: 2_097_152 })
  }
  const liveCalls = toolCalls(batches.flat())
  expect(liveCalls.map(event => event.toolCallId)).toEqual(delivered.map(event => event.toolCallId))
  for (const event of liveCalls) expect(event).toMatchObject(withheldWrite)
  expect(liveFrames.every(frame => Buffer.byteLength(frame.raw) <= 262_144)).toBe(true)

  const fresh = await openPeer()
  fresh.send({ type: 'chat-attach', sessionId: LIVE_CHAT })
  const snapshot = await fresh.wait('chat-snapshot', message => message.sessionId === LIVE_CHAT)
  expect(toolResults(snapshot.events)).toEqual(delivered)
  expect(toolCalls(snapshot.events)).toEqual(liveCalls)
  expect(snapshot.events.some(event => event.type === 'assistant_text' && event.text === BURST_TEXT)).toBe(true)

  const fromHttp = [watcher.frames.length, fresh.frames.length]
  await expectOutput(LIVE_CHAT, burst.at(-1)!.id, BURST_OUTPUT)
  expect((await fetch(outputUrl(LIVE_CHAT, 'unknown-result'))).status).toBe(404)
  expect((await fetch(outputUrl(BUSY_CHAT, burst.at(-1)!.id))).status).toBe(404)
  for (const [i, peer] of [watcher, fresh].entries()) {
    peer.send({ type: 'ping', seq: 40 + i })
    await peer.wait('pong', message => message.seq === 40 + i, fromHttp[i])
    expect(peer.frames.slice(fromHttp[i]).filter(({ message }) => message.type !== 'pong')).toEqual([])
  }

  const searchStart = watcher.frames.length
  watcher.send({ type: 'chat-send', sessionId: LIVE_CHAT, text: 'search fixture tail' })
  await watcher.wait('chat-events', message => message.sessionId === LIVE_CHAT &&
    message.events.some(event => event.type === 'turn_completed'), searchStart)
  const nextTurn = watcher.frames.slice(searchStart).flatMap(({ message }) =>
    message.type === 'chat-events' ? message.events : [])
  const boundary = nextTurn.find(event => event.type === 'turn_started')!
  expect(toolResults(nextTurn)[0]!.output).toBe('')
  const response = await fetch(url(`/api/chat/search?q=${encodeURIComponent(SEARCH_TAIL)}`))
  expect(response.status).toBe(200)
  const body = await response.json() as SessionSearchResponse
  const match = body.results.find(result => result.sessionId === LIVE_CHAT)
  expect(match?.snippets[0]?.anchorId).toBe('tool:search-read')
  fresh.send({ type: 'chat-history-page', sessionId: LIVE_CHAT, beforeId: boundary.id })
  const page = await fresh.wait('chat-history-page', message => message.beforeId === boundary.id)
  expect(page.stale).toBeUndefined()
  expect(toolResults(page.events)).toEqual(delivered)
  expect(toolCalls(page.events)).toEqual(liveCalls)
  expect(page.events.map(event => event.id)).toEqual(snapshot.events.map(event => event.id))
  expect(carriesPayload(watcher.frames)).toBe(false)
  expect(carriesPayload(fresh.frames)).toBe(false)
}, 10_000)

test('T12: the route serves the stored output and input byte for byte, as text and as JSON', async () => {
  const peer = await openPeer()
  peer.send({ type: 'chat-attach', sessionId: T12_CHAT })
  const snapshot = await peer.wait('chat-snapshot', message => message.sessionId === T12_CHAT)
  const result = toolResults(snapshot.events).find(event => event.toolCallId === 't12-write')
  const call = toolCalls(snapshot.events).find(event => event.toolCallId === 't12-write')
  expect(result).toMatchObject({ output: '', outputElided: { totalBytes: 2_047 } })
  expect(call).toMatchObject(withheldWrite)
  await expectOutput(T12_CHAT, result!.id, T2_OUTPUT)
  const input = Buffer.from(JSON.stringify(BURST_INPUT))
  const response = await fetch(outputUrl(T12_CHAT, call!.id))
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8')
  expect(response.headers.get('content-length')).toBe(String(call!.inputElided!.totalBytes))
  expect(Buffer.from(await response.arrayBuffer()).equals(input)).toBe(true)
})

// @covers: chat-sessions › The full tool output is served byte for byte › Reading an archived chat changes nothing
test('E19: cold archived recovery reads each replay without adopting its workspace path or caching the memo', async () => {
  const before = path.join(root, 'project')
  const shifted = path.join(root, 'shifted')
  mkdirSync(shifted)
  const now = '2026-10-17T00:00:00.000Z'
  const original = 'archived output after a working directory change'
  // The file appears after boot indexed transcripts, so only the cold GET
  // replay can see its different cwd before the assertion.
  const file = path.join(root, 'claude', 'projects', 'fixture', 'cold-cwd-fixture.jsonl')
  const writeTranscript = (output: string) => writeFileSync(file, [
    { type: 'user', uuid: 'cold-prompt', timestamp: now, cwd: shifted, message: { role: 'user', content: 'fixture prompt' } },
    { type: 'assistant', uuid: 'cold-call', timestamp: now, cwd: shifted, message: {
      id: 'cold-assistant', role: 'assistant',
      content: [{ type: 'tool_use', id: 'cold-read', name: 'Read', input: {} }],
    } },
    { type: 'user', uuid: 'cold-result', timestamp: now, cwd: shifted, message: {
      role: 'user', content: [{ type: 'tool_result', tool_use_id: 'cold-read', content: output }],
    } },
  ].map(event => JSON.stringify(event)).join('\n') + '\n')
  async function currentPath() {
    const res = await fetch(url(`/api/chat/sessions/rows?ids=${COLD_CWD_CHAT}`))
    expect(res.status).toBe(200)
    return (await res.json() as { rows: Array<{ projectPath: string }> }).rows[0]?.projectPath
  }
  writeTranscript(original)
  expect(await currentPath()).toBe(before)
  await expectOutput(COLD_CWD_CHAT, 'hist-cold-result-1', original)
  expect(await currentPath()).toBe(before)
  const updated = original + '\nupdated transcript'
  writeTranscript(updated)
  await expectOutput(COLD_CWD_CHAT, 'hist-cold-result-1', updated)
  expect(await currentPath()).toBe(before)
})

test('an explicit Debug subscription still receives the unprojected protocol frame', async () => {
  const peer = await openPeer()
  peer.send({ type: 'chat-attach', sessionId: DEBUG_CHAT })
  await peer.wait('chat-snapshot', message => message.sessionId === DEBUG_CHAT)
  peer.send({ type: 'chat-debug-open', sessionId: DEBUG_CHAT })
  await peer.wait('chat-debug-frames', message => message.sessionId === DEBUG_CHAT)
  const since = peer.frames.length
  peer.send({ type: 'chat-send', sessionId: DEBUG_CHAT, text: 'search fixture tail' })
  const frame = await peer.wait('chat-debug-frames', message =>
    message.sessionId === DEBUG_CHAT && message.frames.some(value => value.raw.includes(SEARCH_TAIL)), since)
  const raw = frame.frames.find(value => value.raw.includes(SEARCH_TAIL))!
  const sdk = JSON.parse(raw.raw) as { message: { content: Array<{ type: string; tool_use_id: string; content: string }> } }
  expect(sdk.message.content).toEqual([{
    type: 'tool_result', tool_use_id: 'search-read', content: 'x'.repeat(70_000) + SEARCH_TAIL,
  }])
  const delivery = await peer.wait('chat-events', message =>
    message.sessionId === DEBUG_CHAT && toolResults(message.events).length > 0, since)
  const [result] = toolResults(delivery.events)
  expect(result).toMatchObject({ output: '', outputElided: { totalBytes: 70_000 + SEARCH_TAIL.length } })
})

test('W18 and W22 wiring: a replayed cross-turn result stays bounded and paging or reveal can recover its call', async () => {
  const peer = await openPeer()
  peer.send({ type: 'chat-attach', sessionId: PAIRED_CHAT })
  const snapshot = await peer.wait('chat-snapshot', message => message.sessionId === PAIRED_CHAT)
  const pairing = (events: ChatEvent[]) => events.flatMap(event =>
    (event.type === 'tool_call' || event.type === 'tool_result') && event.toolCallId === 'cross' ? [event.type] : [])
  expect(pairing(snapshot.events)).toEqual(['tool_result'])
  expect(snapshot.historyStartId).toBe('hist-filler-turn')
  expect(snapshot.historyHasOlder).toBe(true)
  peer.send({ type: 'chat-history-page', sessionId: PAIRED_CHAT, beforeId: snapshot.historyStartId! })
  const older = await peer.wait('chat-history-page', message => message.beforeId === snapshot.historyStartId)
  expect(pairing(older.events)).toEqual(['tool_call'])
  expect(older.hasOlder).toBe(false)
  expect([...older.events, ...snapshot.events].map(event => event.id)).toEqual([
    'hist-early-turn', 'hist-cross-call-1', 'hist-filler-turn', 'hist-later-turn', 'hist-cross-result-1', 'hist-paired-held',
  ])
  peer.send({ type: 'chat-history-page', sessionId: PAIRED_CHAT, beforeId: 'hist-paired-held', throughId: 'tool:cross' })
  const reveal = await peer.wait('chat-history-page', message => message.beforeId === 'hist-paired-held')
  expect(pairing(reveal.events)).toEqual(['tool_call', 'tool_result'])
})

// @covers: chat-sessions › The full tool output is served byte for byte › Text is preserved exactly
// @covers: chat-sessions › The full tool output is served byte for byte › The full output is unavailable
test('E10–E12: real HTTP serves canonical bytes after cold archived replay and refuses missing or non-result events', async () => {
  // No attach has populated this chat's replay memo before the first GET.
  for (const [index, output] of REPLAY_OUTPUTS.entries()) {
    await expectOutput(ARCHIVED_CHAT, `hist-result-${index}-1`, output)
  }
  const misses = [
    ['unknown-session', 'hist-result-0-1'], [ARCHIVED_CHAT, 'missing-event'],
    [ARCHIVED_CHAT, 'hist-prompt-0'], [MISSING_CHAT, 'hist-result-0-1'],
  ] as const
  for (const [sessionId, eventId] of misses) {
    const response = await fetch(outputUrl(sessionId, eventId))
    expect(response.status, `${sessionId}/${eventId}`).toBe(404)
  }
  const peer = await openPeer()
  peer.send({ type: 'chat-attach', sessionId: ARCHIVED_CHAT })
  const snapshot = await peer.wait('chat-snapshot', message => message.sessionId === ARCHIVED_CHAT)
  const escaped = toolResults(snapshot.events).find(event => event.id === 'hist-result-4-1')!
  expect(escaped.output).toBe('')
  expect(escaped.outputElided).toEqual({ totalBytes: 2_000_000 })
  await expectOutput(ARCHIVED_CHAT, escaped.id, ESCAPED_OUTPUT)
}, 10_000)

// @covers: chat-sessions › The history window has a size budget › A busy day opens on its newest turns
// @covers: chat-sessions › The history window has a size budget › Workspace context counts toward the delivered budget
test('W2 and W17 wiring: real attach and page cap the delivered array with its persisted metadata', async () => {
  const peer = await openPeer()
  peer.send({ type: 'chat-attach', sessionId: BUSY_CHAT })
  const busy = await peer.wait('chat-snapshot', message => message.sessionId === BUSY_CHAT)
  expect(busy.events).toHaveLength(480)
  expect(busy.historyStartId).toBe('hist-busy-5')
  expect(busy.historyHasOlder).toBe(true)
  expect(Buffer.byteLength(JSON.stringify(busy.events))).toBeLessThanOrEqual(512 * 1024)

  peer.send({ type: 'chat-attach', sessionId: WORKSPACE_CHAT })
  const snapshot = await peer.wait('chat-snapshot', message => message.sessionId === WORKSPACE_CHAT)
  expect(snapshot.events.map(event => event.id)).toEqual(['hist-b', 'hist-c', 'hist-held'])
  expect(snapshot.historyStartId).toBe('hist-b')
  expect(snapshot.historyHasOlder).toBe(true)
  const beforeId = 'hist-held'
  peer.send({ type: 'chat-history-page', sessionId: WORKSPACE_CHAT, beforeId })
  const page = await peer.wait('chat-history-page', message => message.beforeId === beforeId)
  expect(page.events).toEqual(snapshot.events.slice(0, 2))
  expect(page.hasOlder).toBe(true)
  expect(page.stale).toBeUndefined()
  for (const [i, event] of page.events.entries()) {
    expect(event).toMatchObject({ type: 'user_message', workspaceContext: {
      teamId: 'fixture-team', planId: 'fixture-plan', planTitle: (i === 0 ? 'b' : 'c').repeat(64 * 1024),
      version: { kind: 'revision', revision: 1, contentHash: 'hash' }, executionId: null, changeName: null, documentRefId: null,
    } })
  }
  expect(Buffer.byteLength(JSON.stringify(snapshot.events))).toBeLessThanOrEqual(512 * 1024)
  expect(Buffer.byteLength(JSON.stringify(page.events))).toBeLessThanOrEqual(512 * 1024)
}, 10_000)

// @covers: chat-sessions › Large tool call inputs are elided from delivered events › A large input keeps its header
// @covers: chat-sessions › Large tool call inputs are elided from delivered events › An approval shows its whole input
// @covers: chat-sessions › The full tool output is served byte for byte › Another chat's result is not served
test('E22, E25, E26 wiring: cold replay serves a call input as JSON, attach and pages withhold it with its handle, and the approval keeps its whole input', async () => {
  const longCall = 'hist-long-call-1'
  const approval = 'hist-ask-approval-write'
  const fullInput = Buffer.from(JSON.stringify(LONG_INPUT))
  const expectInput = async (sessionId: string) => {
    const response = await fetch(outputUrl(sessionId, longCall))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('content-length')).toBe(String(fullInput.byteLength))
    expect(Buffer.from(await response.arrayBuffer()).equals(fullInput)).toBe(true)
  }
  // Cold: no attach has replayed this chat into a memo yet.
  await expectInput(INPUT_CHAT)
  for (const [sessionId, eventId] of [
    [BUSY_CHAT, longCall], [INPUT_CHAT, approval], [INPUT_CHAT, 'hist-bare-call-1'], [INPUT_CHAT, 'hist-prompt-a'],
  ] as const) {
    const response = await fetch(outputUrl(sessionId, eventId))
    expect(response.status, `${sessionId}/${eventId}`).toBe(404)
    expect(response.headers.get('cache-control'), eventId).toBe('no-store')
  }
  const cutCall = {
    type: 'tool_call', id: longCall, tool: 'Bash', toolCallId: 'long-bash', input: null,
    inputElided: { totalBytes: fullInput.byteLength }, handle: { text: LONG_INPUT.command, path: false },
  }
  const cutWrite = {
    type: 'tool_call', toolCallId: 'approval-write', input: null,
    inputElided: { totalBytes: Buffer.byteLength(JSON.stringify(APPROVAL_INPUT)) },
    handle: { text: APPROVAL_INPUT.file_path, path: true },
  }
  const wholeApproval = { type: 'approval_request', id: approval, tool: 'Write', input: APPROVAL_INPUT }

  const peer = await openPeer()
  peer.send({ type: 'chat-attach', sessionId: INPUT_CHAT })
  const snapshot = await peer.wait('chat-snapshot', message => message.sessionId === INPUT_CHAT)
  expect(snapshot.events.map(event => event.id)).toEqual(['hist-prompt-c'])
  expect(snapshot.historyHasOlder).toBe(true)
  // Turn b alone exceeds the budget, so the page is its one oversized quiet part.
  peer.send({ type: 'chat-history-page', sessionId: INPUT_CHAT, beforeId: 'hist-prompt-c' })
  const turnB = await peer.wait('chat-history-page', message => message.beforeId === 'hist-prompt-c')
  expect(turnB.events.map(event => event.type)).toEqual(['tool_call', 'approval_request', 'request_resolved'])
  expect(turnB.events[0]).toMatchObject(cutWrite)
  expect(turnB.events[1]).toMatchObject(wholeApproval)
  const firstId = turnB.events[0]!.id
  peer.send({ type: 'chat-history-page', sessionId: INPUT_CHAT, beforeId: firstId })
  const turnA = await peer.wait('chat-history-page', message => message.beforeId === firstId)
  expect(turnA.hasOlder).toBe(false)
  expect(turnA.events.find(event => event.id === longCall)).toMatchObject(cutCall)
  const bare = turnA.events.find(event => event.id === 'hist-bare-call-1')
  expect(bare?.type === 'tool_call' && bare.input).toBeUndefined()

  // A reconnect snapshot widened to the first event carries both projections too.
  const fresh = await openPeer()
  fresh.send({ type: 'chat-attach', sessionId: INPUT_CHAT, historyFrom: turnA.events[0]!.id })
  const widened = await fresh.wait('chat-snapshot', message => message.sessionId === INPUT_CHAT)
  expect(widened.events.find(event => event.id === longCall)).toMatchObject(cutCall)
  expect(widened.events.find(event => event.id === approval)).toMatchObject(wholeApproval)
  await expectInput(INPUT_CHAT)
}, 10_000)
