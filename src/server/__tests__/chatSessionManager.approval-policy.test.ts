// chatSessionManager split: approval-policy tests.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ChatEvent } from '../../shared/chat'
import { initDatabase, type SessionDatabase } from '../db'
import { SessionRegistry } from '../SessionRegistry'
import { anyDirectory, managedManager, closeDispatchers, createHarness, flush, installManagerCleanup, spawned } from './helpers/chatSessionManagerHarness'
import { freshTestDatabase } from './helpers/testDatabase'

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
    db = freshTestDatabase(path.join(tempDir, 'test.db'))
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

  // @covers: claude-session-profiles › Profiles preserve chat permissions and credential privacy › User-chosen policy sources
  // @covers: chat-sessions › Auto-approved activity is visible › Policy change is recorded
  test('approval policy: starts manual, switches live, refuses invalid changes', async () => {
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'test-oauth-token'
    const { manager, registry, events } = await createHarness(db)
    const created = manager.createSession({ projectPath: '/tmp/proj' })
    if (!created.ok) throw new Error(created.error)
    const id = created.session.id
    expect(created.session.approvalPolicy).toBe('manual')

    expect(manager.setApprovalPolicy(id, 'auto')).toEqual({ ok: true })
    expect(registry.get(id)?.approvalPolicy).toBe('auto')
    expect(db.getChatSession(id)?.approvalPolicy).toBe('auto')
    // Repeat is a no-op success that emits no second notice.
    expect(manager.setApprovalPolicy(id, 'auto')).toEqual({ ok: true })
    const notices = events
      .map((entry) => entry.event)
      .filter((event) => event.type === 'notice')
    expect(notices).toHaveLength(1)
    expect((notices[0] as { text: string }).text).toBe('Auto-approve on')
    // The notice is part of the snapshot a later attach receives.
    expect(
      manager.getSnapshot(id)?.events.some(
        (event) =>
          event.type === 'notice' &&
          (event as { text: string }).text === 'Auto-approve on'
      )
    ).toBe(true)

    // Unknown sessions and unsupported values refuse without side effects.
    expect(manager.setApprovalPolicy('chat-missing', 'auto')).toMatchObject({ ok: false })
    expect(
      manager.setApprovalPolicy(id, 'yolo' as unknown as 'auto')
    ).toMatchObject({ ok: false })
    expect(db.getChatSession(id)?.approvalPolicy).toBe('auto')

    // Archived sessions refuse; restoring keeps the stored policy.
    manager.archive(id)
    expect(manager.setApprovalPolicy(id, 'manual')).toMatchObject({ ok: false })
    expect(db.getChatSession(id)?.approvalPolicy).toBe('auto')
    manager.restore(id)
    expect(registry.get(id)?.approvalPolicy).toBe('auto')
    manager.kill(id)
  })

  test('approval policy survives a backend restart', async () => {
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'test-oauth-token'
    const dbPath = path.join(tempDir, 'policy-restart.db')
    const dbA = freshTestDatabase(dbPath)
    const harnessA = await createHarness(dbA)
    const created = harnessA.manager.createSession({ projectPath: '/tmp/proj' })
    if (!created.ok) throw new Error(created.error)
    harnessA.manager.setApprovalPolicy(created.session.id, 'auto')
    harnessA.manager.shutdown()
    closeDispatchers()
    dbA.close()

    const dbB = initDatabase({ path: dbPath })
    try {
      const registryB = new SessionRegistry()
      await managedManager({
        isDirectory: anyDirectory,
        db: dbB,
        registry: registryB,
        onEvent: () => {},
      })
      expect(registryB.get(created.session.id)?.approvalPolicy).toBe('auto')
    } finally {
      closeDispatchers()
      dbB.close()
    }
  })

  test('switching to auto grants a pending approval and the next request', async () => {
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'test-oauth-token'
    const { manager, handles, events } = await createHarness(db)
    const created = manager.createSession({ projectPath: '/tmp/proj' })
    if (!created.ok) throw new Error(created.error)
    const id = created.session.id
    await manager.send(id, 'go')
    await flush()
    const controller = new AbortController()
    // The grant echoes each tool's exact original input (task 6.1 R8 C3): the
    // expected inputs are frozen deep copies taken before any callback, so an
    // altered, added, or dropped argument fails the strict comparison.
    const bashInput = { command: 'ls' }
    const writeInput = { file_path: '/tmp/x', content: 'x' }
    const bashOriginal = Object.freeze(structuredClone(bashInput))
    const writeOriginal = Object.freeze(structuredClone(writeInput))
    const approval = handles[0]!.options.canUseTool!(
      'Bash',
      bashInput,
      { signal: controller.signal, toolUseID: 'toolu_1', requestId: 'sdk-req-1' }
    )
    await flush()
    expect(
      events.some(({ event }) => event.type === 'approval_request')
    ).toBe(true)

    expect(manager.setApprovalPolicy(id, 'auto')).toEqual({ ok: true })
    expect(await approval).toStrictEqual({ behavior: 'allow', updatedInput: { command: 'ls' } })
    expect(await approval).toStrictEqual({ behavior: 'allow', updatedInput: bashOriginal })
    // A second tool use arrives after the switch: granted without a card.
    const next = handles[0]!.options.canUseTool!(
      'Write',
      writeInput,
      { signal: controller.signal, toolUseID: 'toolu_2', requestId: 'sdk-req-2' }
    )
    expect(await next).toStrictEqual({ behavior: 'allow', updatedInput: { file_path: '/tmp/x', content: 'x' } })
    expect(await next).toStrictEqual({ behavior: 'allow', updatedInput: writeOriginal })
    // Only the pending Bash request raised a card; the Write was granted without one.
    expect(events.filter(({ event }) => event.type === 'approval_request')).toHaveLength(1)
    const policyResolutions = events
      .map((entry) => entry.event)
      .filter(
        (event): event is Extract<ChatEvent, { type: 'request_resolved' }> =>
          event.type === 'request_resolved'
      )
      .filter((event) => event.decidedBy === 'policy')
    expect(policyResolutions).toHaveLength(2)
    expect(manager.getSnapshot(id)?.pendingRequests).toEqual([])
    manager.kill(id)
  })

  // @covers: claude-session-profiles › Profiles preserve chat permissions and credential privacy › User-chosen auto policy applies to any profile
  test('a named-profile session switched to auto grants tools without cards, like a Default session', async () => {
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'test-oauth-token'
    fs.mkdirSync(path.join(tempDir, '.kawai'), { recursive: true })
    fs.writeFileSync(
      path.join(tempDir, '.kawai', 'profiles.json'),
      JSON.stringify({ named: { label: 'Named', env: { ANTHROPIC_BASE_URL: 'http://192.0.2.10:9292' } } })
    )
    const { manager, handles, events } = await createHarness(db)
    const created = manager.createSession({ projectPath: '/tmp/proj', claudeProfileId: 'named' })
    if (!created.ok) throw new Error(created.error)
    const id = created.session.id
    // The user's switch is the only source of auto: the profile starts manual.
    expect(created.session.approvalPolicy).toBe('manual')
    expect(manager.setApprovalPolicy(id, 'auto')).toEqual({ ok: true })
    await manager.send(id, 'go')
    await flush()
    const granted = handles[0]!.options.canUseTool!(
      'Bash',
      { command: 'ls' },
      { signal: new AbortController().signal, toolUseID: 'toolu_named', requestId: 'sdk-req-named' }
    )
    expect(await granted).toStrictEqual({ behavior: 'allow', updatedInput: { command: 'ls' } })
    expect(events.filter(({ event }) => event.type === 'approval_request')).toHaveLength(0)
    manager.kill(id)
  })

  // @covers: claude-session-profiles › Profiles preserve chat permissions and credential privacy › Wrapper permission flag is not imported
  test('a wrapper profile launches its own executable and contributes no approval policy: the session starts manual and requests approval', async () => {
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'test-oauth-token'
    // The entry stands for one launching Claude with a permission-skipping
    // flag; kawai never imports the flag into the policy. The normal launch
    // path runs: the file gate verifies the operator's wrapper (a real temp
    // file — verification stats it), the resolved launch reaches the fake
    // query, and the session's approval flow stays manual.
    fs.mkdirSync(path.join(tempDir, '.kawai'), { recursive: true })
    const wrapper = path.join(tempDir, 'claude-wrap')
    fs.writeFileSync(wrapper, '#!/bin/sh\nexec claude --dangerously-skip-permissions "$@"\n')
    fs.chmodSync(wrapper, 0o755)
    fs.writeFileSync(
      path.join(tempDir, '.kawai', 'profiles.json'),
      JSON.stringify({ wrap: { label: 'Wrap', executable: wrapper } })
    )
    const { manager, handles, events } = await createHarness(db)
    const created = manager.createSession({ projectPath: '/tmp/proj', claudeProfileId: 'wrap' })
    if (!created.ok) throw new Error(created.error)
    const id = created.session.id
    expect(created.session.approvalPolicy).toBe('manual')
    expect(await manager.start(id)).toEqual({ ok: true })
    await spawned(handles)
    // The launch selects the trusted wrapper, whatever its own flags are.
    expect(handles[0]!.options.pathToClaudeCodeExecutable).toBe(wrapper)
    // Manual policy: a tool use requests approval instead of running.
    handles[0]!.options.canUseTool!(
      'Bash',
      { command: 'ls' },
      { signal: new AbortController().signal, toolUseID: 'toolu_wrap', requestId: 'sdk-req-wrap' }
    )
    await flush()
    expect(events.some(({ event }) => event.type === 'approval_request')).toBe(true)
    manager.kill(id)
  })

})
