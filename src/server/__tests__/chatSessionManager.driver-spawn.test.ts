// chatSessionManager split: driver-spawn tests.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import type { ChatWireFrame } from '../../shared/chat'
import { initDatabase, type SessionDatabase } from '../db'
import { SessionRegistry } from '../SessionRegistry'
import { ChatWireLogs } from '../chat/ChatWireLogs'
import { anyDirectory, FakeHandle, managedManager, closeDispatchers, fakeQueryFactory, createHarness, flush, waitForCondition, installManagerCleanup, spawned } from './helpers/chatSessionManagerHarness'
import { HARNESS_WAIT_MS, testTimeLeftMs } from './helpers/harnessWait'

installManagerCleanup()

describe('ChatSessionManager', () => {

  let tempDir: string
  let db: SessionDatabase

  const originalApiKey = process.env.ANTHROPIC_API_KEY
  const originalOAuthToken = process.env.CLAUDE_CODE_OAUTH_TOKEN
  const originalAuthToken = process.env.ANTHROPIC_AUTH_TOKEN
  const originalConfigDir = process.env.CLAUDE_CONFIG_DIR
  const originalHome = process.env.HOME

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentboard-chatmgr-'))
    db = initDatabase({ path: path.join(tempDir, 'test.db') })
    // Isolate auth from the host: no API key, empty CLI config dir. HOME is
    // pinned so the profile catalog resolves against an empty home — a real
    // ~/.kawai must not leak into these tests.
    delete process.env.ANTHROPIC_API_KEY
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN
    delete process.env.ANTHROPIC_AUTH_TOKEN
    process.env.CLAUDE_CONFIG_DIR = path.join(tempDir, 'claude-config')
    process.env.HOME = tempDir
  })

  afterEach(() => {
    if (originalOAuthToken !== undefined) {
      process.env.CLAUDE_CODE_OAUTH_TOKEN = originalOAuthToken
    } else {
      delete process.env.CLAUDE_CODE_OAUTH_TOKEN
    }
    if (originalAuthToken !== undefined) {
      process.env.ANTHROPIC_AUTH_TOKEN = originalAuthToken
    } else {
      delete process.env.ANTHROPIC_AUTH_TOKEN
    }
    if (originalApiKey !== undefined) {
      process.env.ANTHROPIC_API_KEY = originalApiKey
    } else {
      delete process.env.ANTHROPIC_API_KEY
    }
    if (originalConfigDir !== undefined) {
      process.env.CLAUDE_CONFIG_DIR = originalConfigDir
    } else {
      delete process.env.CLAUDE_CONFIG_DIR
    }
    if (originalHome !== undefined) {
      process.env.HOME = originalHome
    } else {
      delete process.env.HOME
    }
    closeDispatchers()
    db.close()
    fs.rmSync(tempDir, { recursive: true, force: true })
  })

  test('provider env reaches the SDK spawn and Settings changes apply to the next driver', async () => {
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'test-oauth-token'
    let providerEnv: Record<string, string> = { ANTHROPIC_BASE_URL: 'https://gw.example/a' }
    const handles: FakeHandle[] = []
    const manager = await managedManager({
      isDirectory: anyDirectory,
      db, registry: new SessionRegistry(), onEvent: () => {},
      queryFactory: fakeQueryFactory(handles),
      getProviderEnv: () => providerEnv,
    })
    const first = manager.createSession({ projectPath: '/tmp/proj' })
    if (!first.ok) throw new Error('create failed')
    await manager.send(first.session.id, 'hello')
    await spawned(handles)
    expect(handles[0]!.options.env?.ANTHROPIC_BASE_URL).toBe('https://gw.example/a')

    providerEnv = { ANTHROPIC_BASE_URL: 'https://gw.example/b' }
    const second = manager.createSession({ projectPath: '/tmp/proj' })
    if (!second.ok) throw new Error('create failed')
    await manager.send(second.session.id, 'hello')
    await spawned(handles, 1)
    expect(handles[1]!.options.env?.ANTHROPIC_BASE_URL).toBe('https://gw.example/b')
    manager.kill(first.session.id)
    manager.kill(second.session.id)
  })

  test('without provider env the SDK spawn gets the server env minus catalog-named key variables', async () => {
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'test-oauth-token'
    process.env.OPENROUTER_MANAGEMENT_KEY = 'management-sentinel'
    const { manager, handles } = await createHarness(db)
    const created = manager.createSession({ projectPath: '/tmp/proj' })
    if (!created.ok) throw new Error('create failed')
    await manager.send(created.session.id, 'hello')
    delete process.env.OPENROUTER_MANAGEMENT_KEY
    // The shipped catalog names OpenRouter's keys (openrouter-provider D3).
    await spawned(handles)
    const env = handles[0]!.options.env as Record<string, string | undefined>
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe('test-oauth-token')
    expect(env).not.toHaveProperty('OPENROUTER_MANAGEMENT_KEY')
    manager.kill(created.session.id)
  })

  test('each driver records into its session wire log, and kill deletes the log', async () => {
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'test-oauth-token'
    const wireLogs = new ChatWireLogs({ dir: path.join(tempDir, 'chat-wire') })
    const handles: FakeHandle[] = []
    const manager = await managedManager({
      isDirectory: anyDirectory,
      db, registry: new SessionRegistry(), onEvent: () => {},
      queryFactory: fakeQueryFactory(handles), wireLogs,
    })
    const created = manager.createSession({ projectPath: '/tmp/proj' })
    if (!created.ok) throw new Error('create failed')
    const sessionId = created.session.id
    await manager.send(sessionId, 'hello')
    await spawned(handles)
    expect(handles[0]!.options.spawnClaudeCodeProcess).toBeTypeOf('function')
    expect(handles[0]!.wire).toBe(wireLogs.get(sessionId))
    handles[0]!.wire!.record('in', '{"type":"system"}')
    expect((await wireLogs.readPage(sessionId, { limit: 10 })).frames.map(frame => frame.raw))
      .toEqual(['{"type":"system"}'])
    const logFile = wireLogs.get(sessionId).currentPath
    expect(fs.existsSync(logFile)).toBe(true)

    manager.kill(sessionId)
    // Deletion runs on the log's async chain; poll instead of trusting fixed timers.
    await waitForCondition(() => !fs.existsSync(logFile))
  })

  test('startup prunes wire logs of sessions that no longer exist', async () => {
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'test-oauth-token'
    const dir = path.join(tempDir, 'chat-wire')
    const first = await managedManager({ isDirectory: anyDirectory, db, registry: new SessionRegistry(), onEvent: () => {} })
    const kept = first.createSession({ projectPath: '/tmp/proj' })
    if (!kept.ok) throw new Error('create failed')
    const seed = new ChatWireLogs({ dir })
    for (const id of [kept.session.id, 'chat-orphan']) {
      seed.get(id).record('in', 'frame')
      await seed.get(id).flush()
    }
    await managedManager({
      isDirectory: anyDirectory,
      db, registry: new SessionRegistry(), onEvent: () => {}, wireLogs: new ChatWireLogs({ dir }),
    })
    // The prune's rm runs on an async chain; poll instead of trusting fixed timers.
    await waitForCondition(() => fs.readdirSync(dir).length === 1)
    expect(fs.readdirSync(dir)).toEqual([`${kept.session.id}.jsonl`])
  })

  // The spawner is always the package's owned one (extract-agent-runtime
  // design §3, decision 34ebc6e1); wire capture only decorates it. Without
  // capture nothing records, the child still gets the session env, and kill
  // ends the child it spawned.
  test('with or without wire logs the SDK spawns through the owned spawner, and kill ends its child', async () => {
    // The start of this test: the marker wait below lasts until the deadline
    // of this test, counted from here (testTimeLeftMs).
    const testStartedAt = Date.now()
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'test-oauth-token'
    const wireDir = path.join(tempDir, 'chat-wire')
    for (const capture of [false, true]) {
      const wireLogs = capture ? new ChatWireLogs({ dir: wireDir }) : undefined
      const handles: FakeHandle[] = []
      const manager = await managedManager({
        isDirectory: anyDirectory,
        db, registry: new SessionRegistry(), onEvent: () => {},
        queryFactory: fakeQueryFactory(handles), ...(wireLogs ? { wireLogs } : {}),
      })
      const created = manager.createSession({ projectPath: tempDir })
      if (!created.ok) throw new Error('create failed')
      const sessionId = created.session.id
      await manager.send(sessionId, 'hello')
      await spawned(handles)
      const spawn = handles[0]!.options.spawnClaudeCodeProcess
      expect(spawn).toBeTypeOf('function')
      expect(handles[0]!.wire).toBe(wireLogs ? wireLogs.get(sessionId) : undefined)

      const marker = path.join(tempDir, `child-${capture}.json`)
      const script = `require('fs').writeFileSync(${JSON.stringify(marker)}, JSON.stringify({ pid: process.pid, token: process.env.CLAUDE_CODE_OAUTH_TOKEN ?? null })); setInterval(() => {}, 1000)`
      // The SDK's proposed env is ignored: the session's launch env reaches the child.
      const child = spawn!({ command: process.execPath, args: ['-e', script], cwd: tempDir, env: {}, signal: new AbortController().signal })
      // A real child's start is outside this test's control: a host load
      // burst can hold it past the 2 s default (runs on the dev host failed
      // it there under load). The wait lasts until the deadline of this test
      // less a reserve, counted from the test's start: the second child's
      // wait begins about a second in, and a fixed span counted from the
      // start of polling would end while the test still had time (review F1).
      await waitForCondition(() => fs.existsSync(marker) && fs.readFileSync(marker, 'utf8').length > 0, testTimeLeftMs(testStartedAt))
      const { pid, token } = JSON.parse(fs.readFileSync(marker, 'utf8')) as { pid: number; token: string | null }
      expect(token).toBe('test-oauth-token')
      expect(child.exitCode).toBeNull()
      expect(running(pid)).toBe(true)

      if (wireLogs) {
        // The session's log is on disk before the kill, so the wait below
        // sees the deletion of a file that existed: readPage reads what it
        // flushed, and this page holds the spawn frame of the child this
        // loop started, matched by its pid (an empty page would not do).
        // The first flush creates the directory on a timer and the fs pool:
        // a poll ahead of it reads an absence that is no deletion's doing
        // (CI read ENOENT here).
        const page = await wireLogs.readPage(sessionId, { limit: 10 })
        expect(page.frames.some((frame) => isSpawnFrameOf(frame, pid))).toBe(true)
      }
      manager.kill(sessionId)
      expect(await manager.retiredSettled()).toEqual([])
      // The retirement join covers the owned child's exit: no polling for it.
      expect(running(pid)).toBe(false)
      if (capture) await waitForCondition(() => !wireFilesLeft(wireDir, sessionId), HARNESS_WAIT_MS)
      else expect(fs.existsSync(wireDir)).toBe(false)
    }
  })

  // W4-waits A2: CI read ENOENT from the wire wait's readdirSync, twice. The
  // predicate behind that wait, on each state the directory can be in.
  test('the wire wait counts a removed wire directory as no files left and throws on any other read failure', () => {
    const wireDir = path.join(tempDir, 'chat-wire')
    const sessionId = 'chat-removed'
    expect(wireFilesLeft(wireDir, sessionId)).toBe(false)
    fs.mkdirSync(wireDir)
    fs.writeFileSync(path.join(wireDir, `${sessionId}.jsonl`), '{"seq":1}\n')
    fs.writeFileSync(path.join(wireDir, 'chat-other.jsonl'), '{"seq":1}\n')
    expect(wireFilesLeft(wireDir, sessionId)).toBe(true)
    // Another session's log alone is not this session's.
    fs.rmSync(path.join(wireDir, `${sessionId}.jsonl`))
    expect(wireFilesLeft(wireDir, sessionId)).toBe(false)
    // Removed together with its files.
    fs.rmSync(wireDir, { recursive: true })
    expect(wireFilesLeft(wireDir, sessionId)).toBe(false)
    // A file where the directory should be is a read failure, not an empty log.
    fs.writeFileSync(wireDir, '')
    expect(() => wireFilesLeft(wireDir, sessionId)).toThrow('ENOTDIR')
  })

  test('create registers a chat session and persists a row', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test-key'
    const { manager, registry } = await createHarness(db)
    const result = manager.createSession({
      projectPath: '/tmp/proj',
      name: 'delta',
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    const session = registry.get(result.session.id)
    expect(session).toMatchObject({
      id: result.session.id,
      name: 'delta',
      kind: 'chat',
      projectPath: '/tmp/proj',
      status: 'waiting',
      source: 'managed',
      agentType: 'claude',
    })
    expect(result.session.id).toMatch(/^chat-[0-9a-f-]{36}$/)
    expect(result.session.tmuxWindow).toBeUndefined()
    expect(result.session.createdAt).toBeTruthy()

    const row = db.getChatSession(result.session.id)
    expect(row).toMatchObject({
      sessionId: result.session.id,
      name: 'delta',
      projectPath: '/tmp/proj',
      sdkSessionId: null,
      status: 'waiting',
    })

    // A generated name is used when none is offered.
    const unnamed = manager.createSession({ projectPath: '/tmp/proj' })
    expect(unnamed.ok).toBe(true)
    if (unnamed.ok) expect(unnamed.session.name).toMatch(/^[a-z]+-[a-z]+$/)
  })

  test('reconnect snapshots retain unfinished output and live pending requests without duplicating disk events', async () => {
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'test-oauth-token'
    const { manager, handles } = await createHarness(db)
    const created = manager.createSession({ projectPath: '/tmp/proj' })
    if (!created.ok) throw new Error('create failed')
    const id = created.session.id
    await manager.send(id, 'hello')
    await spawned(handles)
    const handle = handles[0]!
    handle.push({ type: 'assistant', uuid: 'live-a', message: { id: 'message-a', role: 'assistant', content: [{ type: 'text', text: 'unfinished' }] } } as unknown as SDKMessage)
    await flush()
    const pending = handle.options.canUseTool!('Bash', { command: 'echo hello' }, {
      signal: new AbortController().signal, toolUseID: 'tool-a', requestId: 'request-a',
    })
    await flush()
    const snapshot = manager.getSnapshot(id)!
    expect(snapshot.status).toBe('permission')
    expect(snapshot.pendingRequests).toHaveLength(1)
    expect(snapshot.events.filter(event => event.type === 'assistant_text')).toHaveLength(1)
    expect(snapshot.throughSequence).toBe(snapshot.events.at(-1)!.sequence)
    expect(snapshot.events.map(event => event.sequence)).toEqual(snapshot.events.map((_, index) => index + 1))
    const requestId = snapshot.pendingRequests[0]!.requestId
    expect(manager.resolveApproval(id, requestId, 'allow').ok).toBe(true)
    await pending
    expect(manager.getSnapshot(id)!.pendingRequests).toEqual([])
    expect(manager.getSnapshot(id)!.status).toBe('working')
    expect(manager.getSnapshot(id)!.events.at(-1)).toMatchObject({ type: 'request_resolved', outcome: 'allowed' })
    manager.kill(id)
    expect(manager.getSnapshot(id)).toBeNull()
  })

})

/** A pid is running unless it is gone or a zombie awaiting its reaper. */
function running(pid: number): boolean {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8')
    return stat.slice(stat.lastIndexOf(')') + 2)[0] !== 'Z'
  } catch {
    return false
  }
}

/** A lifecycle frame of the spawn of the process with this pid: the frame
 * the owned spawner records first, for the child it just started. */
function isSpawnFrameOf(frame: ChatWireFrame, pid: number): boolean {
  if (frame.dir !== 'lifecycle') return false
  const event = JSON.parse(frame.raw) as { event?: unknown; pid?: unknown }
  return event.event === 'spawn' && event.pid === pid
}

/**
 * Whether a wire log file of `sessionId` is still under `dir`. A directory
 * that is gone holds none: no production path removes it, so its absence is
 * no file left behind rather than a failed read. Any other failure to read
 * the directory is thrown.
 */
function wireFilesLeft(dir: string, sessionId: string): boolean {
  let names: string[]
  try {
    names = fs.readdirSync(dir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
  return names.some((name) => name.startsWith(sessionId))
}
