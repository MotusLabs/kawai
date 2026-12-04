// One-flow relay setup end to end (relay-setup-flow SFW1 + creation): the
// editor's save goes through the real catalog-edit route, as bootstrap mounts
// it, into the user providers.json and the real credential store; a session
// on the saved profile is then created by the REAL ChatSessionManager, whose
// provider environment is the same store's composition (as bootstrap spreads
// it), and its launch reaches a loopback relay. The query factory stands in
// for the CLI: it sends the request the CLI would, from the exact launch
// options creation hands the runtime. Mutants it kills: a save that leaves a
// value out of the store, or a launch that drops the bound header.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import type { ProviderEditOutcome, ProviderEditState } from '../../shared/providerSetup'
import type { ChatQueryFactory } from '../chat/provider/claudeDriverTypes'
import { createServerCredentials, credentialManagerOptions, type ServerCredentials } from '../chat/credentialComposition'
import type { SessionDatabase } from '../db'
import { freshTestDatabase } from './helpers/testDatabase'
import { SessionRegistry } from '../SessionRegistry'
import { mountProviderSetupRoutes } from '../routes/claudeProfiles'
import { anyDirectory, type FakeHandle, fakeQueryFactory, flush, initMessage, installManagerCleanup, managedManager, spawned, waitForCondition } from './helpers/chatSessionManagerHarness'

installManagerCleanup()

const reached: Array<{ path: string; authorization: string | null; vk: string | null }> = []
let server: ReturnType<typeof Bun.serve>
let base: string
beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: (request) => {
      reached.push({ path: new URL(request.url).pathname, authorization: request.headers.get('authorization'), vk: request.headers.get('x-bf-vk') })
      return Response.json({ id: 'msg', content: [{ type: 'text', text: 'OK' }] })
    },
  })
  base = `http://127.0.0.1:${server.port}`
})
afterAll(() => server.stop(true))

let tempDir: string
let home: string
let project: string
let db: SessionDatabase
let credentials: ServerCredentials
const originalHome = process.env.HOME

beforeEach(() => {
  tempDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-one-flow-')))
  home = path.join(tempDir, 'home')
  project = path.join(tempDir, 'project')
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(project, { recursive: true })
  process.env.HOME = home
  db = freshTestDatabase(path.join(tempDir, 'test.db'))
  credentials = createServerCredentials({ db, seed: {}, homeDir: home })
  reached.length = 0
})
afterEach(() => {
  if (originalHome !== undefined) process.env.HOME = originalHome
  else delete process.env.HOME
  db.close()
  fs.rmSync(tempDir, { recursive: true, force: true })
})

/** The CLI's request from the launch options: base URL, token, and the custom header lines. */
function relayingFactory(handles: FakeHandle[]): ChatQueryFactory {
  const fake = fakeQueryFactory(handles)
  return (input) => {
    const env = (input.options.env ?? {}) as Record<string, string | undefined>
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (env.ANTHROPIC_AUTH_TOKEN) headers.authorization = `Bearer ${env.ANTHROPIC_AUTH_TOKEN}`
    for (const line of (env.ANTHROPIC_CUSTOM_HEADERS ?? '').split('\n')) {
      const colon = line.indexOf(':')
      if (colon > 0) headers[line.slice(0, colon).trim()] = line.slice(colon + 1).trim()
    }
    void fetch(`${(env.ANTHROPIC_BASE_URL ?? '').replace(/\/+$/, '')}/v1/messages`, { method: 'POST', headers, body: JSON.stringify({ model: input.options.model }) }).catch(() => undefined)
    return fake(input)
  }
}

describe('One-flow setup: save through the route, then a session reaches the relay', () => {
  // @covers: provider-setup › Relay setup configures a provider in one flow › One-flow setup
  test('the saved entry and imported values carry a created session to the relay with the bound header', async () => {
    const handles: FakeHandle[] = []
    const manager = await managedManager({
      isDirectory: anyDirectory,
      db, registry: new SessionRegistry(), onEvent: () => {},
      queryFactory: relayingFactory(handles),
      executableCheck: async () => ({ path: '/opt/claude', identity: 'id-1' }),
      availabilityProbe: async () => {},
      profileCatalogHome: home,
      ...credentialManagerOptions(credentials.composition),
    })
    const app = new Hono()
    mountProviderSetupRoutes(app, {
      catalogEdit: () => ({ ctx: { homeDir: home }, setCredential: (name, value) => credentials.store.set(name, value, 'secret-source') }),
      setup: { spawnInput: (profileId, projectPath) => manager.setupSpawnInput(profileId, projectPath) },
    })
    const post = (body: unknown) => app.request('/api/chat/catalog/providers', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const state = await (await app.request('/api/chat/catalog/providers')).json() as ProviderEditState
    const edit = (extra: Record<string, unknown> = {}) => ({
      stamp: state.stamp, providerId: 'relay', label: 'Relay', baseUrl: base, authTokenEnv: 'RELAY_TOKEN',
      headers: { 'x-bf-vk': 'RELAY_VK' }, models: [{ key: 'relay-sonnet', model: 'relay-model-1' }],
      credentials: { RELAY_TOKEN: 'tok-one-flow-7731', RELAY_VK: 'vk-one-flow-4410' }, ...extra,
    })
    const preview = await (await post(edit())).json() as ProviderEditOutcome
    expect(preview.kind).toBe('replace-preview')
    const saved = await (await post(edit({ confirmReplace: (preview as { dropped: string[] }).dropped }))).json() as ProviderEditOutcome
    expect(saved.kind).toBe('saved')
    // One user-level entry holding names; the values only in the store.
    const text = fs.readFileSync(path.join(home, '.kawai', 'providers.json'), 'utf8')
    expect(Object.keys(JSON.parse(text))).toEqual(['relay'])
    expect(text).not.toContain('tok-one-flow-7731')
    expect(text).not.toContain('vk-one-flow-4410')

    const created = await manager.createAvailableSession({ projectPath: project, claudeProfileId: 'relay-sonnet' })
    if (!created.ok) throw new Error(created.error)
    expect((await manager.send(created.session.id, 'hello')).ok).toBe(true)
    const handle = await spawned(handles)
    handle.push(initMessage('sdk-one-flow'))
    await waitForCondition(() => reached.length > 0)
    await flush()
    expect(reached).toEqual([{ path: '/v1/messages', authorization: 'Bearer tok-one-flow-7731', vk: 'vk-one-flow-4410' }])
  })
})
