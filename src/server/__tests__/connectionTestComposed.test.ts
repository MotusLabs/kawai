// @reads: src/server/__tests__/fixtures/fakeRelayCli.ts
// The connection test through the production composition (relay-setup-flow
// SFW3, PT1): the mounted POST /api/chat/profiles/test route over the REAL
// ChatSessionManager's setupSpawnInput and the runtime package's owned
// spawn, a fake CLI executable on a loopback relay. SFW3 compares the fake's
// recorded argv and environment with what the same manager hands a created
// session for the same profile and path. PT1 runs seeded relay outcomes
// over every D9 row (limit-shaped statuses, documented key refusals and
// restrictions, the other statuses, timeout, cancellation, a missing declared
// token, a refused header, a transport failure), asserts each one's class and
// that the exercised rows equal the design's D9 row set,
// and checks that the database's row counts, the chat events, the manager's
// wire-log directory, its live limit recorder, and the provider's cooldown
// are unchanged — the mutant it kills is a test path that calls the live
// limit recorder or persists anything. SFW5 reads the picker marks through the
// availability route over the same composition: a complete list lacking the
// wire model marks it, and a credential store change misses the cache (the
// mutant: a cache keyed by provider id only).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import type { ConnectionTestResult, DiagnosticClass } from '../../shared/providerSetup'
import { ChatWireLogs } from '../chat/ChatWireLogs'
import { ModelAvailability } from '../chat/modelsList'
import type { SessionDatabase } from '../db'
import { freshTestDatabase } from './helpers/testDatabase'
import { SessionRegistry } from '../SessionRegistry'
import type { SessionMailbox } from '../team/sessionMailbox'
import { createClaudeProfileRoutes } from '../routes/claudeProfiles'
import { WITHHELD } from '../chat/connectionRedactor'
import { REDACTED } from '../outbound/redact'
import { anyDirectory, type FakeHandle, fakeQueryFactory, flush, initMessage, installManagerCleanup, managedManager, spawned, waitForCondition } from './helpers/chatSessionManagerHarness'
import { propertyCases } from './helpers/propertyCases'

installManagerCleanup()

type Route = (request: Request) => Response | Promise<Response>
let route: Route = () => Response.json({ id: 'msg', content: [{ type: 'text', text: 'OK' }] })
let hits = 0
let server: ReturnType<typeof Bun.serve>
let base: string
/** Nothing listens here: a connection is refused. */
const deadBase = 'http://127.0.0.1:1'
beforeAll(() => {
  server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (request) => { hits++; return route(request) } })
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
  writeRelayCatalog(base)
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

function writeRelayCatalog(baseUrl: string) {
  fs.writeFileSync(path.join(home, '.kawai', 'providers.json'), JSON.stringify({
    relay: { label: 'Relay', authTokenEnv: 'RELAY_TOKEN', headers: { 'x-bf-vk': 'RELAY_VK' }, env: { ANTHROPIC_BASE_URL: baseUrl }, models: { 'relay-a': { model: 'relay-model-1' } } },
  }))
}

async function composed() {
  const handles: FakeHandle[] = []
  const manager = await managedManager({
    isDirectory: anyDirectory,
    wireLogs: new ChatWireLogs({ dir: path.join(tempDir, 'chat-wire') }),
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
  // The same composition with a short budget, for the timeout family.
  const short = new Hono()
  short.route('/api/chat/profiles', createClaudeProfileRoutes({ spawnInput, models: new ModelAvailability({ spawnInput }), testBudgetMs: 1500 }))
  const runTest = async (options: { short?: boolean; signal?: AbortSignal } = {}) => {
    const response = await (options.short ? short : app).request('/api/chat/profiles/test', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ profileId: 'relay-a', projectPath: project }), ...(options.signal ? { signal: options.signal } : {}) })
    return await response.json() as ConnectionTestResult
  }
  const absent = async () => (await (await app.request(`/api/chat/profiles/availability?projectPath=${encodeURIComponent(project)}`)).json()) as { absent: string[] }
  // The live limit recorder the manager's sessions call: counted, still recording.
  const limits = (manager as unknown as { teamMail: SessionMailbox }).teamMail.limits
  const recorded: unknown[] = []
  const record = limits.record.bind(limits)
  limits.record = ((input: Parameters<typeof record>[0]) => { recorded.push(input); return record(input) }) as typeof limits.record
  const cooldown = () => limits.cooldownFor('relay-a', 'relay').until
  return { manager, handles, runTest, absent, recorded, cooldown }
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

describe('CT9 a relay echo of values holding JSON-escaped characters, through the real spawn and stream-JSON (F7)', () => {
  /** Every reading of the card: its JSON text unescaped level by level (written apart from the redactor). */
  const readings = (result: ConnectionTestResult): string[] => {
    const simple: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' }
    const out = [JSON.stringify(result)]
    for (let i = 0; i < 6; i++) out.push(out.at(-1)!.replace(/\\(u[0-9a-fA-F]{4}|["\\/bfnrt])/g, (_, esc: string) => esc.length === 5 ? String.fromCharCode(parseInt(esc.slice(1), 16)) : simple[esc]!))
    return out
  }
  const echo = (shape: 'plain' | 'json') => (request: Request) => {
    const prose = `bad key ${request.headers.get('x-bf-vk')} for ${request.headers.get('authorization')}`
    return new Response(shape === 'plain' ? prose : JSON.stringify({ type: 'error', error: { type: 'permission_error', message: prose } }), { status: 403 })
  }
  // Synthetic values: SYNTH marks every special value, "composed" every control value.
  const SPECIAL = { RELAY_TOKEN: 'tokSYNTH\\9931"q', RELAY_VK: 'vkSYNTH\\"\t2207' }
  const echoCase = async (shape: 'plain' | 'json') => {
    route = echo(shape)
    // One manager: its snapshot reads `env` at each test, so the control and the special run share it.
    const { runTest } = await composed()
    const control = await runTest()
    if (control.kind !== 'result') throw new Error(`unexpected ${control.kind}`)
    // The ordinary safe-output control: the card keeps its output, the values redacted.
    expect(control.output).toBeDefined()
    expect(control.output).not.toBe(WITHHELD)
    expect(control.output!).toContain(REDACTED)
    expect(readings(control).some(reading => reading.includes('composed'))).toBe(false)
    env = { ...SPECIAL }
    const relayed = record()
    const result = await runTest()
    if (result.kind !== 'result') throw new Error(`unexpected ${result.kind}`)
    // The relay saw the real values: the echo carried them into the CLI's stream-JSON.
    expect(record().env.ANTHROPIC_AUTH_TOKEN).toBe(SPECIAL.RELAY_TOKEN)
    expect(relayed.env.ANTHROPIC_AUTH_TOKEN).toBe('tok-composed-1931')
    expect(readings(result).some(reading => reading.includes('SYNTH'))).toBe(false)
    expect(result.output).toBe(WITHHELD)
    // Release never changes the outcome.
    expect(result.diagnostic.class).toBe(control.diagnostic.class)
  }
  // @covers: provider-setup › Diagnostic output is redacted before any sink › Echoed secret is redacted
  test('a plain 403 echo: a backslash, quote, or tab value is unreadable at every decode level; plain values stay redacted output', () => echoCase('plain'))
  // @covers: provider-setup › Diagnostic output is redacted before any sink › Echoed secret is redacted
  test('a json 403 echo: a backslash, quote, or tab value is unreadable at every decode level; plain values stay redacted output', () => echoCase('json'))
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

type Family = { label: string; cls: DiagnosticClass; arrange: () => void; short?: boolean; cancel?: boolean }

const resetEpoch = () => String(Math.floor(Date.now() / 1000) + 3600)
const answer = (make: () => Response) => () => { route = make }
const hold = () => { route = () => new Promise<Response>(() => {}) }
/** Every D9 outcome family the test context reaches, with the class it must report. */
const FAMILIES: Family[] = [
  { label: 'D9-2 ok', cls: 'success', arrange: answer(() => Response.json({ id: 'm', content: [{ type: 'text', text: 'OK' }] })) },
  { label: 'D9-0 429 with reset', cls: 'limit', arrange: answer(() => new Response('{"type":"error","error":{"type":"rate_limit_error"}}', { status: 429, headers: { 'x-reset-epoch': resetEpoch() } })) },
  { label: 'D9-0 402', cls: 'limit', arrange: answer(() => new Response('{"type":"error","error":{"type":"billing_error"}}', { status: 402 })) },
  { label: 'D9-0 403 rate_limit', cls: 'limit', arrange: answer(() => new Response('{"type":"error","error":{"type":"rate_limit_error","message":"rate_limit"}}', { status: 403 })) },
  { label: 'D9-6 401 documented key refusal', cls: 'gateway-auth-failure', arrange: answer(() => new Response('{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}', { status: 401 })) },
  { label: 'D9-6 403 documented key refusal', cls: 'gateway-auth-failure', arrange: answer(() => new Response('{"type":"error","error":{"type":"access_blocked","message":"blocked"}}', { status: 403 })) },
  { label: 'D9-7 403 documented restriction', cls: 'virtual-key-restriction', arrange: answer(() => new Response('{"type":"error","error":{"type":"model_blocked"}}', { status: 403 })) },
  { label: 'D9-8 401 prose', cls: 'auth-unknown', arrange: answer(() => new Response('Failed to authenticate', { status: 401 })) },
  { label: 'D9-5 404', cls: 'model-catalog-failure', arrange: answer(() => new Response('{"type":"error","error":{"type":"not_found_error"}}', { status: 404 })) },
  { label: 'D9-9 422', cls: 'relay-error', arrange: answer(() => new Response('{"type":"error","error":{"type":"invalid_request_error"}}', { status: 422 })) },
  { label: 'D9-10 502', cls: 'relay-error', arrange: answer(() => new Response('bad gateway', { status: 502 })) },
  { label: 'D9-1 missing declared token', cls: 'missing-credential', arrange: () => { env = { RELAY_VK: 'vk-composed-2207' } } },
  { label: 'D9-11 refused header value', cls: 'header-config-error', arrange: () => { env = { RELAY_TOKEN: 'tok-composed-1931', RELAY_VK: 'vk-line\nX-Injected: 1' } } },
  { label: 'D9-4 transport failure', cls: 'network-failure', arrange: () => writeRelayCatalog(deadBase) },
  { label: 'D9-3 timeout', cls: 'timeout', arrange: hold, short: true },
  { label: 'D9-12 cancelled', cls: 'cancelled', arrange: hold, cancel: true },
]

/**
 * The D9 rows of design.md, written out apart from FAMILIES: every row is a
 * test-context outcome, so PT1 must exercise each one.
 */
const D9_ROWS = ['D9-0', 'D9-1', 'D9-2', 'D9-3', 'D9-4', 'D9-5', 'D9-6', 'D9-7', 'D9-8', 'D9-9', 'D9-10', 'D9-11', 'D9-12']
const rowOf = (family: Family) => family.label.split(' ')[0]!

describe('PT1 test purity', () => {
  const CASES = 100
  test('seeded outcomes leave rows, events, and wire logs unchanged (100 cases)', async () => {
    const { runTest, recorded, cooldown } = await composed()
    const next = rng(0x7e57)
    const before = rowCounts()
    const wireDir = path.join(tempDir, 'chat-wire')
    const wireFiles = () => (fs.existsSync(wireDir) ? fs.readdirSync(wireDir, { recursive: true }) : [])
    const seen = new Set<string>()
    const rows = new Set<string>()
    for (let i = 0; i < propertyCases(CASES); i++) {
      // Every family runs once before the seeded draws.
      const family = i < FAMILIES.length ? FAMILIES[i]! : FAMILIES[Math.floor(next() * FAMILIES.length)]!
      env = { RELAY_TOKEN: 'tok-composed-1931', RELAY_VK: 'vk-composed-2207' }
      writeRelayCatalog(base)
      family.arrange()
      let result: ConnectionTestResult
      if (family.cancel) {
        const controller = new AbortController()
        const pending = runTest({ signal: controller.signal })
        const at = hits
        const started = Date.now()
        while (hits === at && Date.now() - started < 10_000) await Bun.sleep(10)
        controller.abort()
        result = await pending
      } else {
        result = await runTest({ short: family.short === true })
      }
      seen.add(family.label)
      rows.add(rowOf(family))
      expect({ i, family: family.label, kind: result.kind, cls: result.kind === 'result' ? result.diagnostic.class : null }).toEqual({ i, family: family.label, kind: 'result', cls: family.cls })
      expect({ i, rows: rowCounts() }).toEqual({ i, rows: before })
      expect({ i, events }).toEqual({ i, events: [] })
      expect({ i, wire: wireFiles() }).toEqual({ i, wire: [] })
      expect({ i, recorded }).toEqual({ i, recorded: [] })
      expect({ i, cooldown: cooldown() }).toEqual({ i, cooldown: null })
    }
    expect(seen.size).toBe(FAMILIES.length)
    expect([...rows].sort()).toEqual([...D9_ROWS].sort())
  }, 600_000)

  test('the recorder spy observes the live recorder: a session\'s limit failure on the same manager records once', async () => {
    const { manager, handles, recorded, cooldown } = await composed()
    const created = await manager.createAvailableSession({ projectPath: project, claudeProfileId: 'relay-a' })
    if (!created.ok) throw new Error(created.error)
    expect((await manager.send(created.session.id, 'hello')).ok).toBe(true)
    await spawned(handles)
    handles[0]!.push(initMessage('sdk-pt1'))
    handles[0]!.push({ type: 'assistant', uuid: crypto.randomUUID(), parent_tool_use_id: null, session_id: 'sdk-pt1', error: 'rate_limit', message: { id: 'm-limit', model: 'relay-model-1', role: 'assistant', content: [{ type: 'text', text: 'API Error: 429 {"type":"error","error":{"type":"rate_limit_error"}}' }], usage: { input_tokens: 0, output_tokens: 0 } } } as never)
    handles[0]!.push({ type: 'result', uuid: crypto.randomUUID(), subtype: 'error_during_execution', is_error: true, num_turns: 1, total_cost_usd: 0, result: '', duration_ms: 1, duration_api_ms: 1, usage: { input_tokens: 0, output_tokens: 0 }, modelUsage: {}, permission_denials: [], stop_reason: null, session_id: 'sdk-pt1' } as never)
    await waitForCondition(() => recorded.length > 0)
    expect(recorded.length).toBeGreaterThan(0)
    expect(cooldown()).not.toBeNull()
  })
})
