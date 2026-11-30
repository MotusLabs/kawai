// relay-headers production-composition oracles HW1 and HW3 (design table,
// Lead disposition note-c30656b8): the REAL ChatSessionManager over the
// server's credentials built as bootstrap does (createServerCredentials +
// credentialManagerOptions), a disposable HOME and store, and the injected
// query factory as the observer at the SDK boundary — so each send reaches
// claudeSpawnLaunch and launchFields (provider/claudeRuntimeLaunch.ts).
//   HW1  a store-held header value reaches the query options as the composed
//        variable only; mutant "composition attached to settings.env instead
//        of env" fails it.
//   HW3  a CR or LF value stored after a valid preflight settles the send
//        failed with a header-name-only diagnostic and zero queries; mutant
//        "refusal replaced by silent omission" fails it.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServerCredentials, credentialManagerOptions } from '../chat/credentialComposition'
import { initDatabase, type SessionDatabase } from '../db'
import { SessionRegistry } from '../SessionRegistry'
import { anyDirectory, type FakeHandle, fakeQueryFactory, flush, initMessage, installManagerCleanup, managedManager, spawned } from './helpers/chatSessionManagerHarness'

installManagerCleanup()

const ENV_KEYS = ['CLAUDE_CODE_OAUTH_TOKEN', 'RELAY_VK', 'ANTHROPIC_CUSTOM_HEADERS', 'CLAUDE_CONFIG_DIR'] as const
const originalEnv = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]))
const BASE_URL = 'https://relay.example.internal/api'

let tempDir: string
let project: string
let home: string
let db: SessionDatabase

beforeEach(() => {
  tempDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-relay-headers-manager-')))
  project = path.join(tempDir, 'project')
  home = path.join(tempDir, 'home')
  fs.mkdirSync(project, { recursive: true })
  fs.mkdirSync(path.join(home, '.kawai'), { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(home, '.kawai', 'profiles.json'), '{}')
  // A headers-only user provider: x-bf-vk bound to RELAY_VK, no token.
  fs.writeFileSync(path.join(home, '.kawai', 'providers.json'), JSON.stringify({
    relay: {
      label: 'Relay', headers: { 'x-bf-vk': 'RELAY_VK' },
      env: { ANTHROPIC_BASE_URL: BASE_URL },
      models: { 'relay-m': { label: 'Relay M', model: 'opus' } },
    },
  }))
  db = initDatabase({ path: path.join(tempDir, 'test.db') })
  process.env.CLAUDE_CONFIG_DIR = path.join(tempDir, 'claude-config')
  // A disposable host login: the no-authTokenEnv gate reads it (the header
  // value alone never authenticates the gate).
  process.env.CLAUDE_CODE_OAUTH_TOKEN = 'test-oauth-token'
  delete process.env.RELAY_VK
  delete process.env.ANTHROPIC_CUSTOM_HEADERS
})

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (originalEnv[key] === undefined) delete process.env[key]
    else process.env[key] = originalEnv[key]
  }
  db.close()
  fs.rmSync(tempDir, { recursive: true, force: true })
})

/** The server's credentials and the Claude manager, composed as bootstrap does. */
async function server(handles: FakeHandle[], onExecutableCheck: () => Promise<void> = async () => {}) {
  const credentials = createServerCredentials({ db, seed: {}, homeDir: home })
  const manager = await managedManager({
    isDirectory: anyDirectory,
    db, registry: new SessionRegistry(), onEvent: () => {},
    queryFactory: fakeQueryFactory(handles),
    executableCheck: async () => {
      await onExecutableCheck()
      return { path: '/opt/claude', identity: 'id-1' }
    },
    availabilityProbe: async () => {},
    profileCatalogHome: home,
    ...credentialManagerOptions(credentials.composition),
  })
  return { credentials, manager }
}

const settingsEnvOf = (handle: FakeHandle) => (handle.options.settings as { env?: Record<string, string> } | undefined)?.env ?? {}

describe('HW1 — a store-held header value reaches the query options composed', () => {
  // @covers: claude-session-profiles › Bound headers compose into the launch environment › Header binds a virtual key
  test('HW1: the send succeeds with one query whose env carries "x-bf-vk: <value>" only as ANTHROPIC_CUSTOM_HEADERS', async () => {
    const handles: FakeHandle[] = []
    const { credentials, manager } = await server(handles)
    expect(await credentials.store.set('RELAY_VK', 'hw1-vk-sentinel', 'secret-source')).toEqual({ applied: true, durable: true })
    // An ambient value never reaches the pinned relay (OD-H1 a).
    process.env.ANTHROPIC_CUSTOM_HEADERS = 'x-ambient: hw1-ambient'
    const created = await manager.createAvailableSession({ projectPath: project, claudeProfileId: 'relay-m' })
    if (!created.ok) throw new Error(created.error)
    expect(await manager.send(created.session.id, 'hello')).toEqual({ ok: true })
    await spawned(handles)
    handles[0]!.push(initMessage('sdk-hw1'))
    await flush()
    expect(handles).toHaveLength(1)
    const env = handles[0]!.options.env ?? {}
    expect(env.ANTHROPIC_CUSTOM_HEADERS).toBe('x-bf-vk: hw1-vk-sentinel')
    expect(env).not.toHaveProperty('RELAY_VK')
    const others = Object.entries(env).filter(([name]) => name !== 'ANTHROPIC_CUSTOM_HEADERS')
    expect(JSON.stringify(others)).not.toContain('hw1-vk-sentinel')
    // The flag layer carries neither the output key nor the value (I1).
    expect(settingsEnvOf(handles[0]!)).not.toHaveProperty('ANTHROPIC_CUSTOM_HEADERS')
    expect(JSON.stringify(handles[0]!.options.settings ?? {})).not.toContain('hw1-vk-sentinel')
    expect(JSON.stringify([env, handles[0]!.options.settings ?? {}])).not.toContain('hw1-ambient')
    // The headers-only route is pinned in both layers (HC6).
    expect(env.ANTHROPIC_BASE_URL).toBe(BASE_URL)
    expect(settingsEnvOf(handles[0]!).ANTHROPIC_BASE_URL).toBe(BASE_URL)
    expect(env).not.toHaveProperty('ANTHROPIC_AUTH_TOKEN')
  })
})

describe('HW3 — a line-break value refuses the send after a valid preflight', () => {
  /** HW3's oracle for one refused value, stored after the send's preflight. */
  async function refusesAfterPreflight(value: string): Promise<void> {
    const handles: FakeHandle[] = []
    let armed = false
    let fired = false
    // The malformed value lands inside the send-time executable check:
    // after creation and the send's own preflight resolve, before the
    // spawn resolves its launch in claudeSpawnLaunch.
    const { credentials, manager } = await server(handles, async () => {
      if (!armed || fired) return
      fired = true
      await credentials.store.set('RELAY_VK', value, 'secret-source')
    })
    await credentials.store.set('RELAY_VK', 'hw3-valid', 'secret-source')
    const created = await manager.createAvailableSession({ projectPath: project, claudeProfileId: 'relay-m' })
    if (!created.ok) throw new Error(created.error)
    armed = true
    const outcome = await manager.send(created.session.id, 'hello')
    await flush()
    expect(fired).toBe(true)
    expect(outcome.ok).toBe(false)
    const error = outcome.ok ? '' : outcome.error
    expect(error).toBe('Header "x-bf-vk" cannot be sent: its variable\'s value contains a line break or NUL, which could add another header. Fix the stored value and launch again.')
    expect(error).not.toContain('hw3-')
    expect(handles).toHaveLength(0)
  }
  test('HW3 (CR): the send settles failed naming the header only, and no query starts', () => refusesAfterPreflight('hw3-sentinel\rX-Evil: 1'))
  test('HW3 (LF): the send settles failed naming the header only, and no query starts', () => refusesAfterPreflight('hw3-sentinel\nX-Evil: 1'))
})
