// A live failed turn's list note through the production composition
// (relay-setup-flow SFW4, task 4.4): the REAL ChatSessionManager and Claude
// adapter, the setup routes' registered availability cache primed over the
// mounted availability route against a loopback relay, and a later failed
// turn after a successful one. The error row carries the list evidence of the
// spawn's own credential generation: a list read after a credential rotation
// never reaches an earlier spawn's row, and a spawn whose generation has no
// cached list carries no list evidence. Mutants it kills: the row reads the
// current generation instead of the spawn's, or ignores the stored context.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { Hono } from 'hono'
import { ModelAvailability, registerLiveAvailability } from '../chat/modelsList'
import type { SessionDatabase } from '../db'
import { freshTestDatabase } from './helpers/testDatabase'
import { SessionRegistry } from '../SessionRegistry'
import { createClaudeProfileRoutes } from '../routes/claudeProfiles'
import { anyDirectory, type FakeHandle, fakeQueryFactory, flush, initMessage, installManagerCleanup, managedManager, spawned, waitForCondition } from './helpers/chatSessionManagerHarness'
import { result } from './fixtures/chatDriverHarness'

installManagerCleanup()

let listStatus = 200
const listed: string[] = []
let server: ReturnType<typeof Bun.serve>
let base: string
beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: (request) => {
      listed.push(request.headers.get('authorization') ?? '')
      return listStatus === 200 ? Response.json({ data: [{ id: 'relay-model-1' }], has_more: false }) : new Response('no', { status: listStatus })
    },
  })
  base = `http://127.0.0.1:${server.port}`
})
afterAll(() => server.stop(true))

let tempDir: string
let home: string
let project: string
let db: SessionDatabase
let env: Record<string, string>
const events: Array<{ sessionId: string; event: { type: string; diagnostic?: { class: string; notes: string[] } } }> = []
const originalHome = process.env.HOME

beforeEach(() => {
  tempDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-live-composed-')))
  home = path.join(tempDir, 'home')
  project = path.join(tempDir, 'project')
  fs.mkdirSync(path.join(home, '.kawai'), { recursive: true })
  fs.mkdirSync(project, { recursive: true })
  process.env.HOME = home
  fs.writeFileSync(path.join(home, '.kawai', 'providers.json'), JSON.stringify({
    relay: { label: 'Relay', authTokenEnv: 'RELAY_TOKEN', env: { ANTHROPIC_BASE_URL: base }, models: { 'relay-a': { model: 'relay-model-1' } } },
  }))
  db = freshTestDatabase(path.join(tempDir, 'test.db'))
  env = { RELAY_TOKEN: 'tok-generation-one' }
  listStatus = 200
  listed.length = 0
  events.length = 0
})
afterEach(() => {
  registerLiveAvailability(null)
  if (originalHome !== undefined) process.env.HOME = originalHome
  else delete process.env.HOME
  db.close()
  fs.rmSync(tempDir, { recursive: true, force: true })
})

async function composed() {
  const handles: FakeHandle[] = []
  const manager = await managedManager({
    isDirectory: anyDirectory,
    db, registry: new SessionRegistry(), onEvent: (sessionId, event) => events.push({ sessionId, event: event as never }),
    queryFactory: fakeQueryFactory(handles),
    executableCheck: async () => ({ path: '/opt/claude', identity: 'id-1' }),
    availabilityProbe: async () => {},
    profileCatalogHome: home,
    getProviderEnvSnapshot: () => ({ env: { ...env }, storeSourced: new Set(Object.keys(env)) }),
  })
  const spawnInput = (profileId: string, projectPath: string) => manager.setupSpawnInput(profileId, projectPath)
  const app = new Hono()
  // The routes register their cache as the one live failures read.
  app.route('/api/chat/profiles', createClaudeProfileRoutes({ spawnInput, models: new ModelAvailability({ spawnInput }) }))
  const prime = async () => {
    const response = await app.request(`/api/chat/profiles/availability?projectPath=${encodeURIComponent(project)}`)
    expect(response.status).toBe(200)
  }
  return { manager, handles, prime }
}

const failed = (text: string): SDKMessage => ({
  type: 'assistant',
  uuid: crypto.randomUUID(),
  parent_tool_use_id: null,
  session_id: 'sdk-live',
  error: 'authentication_failed',
  message: { id: `m-${crypto.randomUUID()}`, model: 'relay-model-1', role: 'assistant', content: [{ type: 'text', text }], usage: { input_tokens: 0, output_tokens: 0 } },
}) as unknown as SDKMessage

const replied = (): SDKMessage => ({
  type: 'assistant',
  uuid: crypto.randomUUID(),
  parent_tool_use_id: null,
  session_id: 'sdk-live',
  message: { id: `m-${crypto.randomUUID()}`, model: 'relay-model-1', role: 'assistant', content: [{ type: 'text', text: 'OK' }], usage: { input_tokens: 1, output_tokens: 1 } },
}) as unknown as SDKMessage

const errorRows = (sessionId: string) => events.filter(e => e.sessionId === sessionId && e.event.type === 'error').map(e => e.event)
const turnEnds = (sessionId: string) => events.filter(e => e.sessionId === sessionId && e.event.type === 'turn_completed').length

async function turn(manager: Awaited<ReturnType<typeof composed>>['manager'], handle: FakeHandle, sessionId: string, frames: SDKMessage[], ok: boolean) {
  const ended = turnEnds(sessionId)
  expect((await manager.send(sessionId, 'go')).ok).toBe(true)
  await flush()
  for (const frame of frames) handle.push(frame)
  handle.push(ok ? result('success', { uuid: crypto.randomUUID(), session_id: 'sdk-live' }) : result('error_during_execution', { uuid: crypto.randomUUID(), is_error: true, session_id: 'sdk-live' }))
  await waitForCondition(() => turnEnds(sessionId) > ended)
  await flush()
}

const SERVED = 'model list: the relay served its model list with these credentials'
const REFUSED = 'model list: the relay refused the list request too'

describe('SFW4 a mid-session live failure carries its own spawn generation\'s list evidence', () => {
  // @covers: provider-setup › Live failures classify like tested ones › A prose-only 403 shows the unknown live
  test('a failed turn after a successful one reads the primed cache; a later rotation\'s list never reaches it', async () => {
    const { manager, handles, prime } = await composed()
    await prime()
    expect(listed).toEqual(['Bearer tok-generation-one'])
    const created = await manager.createAvailableSession({ projectPath: project, claudeProfileId: 'relay-a' })
    if (!created.ok) throw new Error(created.error)
    const id = created.session.id
    expect((await manager.send(id, 'hello')).ok).toBe(true)
    const handle = await spawned(handles)
    handle.push(initMessage('sdk-live'))
    handle.push(replied())
    handle.push(result('success', { uuid: crypto.randomUUID(), session_id: 'sdk-live' }))
    await waitForCondition(() => turnEnds(id) > 0)
    expect(errorRows(id)).toEqual([])

    // Mid-session: the spawn's generation has a served list.
    await turn(manager, handle, id, [failed('API Error: 403 Failed to authenticate')], false)
    expect(errorRows(id)).toHaveLength(1)
    expect(errorRows(id)[0]!.diagnostic).toMatchObject({ class: 'auth-unknown' })
    expect(errorRows(id)[0]!.diagnostic!.notes).toContain(SERVED)

    // A rotation: the store moves on, and the new generation's list is refused.
    env = { RELAY_TOKEN: 'tok-generation-two' }
    listStatus = 401
    await prime()
    expect(listed.at(-1)).toBe('Bearer tok-generation-two')
    // The same spawn still runs on the first generation: its row keeps that
    // generation's evidence and never shows the rotated one's refusal.
    await turn(manager, handle, id, [failed('API Error: 403 Failed to authenticate')], false)
    const rows = errorRows(id)
    expect(rows).toHaveLength(2)
    expect(rows[1]!.diagnostic!.notes).toContain(SERVED)
    expect(rows[1]!.diagnostic!.notes).not.toContain(REFUSED)
  })

  test('a spawn whose generation has no cached list carries no list evidence (a stale generation\'s list is not used)', async () => {
    const { manager, handles, prime } = await composed()
    await prime()
    // Rotated after the list was read: the cache holds only the earlier generation.
    env = { RELAY_TOKEN: 'tok-generation-three' }
    const created = await manager.createAvailableSession({ projectPath: project, claudeProfileId: 'relay-a' })
    if (!created.ok) throw new Error(created.error)
    const id = created.session.id
    expect((await manager.send(id, 'hello')).ok).toBe(true)
    const handle = await spawned(handles)
    handle.push(initMessage('sdk-live'))
    handle.push(failed('API Error: 403 Failed to authenticate'))
    handle.push(result('error_during_execution', { uuid: crypto.randomUUID(), is_error: true, session_id: 'sdk-live' }))
    await waitForCondition(() => turnEnds(id) > 0)
    await flush()
    const rows = errorRows(id)
    expect(rows).toHaveLength(1)
    expect(rows[0]!.diagnostic).toMatchObject({ class: 'auth-unknown' })
    expect(rows[0]!.diagnostic!.notes).toContain('model list: not consulted')
    expect(rows[0]!.diagnostic!.notes).not.toContain(SERVED)
    // Nothing fetched for the live failure: only the route's one read.
    expect(listed).toEqual(['Bearer tok-generation-one'])
  })
})
