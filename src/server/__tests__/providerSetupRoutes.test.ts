// The setup routes as bootstrap mounts them (relay-setup-flow SFW1, table LP
// rows 1-6): mountProviderSetupRoutes over a disposable HOME, a real
// database, and the real credential store and composition. SFW1 drives the
// editor's request through the catalog-edit route into the user-level
// providers.json and reads the provider back from /api/chat/profiles; the LP
// rows read the source listing from the same payload. Mutants: a route that
// writes without the stamp check (SFW1/SW2), a listing that reads the raw
// seed instead of the composition (LP2).
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import type { ConfigurationSources, ProviderEditOutcome, ProviderEditState } from '../../shared/providerSetup'
import type { CredentialMigrationState } from '../../shared/credentials'
import { createServerCredentials, type ServerCredentials } from '../chat/credentialComposition'
import { profileCatalogLevels, resolveProfileCatalog } from '../chat/profileCatalog'
import { withheldCredentialNamesAt } from '../chat/ClaudeProfiles'
import type { SessionDatabase } from '../db'
import { freshTestDatabase } from './helpers/testDatabase'
import { mountProviderSetupRoutes } from '../routes/claudeProfiles'

let tempDir: string
let home: string
let project: string
let db: SessionDatabase
let credentials: ServerCredentials
let migration: CredentialMigrationState
let app: Hono
const originalHome = process.env.HOME

beforeEach(() => {
  tempDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-setup-routes-')))
  home = path.join(tempDir, 'home')
  project = path.join(tempDir, 'project')
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(project, { recursive: true })
  process.env.HOME = home
  db = freshTestDatabase(path.join(tempDir, 'test.db'))
  credentials = createServerCredentials({ db, seed: { SEED_ONLY: 'seed-value' }, homeDir: home })
  migration = { state: 'complete', text: null, skipped: [], ignored: [] }
  app = mountApp()
})

function mountApp(): Hono {
  const app = new Hono()
  const registryDb = { getAppSetting: (key: string) => db.getAppSetting(key), setAppSetting: () => {}, secretSourceKeys: () => credentials.composition.secretSourceKeys() }
  mountProviderSetupRoutes(app, {
    catalogEdit: () => ({ ctx: { homeDir: home }, setCredential: (name, value) => credentials.store.set(name, value, 'secret-source') }),
    setup: {
      spawnInput: async (profileId, projectPath) => ({ claudeProfileId: profileId, projectPath, injected: false }),
      credentialListing: () => credentials.composition.listing(withheldCredentialNamesAt({}, registryDb), migration),
    },
  })
  return app
}
afterEach(() => {
  if (originalHome !== undefined) process.env.HOME = originalHome
  else delete process.env.HOME
  db.close()
  fs.rmSync(tempDir, { recursive: true, force: true })
})

const getJson = async <T,>(url: string): Promise<T> => (await app.request(url)).json() as Promise<T>
const post = (url: string, body: unknown) => app.request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const profiles = (projectPath?: string) => getJson<{ profiles: Array<{ id: string; providerId?: string }>; errors: string[]; sources: ConfigurationSources }>(
  projectPath ? `/api/chat/profiles?projectPath=${encodeURIComponent(projectPath)}` : '/api/chat/profiles')

const relayEdit = (stamp: string, extra: Record<string, unknown> = {}) => ({
  stamp, providerId: 'relay', label: 'Relay', baseUrl: 'https://relay.example.test/anthropic', authTokenEnv: 'RELAY_TOKEN',
  headers: { 'x-bf-vk': 'RELAY_VK' }, models: [{ key: 'relay-sonnet', model: 'claude-sonnet-5-5' }],
  credentials: { RELAY_TOKEN: 'tok-value-1', RELAY_VK: 'vk-value-2' }, ...extra,
})

describe('SFW1 editor → catalog-edit route → user providers.json → /api/chat/profiles', () => {
  test('the saved provider is offered; values only in the store; the user level is in effect', async () => {
    const state = await getJson<ProviderEditState>('/api/chat/catalog/providers')
    expect(state.userLevel).toBe(false)
    const preview = await (await post('/api/chat/catalog/providers', relayEdit(state.stamp))).json() as ProviderEditOutcome
    expect(preview.kind).toBe('replace-preview')
    expect(fs.existsSync(path.join(home, '.kawai', 'providers.json'))).toBe(false)
    const dropped = (preview as { dropped: string[] }).dropped
    const saved = await (await post('/api/chat/catalog/providers', relayEdit(state.stamp, { confirmReplace: dropped }))).json() as ProviderEditOutcome
    expect(saved.kind).toBe('saved')
    const offered = await profiles()
    expect(offered.profiles.some(p => p.id === 'relay-sonnet' && p.providerId === 'relay')).toBe(true)
    for (const id of dropped) expect(offered.profiles.some(p => p.id === id)).toBe(false)
    expect(profileCatalogLevels({ homeDir: home }).some(level => level.tier === 1)).toBe(true)
    const text = fs.readFileSync(path.join(home, '.kawai', 'providers.json'), 'utf8')
    expect(text).not.toContain('tok-value-1')
    expect(text).not.toContain('vk-value-2')
    expect(credentials.composition.snapshot().env.RELAY_TOKEN).toBe('tok-value-1')
    expect(credentials.composition.snapshot().env.RELAY_VK).toBe('vk-value-2')
  })

  test('SW2 through the route: a stale stamp answers 409 and overwrites nothing', async () => {
    const state = await getJson<ProviderEditState>('/api/chat/catalog/providers')
    const first = await (await post('/api/chat/catalog/providers', relayEdit(state.stamp))).json() as { dropped: string[] }
    expect((await post('/api/chat/catalog/providers', relayEdit(state.stamp, { confirmReplace: first.dropped }))).status).toBe(200)
    const before = fs.readFileSync(path.join(home, '.kawai', 'providers.json'), 'utf8')
    const stale = await post('/api/chat/catalog/providers', relayEdit(state.stamp, { providerId: 'other', models: [{ key: 'other-a' }], credentials: undefined }))
    expect(stale.status).toBe(409)
    expect(fs.readFileSync(path.join(home, '.kawai', 'providers.json'), 'utf8')).toBe(before)
  })
})

function writeUserProviders(doc: Record<string, unknown>) {
  fs.mkdirSync(path.join(home, '.kawai'), { recursive: true })
  fs.writeFileSync(path.join(home, '.kawai', 'providers.json'), JSON.stringify(doc))
}
const relayEntry = { label: 'Relay', authTokenEnv: 'RELAY_TOKEN', env: { ANTHROPIC_BASE_URL: 'https://relay.example.test' }, models: { 'relay-a': { model: 'm' } } }

describe('table LP (the source listing on the profiles payload)', () => {
  // @covers: provider-setup › Configuration sources are listed with their status › Rejected file is named
  test('LP1 a project catalog file failing validation is named with its full reason; other profiles stay offered', async () => {
    writeUserProviders({ relay: relayEntry })
    fs.mkdirSync(path.join(project, '.kawai'))
    fs.writeFileSync(path.join(project, '.kawai', 'profiles.json'), '{ not json')
    const payload = await profiles(project)
    const row = payload.sources.files.find(file => file.file === path.join(project, '.kawai', 'profiles.json'))
    expect(row).toMatchObject({ tier: 'project', status: 'rejected' })
    expect(row!.reason).toContain('invalid JSON')
    expect(row!.supported).toContain('Repair or remove the file')
    expect(payload.profiles.some(p => p.id === 'relay-a')).toBe(true)
    // LP6: the failure is in the payload beside the profiles, not dropped.
    expect(payload.errors.some(error => error.includes(path.join(project, '.kawai', 'profiles.json')))).toBe(true)
  })

  // @covers: provider-setup › Configuration sources are listed with their status › Credential presence is shown
  test('LP2 a variable only the store provides is listed as set, source store (never the raw seed)', async () => {
    writeUserProviders({ relay: relayEntry })
    await credentials.store.set('RELAY_TOKEN', 'store-only', 'secret-source')
    const rows = (await profiles()).sources.credentials
    expect(rows.find(row => row.name === 'RELAY_TOKEN')).toMatchObject({ state: 'set', source: 'store' })
    expect(rows.find(row => row.name === 'SEED_ONLY')).toMatchObject({ state: 'set', source: 'seed' })
    expect(JSON.stringify(rows)).not.toContain('store-only')
    expect(JSON.stringify(rows)).not.toContain('seed-value')
  })

  // @covers: provider-setup › Configuration sources are listed with their status › A migration skip is listed
  test('LP3 a migration skip is listed naming the variable', async () => {
    migration = { state: 'complete', text: null, skipped: ['LEGACY_KEY'], ignored: [] }
    expect((await profiles()).sources.migrationSkipped).toEqual(['LEGACY_KEY'])
  })

  // @covers: provider-setup › Configuration sources are listed with their status › A launch-env collision is listed
  test('LP4 a launch-env entry under a registered name is listed with the supported setting', async () => {
    writeUserProviders({ relay: relayEntry })
    await credentials.store.set('RELAY_TOKEN', 'launch-value', 'launch-env')
    const collisions = (await profiles()).sources.collisions
    expect(collisions.map(row => row.name)).toEqual(['RELAY_TOKEN'])
    expect(collisions[0]!.supported).toContain('secret-source')
  })

  // @covers: provider-setup › Validation failures name the supported setting › Custom-headers rejection directs the operator
  test('LP5 a catalog setting ANTHROPIC_CUSTOM_HEADERS names the headers field and the credential store', async () => {
    fs.mkdirSync(path.join(project, '.kawai'))
    fs.writeFileSync(path.join(project, '.kawai', 'providers.json'), JSON.stringify({ p: { env: { ANTHROPIC_BASE_URL: 'https://p.example.test', ANTHROPIC_CUSTOM_HEADERS: 'x-vk: secret' }, models: { 'p-a': {} } } }))
    const payload = await profiles(project)
    const row = payload.sources.files.find(file => file.status === 'rejected')!
    expect(row.reason).toContain('"headers"')
    expect(row.reason).toContain('Settings → Credentials')
    expect(row.supported).toContain('"headers"')
    // The rejected file's value never reaches the payload.
    expect(JSON.stringify(payload)).not.toContain('x-vk: secret')
  })

  test('the listing marks replace mode and the user tier', async () => {
    writeUserProviders({ relay: relayEntry })
    const sources = (await profiles()).sources
    expect(sources.replaceInEffect).toBe(true)
    expect(sources.files.find(file => file.tier === 'user')).toMatchObject({ status: 'loaded' })
  })
})

/** A pid that existed and is now dead (reaped). */
const deadPid = () => Bun.spawnSync(['true']).pid

describe('catalog lock and staging recovery through the mounted routes (recovery matrix)', () => {
  const dir = () => path.join(home, '.kawai')
  const lock = () => path.join(dir(), '.providers.json.lock')
  const userEdit = async (extra: Record<string, unknown> = {}) => {
    const state = await getJson<ProviderEditState>('/api/chat/catalog/providers')
    return post('/api/chat/catalog/providers', relayEdit(state.stamp, { credentials: undefined, ...extra }))
  }

  test('startup clears a dead holder lock and its staging files, and keeps a live writer staging file', () => {
    writeUserProviders({ relay: relayEntry })
    const holder = Bun.spawn(['sleep', '30'])
    try {
      const dead = deadPid()
      fs.writeFileSync(lock(), `${dead}\n`)
      const stranded = `.providers.json.${dead}.0a1b2c.tmp`
      const live = `.providers.json.${holder.pid}.0a1b2c.tmp`
      for (const name of [stranded, live]) fs.writeFileSync(path.join(dir(), name), '{}')
      mountApp()
      expect(fs.existsSync(lock())).toBe(false)
      expect(fs.existsSync(path.join(dir(), stranded))).toBe(false)
      expect(fs.existsSync(path.join(dir(), live))).toBe(true)
    } finally {
      holder.kill()
    }
  })

  test('startup leaves a live holder lock in place, and a save meanwhile answers 409 without writing', async () => {
    writeUserProviders({ relay: relayEntry })
    const before = fs.readFileSync(path.join(dir(), 'providers.json'), 'utf8')
    const holder = Bun.spawn(['sleep', '30'])
    try {
      fs.writeFileSync(lock(), `${holder.pid}\n`)
      app = mountApp()
      expect(fs.readFileSync(lock(), 'utf8')).toBe(`${holder.pid}\n`)
      const response = await userEdit({ models: [{ key: 'relay-a' }, { key: 'relay-b' }] })
      expect(response.status).toBe(409)
      expect(fs.readFileSync(path.join(dir(), 'providers.json'), 'utf8')).toBe(before)
    } finally {
      holder.kill()
    }
  })

  test('a save that finds a dead holder lock clears it, saves, and releases the lock', async () => {
    writeUserProviders({ relay: relayEntry })
    fs.writeFileSync(lock(), `${deadPid()}\n`)
    const response = await userEdit({ models: [{ key: 'relay-a' }, { key: 'relay-b' }] })
    expect(response.status).toBe(200)
    expect(JSON.parse(fs.readFileSync(path.join(dir(), 'providers.json'), 'utf8')).relay.models['relay-b']).toEqual({})
    expect(fs.readdirSync(dir()).filter(name => name.startsWith('.providers.json.'))).toEqual([])
  })
})

describe('I4 through the catalog-edit route (V6)', () => {
  const shippedCodexIds = () => [...resolveProfileCatalog({ homeDir: home }).profiles].filter(([, p]) => p.runtime === 'codex').map(([id]) => id)

  test('the first save lists shipped Codex ids among the dropped; default is never listed and stays offered', async () => {
    const codex = shippedCodexIds()
    const state = await getJson<ProviderEditState>('/api/chat/catalog/providers')
    const preview = await (await post('/api/chat/catalog/providers', relayEdit(state.stamp))).json() as { kind: string; dropped: string[] }
    expect(preview.kind).toBe('replace-preview')
    for (const id of codex) expect(preview.dropped).toContain(id)
    expect(preview.dropped).not.toContain('default')
    expect((await post('/api/chat/catalog/providers', relayEdit(state.stamp, { confirmReplace: preview.dropped }))).status).toBe(200)
    expect((await profiles()).profiles.some(p => p.id === 'default')).toBe(true)
  })

  test('sibling-only: a user level holding only profiles.json is already in replace mode; its ids count, a save dropping none writes directly', async () => {
    fs.mkdirSync(path.join(home, '.kawai'), { recursive: true })
    fs.writeFileSync(path.join(home, '.kawai', 'profiles.json'), JSON.stringify({ cx: { label: 'Codex', runtime: 'codex' } }))
    const state = await getJson<ProviderEditState>('/api/chat/catalog/providers')
    expect(state.userLevel).toBe(true)
    const saved = await (await post('/api/chat/catalog/providers', relayEdit(state.stamp))).json() as { kind: string }
    expect(saved.kind).toBe('saved')
    const offered = (await profiles()).profiles.map(p => p.id)
    expect(offered).toContain('cx')
    expect(offered).toContain('relay-sonnet')
  })
})
