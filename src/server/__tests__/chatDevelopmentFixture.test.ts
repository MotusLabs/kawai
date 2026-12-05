import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import type { SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ChatBackgroundTask, ChatEvent, ChatWireDirection, ChatWorker } from '../../shared/chat'
import { ChatSessionManager } from '../chat/ChatSessionManager'
import { fixtureQueryFactory, fixtureRelayOrigin, relayProbeTarget } from '../chat/developmentFixture'
import type { ClaudeChatDriverOptions } from '../chat/provider/claudeRuntime'
import { createChatDriver } from '../chat/provider/createChatDriver'
import type { ChatAgentDriver } from '../chat/provider/driver'
import { TurnQueue } from '../chat/TurnQueue'
import { initDatabase } from '../db'
import { SessionRegistry } from '../SessionRegistry'

// The fixture drives Kawai's production composition (createChatDriver ->
// claudeRuntime.ts -> package core), as the manager does; every driver is
// killed and joined (settled()) after each case.
const open: Array<ChatAgentDriver & { settled(): Promise<void> }> = []
afterEach(async () => {
  const drivers = open.splice(0)
  for (const driver of drivers) driver.kill()
  await Promise.all(drivers.map((driver) => driver.settled()))
})
function fixtureDriver(options: Omit<ClaudeChatDriverOptions, 'queryFactory'>): ChatAgentDriver {
  const driver = createChatDriver({ runtime: 'claude', options: { ...options, queryFactory: fixtureQueryFactory } }) as ChatAgentDriver & { settled(): Promise<void> }
  open.push(driver)
  return driver
}

function userMessage(text: string): SDKUserMessage {
  return { type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null } as SDKUserMessage
}

describe('development fixture wire frames', () => {
  test('an approval turn records prompt, permission request/response, SDK messages, and lifecycle', async () => {
    const frames: Array<{ dir: ChatWireDirection; value: Record<string, unknown> }> = []
    const queue = new TurnQueue()
    const query = fixtureQueryFactory({
      prompt: queue,
      options: { cwd: '/tmp/project', canUseTool: async () => ({ behavior: 'allow', updatedInput: {} }) },
      wire: { record: (dir, raw) => frames.push({ dir, value: JSON.parse(raw) }) },
    })
    queue.push(userMessage('Show an approval'))
    const received: SDKMessage[] = []
    for await (const message of query) {
      received.push(message)
      if (message.type === 'result') break
    }
    await query.interrupt()
    query.close()

    const summary = frames.map(({ dir, value }) => {
      const request = value.request as { subtype?: string } | undefined
      return `${dir}:${String(value.event ?? value.type)}${request?.subtype ? `/${request.subtype}` : ''}`
    })
    expect(summary[0]).toBe('lifecycle:spawn')
    expect(summary[1]).toBe('out:user')
    const requestIndex = summary.indexOf('in:control_request/can_use_tool')
    const responseIndex = summary.indexOf('out:control_response')
    expect(requestIndex).toBeGreaterThan(1)
    expect(responseIndex).toBeGreaterThan(requestIndex)
    const request = frames[requestIndex]!.value as { request_id: string }
    expect(frames[responseIndex]!.value).toMatchObject({
      response: { subtype: 'success', request_id: request.request_id, response: { behavior: 'allow' } },
    })
    expect(summary).toContain('in:result')
    expect(summary.at(-2)).toBe('out:control_request/interrupt')
    expect(summary.at(-1)).toBe('lifecycle:exit')
    // Every emitted SDK message is mirrored as an inbound frame.
    const inbound = frames.filter(frame => frame.dir === 'in' && frame.value.uuid).map(frame => frame.value.uuid)
    expect(inbound).toEqual(received.map(message => message.uuid))
  })

  test('without a recorder the fixture still runs', async () => {
    const queue = new TurnQueue()
    const query = fixtureQueryFactory({ prompt: queue, options: {} })
    queue.push(userMessage('hello'))
    for await (const message of query) {
      if (message.type === 'result') break
    }
    query.close()
  })

  test('a markdown prompt replies with a markdown showcase', async () => {
    const queue = new TurnQueue()
    const query = fixtureQueryFactory({ prompt: queue, options: {} })
    queue.push(userMessage('show me markdown'))
    const texts: string[] = []
    for await (const message of query) {
      if (message.type === 'assistant') {
        for (const block of message.message.content) {
          if (block.type === 'text') texts.push(block.text)
        }
      }
      if (message.type === 'result') break
    }
    query.close()
    const showcase = texts.find(text => text.includes('# Markdown showcase'))
    expect(showcase).toBeDefined()
    for (const marker of [
      '## Lists', // headings
      '- bullet one', // unordered list
      '1. first', // ordered list
      '- [ ] unchecked task', // task list
      '---', // horizontal rule
      '| Element | Rendered |', // table
      '`inline code`', // inline code
      '```ts', // fenced code
      '> A blockquote', // blockquote
      '[a link](https://example.com)', // link
      '~~struck through~~', // strikethrough
    ]) {
      expect(showcase).toContain(marker)
    }
  })
})

describe('development fixture context-exhaustion turn', () => {
  test('a prompt-too-long turn ends failed with the incident\'s terminal reason', async () => {
    const events: ChatEvent[] = []
    const driver = fixtureDriver({
      sessionId: 'chat-fixture-exhausted',
      projectPath: '/tmp/project',
      onEvent: (event) => events.push(event),
      onStatus: () => {},
      onWorkers: () => {},
    })
    driver.send('go prompt-too-long')
    const deadline = Date.now() + 3_000
    while (!events.some((event) => event.type === 'turn_completed') && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    expect(events.find((event) => event.type === 'turn_completed')).toMatchObject({ subtype: 'success', isError: true, terminalReason: 'blocking_limit' })
    expect(events.find((event) => event.type === 'error')).toMatchObject({ message: 'Prompt is too long (blocking_limit)' })
    driver.kill()
  })
})

describe('development fixture rate-limit turn', () => {
  test('a rate-limit turn reports a final 429 limit and ends failed', async () => {
    const events: ChatEvent[] = []
    const limits: unknown[] = []
    const driver = fixtureDriver({
      sessionId: 'chat-fixture-limited',
      projectPath: '/tmp/project',
      onEvent: (event) => events.push(event),
      onStatus: () => {},
      onWorkers: () => {},
      onLimitEvent: (signal) => limits.push(signal),
    })
    driver.send('go rate-limit')
    const deadline = Date.now() + 3_000
    while (!events.some((event) => event.type === 'turn_completed') && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    expect(limits).toEqual([expect.objectContaining({ kind: 'rate_limit', final: true, status: 429 })])
    expect(events.find((event) => event.type === 'turn_completed')).toMatchObject({ isError: true })
    driver.kill()
  })
})

describe('development fixture activity turns', () => {
  /** Collapse the human-scale phase holds to near-zero. */
  beforeEach(() => {
    process.env.AGENTBOARD_CHAT_FIXTURE_HOLD_MS = '1'
  })
  afterEach(() => {
    delete process.env.AGENTBOARD_CHAT_FIXTURE_HOLD_MS
  })

  async function runFixtureTurn(text: string): Promise<SDKMessage[]> {
    const queue = new TurnQueue()
    const query = fixtureQueryFactory({ prompt: queue, options: {} })
    queue.push(userMessage(text))
    const received: SDKMessage[] = []
    for await (const message of query) {
      received.push(message)
      if (message.type === 'result') break
    }
    query.close()
    return received
  }

  /** (frame kind, system subtype or block type) per received message. */
  function shapeOf(messages: SDKMessage[]): string[] {
    return messages.map((message) => {
      if (message.type === 'system') return `system/${String(message.subtype)}`
      if (message.type === 'stream_event') {
        const event = (message as { event: { type: string; content_block?: { type: string } } }).event
        return `stream_event/${event.type}${event.content_block ? `:${event.content_block.type}` : ''}`
      }
      return message.type
    })
  }

  test('a thinking prompt requests, streams a thinking block, then answers', async () => {
    const shapes = shapeOf(await runFixtureTurn('show thinking'))
    expect(shapes).toContain('system/status')
    const start = shapes.indexOf('stream_event/content_block_start:thinking')
    expect(start).toBeGreaterThanOrEqual(0)
    const stop = shapes.indexOf('stream_event/content_block_stop')
    expect(stop).toBeGreaterThan(start)
    expect(shapes.at(-1)).toBe('result')
  })

  test('a tool prompt prepares, runs, and resolves a Bash tool use', async () => {
    const messages = await runFixtureTurn('run a tool')
    const shapes = shapeOf(messages)
    const preparing = shapes.indexOf('stream_event/content_block_start:tool_use')
    const call = messages.findIndex(
      message =>
        message.type === 'assistant' &&
        message.message.content.some(block => block.type === 'tool_use' && block.name === 'Bash')
    )
    const resolved = messages.findIndex(
      message =>
        message.type === 'user' &&
        Array.isArray(message.message.content) &&
        message.message.content.some(block => block.type === 'tool_result')
    )
    expect(preparing).toBeGreaterThanOrEqual(0)
    expect(call).toBeGreaterThan(preparing)
    expect(resolved).toBeGreaterThan(call)
  })

  test('a retry prompt reports two API retries then recovers', async () => {
    const messages = await runFixtureTurn('simulate a retry')
    const retries = messages.filter(
      (message): message is Extract<SDKMessage, { type: 'system' }> =>
        message.type === 'system' && (message as { subtype?: string }).subtype === 'api_retry'
    )
    expect(retries.map(retry => (retry as { attempt: number }).attempt)).toEqual([1, 2])
    const shapes = shapeOf(messages)
    expect(shapes.filter(shape => shape === 'system/status')).toHaveLength(2)
    expect(shapes.at(-1)).toBe('result')
  })
})

describe('development fixture worker turn', () => {
  beforeEach(() => {
    process.env.AGENTBOARD_CHAT_FIXTURE_HOLD_MS = '1'
  })
  afterEach(() => {
    delete process.env.AGENTBOARD_CHAT_FIXTURE_HOLD_MS
  })

  test('the real driver keeps spawn anchors, drops worker tools, and settles from the notification', async () => {
    const events: ChatEvent[] = []
    const rosters: ChatWorker[][] = []
    const statuses: string[] = []
    const driver = fixtureDriver({
      sessionId: 'chat-fixture-workers',
      projectPath: '/tmp/project',
      onEvent: (event) => events.push(event),
      onStatus: (status) => statuses.push(status),
      onWorkers: (workers) => rosters.push(workers),
    })
    driver.send('spawn a worker')
    const deadline = Date.now() + 3_000
    while (!events.some((event) => event.type === 'turn_completed') && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }

    const toolCalls = events.flatMap((event) => (event.type === 'tool_call' ? [event] : []))
    // Both spawns anchor rows; the worker's own Grep never reaches the parent.
    expect(toolCalls.map((call) => call.tool)).toEqual(['Agent', 'Agent'])
    expect(toolCalls.some((call) => call.tool === 'Grep')).toBe(false)

    // Mid-run the top-level worker was live with its last tool.
    expect(rosters.some((roster) =>
      roster.some((worker) => worker.live && worker.lastTool === 'Grep'))).toBe(true)

    // The gap itself is background-governed: the level dropped the task
    // before its notification, so the row sat not-live with no outcome yet.
    expect(rosters.some((roster) =>
      roster.some((worker) => worker.workerId === toolCalls[0]!.toolCallId &&
        worker.status === 'running' && worker.live === false))).toBe(true)

    const final = rosters.at(-1)!
    const [top, nested] = toolCalls.map((call) =>
      final.find((worker) => worker.workerId === call.toolCallId)!)
    // The level dropped the task before its bookend: the outcome is still the
    // notification's, not the stopped fallback.
    expect(top).toMatchObject({ status: 'completed', live: false, agentType: 'Explore' })
    expect(top!.summary).toBe('Found three packages: client, server, shared.')
    expect(nested).toMatchObject({ status: 'completed', depth: 2 })
    expect(statuses.at(-1)).toBe('waiting')
    driver.kill()
  })
})

describe('development fixture background turn', () => {
  beforeEach(() => {
    process.env.AGENTBOARD_CHAT_FIXTURE_HOLD_MS = '1'
  })
  afterEach(() => {
    delete process.env.AGENTBOARD_CHAT_FIXTURE_HOLD_MS
  })

  test('a shell settles and wakes the agent while a dev server keeps running until stopped', async () => {
    const events: ChatEvent[] = []
    const rosters: ChatBackgroundTask[][] = []
    const statuses: string[] = []
    const driver = fixtureDriver({
      sessionId: 'chat-fixture-background',
      projectPath: '/tmp/project',
      onEvent: (event) => events.push(event),
      onStatus: (status) => statuses.push(status),
      onBackgroundTasks: (tasks) => rosters.push(tasks),
    })
    driver.send('show background tasks')
    // First the user turn, then the settle-woken triggered turn.
    const deadline = Date.now() + 3_000
    while (events.filter((event) => event.type === 'turn_completed').length < 2 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    const starts = events.filter((event) => event.type === 'turn_started')
    expect(starts).toHaveLength(2)
    expect(starts[1]).toMatchObject({ trigger: { kind: 'task', tasks: [{ status: 'completed' }] } })

    const final = rosters.at(-1)!
    expect(final).toMatchObject([
      { kind: 'shell', status: 'completed', live: false, summary: expect.stringContaining('Wait then print a marker') },
      { kind: 'shell', status: 'running', live: true, description: 'Fixture dev server' },
    ])
    // The settled shell's output reads through the live control; the dev
    // server's tail grows per poll.
    const [quick, long] = final
    const settledTail = await driver.getTaskOutput(quick!.taskId)
    expect(settledTail?.output).toContain('fixture-shell-done')
    const firstRead = await driver.getTaskOutput(long!.taskId)
    const secondRead = await driver.getTaskOutput(long!.taskId)
    expect(firstRead?.output.length ?? 0).toBeLessThan(secondRead?.output.length ?? 0)
    // Stopping the dev server settles it through the normal notification.
    expect(await driver.stopTask(long!.taskId)).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(rosters.at(-1)).toMatchObject([
      { taskId: quick!.taskId, status: 'completed' },
      { taskId: long!.taskId, status: 'stopped', live: false },
    ])
    // D7: nothing but turns ever held the session at working.
    expect(statuses.at(-1)).toBe('waiting')
    driver.kill()
  })
})

// The relay probe runs through the manager's real send path (the launch env
// the driver composed, the relay's scripted 200), so the settlement contract
// is exercised where it broke: a probe turn that returns without a result
// frame stays bound, the next send's result is dropped as a finished turn's,
// and both turns hang. Each turn here must run against the relay AND land a
// usage row — the second one detects the dropped result.
describe('development fixture relay probe settlement', () => {
  let tempDir: string
  let db: ReturnType<typeof initDatabase>
  let managers: ChatSessionManager[]

  beforeEach(() => {
    tempDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-fr-probe-')))
    fs.mkdirSync(path.join(tempDir, 'home', '.kawai'), { recursive: true })
    fs.mkdirSync(path.join(tempDir, 'project'), { recursive: true })
    db = initDatabase({ path: path.join(tempDir, 'test.db') })
    managers = []
  })
  afterEach(() => {
    for (const manager of managers.splice(0)) manager.shutdown()
    db.close()
    fs.rmSync(tempDir, { recursive: true, force: true })
  })

  test('a probe turn settles with a result so the next turn runs and settles', async () => {
    const seen: Array<Record<string, string>> = []
    const relay = Bun.serve({
      port: 0,
      fetch: (request) => {
        if (new URL(request.url).pathname !== '/v1/messages') return new Response('not found', { status: 404 })
        seen.push(Object.fromEntries(request.headers.entries()))
        return Response.json({ content: [{ type: 'text', text: 'relay-ok' }] })
      },
    })
    // The harness pin travels in the server environment, as the disposable
    // harness sets it at spawn (fixture-relay F2); restored below.
    const originalPin = process.env.AGENTBOARD_CHAT_RELAY_FIXTURE_ORIGIN
    process.env.AGENTBOARD_CHAT_RELAY_FIXTURE_ORIGIN = `http://127.0.0.1:${relay.port}`
    try {
      fs.writeFileSync(path.join(tempDir, 'home', '.kawai', 'providers.json'), JSON.stringify({
        relay: {
          label: 'Relay', authTokenEnv: 'RELAY_TOKEN', headers: { 'x-bf-vk': 'RELAY_VK' },
          env: { ANTHROPIC_BASE_URL: `http://127.0.0.1:${relay.port}` }, models: { 'relay-a': { model: 'relay-model-1' } },
        },
      }))
      const manager = new ChatSessionManager({
        db, registry: new SessionRegistry(), onEvent: () => {}, authCheck: () => true,
        profileCatalogHome: path.join(tempDir, 'home'), availabilityProbe: async () => {},
        queryFactory: fixtureQueryFactory,
        getProviderEnvSnapshot: () => ({
          // The composed launch environment (production's resolution shape).
          // Its copy of the harness variable rides along and is inert: the
          // probe reads the pin from the server environment alone.
          env: { RELAY_TOKEN: 'token-sentinel-x', RELAY_VK: 'vk-sentinel-x', AGENTBOARD_CHAT_RELAY_FIXTURE_ORIGIN: `http://127.0.0.1:${relay.port}` },
          storeSourced: new Set(['RELAY_TOKEN', 'RELAY_VK']),
        }),
      })
      managers.push(manager)
      const created = await manager.createAvailableSession({ projectPath: path.join(tempDir, 'project'), claudeProfileId: 'relay-a' })
      if (!created.ok) throw new Error(created.error)
      // The driver spawns a real child for the CLI stand-in; under a loaded
      // parallel batch a turn can take seconds, so the waits outrun the
      // runner's default 20 s and the test carries its own budget.
      const waitFor = async (check: () => boolean, label: string) => {
        const start = Date.now()
        while (!check()) {
          if (Date.now() - start > 15000) throw new Error(`Timed out waiting for ${label}`)
          await new Promise((resolve) => setTimeout(resolve, 10))
        }
      }
      expect(await manager.send(created.session.id, 'relay-runtime-probe one')).toEqual({ ok: true })
      await waitFor(() => manager.turnUsage.forSession(created.session.id).length >= 1, 'the first turn')
      // The spawn path and the turn loop both deliver the first prompt, so
      // the relay may see it twice; each request still carries the composed
      // launch environment. (The stale run returns before any frames.)
      expect(seen.length).toBeGreaterThanOrEqual(1)
      expect(await manager.send(created.session.id, 'relay-runtime-probe two')).toEqual({ ok: true })
      await waitFor(() => manager.turnUsage.forSession(created.session.id).length >= 2, 'the second turn')
      expect(seen.length).toBeGreaterThanOrEqual(2)
      const uncomposed = seen.filter((headers) =>
        headers.authorization !== 'Bearer token-sentinel-x' || headers['x-bf-vk'] !== 'vk-sentinel-x')
      expect(uncomposed).toEqual([])
    } finally {
      if (originalPin === undefined) delete process.env.AGENTBOARD_CHAT_RELAY_FIXTURE_ORIGIN
      else process.env.AGENTBOARD_CHAT_RELAY_FIXTURE_ORIGIN = originalPin
      relay.stop(true)
    }
  }, 60_000)
})

// The probe's credential boundary (fixture-relay I2, fix round F2): the
// composed headers leave only for the exact origin the fixture setup opted
// in — AGENTBOARD_CHAT_RELAY_FIXTURE_ORIGIN, port included. Without the
// opt-in, with a base on another loopback port, or with a non-loopback base,
// nothing is fetched and the turn fails closed. A redirect must not move the
// request off the machine either. Every refusal settles the turn like any
// failed request — a failed assistant frame, then the error result.
describe('development fixture relay probe guard', () => {
  /** One probe turn against a composed environment, with fetch spied out.
   * The harness pin travels the way production carries it — the server's own
   * `AGENTBOARD_CHAT_RELAY_FIXTURE_ORIGIN` (undefined deletes it) — set here
   * and restored afterwards; the composed `env` never carries the authority. */
  async function runProbe(composed: Record<string, string>, pin?: string): Promise<{ messages: SDKMessage[]; fetchCalls: unknown[] }> {
    const fetchCalls: unknown[] = []
    const original = globalThis.fetch
    globalThis.fetch = (async (...args: unknown[]) => {
      fetchCalls.push(args)
      throw new Error('no network in this test')
    }) as unknown as typeof fetch
    const originalPin = process.env.AGENTBOARD_CHAT_RELAY_FIXTURE_ORIGIN
    if (pin === undefined) delete process.env.AGENTBOARD_CHAT_RELAY_FIXTURE_ORIGIN
    else process.env.AGENTBOARD_CHAT_RELAY_FIXTURE_ORIGIN = pin
    try {
      const queue = new TurnQueue()
      const query = fixtureQueryFactory({ prompt: queue, options: { env: composed } })
      queue.push(userMessage('relay-runtime-probe guard'))
      const messages: SDKMessage[] = []
      for await (const message of query) {
        messages.push(message)
        if (message.type === 'result') break
      }
      query.close()
      return { messages, fetchCalls }
    } finally {
      globalThis.fetch = original
      if (originalPin === undefined) delete process.env.AGENTBOARD_CHAT_RELAY_FIXTURE_ORIGIN
      else process.env.AGENTBOARD_CHAT_RELAY_FIXTURE_ORIGIN = originalPin
    }
  }

  /** The probe turn's failed assistant text, joined. */
  function failedText(messages: SDKMessage[]): string {
    const failed = messages.find(message => message.type === 'assistant')
    const blocks = ((failed?.message as { content?: Array<{ type?: string; text?: string }> } | undefined)?.content ?? [])
    return blocks.map(block => block.text ?? '').join('')
  }

  test('a loopback base with no opted-in relay receives nothing, even with a token', async () => {
    const { messages, fetchCalls } = await runProbe({ ANTHROPIC_BASE_URL: 'http://127.0.0.1:4319/v1', ANTHROPIC_AUTH_TOKEN: 'token-sentinel-x' })
    expect(fetchCalls).toEqual([])
    expect(failedText(messages)).toContain('forwards no credentials')
    expect(messages.at(-1)).toMatchObject({ subtype: 'error_during_execution', is_error: true })
  })

  test('a non-loopback base is refused without any fetch, and the turn fails closed', async () => {
    const { messages, fetchCalls } = await runProbe({ ANTHROPIC_BASE_URL: 'http://10.9.8.7:8080/v1', ANTHROPIC_AUTH_TOKEN: 'token-sentinel-x' })
    expect(fetchCalls).toEqual([])
    expect(failedText(messages)).toContain('forwards no credentials')
    expect(messages.at(-1)).toMatchObject({ subtype: 'error_during_execution', is_error: true })
  })

  test('a non-loopback opt-in pins nothing: the matching base still gets no fetch', async () => {
    const { messages, fetchCalls } = await runProbe({
      ANTHROPIC_BASE_URL: 'http://10.9.8.7:8080/v1',
      ANTHROPIC_AUTH_TOKEN: 'token-sentinel-x',
    }, 'http://10.9.8.7:8080')
    expect(fetchCalls).toEqual([])
    expect(failedText(messages)).toContain('forwards no credentials')
  })

  test('a missing base is refused the same way', async () => {
    const { messages, fetchCalls } = await runProbe({})
    expect(fetchCalls).toEqual([])
    expect(messages.at(-1)).toMatchObject({ subtype: 'error_during_execution', is_error: true })
  })

  test('a loopback base on a port the opt-in does not name is refused without any fetch', async () => {
    const opted = Bun.serve({ port: 0, fetch: () => new Response('opted') })
    const other = Bun.serve({ port: 0, fetch: () => new Response('other') })
    try {
      const { messages, fetchCalls } = await runProbe({
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${other.port}/v1`,
        ANTHROPIC_AUTH_TOKEN: 'token-sentinel-x',
      }, `http://127.0.0.1:${opted.port}`)
      expect(fetchCalls).toEqual([])
      expect(failedText(messages)).toContain('not the opted-in fixture relay origin')
      expect(messages.at(-1)).toMatchObject({ subtype: 'error_during_execution', is_error: true })
    } finally {
      opted.stop(true)
      other.stop(true)
    }
  })

  test('a composed opt-in cannot move the harness pin: the override is refused without any fetch', async () => {
    // The finding's reproduction (fixture-relay F2): the harness pins port A
    // in the server environment, while the composed launch environment — a
    // seed, store entry, or catalog env block — carries both the fixture
    // variable and the base URL on port B. The pin is read from the server
    // environment alone, so the composed pair match each other and still
    // receive nothing: no fetch, no connection, fail closed.
    const { messages, fetchCalls } = await runProbe({
      AGENTBOARD_CHAT_RELAY_FIXTURE_ORIGIN: 'http://127.0.0.1:43202',
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:43202/v1',
      ANTHROPIC_AUTH_TOKEN: 'token-sentinel-x',
    }, 'http://127.0.0.1:43201')
    expect(fetchCalls).toEqual([])
    expect(failedText(messages)).toContain('not the opted-in fixture relay origin')
    expect(messages.at(-1)).toMatchObject({ subtype: 'error_during_execution', is_error: true })
  })

  test('a pin on a localhost spelling binds nothing: the matching composed base is refused too', async () => {
    // The fixture relay binds 127.0.0.1 alone (A2), so only that literal
    // spelling pins: a localhost opt-in names another stack and pins nothing.
    const { fetchCalls } = await runProbe({
      ANTHROPIC_BASE_URL: 'http://localhost:43203/v1',
      ANTHROPIC_AUTH_TOKEN: 'token-sentinel-x',
    }, 'http://localhost:43203')
    expect(fetchCalls).toEqual([])
  })

  test('the pinned origin receives the composed credentials, and nothing else answers', async () => {
    const seen: Array<Record<string, string>> = []
    const relay = Bun.serve({ port: 0, fetch: (request) => {
      if (new URL(request.url).pathname !== '/v1/messages') return new Response('not found', { status: 404 })
      seen.push(Object.fromEntries(request.headers.entries()))
      return Response.json({ content: [{ type: 'text', text: 'opted-relay-ok' }] })
    } })
    // The harness pin rides in the server environment; the composed launch
    // environment carries a copy of the variable (as production's resolution
    // would) and the probe must still read the pin from the server alone.
    const originalPin = process.env.AGENTBOARD_CHAT_RELAY_FIXTURE_ORIGIN
    process.env.AGENTBOARD_CHAT_RELAY_FIXTURE_ORIGIN = `http://127.0.0.1:${relay.port}`
    try {
      const queue = new TurnQueue()
      const query = fixtureQueryFactory({ prompt: queue, options: { env: {
        AGENTBOARD_CHAT_RELAY_FIXTURE_ORIGIN: `http://127.0.0.1:${relay.port}`,
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${relay.port}/`,
        ANTHROPIC_AUTH_TOKEN: 'token-sentinel-x',
        ANTHROPIC_CUSTOM_HEADERS: 'x-bf-vk: vk-sentinel-x',
      } } })
      queue.push(userMessage('relay-runtime-probe opted'))
      const messages: SDKMessage[] = []
      for await (const message of query) {
        messages.push(message)
        if (message.type === 'result') break
      }
      query.close()
      expect(seen.length).toBeGreaterThanOrEqual(1)
      for (const headers of seen) {
        expect(headers.authorization).toBe('Bearer token-sentinel-x')
        expect(headers['x-bf-vk']).toBe('vk-sentinel-x')
      }
      const reply = messages.find(message => message.type === 'assistant')
      const blocks = ((reply?.message as { content?: Array<{ type?: string; text?: string }> } | undefined)?.content ?? [])
      expect(blocks.map(block => block.text ?? '').join('')).toBe('opted-relay-ok')
      expect(messages.at(-1)).toMatchObject({ subtype: 'success' })
    } finally {
      if (originalPin === undefined) delete process.env.AGENTBOARD_CHAT_RELAY_FIXTURE_ORIGIN
      else process.env.AGENTBOARD_CHAT_RELAY_FIXTURE_ORIGIN = originalPin
      relay.stop(true)
    }
  })

  test('a loopback redirect is not followed: the target saw nothing and the turn fails', async () => {
    const followed: string[] = []
    const target = Bun.serve({ port: 0, fetch: () => { followed.push('hit'); return new Response('nope') } })
    const redirector = Bun.serve({ port: 0, fetch: () => new Response(null, { status: 302, headers: { location: `http://127.0.0.1:${target.port}/v1/messages` } }) })
    try {
      const { messages, fetchCalls } = await runProbe({
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${redirector.port}`,
      }, `http://127.0.0.1:${redirector.port}`)
      expect(followed).toEqual([])
      expect(fetchCalls.length).toBeGreaterThanOrEqual(1)
      const init = (fetchCalls[0] as [unknown, { redirect?: string } | undefined] | undefined)?.[1]
      expect(init?.redirect).toBe('error')
      expect(messages.at(-1)).toMatchObject({ subtype: 'error_during_execution', is_error: true })
    } finally {
      target.stop(true)
      redirector.stop(true)
    }
  })

  test('relayProbeTarget answers only the pinned 127.0.0.1 origin, port included', () => {
    expect(relayProbeTarget('http://127.0.0.1:4319/', 'http://127.0.0.1:4319')).toBe('http://127.0.0.1:4319/v1/messages')
    // The relay binds 127.0.0.1 alone: a localhost or IPv6 spelling of the
    // same port is a different origin and refuses even against its own pin.
    expect(relayProbeTarget('http://LOCALHOST:4319', 'http://localhost:4319')).toBeNull()
    expect(relayProbeTarget('http://[::1]:4319', 'http://[::1]:4319')).toBeNull()
    // No opt-in, wrong port, wrong host: every miss refuses.
    expect(relayProbeTarget('http://127.0.0.1:4319/', null)).toBeNull()
    expect(relayProbeTarget('http://127.0.0.1:4319/', 'http://127.0.0.1:4320')).toBeNull()
    expect(relayProbeTarget('http://example.invalid:4319', 'http://example.invalid:4319')).toBeNull()
    expect(relayProbeTarget('http://10.9.8.7:8080', 'http://10.9.8.7:8080')).toBeNull()
    expect(relayProbeTarget('file:///etc', 'http://127.0.0.1:4319')).toBeNull()
    expect(relayProbeTarget('', 'http://127.0.0.1:4319')).toBeNull()
    expect(relayProbeTarget(undefined, 'http://127.0.0.1:4319')).toBeNull()
    expect(relayProbeTarget('not a url', 'http://127.0.0.1:4319')).toBeNull()
  })

  test('fixtureRelayOrigin pins only an http(s) origin on the literal 127.0.0.1 bind', () => {
    expect(fixtureRelayOrigin({ AGENTBOARD_CHAT_RELAY_FIXTURE_ORIGIN: 'http://127.0.0.1:4319/base' })).toBe('http://127.0.0.1:4319')
    expect(fixtureRelayOrigin({ AGENTBOARD_CHAT_RELAY_FIXTURE_ORIGIN: 'https://127.0.0.1:4319' })).toBe('https://127.0.0.1:4319')
    // A localhost or IPv6 spelling names another stack than the relay's bind.
    expect(fixtureRelayOrigin({ AGENTBOARD_CHAT_RELAY_FIXTURE_ORIGIN: 'http://localhost:4319' })).toBeNull()
    expect(fixtureRelayOrigin({ AGENTBOARD_CHAT_RELAY_FIXTURE_ORIGIN: 'http://[::1]:4319' })).toBeNull()
    expect(fixtureRelayOrigin({ AGENTBOARD_CHAT_RELAY_FIXTURE_ORIGIN: 'http://10.9.8.7:8080' })).toBeNull()
    expect(fixtureRelayOrigin({ AGENTBOARD_CHAT_RELAY_FIXTURE_ORIGIN: 'https://relay.example.invalid' })).toBeNull()
    expect(fixtureRelayOrigin({ AGENTBOARD_CHAT_RELAY_FIXTURE_ORIGIN: 'file:///tmp' })).toBeNull()
    expect(fixtureRelayOrigin({ AGENTBOARD_CHAT_RELAY_FIXTURE_ORIGIN: 'not a url' })).toBeNull()
    expect(fixtureRelayOrigin({ AGENTBOARD_CHAT_RELAY_FIXTURE_ORIGIN: '' })).toBeNull()
    expect(fixtureRelayOrigin({ AGENTBOARD_CHAT_RELAY_FIXTURE_ORIGIN: '   ' })).toBeNull()
    expect(fixtureRelayOrigin({})).toBeNull()
  })
})
