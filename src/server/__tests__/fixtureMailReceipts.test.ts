import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import type { SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ChatSessionManager } from '../chat/ChatSessionManager'
import { fixtureQueryFactory } from '../chat/developmentFixture'
import { isSafeFixtureSessionId, resolveFixtureTranscriptPath } from '../chat/developmentFixtureTranscript'
import { findTranscriptPath, replayTranscriptFile } from '../chat/transcriptReplay'
import { TurnQueue } from '../chat/TurnQueue'
import { initDatabase, type SessionDatabase } from '../db'
import { cleanGitEnv } from '../git/gitCommand'
import { SessionRegistry } from '../SessionRegistry'
import { formatEnvelope } from '../team/envelope'
import { mailboxHandlers } from '../team/mailboxTools'
import { transcriptReceipt } from '../team/receipt'
import { freshTestDatabase } from './helpers/testDatabase'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function userMessage(text: string): SDKUserMessage {
  return { type: 'user', uuid: crypto.randomUUID(), message: { role: 'user', content: text }, parent_tool_use_id: null } as SDKUserMessage
}

async function waitFor(check: () => boolean, label: string, timeoutMs = 15_000): Promise<void> {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${label}`)
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

async function runDirectTurn(
  promptText: string,
  options: Parameters<typeof fixtureQueryFactory>[0]['options'] = {},
): Promise<{ sessionId: string; messages: SDKMessage[] }> {
  const queue = new TurnQueue()
  const query = fixtureQueryFactory({ prompt: queue, options })
  queue.push(userMessage(promptText))
  const messages: SDKMessage[] = []
  let sessionId = ''
  for await (const message of query) {
    messages.push(message)
    if (message.type === 'system' && message.subtype === 'init') sessionId = message.session_id
    if (message.type === 'result') break
  }
  query.close()
  return { sessionId, messages }
}

function initTeamRepo(root: string): string {
  const repo = path.join(root, 'repo')
  const git = spawnSync('git', ['init', '--quiet', repo], { env: cleanGitEnv(), encoding: 'utf8' })
  if (git.status !== 0) throw new Error(git.stderr)
  fs.mkdirSync(path.join(repo, '.kawai/groups'), { recursive: true })
  fs.writeFileSync(path.join(repo, '.kawai/groups/devs.md'), 'Build features')
  fs.writeFileSync(path.join(repo, '.kawai/groups/leads.md'), 'Coordinate work')
  return repo
}

function restoreEnvVar(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name]
  else process.env[name] = value
}

describe('fixture mail receipts, SDK ids, and attach-replay', () => {
  let root: string
  let priorHome: string | undefined
  let priorUserProfile: string | undefined
  let priorConfigDir: string | undefined
  let priorHoldMs: string | undefined
  let managers: ChatSessionManager[]
  let dbs: SessionDatabase[]

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-fixture-receipts-')))
    priorHome = process.env.HOME
    priorUserProfile = process.env.USERPROFILE
    priorConfigDir = process.env.CLAUDE_CONFIG_DIR
    priorHoldMs = process.env.KAWAI_CHAT_FIXTURE_HOLD_MS
    const homeDir = path.join(root, 'home')
    const configDir = path.join(root, 'claude-config')
    fs.mkdirSync(homeDir, { recursive: true })
    fs.mkdirSync(configDir, { recursive: true })
    process.env.HOME = homeDir
    delete process.env.USERPROFILE
    process.env.CLAUDE_CONFIG_DIR = configDir
    process.env.KAWAI_CHAT_FIXTURE_HOLD_MS = '1'
    managers = []
    dbs = []
  })

  afterEach(() => {
    for (const manager of managers.splice(0)) manager.shutdown()
    for (const db of dbs.splice(0)) db.close()
    restoreEnvVar('HOME', priorHome)
    restoreEnvVar('USERPROFILE', priorUserProfile)
    restoreEnvVar('CLAUDE_CONFIG_DIR', priorConfigDir)
    restoreEnvVar('KAWAI_CHAT_FIXTURE_HOLD_MS', priorHoldMs)
    fs.rmSync(root, { recursive: true, force: true })
  })

  function openManager(dbPath: string, fresh: boolean): ChatSessionManager {
    const db = fresh ? freshTestDatabase(dbPath) : initDatabase({ path: dbPath })
    dbs.push(db)
    const manager = new ChatSessionManager({
      db,
      registry: new SessionRegistry(),
      authCheck: () => true,
      profileCatalogHome: root,
      onEvent: () => {},
      queryFactory: fixtureQueryFactory,
    })
    managers.push(manager)
    return manager
  }

  test('V1: mail delivered to a fresh fixture session settles delivered with a receipt under CLAUDE_CONFIG_DIR', async () => {
    const repo = initTeamRepo(root)
    const dbPath = path.join(root, 'sessions.db')
    const manager = openManager(dbPath, true)

    const lead = await manager.createAvailableSession({ projectPath: repo, groupId: 'leads' })
    const dev = await manager.createAvailableSession({ projectPath: repo, groupId: 'devs' })
    if (!lead.ok || !dev.ok) throw new Error('Fixture sessions failed to create')
    await manager.send(dev.session.id, 'hello')
    await waitFor(() => manager.getSnapshot(dev.session.id)?.status === 'waiting', 'dev idle')

    const mail = await mailboxHandlers(manager.mailbox, lead.session.id).send_message({
      to_kind: 'session',
      to_id: dev.session.id,
      body: 'Please verify the receipt flow',
    })
    await waitFor(() => {
      const row = manager.mailbox.store.get(mail.id)
      return row?.state === 'delivered' || row?.state === 'uncertain'
    }, 'mail settlement')

    const settled = manager.mailbox.store.get(mail.id)
    expect(settled?.state).toBe('delivered')
    expect(settled?.reason).toBeNull()
    expect(settled?.deliveredAt).not.toBeNull()

    const sdkSessionId = dbs[0]!.getChatSession(dev.session.id)?.sdkSessionId ?? null
    expect(sdkSessionId).not.toBeNull()
    expect(sdkSessionId).not.toBe('fixture')
    expect(sdkSessionId!).toMatch(UUID_RE)

    const transcriptPath = findTranscriptPath(sdkSessionId!)
    expect(transcriptPath).not.toBeNull()
    const projectsRoot = path.resolve(process.env.CLAUDE_CONFIG_DIR!, 'projects')
    expect(transcriptPath!.startsWith(`${projectsRoot}${path.sep}`)).toBe(true)
    expect(transcriptReceipt(transcriptPath, mail.id)).toBe('found')
  })

  test('V1: with CLAUDE_CONFIG_DIR unset, fixture transcripts fall back under temporary HOME/.claude/projects and confirm receipts', async () => {
    delete process.env.CLAUDE_CONFIG_DIR
    const repo = initTeamRepo(root)
    const dbPath = path.join(root, 'sessions-home.db')
    const manager = openManager(dbPath, true)

    const lead = await manager.createAvailableSession({ projectPath: repo, groupId: 'leads' })
    const dev = await manager.createAvailableSession({ projectPath: repo, groupId: 'devs' })
    if (!lead.ok || !dev.ok) throw new Error('Fixture sessions failed to create')
    await manager.send(dev.session.id, 'hello')
    await waitFor(() => manager.getSnapshot(dev.session.id)?.status === 'waiting', 'dev idle')

    const mail = await mailboxHandlers(manager.mailbox, lead.session.id).send_message({
      to_kind: 'session',
      to_id: dev.session.id,
      body: 'HOME fallback receipt check',
    })
    await waitFor(() => {
      const row = manager.mailbox.store.get(mail.id)
      return row?.state === 'delivered' || row?.state === 'uncertain'
    }, 'mail settlement under HOME')

    const settled = manager.mailbox.store.get(mail.id)
    expect(settled?.state).toBe('delivered')
    expect(settled?.reason).toBeNull()
    expect(settled?.deliveredAt).not.toBeNull()

    const sdkSessionId = dbs[0]!.getChatSession(dev.session.id)?.sdkSessionId ?? null
    expect(sdkSessionId).not.toBeNull()
    const transcriptPath = findTranscriptPath(sdkSessionId!)
    expect(transcriptPath).not.toBeNull()
    const expectedRoot = path.resolve(process.env.HOME!, '.claude', 'projects')
    expect(transcriptPath!.startsWith(`${expectedRoot}${path.sep}`)).toBe(true)
    expect(transcriptReceipt(transcriptPath, mail.id)).toBe('found')
  })

  test('V2: two fresh fixture sessions get distinct SDK ids and transcript files, and resume keeps id and appends to the same file', async () => {
    const cwdA = path.join(root, 'project-a')
    const cwdB = path.join(root, 'project-b')
    fs.mkdirSync(cwdA, { recursive: true })
    fs.mkdirSync(cwdB, { recursive: true })

    const first = await runDirectTurn('hello from session one', { cwd: cwdA })
    const second = await runDirectTurn('hello from session two', { cwd: cwdB })

    expect(first.sessionId).toMatch(UUID_RE)
    expect(second.sessionId).toMatch(UUID_RE)
    expect(first.sessionId).not.toBe('fixture')
    expect(second.sessionId).not.toBe('fixture')
    expect(first.sessionId).not.toBe(second.sessionId)

    const fileA = findTranscriptPath(first.sessionId)
    const fileB = findTranscriptPath(second.sessionId)
    expect(fileA).not.toBeNull()
    expect(fileB).not.toBeNull()
    expect(fileA).not.toBe(fileB)
    const linesBeforeResume = fs.readFileSync(fileA!, 'utf8').trim().split('\n').length

    // Resume session 1 with a different cwd: keeps id1 and appends to fileA.
    const resumed = await runDirectTurn('follow-up on resumed session', { resume: first.sessionId, cwd: cwdB })
    expect(resumed.sessionId).toBe(first.sessionId)
    expect(findTranscriptPath(first.sessionId)).toBe(fileA)
    const contentAfterResume = fs.readFileSync(fileA!, 'utf8')
    const linesAfterResume = contentAfterResume.trim().split('\n').length
    expect(linesAfterResume).toBeGreaterThan(linesBeforeResume)
    expect(contentAfterResume).toContain('hello from session one')
    expect(contentAfterResume).toContain('follow-up on resumed session')

    // Production ChatSessionManager wiring: two fresh sessions get distinct ids,
    // and archive -> restore -> send resumes the stored id on the same transcript.
    const manager = openManager(path.join(root, 'v2-manager.db'), true)
    const s1 = await manager.createAvailableSession({ projectPath: cwdA })
    const s2 = await manager.createAvailableSession({ projectPath: cwdB })
    if (!s1.ok || !s2.ok) throw new Error('Fixture sessions failed to create')
    await manager.send(s1.session.id, 'first manager turn')
    await manager.send(s2.session.id, 'second session turn')
    await waitFor(
      () => manager.getSnapshot(s1.session.id)?.status === 'waiting' && manager.getSnapshot(s2.session.id)?.status === 'waiting',
      'both manager sessions idle',
    )
    const id1 = dbs[0]!.getChatSession(s1.session.id)?.sdkSessionId ?? null
    const id2 = dbs[0]!.getChatSession(s2.session.id)?.sdkSessionId ?? null
    expect(id1).toMatch(UUID_RE)
    expect(id2).toMatch(UUID_RE)
    expect(id1).not.toBe(id2)
    const transcript1 = findTranscriptPath(id1!)
    const transcript2 = findTranscriptPath(id2!)
    expect(transcript1).not.toBeNull()
    expect(transcript2).not.toBeNull()
    expect(transcript1).not.toBe(transcript2)

    expect(manager.archive(s1.session.id)).toEqual({ ok: true })
    expect(manager.restore(s1.session.id)).toEqual({ ok: true })
    expect(await manager.send(s1.session.id, 'resumed manager turn')).toEqual({ ok: true })
    await waitFor(() => fs.readFileSync(transcript1!, 'utf8').includes('resumed manager turn'), 'resumed turn written')
    expect(dbs[0]!.getChatSession(s1.session.id)?.sdkSessionId).toBe(id1)
  })

  test('V2 and I3: traversal resume values are refused without writing outside or inside projects', () => {
    const projectsRoot = path.join(process.env.CLAUDE_CONFIG_DIR!, 'projects')
    const badIds = ['../escape', '..\\escape', 'sub/id', 'sub\\id', '..', '.', 'a..b', 'bad\0id', '   ']
    for (const bad of badIds) {
      expect(isSafeFixtureSessionId(bad)).toBe(false)
      expect(resolveFixtureTranscriptPath(bad, root, true)).toBeNull()
      expect(resolveFixtureTranscriptPath(bad, root, false)).toBeNull()
      const queue = new TurnQueue()
      expect(() => fixtureQueryFactory({ prompt: queue, options: { resume: bad, cwd: root } })).toThrow(/Invalid fixture resume session id/)
    }
    expect(fs.existsSync(path.join(process.env.CLAUDE_CONFIG_DIR!, 'escape.jsonl'))).toBe(false)
    expect(fs.existsSync(projectsRoot)).toBe(false)
  })

  test('I3: fixture ignores session options.env and fails closed when server env has no config root or hits a symlink escape', async () => {
    const decoyConfig = path.join(root, 'decoy-config')
    const decoyHome = path.join(root, 'decoy-home')
    fs.mkdirSync(decoyConfig, { recursive: true })
    fs.mkdirSync(decoyHome, { recursive: true })

    // Poisoned options.env must be ignored; transcript lands in server CLAUDE_CONFIG_DIR.
    const poisoned = await runDirectTurn('poisoned env test', {
      cwd: root,
      env: { CLAUDE_CONFIG_DIR: decoyConfig, HOME: decoyHome },
    })
    const serverProjects = path.resolve(process.env.CLAUDE_CONFIG_DIR!, 'projects')
    const writtenPath = findTranscriptPath(poisoned.sessionId)
    expect(writtenPath).not.toBeNull()
    expect(writtenPath!.startsWith(`${serverProjects}${path.sep}`)).toBe(true)
    expect(fs.existsSync(path.join(decoyConfig, 'projects'))).toBe(false)
    expect(fs.existsSync(path.join(decoyHome, '.claude'))).toBe(false)

    // Symlink escape inside projects/ (file or project directory) is refused without writing outside.
    const outsideFile = path.join(root, 'outside-target.jsonl')
    fs.writeFileSync(outsideFile, '')
    const encodedDir = path.join(serverProjects, 'fixture')
    fs.mkdirSync(encodedDir, { recursive: true })
    const symlinkId = crypto.randomUUID()
    fs.symlinkSync(outsideFile, path.join(encodedDir, `${symlinkId}.jsonl`))
    expect(resolveFixtureTranscriptPath(symlinkId, undefined, true)).toBeNull()
    await runDirectTurn('should not traverse symlink', { resume: symlinkId })
    expect(fs.readFileSync(outsideFile, 'utf8')).toBe('')

    const outsideDir = path.join(root, 'outside-dir')
    fs.mkdirSync(outsideDir, { recursive: true })
    const symlinkedProjectCwd = path.join(root, 'symlinked-cwd')
    fs.mkdirSync(symlinkedProjectCwd, { recursive: true })
    const symlinkDirName = symlinkedProjectCwd.replace(/\//g, '-')
    fs.symlinkSync(outsideDir, path.join(serverProjects, symlinkDirName))
    const dirEscapeId = crypto.randomUUID()
    expect(resolveFixtureTranscriptPath(dirEscapeId, symlinkedProjectCwd, false)).toBeNull()
    await runDirectTurn('should not traverse dir symlink', { cwd: symlinkedProjectCwd, resume: dirEscapeId })
    expect(fs.readdirSync(outsideDir)).toEqual([])

    // Unset CLAUDE_CONFIG_DIR, HOME, and USERPROFILE: fails closed, never uses os.homedir() or relative .claude.
    delete process.env.CLAUDE_CONFIG_DIR
    delete process.env.HOME
    delete process.env.USERPROFILE
    expect(resolveFixtureTranscriptPath(crypto.randomUUID(), root, false)).toBeNull()
    const envless = await runDirectTurn('no env root')
    expect(envless.sessionId).toMatch(UUID_RE)
  })

  test('V3: cold attach-replay from a fresh manager over the same database replays delivered mail as peer_message, not user_message', async () => {
    const repo = initTeamRepo(root)
    const dbPath = path.join(root, 'replay.db')
    const manager1 = openManager(dbPath, true)

    const lead = await manager1.createAvailableSession({ projectPath: repo, groupId: 'leads' })
    const dev = await manager1.createAvailableSession({ projectPath: repo, groupId: 'devs' })
    if (!lead.ok || !dev.ok) throw new Error('Fixture sessions failed to create')
    await manager1.send(dev.session.id, 'initial user greeting')
    await waitFor(() => manager1.getSnapshot(dev.session.id)?.status === 'waiting', 'dev idle')

    const mail = await mailboxHandlers(manager1.mailbox, lead.session.id).send_message({
      to_kind: 'session',
      to_id: dev.session.id,
      body: 'Implement the replay check',
    })
    await waitFor(() => manager1.mailbox.store.get(mail.id)?.state === 'delivered', 'mail delivered')
    await waitFor(() => manager1.getSnapshot(dev.session.id)?.status === 'waiting', 'dev settled after mail')

    // Shut down manager 1 completely, then open a brand-new manager over the same DB.
    manager1.shutdown()
    managers.splice(managers.indexOf(manager1), 1)
    dbs.splice(0).forEach(db => db.close())

    const manager2 = openManager(dbPath, false)
    await manager2.whenRestored()
    await manager2.loadHistory(dev.session.id)
    const snapshot = manager2.getSnapshot(dev.session.id)
    expect(snapshot).not.toBeNull()

    const peerEvents = snapshot!.events.filter(event => event.type === 'peer_message')
    expect(peerEvents).toHaveLength(1)
    expect(peerEvents[0]).toMatchObject({
      type: 'peer_message',
      messageId: mail.id,
      body: 'Implement the replay check',
      senderSession: lead.session.id,
      senderGroup: 'leads',
    })

    const userEvents = snapshot!.events.filter(event => event.type === 'user_message')
    expect(userEvents).toHaveLength(1)
    expect(userEvents[0]).toMatchObject({ type: 'user_message', text: 'initial user greeting' })
    expect(userEvents.some(event => event.text.includes('Implement the replay check'))).toBe(false)

    const assistantEvents = snapshot!.events.filter(event => event.type === 'assistant_text')
    expect(assistantEvents.length).toBeGreaterThanOrEqual(2)
  })

  test('A3: fixture transcript lines replay tool calls, compact boundaries, API errors, and omit sidechain worker tools', async () => {
    const projectDir = path.join(root, 'replay-shapes')
    fs.mkdirSync(projectDir, { recursive: true })
    const queue = new TurnQueue()
    const query = fixtureQueryFactory({ prompt: queue, options: { cwd: projectDir } })

    const iter = query[Symbol.asyncIterator]()
    let sessionId = ''
    const runPrompt = async (text: string) => {
      queue.push(userMessage(text))
      while (true) {
        const step = await iter.next()
        if (step.done) break
        const message = step.value
        if (message.type === 'system' && message.subtype === 'init') sessionId = message.session_id
        if (message.type === 'result') break
      }
    }

    await runPrompt('run a tool')
    await runPrompt('show context')
    await runPrompt('spawn a worker')
    await runPrompt('go prompt-too-long')
    query.close()

    const filePath = findTranscriptPath(sessionId)
    expect(filePath).not.toBeNull()
    const replay = replayTranscriptFile(filePath)
    expect(replay.status).toBe('ok')
    expect(replay.cwd).toBe(projectDir)

    const toolCalls = replay.events.filter(event => event.type === 'tool_call')
    const toolResults = replay.events.filter(event => event.type === 'tool_result')
    expect(toolCalls.some(event => event.tool === 'Bash')).toBe(true)
    expect(toolCalls.some(event => event.tool === 'Grep')).toBe(true)
    expect(toolCalls.some(event => event.tool === 'Agent')).toBe(true)
    // Sidechain worker Grep tool had pattern 'package.json'; parent replay must drop it.
    expect(toolCalls.some(event => event.tool === 'Grep' && JSON.stringify(event.input).includes('package.json'))).toBe(false)
    expect(toolResults.length).toBe(toolCalls.length)
    expect(replay.events.some(event => event.type === 'notice' && event.text === 'Context compacted')).toBe(true)
    expect(replay.events.some(event => event.type === 'error' && event.message === 'Prompt is too long')).toBe(true)
  })

  test('A3: resuming a pre-existing transcript without a trailing newline preserves prior rows and confirms receipts', async () => {
    const existingId = crypto.randomUUID()
    const existingDir = path.join(process.env.CLAUDE_CONFIG_DIR!, 'projects', 'seeded-proj')
    fs.mkdirSync(existingDir, { recursive: true })
    const existingFile = path.join(existingDir, `${existingId}.jsonl`)
    const seedLines = [
      JSON.stringify({
        type: 'user',
        uuid: crypto.randomUUID(),
        timestamp: new Date(Date.now() - 60_000).toISOString(),
        message: { role: 'user', content: 'seeded question' },
      }),
      JSON.stringify({
        type: 'assistant',
        uuid: crypto.randomUUID(),
        timestamp: new Date(Date.now() - 59_000).toISOString(),
        message: { id: `msg-${crypto.randomUUID()}`, content: [{ type: 'text', text: 'seeded answer' }] },
      }),
    ].join('\n')
    fs.writeFileSync(existingFile, seedLines)

    const envelope = formatEnvelope({
      messageId: 'msg-no-nl',
      senderSession: 'chat-sender',
      senderKind: 'agent',
      senderGroup: 'leads',
      priority: 'normal',
      originPath: '/repo',
      tags: [],
      threadId: 'thread-no-nl',
      body: 'Hello after no newline',
      possibleDuplicate: false,
    })
    const { sessionId: resumed } = await runDirectTurn(envelope, { resume: existingId, cwd: path.join(root, 'other') })
    expect(resumed).toBe(existingId)
    expect(transcriptReceipt(existingFile, 'msg-no-nl')).toBe('found')

    const replay = replayTranscriptFile(existingFile)
    expect(replay.status).toBe('ok')
    expect(replay.events.some(event => event.type === 'user_message' && event.text === 'seeded question')).toBe(true)
    expect(replay.events.some(event => event.type === 'assistant_text' && event.text === 'seeded answer')).toBe(true)
    expect(replay.events.some(event => event.type === 'peer_message' && event.messageId === 'msg-no-nl')).toBe(true)
  })
})
