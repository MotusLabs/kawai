// relay-headers group 1 (design H1, H2, H4): table HP verbatim through the
// real resolveProfileCatalog over files on disk, and property PH6 — trust
// does not descend for `headers` — over seeded project-file positions.
// Named mutants: "accept `headers` in project files" fails HP2 and PH6;
// "case-sensitive collision check" fails HP4; "providerCredentialed ignores
// headers" fails HP7.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { resolveProfileCatalog } from '../chat/profileCatalog'
import { propertyCases } from './helpers/propertyCases'

let root: string
let home: string
let project: string

const BASE_URL = 'https://relay.example.internal/api'

function write(dir: string, name: 'providers.json' | 'profiles.json', json: unknown): string {
  const file = path.join(dir, '.kawai', name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(json))
  return file
}

/** A user-level relay provider with the given extra fields. */
function relay(extra: Record<string, unknown>, env: Record<string, string> = { ANTHROPIC_BASE_URL: BASE_URL }) {
  return { label: 'Relay', env, models: { 'relay-m': { label: 'Relay M', model: 'opus' } }, ...extra }
}

/** A plain user provider that must keep resolving whatever else fails. */
const plain = { label: 'Plain', models: { 'plain-m': { label: 'Plain M', model: 'sonnet' } } }

const ctx = () => ({ homeDir: home, projectPath: project })

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-relay-headers-parse-')))
  home = path.join(root, 'home')
  project = path.join(root, 'work', 'a', 'b', 'proj')
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(project, { recursive: true })
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

/** The single error naming `file`, asserted to name every one of `parts`. */
function errorFor(errors: string[], file: string, parts: string[]): string {
  const hits = errors.filter(error => error.startsWith(`${file}:`))
  expect(hits).toHaveLength(1)
  for (const part of parts) expect(hits[0]).toContain(part)
  return hits[0]!
}

describe('table HP — headers parse at the trusted tier only', () => {
  test('HP1: a user providers.json binding x-bf-vk is accepted and RELAY_VK registers', () => {
    write(home, 'providers.json', { relay: relay({ headers: { 'x-bf-vk': 'RELAY_VK' } }), plain })
    const catalog = resolveProfileCatalog(ctx())
    expect(catalog.errors).toEqual([])
    expect(catalog.profiles.get('relay-m')?.headers).toEqual({ 'x-bf-vk': 'RELAY_VK' })
    expect(catalog.credentialNames.has('RELAY_VK')).toBe(true)
  })

  // @covers: claude-session-profiles › A provider may bind custom headers to credential variables › A project file cannot bind headers
  test('HP2: a project .kawai/providers.json setting headers is rejected whole naming file and headers; the rest resolves', () => {
    write(home, 'providers.json', { plain })
    const file = write(project, 'providers.json', {
      other: { label: 'Other', models: { 'other-m': { model: 'opus' } } },
      bad: relay({ headers: { 'x-bf-vk': 'RELAY_VK' } }),
    })
    const catalog = resolveProfileCatalog(ctx())
    errorFor(catalog.errors, file, ['"headers"'])
    // Rejected whole: the file's other provider is absent too.
    expect(catalog.profiles.has('other-m')).toBe(false)
    expect(catalog.profiles.has('relay-m')).toBe(false)
    expect(catalog.profiles.has('plain-m')).toBe(true)
    expect(catalog.credentialNames.has('RELAY_VK')).toBe(false)
  })

  test('HP3: any profiles.json setting headers is rejected whole naming file and headers', () => {
    write(home, 'providers.json', { plain })
    for (const dir of [home, project]) {
      const file = write(dir, 'profiles.json', {
        keep: { label: 'Keep', model: 'opus' },
        bad: { label: 'Bad', model: 'opus', headers: { 'x-bf-vk': 'RELAY_VK' } },
      })
      const catalog = resolveProfileCatalog(ctx())
      errorFor(catalog.errors, file, ['"headers"'])
      expect(catalog.profiles.has('keep')).toBe(false)
      expect(catalog.profiles.has('bad')).toBe(false)
      expect(catalog.profiles.has('plain-m')).toBe(true)
      fs.rmSync(file)
    }
  })

  // @covers: claude-session-profiles › A provider may bind custom headers to credential variables › Case-insensitive collision is refused
  test('HP4: X-Bf-Vk and x-bf-vk in one provider are rejected naming the colliding header', () => {
    const file = write(home, 'providers.json', { relay: relay({ headers: { 'X-Bf-Vk': 'A', 'x-bf-vk': 'B' } }) })
    const catalog = resolveProfileCatalog(ctx())
    errorFor(catalog.errors, file, ['"headers"', 'x-bf-vk', 'X-Bf-Vk'])
    expect(catalog.profiles.has('relay-m')).toBe(false)
  })

  test('HP5: a lower-case variable relay_vk is rejected naming the field', () => {
    const file = write(home, 'providers.json', { relay: relay({ headers: { 'x-bf-vk': 'relay_vk' } }) })
    const catalog = resolveProfileCatalog(ctx())
    errorFor(catalog.errors, file, ['"headers"', 'x-bf-vk'])
    expect(catalog.profiles.has('relay-m')).toBe(false)
  })

  /** HP6's oracle for one invalid header name. */
  function rejectsHeaderName(name: string): void {
    const file = write(home, 'providers.json', { relay: relay({ headers: { [name]: 'RELAY_VK' } }) })
    const catalog = resolveProfileCatalog(ctx())
    errorFor(catalog.errors, file, ['"headers"', JSON.stringify(name)])
    expect(catalog.profiles.has('relay-m')).toBe(false)
  }
  test('HP6: a header name with a space is rejected naming the header', () => rejectsHeaderName('x bf vk'))
  test('HP6: a header name with a colon is rejected naming the header', () => rejectsHeaderName('x-bf:vk'))
  test('HP6: an empty header name is rejected naming the header', () => rejectsHeaderName(''))
  test('HP6: a header name with CRLF is rejected naming the header', () => rejectsHeaderName('x-bf-vk\r\nX-Evil'))

  // @covers: claude-session-profiles › A headers-only provider pins its route › Headers-only provider without a base URL
  test('HP7: a user provider with headers, no authTokenEnv and no base URL rejects its file whole naming the provider; another file still resolves', () => {
    const file = write(home, 'providers.json', { relay: relay({ headers: { 'x-bf-vk': 'RELAY_VK' } }, {}), plain })
    write(home, 'profiles.json', { other: { label: 'Other', model: 'haiku' } })
    const catalog = resolveProfileCatalog(ctx())
    errorFor(catalog.errors, file, ['provider "relay"', 'headers', 'ANTHROPIC_BASE_URL', 'the file is rejected'])
    expect(catalog.profiles.has('relay-m')).toBe(false)
    // The same file's sibling goes with it; the sibling file still resolves.
    expect(catalog.profiles.has('plain-m')).toBe(false)
    expect(catalog.profiles.has('other')).toBe(true)
    // Rejected, yet its variable stays registered (H2: parsed layers).
    expect(catalog.credentialNames.has('RELAY_VK')).toBe(true)
  })

  /** HP7's provider-level oracle: the binding is judged with or without models (review F6). */
  function headersOnlyNeedsTrustedRoute(models: Record<string, unknown>): void {
    const file = write(home, 'providers.json', { relay: { label: 'Relay', env: {}, models, headers: { 'x-review': 'RH_REVIEW_VK' } }, plain })
    const catalog = resolveProfileCatalog(ctx())
    errorFor(catalog.errors, file, ['provider "relay"', 'headers', 'ANTHROPIC_BASE_URL', 'the file is rejected'])
    expect(catalog.profiles.has('plain-m')).toBe(false)
    expect(catalog.credentialNames.has('RH_REVIEW_VK')).toBe(true)
    write(home, 'providers.json', { relay: { label: 'Relay', env: { ANTHROPIC_BASE_URL: BASE_URL }, models, headers: { 'x-review': 'RH_REVIEW_VK' } }, plain })
    const ok = resolveProfileCatalog(ctx())
    expect(ok.errors).toEqual([])
    expect(ok.profiles.has('plain-m')).toBe(true)
  }
  test('HP7: a headers-only provider with an empty models map and no base URL rejects its file whole; with a trusted base URL it resolves', () => headersOnlyNeedsTrustedRoute({}))
  test('HP7: a headers-only provider with one model and no base URL rejects its file whole; with a trusted base URL it resolves', () => headersOnlyNeedsTrustedRoute({ 'relay-m': { label: 'Relay M', model: 'opus' } }))

  test('a header variable that is also the provider\'s authTokenEnv rejects its file whole naming the header; another file still resolves', () => {
    const file = write(home, 'providers.json', { relay: relay({ authTokenEnv: 'RH_SHARED', headers: { 'x-review': 'RH_SHARED' } }), plain })
    write(home, 'profiles.json', { other: { label: 'Other', model: 'haiku' } })
    const catalog = resolveProfileCatalog(ctx())
    errorFor(catalog.errors, file, ['provider "relay"', '"x-review"', 'RH_SHARED', 'authTokenEnv', 'the file is rejected'])
    expect(catalog.profiles.has('relay-m')).toBe(false)
    expect(catalog.profiles.has('plain-m')).toBe(false)
    expect(catalog.profiles.has('other')).toBe(true)
    expect(catalog.credentialNames.has('RH_SHARED')).toBe(true)
    // Distinct variables compose as HC7 does.
    write(home, 'providers.json', { relay: relay({ authTokenEnv: 'RH_TOKEN', headers: { 'x-review': 'RH_SHARED' } }), plain })
    const ok = resolveProfileCatalog(ctx())
    expect(ok.errors).toEqual([])
    expect([ok.profiles.has('relay-m'), ok.profiles.has('plain-m')]).toEqual([true, true])
  })

  test('HP7: a base URL only a project file supplies does not satisfy a headers-only provider', () => {
    const file = write(home, 'providers.json', { relay: relay({ headers: { 'x-bf-vk': 'RELAY_VK' } }, {}) })
    write(project, 'providers.json', { relay: { env: { ANTHROPIC_BASE_URL: BASE_URL } } })
    const catalog = resolveProfileCatalog(ctx())
    expect(catalog.errors.some(error => error.startsWith(`${file}:`) && error.includes('provider "relay"'))).toBe(true)
    expect(catalog.profiles.has('relay-m')).toBe(false)
  })

  test('HP8: headers with executable is rejected in one file and across the two trusted files', () => {
    const file = write(home, 'providers.json', { relay: relay({ headers: { 'x-bf-vk': 'RELAY_VK' }, executable: '/opt/wrapper' }) })
    errorFor(resolveProfileCatalog(ctx()).errors, file, ['provider "relay"', 'headers', 'executable'])
    // The executable arriving through the sibling profiles.json entry.
    write(home, 'providers.json', { relay: relay({ headers: { 'x-bf-vk': 'RELAY_VK' } }) })
    write(home, 'profiles.json', { relay: { executable: '/opt/wrapper' } })
    const catalog = resolveProfileCatalog(ctx())
    expect(catalog.errors.some(error => error.includes('provider "relay"') && error.includes('headers') && error.includes('executable'))).toBe(true)
    expect(catalog.profiles.has('relay-m')).toBe(false)
  })

  test('HP9: catalog env setting ANTHROPIC_CUSTOM_HEADERS is rejected as today', () => {
    const file = write(home, 'providers.json', { relay: relay({}, { ANTHROPIC_BASE_URL: BASE_URL, ANTHROPIC_CUSTOM_HEADERS: 'x-bf-vk: v' }) })
    errorFor(resolveProfileCatalog(ctx()).errors, file, ['ANTHROPIC_CUSTOM_HEADERS', 'not profile-controlled'])
  })

  test('two bindings keep binding order and both variables register', () => {
    write(home, 'providers.json', { relay: relay({ headers: { 'x-bf-vk': 'RELAY_VK', 'x-team': 'RELAY_TEAM' } }) })
    const catalog = resolveProfileCatalog(ctx())
    expect(Object.entries(catalog.profiles.get('relay-m')?.headers ?? {})).toEqual([['x-bf-vk', 'RELAY_VK'], ['x-team', 'RELAY_TEAM']])
    expect([...catalog.credentialNames].sort()).toEqual(['RELAY_TEAM', 'RELAY_VK'])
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

describe('PH6 — trust does not descend for headers', () => {
  const CASES = 100
  test('PH6: a project file at any depth setting headers is rejected whole, named, and the rest resolves (100 cases, seed 0x4e6)', () => {
    const random = rng(0x4e6)
    const pick = <T,>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!
    // Project positions: the project dir and each ancestor up to the run root.
    const positions = [project, path.dirname(project), path.dirname(path.dirname(project)), path.join(root, 'work'), root]
    const headerValues: unknown[] = [{ 'x-bf-vk': 'RELAY_VK' }, {}, { 'X-A': 'A', 'x-b': 'B' }, 'not-a-map', { bad: 'lower' }]
    for (let i = 0; i < propertyCases(CASES); i++) {
      const dir = pick(positions)
      const format = pick(['providers.json', 'profiles.json'] as const)
      const headers = pick(headerValues)
      const withBaseUrl = random() < 0.5
      write(home, 'providers.json', { plain })
      // A sibling entry without headers in the same file: rejecting the file
      // removes it too, which dropping only the header entry would not.
      const content = format === 'providers.json'
        ? { [`p${i}`]: { label: 'P', headers, ...(withBaseUrl ? { env: { ANTHROPIC_BASE_URL: BASE_URL } } : {}), models: { [`p${i}-m`]: { model: 'opus' } } }, [`s${i}`]: { label: 'S', models: { [`s${i}-m`]: { model: 'haiku' } } } }
        : { [`p${i}-m`]: { label: 'P', model: 'opus', headers }, [`s${i}-m`]: { label: 'S', model: 'haiku' } }
      const file = write(dir, format, content)
      const catalog = resolveProfileCatalog(ctx())
      const named = catalog.errors.filter(error => error.startsWith(`${file}:`))
      expect({ i, dir, format, named: named.length, field: named[0]?.includes('"headers"') }).toEqual({ i, dir, format, named: 1, field: true })
      expect(catalog.profiles.has(`p${i}-m`)).toBe(false)
      expect({ i, sibling: catalog.profiles.has(`s${i}-m`) }).toEqual({ i, sibling: false })
      expect(catalog.profiles.has('plain-m')).toBe(true)
      expect(catalog.credentialNames.has('RELAY_VK')).toBe(false)
      fs.rmSync(file)
    }
  })
})
