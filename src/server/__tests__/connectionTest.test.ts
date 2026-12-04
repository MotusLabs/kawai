// @reads: src/server/__tests__/fixtures/fakeRelayCli.ts
// Connection test table CT (relay-setup-flow group 3) through the test module
// and the runtime package's real owned-process spawn, with a fake CLI
// executable on a loopback relay: the composed launch equals creation's, the
// budget kills and reaps the process group, a success is reaped too, limits
// are reported and recorded nowhere, a second test is busy, Codex is not
// supported, the token gate is creation's, and every sink is redacted.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnOwned, type OwnedSpawnRequest } from '../../../packages/agent-runtime/src/process/ownedProcess'
import { connectionTestArgv, ConnectionTester } from '../chat/connectionTest'
import { claudeSpawnLaunch, launchFields, type ClaudeSpawnInput } from '../chat/provider/claudeRuntimeLaunch'

type Route = (request: Request) => Response | Promise<Response>
let route: Route = () => Response.json({ id: 'msg', content: [{ type: 'text', text: 'OK' }] })
let relayed: Array<{ headers: Record<string, string>; body: unknown }> = []
let server: ReturnType<typeof Bun.serve>
let base: string
beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      relayed.push({ headers: Object.fromEntries(request.headers.entries()), body: await request.clone().json().catch(() => null) })
      return route(request)
    },
  })
  base = `http://127.0.0.1:${server.port}`
})
afterAll(() => server.stop(true))

let home: string
let project: string
let cli: string
let store: Record<string, string>
const originalHome = process.env.HOME
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-ct-home-'))
  project = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-ct-project-'))
  process.env.HOME = home
  fs.mkdirSync(path.join(home, '.kawai'))
  cli = path.join(home, 'claude')
  fs.writeFileSync(cli, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.resolve(import.meta.dir, 'fixtures/fakeRelayCli.ts'))} "$@"\n`, { mode: 0o755 })
  writeProviders({
    relay: { label: 'Relay', authTokenEnv: 'RELAY_TOKEN', headers: { 'x-bf-vk': 'RELAY_VK' }, env: { ANTHROPIC_BASE_URL: base }, models: { 'relay-a': { model: 'relay-model-1' } } },
    hdr: { label: 'Headers only', headers: { 'x-bf-vk': 'HDR_VK' }, env: { ANTHROPIC_BASE_URL: base }, models: { 'hdr-a': { model: 'hdr-model' } } },
  })
  fs.writeFileSync(path.join(home, '.kawai', 'profiles.json'), JSON.stringify({ cx: { label: 'Codex', runtime: 'codex' } }))
  store = { RELAY_TOKEN: 'tok-secret-123', RELAY_VK: 'vk-secret-456', HDR_VK: 'hdr-secret-789' }
  relayed = []
  route = () => Response.json({ id: 'msg', content: [{ type: 'text', text: 'OK' }] })
})
afterEach(() => {
  if (originalHome !== undefined) process.env.HOME = originalHome
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(project, { recursive: true, force: true })
})

function writeProviders(doc: Record<string, unknown>) {
  fs.writeFileSync(path.join(home, '.kawai', 'providers.json'), JSON.stringify(doc))
}

const spawnInput = async (profileId: string, projectPath: string): Promise<ClaudeSpawnInput> => ({
  claudeProfileId: profileId,
  projectPath,
  profileCatalogHome: home,
  claudeExecutablePath: cli,
  injected: false,
  getProviderEnvSnapshot: () => ({ env: { ...store }, storeSourced: new Set(Object.keys(store)) }),
})

function tester(extra: { budgetMs?: number; spawn?: (request: OwnedSpawnRequest) => ReturnType<typeof spawnOwned> } = {}) {
  const spawned: OwnedSpawnRequest[] = []
  const t = new ConnectionTester({
    spawnInput,
    ...(extra.budgetMs ? { budgetMs: extra.budgetMs } : {}),
    spawn: (request) => {
      spawned.push(request)
      return (extra.spawn ?? spawnOwned)(request)
    },
  })
  return { t, spawned }
}

const record = () => JSON.parse(fs.readFileSync(path.join(project, '.fake-cli-record.json'), 'utf8')) as { argv: string[]; env: Record<string, string>; pid: number; grandchild: number }
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    // A zombie still answers signal 0; read its state.
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8')
    return !/^\d+ \(.*\) [ZX]/.test(stat)
  } catch {
    return false
  }
}

describe('table CT', () => {
  // @covers: provider-setup › The connection test runs through the real launch path › Test exercises the resolved launch
  test('CT1 argv, env, settings, executable, and model equal creation\'s composed structures', async () => {
    const { t, spawned } = tester()
    const result = await t.test('relay-a', project)
    expect(result).toMatchObject({ kind: 'result', diagnostic: { class: 'success' } })
    const creation = claudeSpawnLaunch(await spawnInput('relay-a', project))
    const fields = launchFields({ sessionId: 'x' }, creation)
    expect(spawned[0]!.command).toBe(cli)
    expect(spawned[0]!.args).toEqual(connectionTestArgv(creation))
    expect({ ...spawned[0]!.launch.childEnv }).toEqual(creation.launch.childEnv)
    expect(spawned[0]!.launch.cwd).toBe(project)
    const seen = record()
    expect(seen.argv).toContain('--no-session-persistence')
    expect(seen.argv.slice(seen.argv.indexOf('--setting-sources'), seen.argv.indexOf('--setting-sources') + 2)).toEqual(['--setting-sources', fields.settingSources.join(',')])
    expect(JSON.parse(seen.argv[seen.argv.indexOf('--settings') + 1]!)).toEqual((fields as { settings: unknown }).settings)
    expect<string | undefined>(seen.argv[seen.argv.indexOf('--model') + 1]).toBe(creation.model)
    expect(seen.env.ANTHROPIC_AUTH_TOKEN).toBe('tok-secret-123')
    expect(relayed[0]!.headers['x-bf-vk']).toBe('vk-secret-456')
    expect((relayed[0]!.body as { model: string }).model).toBe('relay-model-1')
  })

  // @covers: provider-setup › The connection test runs through the real launch path › Timeout is bounded and reaped
  test('CT2 a relay that never answers: at the budget the group is killed and reaped; class timeout', async () => {
    route = () => new Promise<Response>(() => {})
    // The budget leaves room for the fake's cold start under a loaded suite.
    const { t } = tester({ budgetMs: 8_000 })
    const result = await t.test('relay-a', project)
    expect(result).toMatchObject({ kind: 'result', diagnostic: { class: 'timeout' } })
    const seen = record()
    expect(alive(seen.pid)).toBe(false)
    expect(alive(seen.grandchild)).toBe(false)
  })

  // @covers: provider-setup › The connection test runs through the real launch path › Test is transient
  test('CT3 a success reaps the group and leaves nothing behind but the fake\'s own record', async () => {
    const before = fs.readdirSync(project)
    const { t } = tester()
    const result = await t.test('relay-a', project)
    expect(result).toMatchObject({ kind: 'result', diagnostic: { class: 'success' } })
    const seen = record()
    expect(alive(seen.pid)).toBe(false)
    expect(alive(seen.grandchild)).toBe(false)
    expect(fs.readdirSync(project).filter(name => !before.includes(name))).toEqual(['.fake-cli-record.json'])
  })

  test('CT3 a recovered retry and a subagent failure do not outrank the reply: class success', async () => {
    process.env.FAKE_CLI_PRELUDE = 'retry'
    try {
      const result = await tester().t.test('relay-a', project)
      expect(result).toMatchObject({ kind: 'result', diagnostic: { class: 'success' } })
    } finally {
      delete process.env.FAKE_CLI_PRELUDE
    }
  })

  // @covers: provider-setup › The connection test runs through the real launch path › A limit-shaped test outcome records nothing
  // @covers: profile-limit-handling › Connection tests never record limits › A test 429 reports and records nothing
  test('CT4 a 429 with a stated reset reports the limit class and the reset', async () => {
    const reset = Math.floor(Date.now() / 1000) + 3600
    route = () => new Response(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } }), { status: 429, headers: { 'x-reset-epoch': String(reset) } })
    const result = await tester().t.test('relay-a', project)
    expect(result).toMatchObject({ kind: 'result', diagnostic: { class: 'limit', limit: { kind: 'rate_limit', resetsAt: new Date(reset * 1000).toISOString(), window: 'five_hour' } } })
  })

  // @covers: profile-limit-handling › Connection tests never record limits › A test 402 reports the credit class
  test('CT4 a 402 reports the credit class; a 403 with rate_limit is a limit too', async () => {
    route = () => new Response(JSON.stringify({ type: 'error', error: { type: 'billing_error' } }), { status: 402 })
    expect(await tester().t.test('relay-a', project)).toMatchObject({ diagnostic: { class: 'limit', limit: { window: 'credit' } } })
    route = () => new Response(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error' } }), { status: 403 })
    expect(await tester().t.test('relay-a', project)).toMatchObject({ diagnostic: { class: 'limit', limit: { kind: 'rate_limit' } } })
  })

  // @covers: provider-setup › The connection test runs through the real launch path › Concurrent test reports busy
  test('CT5 a second test for the same provider while one runs is busy, not queued', async () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    route = async () => { await held; return Response.json({ ok: true }) }
    const { t, spawned } = tester()
    const first = t.test('relay-a', project)
    await Bun.sleep(50)
    const second = await t.test('relay-a', project)
    expect(second).toEqual({ kind: 'busy', profileId: 'relay-a', providerId: 'relay' })
    release()
    expect((await first).kind).toBe('result')
    expect(spawned).toHaveLength(1)
  })

  // @covers: provider-setup › The connection test covers Claude-runtime profiles › Codex test is not supported
  test('CT6 a Codex profile is not supported, its login check still runs, nothing spawns', async () => {
    const { t, spawned } = tester()
    const result = await t.test('cx', project)
    expect(result).toMatchObject({ kind: 'not-supported', profileId: 'cx', loginCheck: { ok: false } })
    expect(spawned).toEqual([])
  })

  // @covers: provider-setup › The connection test covers Claude-runtime profiles › A headers-only profile tests without a token gate
  test('CT7 a headers-only profile with its header variable set runs without a token gate', async () => {
    const result = await tester().t.test('hdr-a', project)
    expect(result).toMatchObject({ kind: 'result', diagnostic: { class: 'success' } })
    expect(relayed[0]!.headers['x-bf-vk']).toBe('hdr-secret-789')
    expect(relayed[0]!.headers.authorization).toBeUndefined()
  })

  test('CT8 a missing declared token refuses before anything spawns, despite a header and a host login', async () => {
    delete store.RELAY_TOKEN
    fs.mkdirSync(path.join(home, '.claude'))
    fs.writeFileSync(path.join(home, '.claude', '.credentials.json'), '{}')
    const { t, spawned } = tester()
    const result = await t.test('relay-a', project)
    expect(result).toMatchObject({ kind: 'result', diagnostic: { class: 'missing-credential', evidence: 'Provider Relay needs RELAY_TOKEN in the server environment.' } })
    expect(spawned).toEqual([])
  })

  // @covers: provider-setup › Diagnostic output is redacted before any sink › Echoed secret is redacted
  test('CT9 a relay echoing the token and header value: the card and output show them redacted', async () => {
    route = (request) => new Response(JSON.stringify({ error: { message: `bad key ${request.headers.get('authorization')} vk=${request.headers.get('x-bf-vk')}` } }), { status: 403 })
    const result = await tester().t.test('relay-a', project)
    const text = JSON.stringify(result)
    expect(result).toMatchObject({ diagnostic: { class: 'auth-unknown' } })
    expect(text).not.toContain('tok-secret-123')
    expect(text).not.toContain('vk-secret-456')
    expect((result as { output?: string }).output).toContain('‹redacted›')
  })

  // @covers: provider-setup › Diagnostic output is redacted before any sink › Echoed secret is redacted
  test('CT9 short credential values (1-3 characters) echoed by the relay never reach the card', async () => {
    route = (request) => new Response(JSON.stringify({ error: { message: `bad key vk=${request.headers.get('x-bf-vk')}` } }), { status: 403 })
    store.RELAY_VK = 'Q7z'
    const three = await tester().t.test('relay-a', project)
    expect(three).toMatchObject({ kind: 'result', diagnostic: { class: 'auth-unknown' } })
    expect(JSON.stringify(three)).not.toContain('Q7z')
    // One-character values: the card is the same whichever value was bound
    // (only the timing differs), so it says nothing about the value.
    const card = async (value: string) => {
      store.RELAY_VK = value
      const result = await tester().t.test('relay-a', project)
      return { ...result, durationMs: 0 }
    }
    const [q, j] = [await card('Q'), await card('J')]
    expect(q).toMatchObject({ kind: 'result', diagnostic: { class: 'auth-unknown' } })
    expect(q).toEqual(j)
  })

  test('CT9 the output cap never leaves a fragment of a token echoed on stderr, at every cut offset', async () => {
    const token = store.RELAY_TOKEN!
    // The fake's stderr is `… token\n` + pad; the old combined cap (4096) cut
    // the raw text `L + 1 + pad - c` characters before its end, at offset c of the token.
    for (let c = 1; c < token.length; c++) {
      process.env.FAKE_CLI_STDERR_PAD = String(4095 - token.length + c)
      try {
        const result = await tester().t.test('relay-a', project)
        expect(result).toMatchObject({ kind: 'result', diagnostic: { class: 'success' } })
        const output = (result as { output?: string }).output ?? ''
        // The stderr echo reached the output: the case exercises the cap.
        expect({ c, padded: output.endsWith(`\n${'.'.repeat(4095 - token.length + c)}`) }).toEqual({ c, padded: true })
        const head = output.replace(/\n\.+$/, '')
        for (let k = 1; k <= token.length; k++) expect({ c, k, fragmentAtCut: head.endsWith(token.slice(token.length - k)) }).toEqual({ c, k, fragmentAtCut: false })
        expect(JSON.stringify(result)).not.toContain(token)
      } finally {
        delete process.env.FAKE_CLI_STDERR_PAD
      }
    }
  }, 60_000)

  // @covers: provider-setup › Diagnostic output is redacted before any sink › Spawn exception is redacted
  test('CT9 a spawn exception embedding the environment carries no credential value', async () => {
    const { t } = tester({ spawn: (request) => spawnOwned({ ...request, command: `/nonexistent/claude-${request.launch.childEnv.ANTHROPIC_AUTH_TOKEN}` }) })
    const result = await t.test('relay-a', project)
    expect(result.kind).toBe('error')
    expect(JSON.stringify(result)).not.toContain('tok-secret-123')
  })

  test('D9-11 a header value with a line break refuses composition, naming the header only', async () => {
    store.RELAY_VK = 'bad\nX-Injected: 1'
    const { t, spawned } = tester()
    const result = await t.test('relay-a', project)
    expect(result).toMatchObject({ kind: 'result', diagnostic: { class: 'header-config-error' } })
    expect(JSON.stringify(result)).not.toContain('X-Injected')
    expect(spawned).toEqual([])
  })

  test('D9-12 a cancelled test reaps and reports cancelled', async () => {
    route = () => new Promise<Response>(() => {})
    const controller = new AbortController()
    const { t } = tester()
    const running = t.test('relay-a', project, controller.signal)
    // Cancel once the fake is running (its record is written before the request).
    const recordPath = path.join(project, '.fake-cli-record.json')
    for (let waited = 0; !fs.existsSync(recordPath) && waited < 15_000; waited += 50) await Bun.sleep(50)
    await Bun.sleep(100)
    controller.abort()
    expect(await running).toMatchObject({ diagnostic: { class: 'cancelled' } })
    await Bun.sleep(50)
    expect(alive(record().grandchild)).toBe(false)
  })
})
