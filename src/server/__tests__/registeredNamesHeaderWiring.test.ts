// relay-headers HW2 (design H2, acceptance A2): a header variable registered
// by the catalog alone stays withheld from Claude and Codex launches under
// its own name after its binding is removed, through the REAL manager and
// its retained-names registry over a real database. The sentinel is a
// process-env value only — never a store entry — so no other registered
// source can mask the mutant "header variables not added to credentialNames".
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ChatEvent } from '../../shared/chat'
import { ChatSessionManager } from '../chat/ChatSessionManager'
import type { ChatWireLogs } from '../chat/ChatWireLogs'
import { readRetainedNames } from '../chat/secretNameRegistry'
import { resetCodexExecutableCache } from '../chat/codex/codexExecutable'
import { initDatabase, type SessionDatabase } from '../db'
import { SessionRegistry } from '../SessionRegistry'
import { anyDirectory, closeDispatchers, type FakeHandle, fakeQueryFactory, flush, initMessage, installManagerCleanup, managedManager, spawned } from './helpers/chatSessionManagerHarness'
import { FAKE_CODEX, Script, THREAD_ID, until } from './codexDriverHarness'

installManagerCleanup()

const ENV_KEYS = [
  'CODEX_HOME', 'KAWAI_CODEX_PATH', 'FAKE_TRANSCRIPT', 'FAKE_RUN', 'FAKE_ENV_NAMES', 'FAKE_EXIT_AFTER_REPLAY',
  'CLAUDE_CODE_OAUTH_TOKEN', 'HW2_RELAY_VK',
] as const
const originalEnv = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]))

let tempDir: string
let project: string
let home: string
let codexHome: string
let db: SessionDatabase
let liveCodex: { manager: ChatSessionManager; id: string } | null = null
const codexEvents: ChatEvent[] = []

/** The headers-only relay binding the catalog-only sentinel, or none. */
function writeProviders(withBinding: boolean): void {
  fs.writeFileSync(path.join(home, '.kawai', 'providers.json'), JSON.stringify(withBinding
    ? {
      relay: {
        label: 'Relay', headers: { 'x-bf-vk': 'HW2_RELAY_VK' },
        env: { ANTHROPIC_BASE_URL: 'https://relay.example.internal/api' },
        models: { 'relay-m': { model: 'opus' } },
      },
    }
    : {}))
}

beforeEach(() => {
  tempDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-hw2-')))
  project = path.join(tempDir, 'project')
  home = path.join(tempDir, 'home')
  codexHome = path.join(tempDir, 'codex-home')
  fs.mkdirSync(project, { recursive: true })
  fs.mkdirSync(codexHome, { recursive: true })
  fs.writeFileSync(path.join(codexHome, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: null, tokens: { access_token: 'tok' } }))
  fs.mkdirSync(path.join(home, '.kawai'), { recursive: true })
  fs.writeFileSync(path.join(home, '.kawai', 'profiles.json'), JSON.stringify({
    codex: { label: 'Codex', runtime: 'codex' },
    plain: { label: 'Plain', model: 'sonnet' },
  }))
  writeProviders(true)
  db = initDatabase({ path: path.join(tempDir, 'test.db') })
  process.env.CODEX_HOME = codexHome
  process.env.KAWAI_CODEX_PATH = FAKE_CODEX
  process.env.CLAUDE_CODE_OAUTH_TOKEN = 'test-oauth-token'
  // The catalog-only sentinel: ambient in the server env, in no store.
  process.env.HW2_RELAY_VK = 'hw2-sentinel-value'
  resetCodexExecutableCache()
})

afterEach(async () => {
  for (const key of ENV_KEYS) {
    if (originalEnv[key] === undefined) delete process.env[key]
    else process.env[key] = originalEnv[key]
  }
  resetCodexExecutableCache()
  if (liveCodex) {
    const { manager, id } = liveCodex
    liveCodex = null
    try { manager.kill(id) } catch { /* already gone */ }
    await Bun.sleep(50)
  }
  closeDispatchers()
  db.close()
  fs.rmSync(tempDir, { recursive: true, force: true })
})

function claudeManager(handles: FakeHandle[]): Promise<ChatSessionManager> {
  return managedManager({
    isDirectory: anyDirectory,
    db, registry: new SessionRegistry(), onEvent: () => {},
    queryFactory: fakeQueryFactory(handles),
    executableCheck: async () => ({ path: '/opt/claude', identity: 'id-1' }),
    availabilityProbe: async () => {},
    profileCatalogHome: home,
  })
}

async function claudeLaunchEnv(manager: ChatSessionManager, handles: FakeHandle[]): Promise<Record<string, string | undefined>> {
  const created = await manager.createAvailableSession({ projectPath: project, claudeProfileId: 'plain' })
  if (!created.ok) throw new Error(created.error)
  expect((await manager.send(created.session.id, 'hello')).ok).toBe(true)
  await spawned(handles, handles.length)
  handles[handles.length - 1]!.push(initMessage(`sdk-hw2-${handles.length}`))
  await flush()
  return handles[handles.length - 1]!.options.env ?? {}
}

describe('HW2 — a removed header binding keeps its variable withheld', () => {
  test('HW2 (Claude): the variable is withheld while bound and after the binding is removed and the server restarts', async () => {
    const handles: FakeHandle[] = []
    const first = await claudeLaunchEnv(await claudeManager(handles), handles)
    expect(first).not.toHaveProperty('HW2_RELAY_VK')
    expect([...readRetainedNames(db)]).toContain('HW2_RELAY_VK')
    // The binding disappears; a fresh manager on the same db withholds it.
    writeProviders(false)
    const restarted: FakeHandle[] = []
    const after = await claudeLaunchEnv(await claudeManager(restarted), restarted)
    expect(after).not.toHaveProperty('HW2_RELAY_VK')
    expect(JSON.stringify(after)).not.toContain('hw2-sentinel-value')
  })

  test('HW2 (Codex): a Codex launch after the binding is removed omits the variable', async () => {
    // A Claude creation on the same manager observes and persists the
    // catalog names while the binding exists (the registry's retained set).
    const wireLogs = { get: () => ({ record: () => {} }), pruneOrphans: async () => {}, delete: async () => {} }
    const manager = await managedManager({
      db, registry: new SessionRegistry(), onEvent: (_id, event) => codexEvents.push(event),
      profileCatalogHome: home, availabilityProbe: async () => {},
      executableCheck: async () => ({ path: '/opt/claude', identity: 'id-1' }),
      wireLogs: wireLogs as unknown as ChatWireLogs,
    })
    const observed = await manager.createAvailableSession({ projectPath: project, claudeProfileId: 'plain' })
    if (!observed.ok) throw new Error(observed.error)
    expect([...readRetainedNames(db)]).toContain('HW2_RELAY_VK')
    const created = await manager.createAvailableSession({ projectPath: project, claudeProfileId: 'codex' })
    if (!created.ok) throw new Error(created.error)
    writeProviders(false)
    const rolloutPath = path.join(codexHome, 'sessions', `rollout-${THREAD_ID}.jsonl`)
    fs.mkdirSync(path.dirname(rolloutPath), { recursive: true })
    fs.writeFileSync(rolloutPath, '')
    const FILL = {
      limitId: 'codex', limitName: null, normalModelSlug: null,
      primary: { usedPercent: 20, windowDurationMins: 300, resetsAt: 1792337450 },
      secondary: { usedPercent: 3, windowDurationMins: 10080, resetsAt: 1792879251 },
      credits: null, individualLimit: null, spendControlReached: null,
      planType: 'plus', rateLimitReachedType: null,
    }
    process.env.FAKE_TRANSCRIPT = new Script().boot('thread/start', 'gpt-test', rolloutPath)
      .request('account/rateLimits/read', { rateLimits: FILL }).write(tempDir)
    process.env.FAKE_EXIT_AFTER_REPLAY = '1'
    process.env.FAKE_RUN = '1'
    const namesFile = path.join(tempDir, 'env-names.txt')
    process.env.FAKE_ENV_NAMES = namesFile
    const id = created.session.id
    liveCodex = { manager, id }
    const exits = () => codexEvents.filter(event => event.type === 'error' && event.message.startsWith('The Codex app-server exited')).length
    await manager.start(id)
    await until(() => exits() >= 1)
    const names = fs.readFileSync(namesFile, 'utf8').split('\n')
    expect(names).toContain('CODEX_HOME')
    expect(names).not.toContain('HW2_RELAY_VK')
  })
})
