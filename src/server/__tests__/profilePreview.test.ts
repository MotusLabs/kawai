// The effective-configuration preview (relay-setup-flow D6; table LP rows
// 7-9, P5, SFW2). SFW2 reads the preview through the mounted route over the
// REAL ChatSessionManager's setup inputs and compares it with the options
// the same manager's creation hands the runtime for the same profile and
// path — the mutant it kills is a preview that builds its own environment.
// P5 runs seeded catalog fixtures × profiles × project paths through the
// same SFW2 composition: the mounted route against the manager's creation.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import type { ProfilePreview } from '../../shared/providerSetup'
import { ModelAvailability } from '../chat/modelsList'
import { resolveProfileCatalog } from '../chat/profileCatalog'
import type { ClaudeSpawnInput } from '../chat/provider/claudeRuntimeLaunch'
import type { SessionDatabase } from '../db'
import { freshTestDatabase } from './helpers/testDatabase'
import { SessionRegistry } from '../SessionRegistry'
import { createClaudeProfileRoutes } from '../routes/claudeProfiles'
import { anyDirectory, type FakeHandle, fakeQueryFactory, flush, initMessage, installManagerCleanup, managedManager, spawned } from './helpers/chatSessionManagerHarness'
import { propertyCases } from './helpers/propertyCases'

installManagerCleanup()

let tempDir: string
let home: string
let project: string
let db: SessionDatabase
let env: Record<string, string>
const originalHome = process.env.HOME

beforeEach(() => {
  tempDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-preview-')))
  home = path.join(tempDir, 'home')
  project = path.join(tempDir, 'project')
  fs.mkdirSync(path.join(home, '.kawai'), { recursive: true })
  fs.mkdirSync(project, { recursive: true })
  process.env.HOME = home
  db = freshTestDatabase(path.join(tempDir, 'test.db'))
  env = { RELAY_TOKEN: 'tok-secret-8812', RELAY_VK: 'vk-secret-4471' }
})
afterEach(() => {
  if (originalHome !== undefined) process.env.HOME = originalHome
  else delete process.env.HOME
  db.close()
  fs.rmSync(tempDir, { recursive: true, force: true })
})

const userProviders = (doc: Record<string, unknown>) => fs.writeFileSync(path.join(home, '.kawai', 'providers.json'), JSON.stringify(doc))
const projectProviders = (doc: Record<string, unknown>) => {
  fs.mkdirSync(path.join(project, '.kawai'), { recursive: true })
  fs.writeFileSync(path.join(project, '.kawai', 'providers.json'), JSON.stringify(doc))
}
const relay = (extraEnv: Record<string, string> = {}) => ({
  relay: {
    label: 'Relay', authTokenEnv: 'RELAY_TOKEN', headers: { 'x-bf-vk': 'RELAY_VK' },
    env: { ANTHROPIC_BASE_URL: 'https://relay.example.test/anthropic', ANTHROPIC_DEFAULT_SONNET_MODEL: 'relay-sonnet-wire', ...extraEnv },
    models: { 'relay-a': { model: 'sonnet' } },
  },
})

async function manager() {
  const handles: FakeHandle[] = []
  const m = await managedManager({
    isDirectory: anyDirectory,
    db, registry: new SessionRegistry(), onEvent: () => {},
    queryFactory: fakeQueryFactory(handles),
    executableCheck: async () => ({ path: '/opt/claude', identity: 'id-1' }),
    availabilityProbe: async () => {},
    profileCatalogHome: home,
    getProviderEnvSnapshot: () => ({ env: { ...env }, storeSourced: new Set(Object.keys(env)) }),
  })
  return { m, handles }
}

function routes(spawnInput: (profileId: string, projectPath: string) => Promise<ClaudeSpawnInput>) {
  const app = new Hono()
  // The list read fails fast here: availability is not under test.
  const models = new ModelAvailability({ spawnInput, fetchImpl: async () => new Response('', { status: 503 }) })
  app.route('/api/chat/profiles', createClaudeProfileRoutes({ spawnInput, models }))
  return app
}

const previewOf = async (app: Hono, profileId: string, projectPath: string) => {
  const response = await app.request(`/api/chat/profiles/preview?profileId=${profileId}&projectPath=${encodeURIComponent(projectPath)}`)
  expect(response.status).toBe(200)
  return await response.json() as ProfilePreview
}

describe('SFW2 the preview route against ChatSessionManager creation', () => {
  // @covers: provider-setup › The effective configuration is previewed before creation › Preview equals the launch
  test('every non-credential field equals what creation hands the runtime', async () => {
    userProviders(relay({ ANTHROPIC_MODEL: 'relay-default' }))
    const { m, handles } = await manager()
    const preview = await previewOf(routes((p, pp) => m.setupSpawnInput(p, pp)), 'relay-a', project)
    const created = await m.createAvailableSession({ projectPath: project, claudeProfileId: 'relay-a' })
    if (!created.ok) throw new Error(created.error)
    expect((await m.send(created.session.id, 'hello')).ok).toBe(true)
    await spawned(handles)
    handles[0]!.push(initMessage('sdk-preview'))
    await flush()
    const options = handles[0]!.options as Record<string, unknown> & { env?: Record<string, string | undefined> }
    expect(preview.fields.length).toBeGreaterThan(0)
    for (const field of preview.fields) expect(options.env?.[field.name]).toBe(field.value)
    expect(preview.model).toBe(options.model as string)
    expect(preview.cwd).toBe(options.cwd as string)
    expect(preview.settingSources).toEqual(options.settingSources as string[])
    expect(preview.executable).toBe(options.pathToClaudeCodeExecutable as string)
    expect(preview.tiers.sonnet).toBe('relay-sonnet-wire')
    expect(preview.wireModel).toBe('relay-sonnet-wire')
  })
})

describe('table LP (preview rows)', () => {
  // @covers: provider-setup › The effective configuration is previewed before creation › Conflicting overrides warn
  test('LP7 a nearer layer overriding a field shows the winning layer and warns', async () => {
    userProviders(relay())
    projectProviders({ relay: { env: { ANTHROPIC_BASE_URL: 'https://project.example.test' }, models: { 'relay-a': {} } } })
    const { m } = await manager()
    const preview = await previewOf(routes((p, pp) => m.setupSpawnInput(p, pp)), 'relay-a', project)
    const projectFile = path.join(project, '.kawai', 'providers.json')
    const userFile = path.join(home, '.kawai', 'providers.json')
    // The untrusted project layer cannot re-home the trusted provider's base
    // URL: the user layer's value takes effect, the preview names that layer,
    // and the project placement is reported as the overridden one.
    const field = preview.fields.find(f => f.name === 'ANTHROPIC_BASE_URL')
    expect(field).toEqual({ name: 'ANTHROPIC_BASE_URL', value: 'https://relay.example.test/anthropic', origin: userFile })
    expect(preview.warnings).toContainEqual({ field: 'ANTHROPIC_BASE_URL', winner: userFile, overridden: projectFile })
  })

  // @covers: provider-setup › The effective configuration is previewed before creation › Values stay redacted
  test('LP8 no credential or header value appears anywhere in the preview payload', async () => {
    userProviders(relay())
    const { m } = await manager()
    const app = routes((p, pp) => m.setupSpawnInput(p, pp))
    const text = await (await app.request(`/api/chat/profiles/preview?profileId=relay-a&projectPath=${encodeURIComponent(project)}`)).text()
    expect(text).not.toContain('tok-secret-8812')
    expect(text).not.toContain('vk-secret-4471')
    const preview = JSON.parse(text) as ProfilePreview
    expect(preview.credentials).toEqual([{ name: 'RELAY_TOKEN', present: true, source: 'store' }])
    expect(preview.headers).toEqual([{ name: 'x-bf-vk', variable: 'RELAY_VK', present: true }])
  })

  // @covers: provider-setup › The effective configuration is previewed before creation › A missing header variable is marked
  test('LP9 an empty bound header variable is marked missing; creation stays available', async () => {
    userProviders(relay())
    env = { RELAY_TOKEN: 'tok-secret-8812' }
    const { m } = await manager()
    const preview = await previewOf(routes((p, pp) => m.setupSpawnInput(p, pp)), 'relay-a', project)
    expect(preview.headers).toEqual([{ name: 'x-bf-vk', variable: 'RELAY_VK', present: false }])
    const created = await m.createAvailableSession({ projectPath: project, claudeProfileId: 'relay-a' })
    expect(created.ok).toBe(true)
  })

  test('an unknown profile is refused by name; a Codex profile previews its runtime only', async () => {
    fs.writeFileSync(path.join(home, '.kawai', 'profiles.json'), JSON.stringify({ cx: { label: 'Codex', runtime: 'codex', model: 'gpt-x' } }))
    const { m } = await manager()
    const app = routes((p, pp) => m.setupSpawnInput(p, pp))
    const unknown = await app.request(`/api/chat/profiles/preview?profileId=nope&projectPath=${encodeURIComponent(project)}`)
    expect(unknown.status).toBe(400)
    expect(await unknown.json()).toEqual({ error: 'Unknown Claude profile "nope".' })
    expect(await previewOf(app, 'cx', project)).toMatchObject({ runtime: 'codex', model: 'gpt-x', fields: [] })
  })
})

/** mulberry32: a reduced run executes the first cases of the full run. */
function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const FIELDS = ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'CLAUDE_CODE_MAX_OUTPUT_TOKENS']
const MODELS = ['sonnet', 'opus', 'haiku', 'sonnet[1m]', 'relay-native-1', undefined]

describe('P5 preview equals launch', () => {
  const CASES = 100
  test('seeded catalogs × profiles × paths: every non-credential field equals the production composition (100 cases)', async () => {
    const next = rng(0x5e7)
    const pick = <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!
    // Two project paths: one may carry a project layer, the other never does.
    const bare = path.join(tempDir, 'project-bare')
    fs.mkdirSync(bare, { recursive: true })
    // A host login, so the project layer's uncredentialed profiles create too
    // (the runner points CLAUDE_CONFIG_DIR elsewhere; this test owns its own).
    const configDir = path.join(tempDir, 'claude-config')
    fs.mkdirSync(configDir, { recursive: true })
    fs.writeFileSync(path.join(configDir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'host-login-fixture' } }))
    const originalConfigDir = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = configDir
    // SFW2 for every case: the mounted route over the REAL manager's setup
    // inputs, against the options the same manager's creation hands the runtime.
    const { m, handles } = await manager()
    const app = routes((p, pp) => m.setupSpawnInput(p, pp))
    for (let i = 0; i < propertyCases(CASES); i++) {
      fs.rmSync(path.join(project, '.kawai'), { recursive: true, force: true })
      const userEnv: Record<string, string> = { ANTHROPIC_BASE_URL: `https://u${i}.example.test` }
      for (const name of FIELDS) if (next() < 0.5) userEnv[name] = `${name.toLowerCase()}-${i}`
      const model = pick(MODELS)
      const headers = next() < 0.5 ? { 'x-vk': 'RELAY_VK' } : undefined
      userProviders({ relay: { authTokenEnv: 'RELAY_TOKEN', ...(headers ? { headers } : {}), env: userEnv, models: { 'relay-a': model ? { model } : {}, 'relay-b': {} } } })
      if (next() < 0.5) projectProviders({ proj: { env: { ANTHROPIC_BASE_URL: `https://p${i}.example.test`, ...(next() < 0.5 ? { ANTHROPIC_MODEL: `pm-${i}` } : {}) }, models: { 'proj-a': {} } } })
      const projectPath = next() < 0.75 ? project : bare
      const ids = [...resolveProfileCatalog({ projectPath, homeDir: home }).profiles.keys()].filter(id => id !== 'default')
      const profileId = pick(ids)
      env = { RELAY_TOKEN: `tok-${i}-secret`, RELAY_VK: `vk-${i}-secret` }
      const text = await (await app.request(`/api/chat/profiles/preview?profileId=${profileId}&projectPath=${encodeURIComponent(projectPath)}`)).text()
      expect(text).not.toContain(`-${i}-secret`)
      const preview = JSON.parse(text) as ProfilePreview
      const created = await m.createAvailableSession({ projectPath, claudeProfileId: profileId })
      if (!created.ok) throw new Error(`case ${i}: ${created.error}`)
      expect((await m.send(created.session.id, 'hello')).ok).toBe(true)
      const handle = await spawned(handles, i)
      handle.push(initMessage(`sdk-p5-${i}`))
      await flush()
      const options = handle.options as Record<string, unknown> & { env?: Record<string, string | undefined> }
      const childEnv = options.env ?? {}
      const controlled = Object.keys(childEnv).filter(name => (FIELDS.includes(name) || name === 'ANTHROPIC_BASE_URL') && childEnv[name] !== undefined).sort()
      const shown = preview.fields.map(f => f.name).filter(name => controlled.includes(name) || FIELDS.includes(name)).sort()
      expect({ i, shown }).toEqual({ i, shown: controlled })
      for (const field of preview.fields) expect({ i, name: field.name, value: childEnv[field.name] }).toEqual({ i, name: field.name, value: field.value })
      expect({ i, model: preview.model }).toEqual({ i, model: options.model as string })
      expect(preview.cwd).toBe(options.cwd as string)
      expect(preview.executable).toBe(options.pathToClaudeCodeExecutable as string)
      expect(preview.settingSources).toEqual(options.settingSources as string[])
      m.kill(created.session.id)
    }
    if (originalConfigDir !== undefined) process.env.CLAUDE_CONFIG_DIR = originalConfigDir
    else delete process.env.CLAUDE_CONFIG_DIR
  }, 180_000)
})
