// Child process for the production bootstrap oracle. Replace the SDK and
// unrelated host I/O, then use the real manager, routes and Bun listener.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { mock } from 'bun:test'
import { refuseWithoutPrivateTmuxSocket } from './fixtureTmuxSocket'
import type { Server, Serve } from 'bun'
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import type { ChatQueryFactory } from '../../chat/provider/claudeDriverTypes'
import type { TerminalProxyOptions } from '../../terminal'
import {
  APPROVAL_INPUT, ARCHIVED_CHAT, BURST_INPUT, BURST_OUTPUT, BURST_SIZE, BURST_TEXT, BUSY_CHAT, COLD_CWD_CHAT, DEBUG_CHAT, INPUT_CHAT,
  LIVE_CHAT, LONG_INPUT, MISSING_CHAT, PAIRED_CHAT, REPLAY_OUTPUTS, SEARCH_TAIL, T12_CHAT, T2_OUTPUT, WORKSPACE_CHAT,
} from './boundedChatFixtures'

const root = process.argv[2]
assert(root && path.basename(root).startsWith('kawai-bounded-chat-'))
assert.equal(process.env.KAWAI_DB_PATH, path.join(root, 'chat.db'))
assert.equal(process.env.CLAUDE_CONFIG_DIR, path.join(root, 'claude'))
assert.equal(process.env.HOME, root)
// Before any tmux call: the startup listing must ask tmux on this fixture's
// own socket directory (runTmux passes this env through).
refuseWithoutPrivateTmuxSocket(root)
const project = path.join(root, 'project')
const transcripts = path.join(root, 'claude', 'projects', 'fixture')
mkdirSync(project, { recursive: true })
mkdirSync(transcripts, { recursive: true })
const now = '2026-10-17T00:00:00.000Z'
const { freshTestDatabase } = await import('./testDatabase')
const { PlanWorkspaceContext } = await import('../../plans/workspace/workspaceContext')
const db = freshTestDatabase(path.join(root, 'chat.db'))
function seed(sessionId: string, name: string, sdkSessionId: string | null, archived: boolean) {
  db.insertChatSession({
    sessionId, name, sdkSessionId, projectPath: project, status: 'waiting',
    createdAt: now, lastActivityAt: now,
  })
  if (archived) db.updateChatSession(sessionId, { archivedAt: now })
}
seed(LIVE_CHAT, 'Chat fixture', null, false)
seed(DEBUG_CHAT, 'Debug fixture', null, false)
seed(ARCHIVED_CHAT, 'Archived fixture', 'archive-fixture', true)
seed(MISSING_CHAT, 'Missing fixture', 'missing-fixture', true)
seed(WORKSPACE_CHAT, 'Workspace fixture', 'workspace-fixture', true)
seed(BUSY_CHAT, 'Busy fixture', 'busy-fixture', true)
seed(COLD_CWD_CHAT, 'Cold cwd fixture', 'cold-cwd-fixture', true)
seed(PAIRED_CHAT, 'Cross-turn pair fixture', 'paired-fixture', true)
seed(INPUT_CHAT, 'Tool input fixture', 'input-fixture', true)
seed(T12_CHAT, 'Route fixture', 't12-fixture', true)
writeFileSync(path.join(transcripts, 'archive-fixture.jsonl'), REPLAY_OUTPUTS.flatMap((output, index) => [
  { type: 'user', uuid: `prompt-${index}`, timestamp: now, message: { role: 'user', content: 'fixture prompt' } },
  { type: 'assistant', uuid: `call-${index}`, timestamp: now, message: {
    id: `assistant-${index}`, content: [{ type: 'tool_use', id: `read-${index}`, name: 'Read', input: {} }],
  } },
  { type: 'user', uuid: `result-${index}`, timestamp: now, message: {
    role: 'user', content: [{ type: 'tool_result', tool_use_id: `read-${index}`, content: output }],
  } },
]).map(event => JSON.stringify(event)).join('\n') + '\n')
const workspace = new PlanWorkspaceContext(db.db)
const workspaceEvents = ['a', 'b', 'c', 'held'].map(uuid => ({
  type: 'user', uuid, timestamp: now, message: {
    role: 'user', content: uuid === 'held' ? 'held boundary' : 'x'.repeat(170 * 1024 - 200),
  },
}))
for (const { uuid } of workspaceEvents.slice(0, -1)) {
  assert.deepEqual(workspace.record({
    sessionId: WORKSPACE_CHAT, messageUuid: uuid, turnId: null,
    context: {
      teamId: 'fixture-team', planId: 'fixture-plan', planTitle: uuid.repeat(64 * 1024),
      version: { kind: 'revision', revision: 1, contentHash: 'hash' },
      executionId: null, changeName: null, documentRefId: null,
    },
  }), { ok: true, recorded: true })
}
writeFileSync(path.join(transcripts, 'workspace-fixture.jsonl'), workspaceEvents.map(event => JSON.stringify(event)).join('\n') + '\n')
writeFileSync(path.join(transcripts, 'busy-fixture.jsonl'), [364, 364, 364, 364, 364, 120, 120, 120, 120].flatMap((size, index) => [
  { type: 'user', uuid: `busy-${index}`, timestamp: now, message: { role: 'user', content: `turn ${index}` } },
  { type: 'assistant', uuid: `busy-answer-${index}`, timestamp: now, message: {
    id: `busy-message-${index}`, role: 'assistant',
    content: Array.from({ length: size - 1 }, () => ({ type: 'text', text: 'small block' })),
  } },
]).map(event => JSON.stringify(event)).join('\n') + '\n')
const earlier = '2026-10-15T22:00:00.000Z'
writeFileSync(path.join(transcripts, 'paired-fixture.jsonl'), [
  { type: 'user', uuid: 'early-turn', timestamp: earlier, message: { role: 'user', content: 'old prompt' } },
  { type: 'assistant', uuid: 'cross-call', timestamp: earlier, message: {
    id: 'cross-assistant', role: 'assistant',
    content: [{ type: 'tool_use', id: 'cross', name: 'Read', input: {} }],
  } },
  { type: 'user', uuid: 'filler-turn', timestamp: '2026-10-16T19:00:00.000Z', message: { role: 'user', content: 'filler' } },
  { type: 'user', uuid: 'later-turn', timestamp: now, message: { role: 'user', content: 'new prompt' } },
  { type: 'user', uuid: 'cross-result', timestamp: now, message: {
    role: 'user', content: [{ type: 'tool_result', tool_use_id: 'cross', content: 'finished after a new user turn' }],
  } },
  { type: 'user', uuid: 'paired-held', timestamp: now, message: { role: 'user', content: 'held boundary' } },
].map(event => JSON.stringify(event)).join('\n') + '\n')
// Turn a: an elided call and a call with no stored input, both answered.
// Turn b: an unmatched 2 MB Write whose replay raises an approval card.
// Turn c: a small newest turn, so turn b is reached by a page.
const assistantCall = (uuid: string, id: string, name: string, input?: unknown) => ({
  type: 'assistant', uuid, timestamp: now, message: {
    id: `${uuid}-message`, role: 'assistant',
    content: [{ type: 'tool_use', id, name, ...(input === undefined ? {} : { input }) }],
  },
})
const toolAnswer = (uuid: string, id: string) => ({
  type: 'user', uuid, timestamp: now, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'done' }] },
})
writeFileSync(path.join(transcripts, 'input-fixture.jsonl'), [
  { type: 'user', uuid: 'prompt-a', timestamp: now, message: { role: 'user', content: 'turn a' } },
  assistantCall('long-call', 'long-bash', 'Bash', LONG_INPUT),
  toolAnswer('long-answer', 'long-bash'),
  assistantCall('bare-call', 'bare-read', 'Read'),
  toolAnswer('bare-answer', 'bare-read'),
  { type: 'user', uuid: 'prompt-b', timestamp: now, message: { role: 'user', content: 'turn b' } },
  assistantCall('approval-call', 'approval-write', 'Write', APPROVAL_INPUT),
  { type: 'user', uuid: 'prompt-c', timestamp: now, message: { role: 'user', content: 'turn c' } },
].map(event => JSON.stringify(event)).join('\n') + '\n')
// T12: one stored Write pair, withheld on attach and served whole over the route.
writeFileSync(path.join(transcripts, 't12-fixture.jsonl'), [
  { type: 'user', uuid: 't12-prompt', timestamp: now, message: { role: 'user', content: 'route fixture' } },
  assistantCall('t12-call', 't12-write', 'Write', BURST_INPUT),
  { type: 'user', uuid: 't12-result', timestamp: now, message: {
    role: 'user', content: [{ type: 'tool_result', tool_use_id: 't12-write', content: T2_OUTPUT }],
  } },
].map(event => JSON.stringify(event)).join('\n') + '\n')
db.close()

const query: ChatQueryFactory = ({ prompt, options, wire }) => {
  assert.equal(options.cwd, project)
  assert.equal(options.resume, undefined)
  const sessionId = `live-fixture-${crypto.randomUUID()}`
  let stopped = false
  const emit = (frame: Record<string, unknown>) => {
    const message = { ...frame, uuid: crypto.randomUUID(), session_id: sessionId }
    wire?.record('in', JSON.stringify(message))
    return message as unknown as SDKMessage
  }
  const stream = (async function* () {
    yield emit({ type: 'system', subtype: 'init', model: 'claude-sonnet-4-5' })
    for await (const request of prompt) {
      if (stopped) return
      const sent = request.message.content
      const text = Array.isArray(sent) ? sent.map(block => 'text' in block ? block.text : '').join('') : sent
      assert(text === 'large fixture burst' || text === 'search fixture tail')
      const burst = text === 'large fixture burst'
      // The burst's pairs; the search turn has one Read.
      const pairs = burst
        ? Array.from({ length: BURST_SIZE }, (_, i) => ({ id: `live-write-${i}`, name: 'Write', input: BURST_INPUT, output: BURST_OUTPUT }))
        : [{ id: 'search-read', name: 'Read', input: { item: 0 }, output: 'x'.repeat(70_000) + SEARCH_TAIL }]
      for (const [i, pair] of pairs.entries()) {
        yield emit({ type: 'assistant', message: {
          id: `assistant-${i}`, content: [{ type: 'tool_use', id: pair.id, name: pair.name, input: pair.input }],
        } })
        yield emit({ type: 'user', message: {
          role: 'user', content: [{ type: 'tool_result', tool_use_id: pair.id, content: pair.output }],
        } })
        if (burst && i === BURST_SIZE / 2 - 1) {
          yield emit({ type: 'assistant', message: { id: 'assistant-text', content: [{ type: 'text', text: BURST_TEXT }] } })
        }
      }
      yield emit({
        type: 'result', subtype: 'success', result: '', total_cost_usd: 0, num_turns: 1,
        user_message_uuid: request.uuid,
        usage: { input_tokens: 5, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      })
    }
  })()
  return Object.assign(stream, { close: () => { stopped = true } }) as unknown as ReturnType<ChatQueryFactory>
}

const { config } = await import('../../config')
assert.equal(config.hostname, '127.0.0.1')
assert.equal(config.tmuxSession, 'bounded-chat-fixture')
assert.deepEqual(config.remoteHosts, [])
const developmentFixture = { ...await import('../../chat/developmentFixture') }
mock.module('../../chat/developmentFixture', () => ({ ...developmentFixture, chatFixtureEnabled: true, fixtureQueryFactory: query }))
mock.module('../../prerequisites', () => ({ ensureTmux() {} }))
const { SessionManager } = await import('../../SessionManager')
SessionManager.prototype.ensureSession = () => ({ canPruneWsSessions: false, rewriteLegacyTargets: false, renamedLegacySession: false })
SessionManager.prototype.scrubLeakedGlobalEnvironment = () => []
const { SessionRefreshLoop } = await import('../../refresh/SessionRefreshLoop')
SessionRefreshLoop.prototype.start = () => {}
SessionRefreshLoop.prototype.completeStartupVerification = async () => {}
const terminal = { ...await import('../../terminal') }
mock.module('../../terminal', () => ({
  ...terminal,
  resolveTerminalMode: () => 'pty',
  createTerminalProxy(options: TerminalProxyOptions) {
    assert.equal(options.baseSession, config.tmuxSession)
    assert.equal(typeof options.onData, 'function')
    return { start: async () => {}, dispose: async () => {} }
  },
}))
const serverInfo = { ...await import('../../routes/serverInfo') }
mock.module('../../routes/serverInfo', () => ({ ...serverInfo, getTailscaleIp: () => null }))
mock.module('../../updates/updateChecker', () => ({
  startUpdateChecker(options: { onChange: unknown }) {
    assert.equal(typeof options.onChange, 'function')
    return { getState: () => null }
  },
}))
const preflight = { ...await import('../../startupPreflight') }
mock.module('../../startupPreflight', () => ({
  ...preflight,
  checkPortAvailable(port: number) { assert.equal(port, config.port) },
}))
const serve = Bun.serve.bind(Bun)
Bun.serve = function <Data = undefined, Routes extends string = never>(options: Serve.Options<Data, Routes>): Server<Data> {
  assert.equal(options.port, config.port)
  assert.equal(options.hostname, '127.0.0.1')
  // The OS picks an unused loopback port; the fetch and websocket callbacks
  // are exactly those supplied by bootstrap.
  const server = serve<Data, Routes>({ ...options, port: 0 })
  if (process.send) process.send({ port: server.port })
  else console.log('BOUNDED_CHAT_READY ' + JSON.stringify({ port: server.port }))
  return server
}
const { startServer } = await import('../../bootstrap')
startServer()
