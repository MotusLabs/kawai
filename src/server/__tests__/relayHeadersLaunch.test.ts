// relay-headers group 2 (design H3, H4, OD-H1): table HC verbatim at the
// launch structure resolveClaudeProfile produces, over a real user catalog,
// and property PH1 — header values never leave the composed variable —
// over seeded bindings and sentinels, the logger, and the profiles routes.
// Named mutants: "write the composed value into settings.env" fails HC1 and
// I1; "pins only when authTokenEnv is set" fails HC6; "emit `Name: ` with an
// empty value" fails HC3/HC4; the opposite of OD-H1's option fails HC8; "log
// the composed env on launch failure" fails PH1.
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { HeaderValueRefusal, resolveClaudeProfile, TRANSPORT_PIN_ENV, type ClaudeLaunchConfiguration } from '../chat/ClaudeProfiles'
import { logger } from '../logger'
import { createClaudeProfileRoutes } from '../routes/claudeProfiles'
import { propertyCases } from './helpers/propertyCases'

let home: string
const BASE_URL = 'https://relay.example.internal/api'
const savedHome = process.env.HOME

function writeProviders(providers: Record<string, unknown>): void {
  fs.mkdirSync(path.join(home, '.kawai'), { recursive: true })
  fs.writeFileSync(path.join(home, '.kawai', 'providers.json'), JSON.stringify(providers))
  fs.writeFileSync(path.join(home, '.kawai', 'profiles.json'), '{}')
}

/** A user-level relay provider binding `headers`, with optional extras. */
function relay(headers: Record<string, string> | undefined, extra: Record<string, unknown> = {}) {
  return {
    label: 'Relay', env: { ANTHROPIC_BASE_URL: BASE_URL },
    ...(headers ? { headers } : {}),
    models: { 'relay-m': { label: 'Relay M', model: 'opus' } }, ...extra,
  }
}

function launch(globalEnv: Record<string, string>, storeSourced: ReadonlySet<string> = new Set()): ClaudeLaunchConfiguration {
  const resolved = resolveClaudeProfile('relay-m', globalEnv, { homeDir: home }, undefined, undefined, storeSourced)
  if (resolved.runtime !== 'claude') throw new Error('expected a Claude launch')
  return resolved
}

const settingsEnv = (config: ClaudeLaunchConfiguration) => (config.settings as { env: Record<string, string> }).env

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-relay-headers-launch-')))
})

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true })
  if (savedHome === undefined) delete process.env.HOME
  else process.env.HOME = savedHome
})

describe('table HC — bound headers compose into the launch env', () => {
  // @covers: claude-session-profiles › Bound headers compose into the launch environment › Header values stay out of the settings layer
  test('HC1: x-bf-vk → RELAY_VK=v1 composes "x-bf-vk: v1"; settings.env carries no header value; RELAY_VK absent', () => {
    writeProviders({ relay: relay({ 'x-bf-vk': 'RELAY_VK' }) })
    const config = launch({ RELAY_VK: 'v1' })
    expect(config.env?.ANTHROPIC_CUSTOM_HEADERS).toBe('x-bf-vk: v1')
    expect(settingsEnv(config)).not.toHaveProperty('ANTHROPIC_CUSTOM_HEADERS')
    expect(JSON.stringify(config.settings)).not.toContain('v1')
    expect(config.env).not.toHaveProperty('RELAY_VK')
  })

  test('HC2: two bindings, both set, compose two lines in binding order; both variables absent', () => {
    writeProviders({ relay: relay({ 'x-bf-vk': 'RELAY_VK', 'x-team': 'RELAY_TEAM' }) })
    const config = launch({ RELAY_VK: 'v1', RELAY_TEAM: 't1' })
    expect(config.env?.ANTHROPIC_CUSTOM_HEADERS).toBe('x-bf-vk: v1\nx-team: t1')
    expect(JSON.stringify(config.settings)).not.toMatch(/v1|t1/)
    expect(config.env).not.toHaveProperty('RELAY_VK')
    expect(config.env).not.toHaveProperty('RELAY_TEAM')
  })

  // @covers: claude-session-profiles › A provider may bind custom headers to credential variables › Empty variable omits the header
  test('HC3: two bindings with one empty compose one line and the launch proceeds', () => {
    writeProviders({ relay: relay({ 'x-bf-vk': 'RELAY_VK', 'x-team': 'RELAY_TEAM' }) })
    const config = launch({ RELAY_VK: '', RELAY_TEAM: 't1' })
    expect(config.env?.ANTHROPIC_CUSTOM_HEADERS).toBe('x-team: t1')
  })

  // @covers: claude-session-profiles › A provider may bind custom headers to credential variables › Empty variable omits the header
  test('HC4: one binding resolving empty (or unset) leaves the variable absent and the launch proceeds', () => {
    writeProviders({ relay: relay({ 'x-bf-vk': 'RELAY_VK' }) })
    // The ambient value is suppressed too (OD-H1 a): no fallback to it.
    const envs: Record<string, string>[] = [{ RELAY_VK: '' }, {}, { RELAY_VK: '', ANTHROPIC_CUSTOM_HEADERS: 'x-ambient: amb' }]
    for (const env of envs) {
      const config = launch(env)
      expect(config.env).not.toHaveProperty('ANTHROPIC_CUSTOM_HEADERS')
      expect(settingsEnv(config)).not.toHaveProperty('ANTHROPIC_CUSTOM_HEADERS')
    }
  })

  /** HC5's oracle for one refused value. */
  function refusesValue(value: string): void {
    writeProviders({ relay: relay({ 'x-ok': 'RELAY_OK', 'x-bf-vk': 'RELAY_VK' }) })
    let thrown: unknown
    try {
      launch({ RELAY_OK: 'fine', RELAY_VK: value })
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(HeaderValueRefusal)
    const message = (thrown as Error).message
    expect(message).toContain('"x-bf-vk"')
    expect(message).not.toContain('v1')
    expect(message).not.toContain('X-Evil')
    expect(message).not.toContain('fine')
  }
  // @covers: claude-session-profiles › Bound headers compose into the launch environment › A header value carrying a line break is refused
  test('HC5: a value with CR refuses the launch naming the header, never the value', () => refusesValue('v1\rX-Evil: 1'))
  // @covers: claude-session-profiles › Bound headers compose into the launch environment › A header value carrying a line break is refused
  test('HC5: a value with LF refuses the launch naming the header, never the value', () => refusesValue('v1\nX-Evil: 1'))
  test('HC5: a value with NUL refuses the launch naming the header, never the value', () => refusesValue('v1\0x'))

  // @covers: claude-session-profiles › A headers-only provider pins its route › A headers-only provider pins its route
  test('HC6: a headers-only provider composes its headers and pins base URL and TRANSPORT_PIN_ENV; no ANTHROPIC_AUTH_TOKEN', () => {
    writeProviders({ relay: relay({ 'x-bf-vk': 'RELAY_VK' }) })
    const ambient = { RELAY_VK: 'v1', HTTPS_PROXY: 'http://proxy.example.internal:3128', NO_PROXY: 'localhost' }
    const config = launch(ambient)
    expect(config.env?.ANTHROPIC_CUSTOM_HEADERS).toBe('x-bf-vk: v1')
    expect(config.env?.ANTHROPIC_BASE_URL).toBe(BASE_URL)
    expect(settingsEnv(config).ANTHROPIC_BASE_URL).toBe(BASE_URL)
    for (const name of TRANSPORT_PIN_ENV) {
      const expected = (ambient as Record<string, string>)[name] ?? ''
      expect({ name, env: config.env?.[name], flag: settingsEnv(config)[name] }).toEqual({ name, env: expected, flag: expected })
    }
    expect(config.env).not.toHaveProperty('ANTHROPIC_AUTH_TOKEN')
    expect(settingsEnv(config)).not.toHaveProperty('ANTHROPIC_AUTH_TOKEN')
  })

  test('HC7: token + headers compose both; ANTHROPIC_AUTH_TOKEN as today; settings carry neither value', () => {
    writeProviders({ relay: relay({ 'x-bf-vk': 'RELAY_VK' }, { authTokenEnv: 'RELAY_TOKEN' }) })
    const config = launch({ RELAY_VK: 'v1', RELAY_TOKEN: 'tok-1' })
    expect(config.env?.ANTHROPIC_CUSTOM_HEADERS).toBe('x-bf-vk: v1')
    expect(config.env?.ANTHROPIC_AUTH_TOKEN).toBe('tok-1')
    expect(config.env?.ANTHROPIC_API_KEY).toBe('')
    expect(JSON.stringify(config.settings)).not.toMatch(/v1|tok-1/)
    expect(config.env).not.toHaveProperty('RELAY_TOKEN')
    expect(config.env).not.toHaveProperty('RELAY_VK')
  })

  test('HC8: a credentialed launch without headers blanks an ambient ANTHROPIC_CUSTOM_HEADERS in the child env only (OD-H1 a)', () => {
    writeProviders({ relay: relay(undefined, { authTokenEnv: 'RELAY_TOKEN' }) })
    const config = launch({ RELAY_TOKEN: 'tok-1', ANTHROPIC_CUSTOM_HEADERS: 'x-ambient: amb' })
    expect(config.env?.ANTHROPIC_CUSTOM_HEADERS).toBe('')
    expect(JSON.stringify(config)).not.toContain('amb')
    expect(settingsEnv(config)).not.toHaveProperty('ANTHROPIC_CUSTOM_HEADERS')
    expect(config.env?.ANTHROPIC_AUTH_TOKEN).toBe('tok-1')
  })

  test('HC8 boundary: default and named noncredentialed launches keep an ambient ANTHROPIC_CUSTOM_HEADERS (W1)', () => {
    writeProviders({ relay: relay(undefined), zai: { env: { ANTHROPIC_BASE_URL: BASE_URL }, models: { glm: { model: 'opus' } } } })
    for (const id of ['default', 'glm']) {
      const config = resolveClaudeProfile(id, { ANTHROPIC_CUSTOM_HEADERS: 'x-ambient: amb' }, { homeDir: home }) as ClaudeLaunchConfiguration
      expect({ id, value: config.env?.ANTHROPIC_CUSTOM_HEADERS }).toEqual({ id, value: 'x-ambient: amb' })
    }
  })

  test('HC8 with headers: the composed value replaces an ambient one', () => {
    writeProviders({ relay: relay({ 'x-bf-vk': 'RELAY_VK' }) })
    const config = launch({ RELAY_VK: 'v1', ANTHROPIC_CUSTOM_HEADERS: 'x-ambient: amb' })
    expect(config.env?.ANTHROPIC_CUSTOM_HEADERS).toBe('x-bf-vk: v1')
  })

  test('HC9: a binding variable that is also a launch-env store entry composes through the binding and is inert under its own name (W7)', () => {
    writeProviders({ relay: relay({ 'x-bf-vk': 'RELAY_VK' }) })
    const config = launch({ RELAY_VK: 'store-v1' }, new Set(['RELAY_VK']))
    expect(config.env?.ANTHROPIC_CUSTOM_HEADERS).toBe('x-bf-vk: store-v1')
    expect(config.env).not.toHaveProperty('RELAY_VK')
  })

  test('a registered ANTHROPIC_CUSTOM_HEADERS refuses every launch that would write it: composed or the HC8 blank', () => {
    const other = { label: 'O', env: { ANTHROPIC_BASE_URL: BASE_URL }, headers: { 'x-o': 'ANTHROPIC_CUSTOM_HEADERS' }, models: { 'other-m': { model: 'opus' } } }
    writeProviders({ relay: relay({ 'x-bf-vk': 'RELAY_VK' }), other })
    expect(() => launch({ RELAY_VK: 'v1' })).toThrow(/ANTHROPIC_CUSTOM_HEADERS/)
    writeProviders({ relay: relay(undefined, { authTokenEnv: 'RELAY_TOKEN' }), other })
    expect(() => launch({ RELAY_TOKEN: 'tok-1' })).toThrow(/ANTHROPIC_CUSTOM_HEADERS/)
    // Bindings that all resolve empty write nothing, so nothing collides.
    writeProviders({ relay: relay({ 'x-bf-vk': 'RELAY_VK' }), other })
    expect(launch({}).env).not.toHaveProperty('ANTHROPIC_CUSTOM_HEADERS')
  })

  test('a headers-only launch refuses a non-empty store-sourced transport value before either layer gets the pins; a blank one pins empty', () => {
    writeProviders({ relay: relay({ 'x-bf-vk': 'RELAY_VK' }) })
    expect(() => launch({ RELAY_VK: 'v1', HTTPS_PROXY: 'http://zq:zq@proxy.example.internal:3128' }, new Set(['HTTPS_PROXY']))).toThrow(/HTTPS_PROXY/)
    const config = launch({ RELAY_VK: 'v1', HTTPS_PROXY: '' }, new Set(['HTTPS_PROXY']))
    expect({ env: config.env?.HTTPS_PROXY, flag: settingsEnv(config).HTTPS_PROXY }).toEqual({ env: '', flag: '' })
  })
})

/** mulberry32: a tiny seeded PRNG (no new dependency). */
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

describe('PH1 — header values never leave the composed variable', () => {
  const CASES = 200
  test('PH1: seeded bindings and sentinels never appear in settings.env, a log line, a route body, or another env name (200 cases, seed 0x91)', async () => {
    const random = rng(0x91)
    const lines: string[] = []
    const capture = (...args: unknown[]) => { lines.push(args.map(arg => typeof arg === 'string' ? arg : JSON.stringify(arg)).join(' ')) }
    const spies = [
      ...(['debug', 'info', 'warn', 'error'] as const).map(level => spyOn(logger, level).mockImplementation(capture)),
      ...(['log', 'info', 'warn', 'error', 'debug'] as const).map(level => spyOn(console, level).mockImplementation(capture)),
    ]
    process.env.HOME = home
    try {
      for (let i = 0; i < propertyCases(CASES); i++) {
        lines.length = 0
        const count = 1 + Math.floor(random() * 3)
        const bindings: Record<string, string> = {}
        const env: Record<string, string> = {}
        const sentinels: string[] = []
        for (let b = 0; b < count; b++) {
          const variable = `PH1_VAR_${i}_${b}`
          bindings[`x-h${b}-${i}`] = variable
          const sentinel = `ph1-sentinel-${i}-${b}-${Math.floor(random() * 1e9)}`
          // Some cases carry a line break, refusing the launch.
          const broken = random() < 0.15
          env[variable] = broken ? `${sentinel}\n` : sentinel
          sentinels.push(sentinel)
        }
        const withToken = random() < 0.5
        // Some token cases share a header's variable as authTokenEnv: the
        // catalog rejects the file, so the value composes under no name.
        const shared = withToken && random() < 0.3
        const tokenEnv = shared ? Object.values(bindings)[0]! : 'PH1_TOKEN'
        if (withToken && !shared) env.PH1_TOKEN = `ph1-token-${i}`
        writeProviders({ relay: relay(bindings, withToken ? { authTokenEnv: tokenEnv } : {}) })
        let config: ClaudeLaunchConfiguration | undefined
        let refusal = ''
        try {
          config = launch(env)
        } catch (error) {
          refusal = error instanceof Error ? `${error.name} ${error.message} ${error.stack ?? ''}` : String(error)
        }
        const body = await (await createClaudeProfileRoutes().request('/')).text()
        const outside = [
          JSON.stringify(config?.settings ?? {}), refusal, body, ...lines,
          JSON.stringify(Object.entries(config?.env ?? {}).filter(([name]) => name !== 'ANTHROPIC_CUSTOM_HEADERS')),
        ].join('\n')
        for (const sentinel of sentinels) expect({ i, leaked: outside.includes(sentinel) }).toEqual({ i, leaked: false })
        if (shared) expect({ i, launched: config !== undefined }).toEqual({ i, launched: false })
        if (config) {
          for (const [name, variable] of Object.entries(bindings)) {
            if (!env[variable]!.includes('\n')) expect(config.env?.ANTHROPIC_CUSTOM_HEADERS).toContain(`${name}: ${env[variable]}`)
          }
        }
      }
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
  })
})
