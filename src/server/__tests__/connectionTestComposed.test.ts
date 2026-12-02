// @reads: src/server/__tests__/fixtures/fakeRelayCli.ts
// The connection test through the production composition (relay-setup-flow
// SFW3, PT1): the mounted POST /api/chat/profiles/test route over the REAL
// ChatSessionManager's setupSpawnInput and the runtime package's owned
// spawn, a fake CLI executable on a loopback relay. SFW3 compares the fake's
// recorded argv and environment with what the same manager hands a created
// session for the same profile and path. PT1 runs seeded relay outcomes
// (every D9 status family, limit-shaped ones included) and checks that the
// database's row counts, the chat events, and the wire-log directory are
// unchanged — the mutant it kills is a test path that calls the live limit
// recorder or persists anything. SFW5 reads the picker marks through the
// availability route over the same composition: a complete list lacking the
// wire model marks it, and a credential store change misses the cache (the
// mutant: a cache keyed by provider id only).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import type { ConnectionTestResult } from '../../shared/providerSetup'
import { ModelAvailability } from '../chat/modelsList'
import type { SessionDatabase } from '../db'
import { freshTestDatabase } from './helpers/testDatabase'
import { SessionRegistry } from '../SessionRegistry'
import { createClaudeProfileRoutes } from '../routes/claudeProfiles'
import { anyDirectory, type FakeHandle, fakeQueryFactory, flush, initMessage, installManagerCleanup, managedManager, spawned } from './helpers/chatSessionManagerHarness'
import { propertyCases } from './helpers/propertyCases'

installManagerCleanup()

type Route = (request: Request) => Response | Promise<Response>
let route: Route = () => Response.json({ id: 'msg', content: [{ type: 'text', text: 'OK' }] })
let server: ReturnType<typeof Bun.serve>
let base: string
beforeAll(() => {
  server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (request) => route(request) })
  base = `http://127.0.0.1:${server.port}`
})
afterAll(() => server.stop(true))

let tempDir: string
let home: string
let project: string
let cli: string
let db: SessionDatabase
const events: unknown[] = []
const originalHome = process.env.HOME
let env: Record<string, string> = { RELAY_TOKEN: 'tok-composed-1931', RELAY_VK: 'vk-composed-2207' }

beforeEach(() => {
  tempDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-ct-composed-')))
  home = path.join(tempDir, 'home')
  project = path.join(tempDir, 'project')
  fs.mkdirSync(path.join(home, '.kawai'), { recursive: true })
  fs.mkdirSync(project, { recursive: true })
  process.env.HOME = home
  cli = path.join(tempDir, 'claude')
  fs.writeFileSync(cli, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.resolve(import.meta.dir, 'fixtures/fakeRelayCli.ts'))} "$@"\n`, { mode: 0o755 })
  fs.writeFileSync(path.join(home, '.kawai', 'providers.json'), JSON.stringify({
    relay: { label: 'Relay', authTokenEnv: 'RELAY_TOKEN', headers: { 'x-bf-vk': 'RELAY_VK' }, env: { ANTHROPIC_BASE_URL: base }, models: { 'relay-a': { model: 'relay-model-1' } } },
  }))
  db = freshTestDatabase(path.join(tempDir, 'test.db'))
  events.length = 0
  env = { RELAY_TOKEN: 'tok-composed-1931', RELAY_VK: 'vk-composed-2207' }
  route = () => Response.json({ id: 'msg', content: [{ type: 'text', text: 'OK' }] })
})
afterEach(() => {
  if (originalHome !== undefined) process.env.HOME = originalHome
  else delete process.env.HOME
  db.close()
  fs.rmSync(tempDir, { recursive: true, force: true })
})

async function composed() {
  const handles: FakeHandle[] = []
  const manager = await managedManager({
    isDirectory: anyDirectory,
    db, registry: new SessionRegistry(), onEvent: (_id, event) => events.push(event),
    queryFactory: fakeQueryFactory(handles),
    executableCheck: async () => ({ path: cli, identity: 'fake-cli' }),
    availabilityProbe: async () => {},
    profileCatalogHome: home,
    getProviderEnvSnapshot: () => ({ env: { ...env }, storeSourced: new Set(Object.keys(env)) }),
  })
  const spawnInput = (profileId: string, projectPath: string) => manager.setupSpawnInput(profileId, projectPath)
  const app = new Hono()
  app.route('/api/chat/profiles', createClaudeProfileRoutes({ spawnInput, models: new ModelAvailability({ spawnInput }) }))
  const runTest = async () => {
    const response = await app.request('/api/chat/profiles/test', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ profileId: 'relay-a', projectPath: project }) })
    return await response.json() as ConnectionTestResult
  }
  const absent = async () => (await (await app.request(`/api/chat/profiles/availability?projectPath=${encodeURIComponent(project)}`)).json()) as { absent: string[] }
  return { manager, handles, runTest, absent }
}

const record = () => JSON.parse(fs.readFileSync(path.join(project, '.fake-cli-record.json'), 'utf8')) as { argv: string[]; env: Record<string, string> }

function rowCounts(): Record<string, number> {
  const tables = db.db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>
  return Object.fromEntries(tables.map(({ name }) => [name, (db.db.query(`SELECT COUNT(*) AS n FROM "${name}"`).get() as { n: number }).n]))
}

describe('SFW3 the test route through the real manager composition', () => {
  // @covers: provider-setup › The connection test runs through the real launch path › Test exercises the resolved launch
  test('the fake CLI receives creation\'s environment, model, and settings; the class is success', async () => {
    const { manager, handles, runTest } = await composed()
    const result = await runTest()
    expect(result).toMatchObject({ kind: 'result', diagnostic: { class: 'success' } })
    const seen = record()
    const created = await manager.createAvailableSession({ projectPath: project, claudeProfileId: 'relay-a' })
    if (!created.ok) throw new Error(created.error)
    expect((await manager.send(created.session.id, 'hello')).ok).toBe(true)
    await spawned(handles)
    handles[0]!.push(initMessage('sdk-sfw3'))
    await flush()
    const options = handles[0]!.options as { env?: Record<string, string | undefined>; model?: string; settingSources?: string[] }
    for (const name of ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_CUSTOM_HEADERS']) expect<string | undefined>(seen.env[name]).toBe(options.env?.[name])
    expect<string | undefined>(seen.argv[seen.argv.indexOf('--model') + 1]).toBe(options.model)
    expect(seen.argv[seen.argv.indexOf('--setting-sources') + 1]).toBe(options.settingSources!.join(','))
    expect(seen.argv).toContain('--no-session-persistence')
    expect(JSON.stringify(result)).not.toContain(env.RELAY_TOKEN)
  })
})

describe('SFW5 models adapter → availability cache → picker payload', () => {
  // @covers: provider-setup › Model availability is checked against the provider's catalog › Absent model is marked
  test('MA1 a complete list lacking the wire ID marks the profile; MA6 a store change misses the cache', async () => {
    let ids = ['other-model']
    const seenTokens: string[] = []
    route = (request) => {
      seenTokens.push(request.headers.get('authorization') ?? '')
      return new URL(request.url).pathname === '/v1/models'
        ? Response.json({ data: ids.map(id => ({ id, type: 'model' })), has_more: false })
        : Response.json({ id: 'm', content: [] })
    }
    const { absent } = await composed()
    expect((await absent()).absent).toEqual(['relay-a'])
    // Served from the cache while nothing changed.
    ids = ['relay-model-1']
    expect((await absent()).absent).toEqual(['relay-a'])
    // A store change is a new credential generation: the list is read again.
    env = { ...env, RELAY_TOKEN: 'tok-rotated-5150' }
    expect((await absent()).absent).toEqual([])
    expect(seenTokens.at(-1)).toBe('Bearer tok-rotated-5150')
  })

  test('MA2 a failing list marks nothing and creation still succeeds', async () => {
    route = () => new Response('down', { status: 503 })
    const { manager, absent } = await composed()
    expect((await absent()).absent).toEqual([])
    expect((await manager.createAvailableSession({ projectPath: project, claudeProfileId: 'relay-a' })).ok).toBe(true)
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

const OUTCOMES: Array<{ label: string; respond: () => Response }> = [
  { label: 'ok', respond: () => Response.json({ id: 'm', content: [{ type: 'text', text: 'OK' }] }) },
  { label: '429 with reset', respond: () => new Response('{"type":"error","error":{"type":"rate_limit_error"}}', { status: 429, headers: { 'x-reset-epoch': String(Math.floor(Date.now() / 1000) + 3600) } }) },
  { label: '402', respond: () => new Response('{"type":"error","error":{"type":"billing_error"}}', { status: 402 }) },
  { label: '403 rate_limit', respond: () => new Response('{"type":"error","error":{"type":"rate_limit_error","message":"rate_limit"}}', { status: 403 }) },
  { label: '403 documented', respond: () => new Response('{"type":"error","error":{"type":"key_model_access_denied"}}', { status: 403 }) },
  { label: '401 prose', respond: () => new Response('Failed to authenticate', { status: 401 }) },
  { label: '404', respond: () => new Response('{"type":"error","error":{"type":"not_found_error"}}', { status: 404 }) },
  { label: '422', respond: () => new Response('{"type":"error","error":{"type":"invalid_request_error"}}', { status: 422 }) },
  { label: '502', respond: () => new Response('bad gateway', { status: 502 }) },
]

describe('PT1 test purity', () => {
  const CASES = 100
  test(`seeded outcomes leave rows, events, and wire logs unchanged (${CASES} cases)`, async () => {
    const { runTest } = await composed()
    const next = rng(0x7e57)
    const before = rowCounts()
    const wireDir = path.join(tempDir, 'chat-wire')
    for (let i = 0; i < propertyCases(CASES); i++) {
      const outcome = OUTCOMES[Math.floor(next() * OUTCOMES.length)]!
      route = () => outcome.respond()
      const result = await runTest()
      expect(result.kind).toBe('result')
      expect(rowCounts()).toEqual(before)
      expect(events).toEqual([])
      expect(fs.existsSync(wireDir)).toBe(false)
    }
  }, 600_000)
})
