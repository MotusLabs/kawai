// Model availability table MA (relay-setup-flow group 5) against a loopback
// fixture relay: the path-preserving list URL, the launch's composed
// credentials, pagination bounds, redirect refusal, schema validation, the
// unknown result that marks nothing, the wire-ID comparison after tier-alias
// resolution, and the cache keyed by credential generation and project layer.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { availabilityOf, credentialGeneration, fetchModelsList, listRequestHeaders, ModelAvailability, modelsListUrl, MODELS_LIST_MAX_PAGES } from '../chat/modelsList'
import { wireModelOf } from '../chat/profilePreview'
import type { ClaudeSpawnInput } from '../chat/provider/claudeRuntimeLaunch'

interface Seen { path: string; query: string; headers: Record<string, string> }
let seen: Seen[] = []
let route: (url: URL) => Response = () => Response.json({ data: [] })
let server: ReturnType<typeof Bun.serve>
let base: string

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(request) {
      const url = new URL(request.url)
      seen.push({ path: url.pathname, query: url.search, headers: Object.fromEntries(request.headers.entries()) })
      return route(url)
    },
  })
  base = `http://127.0.0.1:${server.port}`
})
afterAll(() => server.stop(true))
beforeEach(() => { seen = [] })

describe('table MA', () => {
  // @covers: provider-setup › Model availability is checked against the provider's catalog › No list endpoint blocks nothing
  test('MA2 an error, a redirect, or a timeout is unknown: no mark, the preview notes catalog unavailable', async () => {
    for (const make of [
      () => new Response('nope', { status: 500 }),
      () => new Response(null, { status: 302, headers: { location: 'http://elsewhere.invalid/v1/models' } }),
      () => new Response('missing', { status: 404 }),
    ]) {
      route = make
      const result = await fetchModelsList({ baseUrl: base, headers: {} })
      expect(result.state).toBe('unknown')
      const availability = availabilityOf(result, 'm')
      expect(availability.state).toBe('unknown')
      expect((availability as { reason: string }).reason).toContain('catalog unavailable')
    }
    // The redirect was never followed: one request only, to the relay.
    route = () => new Response(null, { status: 307, headers: { location: `${base}/followed` } })
    seen = []
    await fetchModelsList({ baseUrl: base, headers: {} })
    expect(seen.map(s => s.path)).toEqual(['/v1/models'])
    // A relay that never answers in the bound.
    route = () => new Response(new ReadableStream({ start() {} }))
    const slow = await fetchModelsList({ baseUrl: base, headers: {}, timeoutMs: 100 })
    expect(slow.state).toBe('unknown')
  })

  // @covers: provider-setup › Model availability is checked against the provider's catalog › Partial list reads unknown
  test('MA3 truncated, malformed, more than 10 pages, or more than 10,000 ids is unknown', async () => {
    const cases: Array<() => Response> = [
      () => new Response('{"data": [', { headers: { 'content-type': 'application/json' } }),
      () => Response.json({ models: [] }),
      () => Response.json({ data: [{ name: 'no-id' }] }),
      () => Response.json({ data: [{ id: 'a' }], has_more: true }),
      // A wrong-type pagination flag never reads as the last page.
      () => Response.json({ data: [{ id: 'a' }], has_more: 'true', last_id: 'a' }),
      () => Response.json({ data: [{ id: 'a' }], has_more: 1, last_id: 'a' }),
      () => Response.json({ data: [{ id: 'a' }], has_more: null, last_id: 'a' }),
      () => Response.json({ data: [{ id: 'a' }], has_more: 'false' }),
      (/* more than 10 pages */) => Response.json({ data: [{ id: `m-${Math.random()}` }], has_more: true, last_id: `m-${Math.random()}` }),
      () => Response.json({ data: Array.from({ length: 10_001 }, (_, i) => ({ id: `m${i}` })) }),
    ]
    for (const make of cases) {
      route = make
      seen = []
      expect((await fetchModelsList({ baseUrl: base, headers: {} })).state).toBe('unknown')
    }
    expect(seen.length).toBeLessThanOrEqual(MODELS_LIST_MAX_PAGES)
  })

  test('a complete paginated list is listed', async () => {
    route = (url) => url.searchParams.get('after_id') === 'b'
      ? Response.json({ data: [{ id: 'c' }], has_more: false })
      : Response.json({ data: [{ id: 'a' }, { id: 'b' }], has_more: true, last_id: 'b' })
    const result = await fetchModelsList({ baseUrl: base, headers: {} })
    expect(result.state).toBe('listed')
    expect([...(result as unknown as { ids: Set<string> }).ids]).toEqual(['a', 'b', 'c'])
  })

  test('MA5 a base URL with a path queries {base URL}/v1/models with the path preserved', async () => {
    route = () => Response.json({ data: [] })
    expect(modelsListUrl('https://relay.example.internal/anthropic/')).toBe('https://relay.example.internal/anthropic/v1/models')
    await fetchModelsList({ baseUrl: `${base}/anthropic`, headers: {} })
    expect(seen[0]!.path).toBe('/anthropic/v1/models')
  })

  // @covers: provider-setup › Model availability is checked against the provider's catalog › Alias resolution precedes the comparison
  test('MA4 a tier alias is checked as its resolved wire ID, never the raw label', () => {
    const env = { ANTHROPIC_DEFAULT_SONNET_MODEL: 'glm-5.3-flash[1m]' }
    expect(wireModelOf('sonnet', env)).toBe('glm-5.3-flash')
    expect(wireModelOf('sonnet[1m]', env)).toBe('glm-5.3-flash')
    expect(wireModelOf('claude-opus-5-5', env)).toBe('claude-opus-5-5')
    expect(wireModelOf(undefined, { ANTHROPIC_MODEL: 'sonnet', ...env })).toBe('glm-5.3-flash')
    expect(wireModelOf('opus', env)).toBeUndefined()
    const list = { state: 'listed' as const, ids: new Set(['glm-5.3-flash']) }
    expect(availabilityOf(list, wireModelOf('sonnet', env)).state).toBe('listed')
    // The raw label would read absent: the alias is never compared.
    expect(availabilityOf(list, 'sonnet').state).toBe('absent')
  })

  test('the list request carries the token as the CLI sends it and the bound headers', () => {
    expect(listRequestHeaders({ ANTHROPIC_AUTH_TOKEN: 't', ANTHROPIC_CUSTOM_HEADERS: 'x-bf-vk: vk\nX-Org: o' })).toEqual({ 'anthropic-version': '2023-06-01', authorization: 'Bearer t', 'x-bf-vk': 'vk', 'x-org': 'o' })
    expect(listRequestHeaders({ ANTHROPIC_API_KEY: 'k' })).toEqual({ 'anthropic-version': '2023-06-01', 'x-api-key': 'k' })
  })
})

describe('availability cache (MA1, MA6, MA7) through the composed launch', () => {
  let home: string
  let project: string
  let store: Record<string, string>
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-avail-home-'))
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-avail-project-'))
    fs.mkdirSync(path.join(home, '.kawai'))
    fs.writeFileSync(path.join(home, '.kawai', 'providers.json'), JSON.stringify({
      relay: { label: 'Relay', authTokenEnv: 'RELAY_TOKEN', headers: { 'x-bf-vk': 'RELAY_VK' }, env: { ANTHROPIC_BASE_URL: `${base}/anthropic`, ANTHROPIC_DEFAULT_SONNET_MODEL: 'relay-sonnet-wire' }, models: { 'relay-sonnet': { model: 'sonnet' }, 'relay-gone': { model: 'not-listed-model' } } },
    }))
    store = { RELAY_TOKEN: 'tok-1', RELAY_VK: 'vk-1' }
    route = () => Response.json({ data: [{ id: 'relay-sonnet-wire' }] })
  })
  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true })
    fs.rmSync(project, { recursive: true, force: true })
  })
  const availability = () => new ModelAvailability({
    spawnInput: async (profileId, projectPath): Promise<ClaudeSpawnInput> => ({
      claudeProfileId: profileId, projectPath, profileCatalogHome: home, injected: true,
      getProviderEnvSnapshot: () => ({ env: { ...store }, storeSourced: new Set(Object.keys(store)) }),
    }),
  })

  // @covers: provider-setup › Model availability is checked against the provider's catalog › Absent model is marked
  // @covers: claude-session-profiles › Profiles are marked when the provider's catalog lacks their model › Unavailable model is marked
  test('MA1 a complete list lacking the wire ID marks that profile only; the request used the composed credentials', async () => {
    const a = availability()
    expect(await a.absentProfiles(project, home)).toEqual(['relay-gone'])
    expect(seen[0]!.path).toBe('/anthropic/v1/models')
    expect(seen[0]!.headers.authorization).toBe('Bearer tok-1')
    expect(seen[0]!.headers['x-bf-vk']).toBe('vk-1')
    expect(await a.availability('relay-sonnet', project)).toEqual({ state: 'listed' })
    expect(await a.availability('relay-gone', project)).toEqual({ state: 'absent' })
  })

  // @covers: claude-session-profiles › Profiles are marked when the provider's catalog lacks their model › Unknown catalog marks nothing
  test('MA2 an unretrievable list marks nothing', async () => {
    route = () => new Response('down', { status: 503 })
    expect(await availability().absentProfiles(project, home)).toEqual([])
  })

  // @covers: provider-setup › Model availability is checked against the provider's catalog › Partial list reads unknown
  test('MA3 a page whose pagination flag is not a boolean marks nothing in the picker', async () => {
    for (const hasMore of ['true', 1, null, 'false']) {
      route = () => Response.json({ data: [{ id: 'unrelated-model' }], has_more: hasMore, last_id: 'unrelated-model' })
      const a = availability()
      expect({ hasMore, absent: await a.absentProfiles(project, home) }).toEqual({ hasMore, absent: [] })
      expect((await a.availability('relay-gone', project)).state).toBe('unknown')
    }
  })

  test('MA6 a store change and a catalog (header) change each miss the cache', async () => {
    const a = availability()
    await a.absentProfiles(project, home)
    const first = seen.length
    await a.absentProfiles(project, home)
    expect(seen.length).toBe(first)
    store.RELAY_VK = 'vk-2'
    await a.absentProfiles(project, home)
    expect(seen.length).toBeGreaterThan(first)
    expect(seen.at(-1)!.headers['x-bf-vk']).toBe('vk-2')
    const second = seen.length
    const file = path.join(home, '.kawai', 'providers.json')
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'))
    doc.relay.headers = { 'x-other': 'RELAY_VK' }
    fs.writeFileSync(file, JSON.stringify(doc, null, 2))
    await a.absentProfiles(project, home)
    expect(seen.length).toBeGreaterThan(second)
    expect(seen.at(-1)!.headers['x-other']).toBe('vk-2')
  })

  test('MA7 the same provider under a different project layer keeps a separate entry', async () => {
    const a = availability()
    const t1 = (await a.targetFor('relay-sonnet', project))!
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-avail-other-'))
    try {
      fs.mkdirSync(path.join(other, '.kawai'))
      fs.writeFileSync(path.join(other, '.kawai', 'profiles.json'), JSON.stringify({ local: { label: 'Local' } }))
      const t2 = (await a.targetFor('relay-sonnet', other))!
      expect(t2.key).not.toBe(t1.key)
      await a.list(t1)
      expect(a.cached(t2.key)).toBeUndefined()
    } finally {
      fs.rmSync(other, { recursive: true, force: true })
    }
  })

  test('TTL: a listed result expires after 5 minutes, an unknown after 60 seconds', async () => {
    let now = 1_000
    const a = new ModelAvailability({ now: () => now, spawnInput: async (profileId, projectPath) => ({ claudeProfileId: profileId, projectPath, profileCatalogHome: home, injected: true, getProviderEnvSnapshot: () => ({ env: { ...store }, storeSourced: new Set() }) }) })
    const target = (await a.targetFor('relay-sonnet', project))!
    await a.list(target)
    now += 4 * 60_000
    expect(a.cached(target.key)?.state).toBe('listed')
    now += 61_000
    expect(a.cached(target.key)).toBeUndefined()
    route = () => new Response('down', { status: 503 })
    await a.list(target)
    now += 61_000
    expect(a.cached(target.key)).toBeUndefined()
    expect(credentialGeneration({ env: { A: '1' }, storeSourced: new Set() })).not.toBe(credentialGeneration({ env: { A: '2' }, storeSourced: new Set() }))
  })
})
