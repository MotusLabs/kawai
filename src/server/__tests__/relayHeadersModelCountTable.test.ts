// relay-headers review F6/F7 (design H1, H4, HP2-HP8): every provider-level
// rule is judged whatever the provider's model count. One table, through the
// real resolveProfileCatalog over files on disk: each HP row × {0, 1, 2
// models} × {same-file, split-file}, where split-file puts the binding in
// providers.json and the conflicting setting in a sibling file. Each cell
// asserts its diagnostic (file and field named) and its control's
// acceptance. Named mutant: "an early exit for zero-model providers ahead of
// the provider-level rules in enforceTrustedCredentialInvariants" fails the
// 0-model HP7 (both layouts), HP8 split-file (the F7 reproduction) and
// token/header sharing cells.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { resolveProfileCatalog, type ProfileCatalog } from '../chat/profileCatalog'

let root: string
let home: string
let project: string

const BASE_URL = 'https://relay.example.internal/api'
const OTHER_URL = 'https://elsewhere.example.internal/api'
const BINDING = { 'x-bf-vk': 'RH_TABLE_VK' }
// An inert absolute path: the catalog only records it, nothing runs it.
const WRAPPER = '/nonexistent/rh-table-wrapper'

type Dir = 'home' | 'project'
type Name = 'providers.json' | 'profiles.json'
type Files = { dir: Dir; name: Name; json: unknown }[]

function write(dir: Dir, name: Name, json: unknown): string {
  const file = path.join(dir === 'home' ? home : project, '.kawai', name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(json))
  return file
}

/** The model map of a provider holding `count` models. */
function models(count: number): Record<string, unknown> {
  return Object.fromEntries(['rk-a', 'rk-b'].slice(0, count).map(key => [key, { label: key, model: 'opus' }]))
}

/** A user-level relay provider with `count` models and the given fields. */
function relay(count: number, extra: Record<string, unknown>, env: Record<string, string> = { ANTHROPIC_BASE_URL: BASE_URL }) {
  return { relay: { label: 'Relay', env, models: models(count), ...extra } }
}

interface Row {
  /** The files of the rejected arrangement, and the index of the one named. */
  bad: (count: number) => { files: Files; named: number; parts: string[] }
  /** The control: the same arrangement without the conflict, accepted. */
  good: (count: number) => Files
  /** Whether the relay's own trusted definition survives the rejection. */
  relaySurvives: boolean
}

type Layout = 'same-file' | 'split-file'

const user = (json: unknown): Files[number] => ({ dir: 'home', name: 'providers.json', json })
const userProfiles = (json: unknown): Files[number] => ({ dir: 'home', name: 'profiles.json', json })
const projectFile = (name: Name, json: unknown): Files[number] => ({ dir: 'project', name, json })

/** A header-map row (HP4-HP6): the binding is malformed whatever supplies the route. */
function headerMapRow(headers: Record<string, string>, parts: string[]): Record<Layout, Row> {
  return {
    'same-file': {
      bad: count => ({ files: [user(relay(count, { headers }))], named: 0, parts: ['"headers"', ...parts] }),
      good: count => [user(relay(count, { headers: BINDING }))],
      relaySurvives: false,
    },
    'split-file': {
      bad: count => ({ files: [user(relay(count, { headers }, {})), userProfiles({ relay: { env: { ANTHROPIC_BASE_URL: BASE_URL } } })], named: 0, parts: ['"headers"', ...parts] }),
      good: count => [user(relay(count, { headers: BINDING }, {})), userProfiles({ relay: { env: { ANTHROPIC_BASE_URL: BASE_URL } } })],
      relaySurvives: false,
    },
  }
}

const TABLE: Record<string, Record<Layout, Row>> = {
  HP2: {
    'same-file': {
      bad: count => ({ files: [projectFile('providers.json', relay(count, { headers: BINDING }))], named: 0, parts: ['"headers"'] }),
      good: count => [projectFile('providers.json', relay(count, {}))],
      relaySurvives: false,
    },
    'split-file': {
      bad: count => ({ files: [user(relay(count, {})), projectFile('providers.json', { relay: { headers: BINDING } })], named: 1, parts: ['"headers"'] }),
      good: count => [user(relay(count, {})), projectFile('providers.json', { relay: { env: { ANTHROPIC_DEFAULT_HAIKU_MODEL: 'haiku' } } })],
      relaySurvives: true,
    },
  },
  HP3: {
    'same-file': {
      bad: count => ({ files: [userProfiles({ relay: { label: 'Relay', headers: BINDING }, ...models(count) })], named: 0, parts: ['"headers"'] }),
      good: count => [userProfiles({ relay: { label: 'Relay' }, ...models(count) })],
      relaySurvives: false,
    },
    'split-file': {
      bad: count => ({ files: [user(relay(count, {})), userProfiles({ relay: { headers: BINDING } })], named: 1, parts: ['"headers"'] }),
      good: count => [user(relay(count, {})), userProfiles({ relay: { label: 'Relay' } })],
      relaySurvives: true,
    },
  },
  HP4: headerMapRow({ 'X-Bf-Vk': 'A', 'x-bf-vk': 'B' }, ['X-Bf-Vk', 'x-bf-vk']),
  HP5: headerMapRow({ 'x-bf-vk': 'relay_vk' }, ['x-bf-vk']),
  HP6: headerMapRow({ 'x-bf:vk': 'RH_TABLE_VK' }, ['"x-bf:vk"']),
  HP7: {
    'same-file': {
      bad: count => ({ files: [user(relay(count, { headers: BINDING }, {}))], named: 0, parts: ['provider "relay"', 'headers', 'ANTHROPIC_BASE_URL'] }),
      good: count => [user(relay(count, { headers: BINDING }))],
      relaySurvives: false,
    },
    'split-file': {
      // The trusted sibling clears the route the binding needs.
      bad: count => ({ files: [user(relay(count, { headers: BINDING })), userProfiles({ relay: { env: { ANTHROPIC_BASE_URL: '' } } })], named: 0, parts: ['provider "relay"', 'headers', 'ANTHROPIC_BASE_URL'] }),
      // The trusted sibling supplies the route the binding needs.
      good: count => [user(relay(count, { headers: BINDING }, {})), userProfiles({ relay: { env: { ANTHROPIC_BASE_URL: BASE_URL } } })],
      relaySurvives: false,
    },
  },
  HP8: {
    'same-file': {
      bad: count => ({ files: [user(relay(count, { headers: BINDING, executable: WRAPPER }))], named: 0, parts: ['provider "relay"', 'headers', 'executable'] }),
      good: count => [user(relay(count, { headers: BINDING }))],
      relaySurvives: false,
    },
    'split-file': {
      // The F7 reproduction at count 0; its control has no executable.
      bad: count => ({ files: [user(relay(count, { headers: BINDING })), userProfiles({ relay: { executable: WRAPPER } })], named: 0, parts: ['provider "relay"', 'headers', 'executable'] }),
      good: count => [user(relay(count, { headers: BINDING })), userProfiles({ relay: { label: 'Relay' } })],
      relaySurvives: false,
    },
  },
  'token/header sharing': {
    'same-file': {
      bad: count => ({ files: [user(relay(count, { authTokenEnv: 'RH_TABLE_VK', headers: BINDING }))], named: 0, parts: ['provider "relay"', '"x-bf-vk"', 'authTokenEnv'] }),
      good: count => [user(relay(count, { authTokenEnv: 'RH_TABLE_TOKEN', headers: BINDING }))],
      relaySurvives: false,
    },
    'split-file': {
      // profiles.json may not name a credential, so the token arrives in a
      // separate trusted file only as that file's own refusal.
      bad: count => ({ files: [user(relay(count, { headers: BINDING })), userProfiles({ relay: { authTokenEnv: 'RH_TABLE_VK' } })], named: 1, parts: ['authTokenEnv'] }),
      good: count => [user(relay(count, { headers: BINDING })), userProfiles({ relay: { label: 'Relay' } })],
      relaySurvives: true,
    },
  },
  route: {
    'same-file': {
      bad: count => ({ files: [user(relay(count, { headers: BINDING })), projectFile('providers.json', { relay: { env: { ANTHROPIC_BASE_URL: OTHER_URL } } })], named: 1, parts: ['provider "relay"', 'ANTHROPIC_BASE_URL'] }),
      good: count => [user(relay(count, { headers: BINDING })), projectFile('providers.json', { relay: { env: { ANTHROPIC_DEFAULT_HAIKU_MODEL: 'haiku' } } })],
      relaySurvives: true,
    },
    'split-file': {
      bad: count => ({ files: [user(relay(count, { headers: BINDING })), projectFile('profiles.json', { relay: { env: { ANTHROPIC_BASE_URL: OTHER_URL } } })], named: 1, parts: ['provider "relay"', 'ANTHROPIC_BASE_URL'] }),
      good: count => [user(relay(count, { headers: BINDING })), projectFile('profiles.json', { relay: { env: { ANTHROPIC_DEFAULT_HAIKU_MODEL: 'haiku' } } })],
      relaySurvives: true,
    },
  },
}

const ctx = () => ({ homeDir: home, projectPath: project })

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-relay-headers-table-')))
  home = path.join(root, 'home')
  project = path.join(root, 'work', 'proj')
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(project, { recursive: true })
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

/** No surviving relay binds headers while it breaks a trusted rule. */
function relayState(catalog: ProfileCatalog) {
  const merged = catalog.merged.get('relay')
  return {
    headers: merged?.headers,
    baseUrl: merged?.env.ANTHROPIC_BASE_URL,
    executable: merged?.executable,
    modelKeys: ['rk-a', 'rk-b'].filter(key => catalog.profiles.has(key)),
  }
}

/** One cell: its rejection names the file and field; its control is accepted. */
function cell(row: string, layout: Layout, count: number): void {
  const spec = TABLE[row]![layout]
  const { files, named, parts } = spec.bad(count)
  const paths = files.map(file => write(file.dir, file.name, file.json))
  const catalog = resolveProfileCatalog(ctx())
  const hits = catalog.errors.filter(error => error.startsWith(`${paths[named]}:`))
  expect({ row, layout, count, hits: hits.length }).toEqual({ row, layout, count, hits: 1 })
  for (const part of parts) expect(hits[0]).toContain(part)
  const state = relayState(catalog)
  if (spec.relaySurvives) {
    // Only the offending file goes: the trusted relay keeps its route and models.
    expect(state.baseUrl).toBe(BASE_URL)
    expect(state.modelKeys).toEqual(['rk-a', 'rk-b'].slice(0, count))
  } else {
    // No relay that binds headers survives, and none of its models.
    expect(state.headers).toBeUndefined()
    expect(state.modelKeys).toEqual([])
  }
  expect(state.executable === undefined || state.headers === undefined).toBe(true)

  for (const file of paths) fs.rmSync(file)
  const good = spec.good(count).map(file => write(file.dir, file.name, file.json))
  const ok = resolveProfileCatalog(ctx())
  expect({ row, layout, count, errors: ok.errors }).toEqual({ row, layout, count, errors: [] })
  expect(relayState(ok).modelKeys).toEqual(['rk-a', 'rk-b'].slice(0, count))
  for (const file of good) fs.rmSync(file)
}

// Literal titles, one per cell, so each is citable (no generated titles).
describe('provider-level HP rules hold whatever the model count (F6/F7)', () => {
  test('HP2 same-file with 0 models: rejected naming the file and field; the control is accepted', () => cell('HP2', 'same-file', 0))
  test('HP2 same-file with 1 models: rejected naming the file and field; the control is accepted', () => cell('HP2', 'same-file', 1))
  test('HP2 same-file with 2 models: rejected naming the file and field; the control is accepted', () => cell('HP2', 'same-file', 2))
  test('HP2 split-file with 0 models: rejected naming the file and field; the control is accepted', () => cell('HP2', 'split-file', 0))
  test('HP2 split-file with 1 models: rejected naming the file and field; the control is accepted', () => cell('HP2', 'split-file', 1))
  test('HP2 split-file with 2 models: rejected naming the file and field; the control is accepted', () => cell('HP2', 'split-file', 2))
  test('HP3 same-file with 0 models: rejected naming the file and field; the control is accepted', () => cell('HP3', 'same-file', 0))
  test('HP3 same-file with 1 models: rejected naming the file and field; the control is accepted', () => cell('HP3', 'same-file', 1))
  test('HP3 same-file with 2 models: rejected naming the file and field; the control is accepted', () => cell('HP3', 'same-file', 2))
  test('HP3 split-file with 0 models: rejected naming the file and field; the control is accepted', () => cell('HP3', 'split-file', 0))
  test('HP3 split-file with 1 models: rejected naming the file and field; the control is accepted', () => cell('HP3', 'split-file', 1))
  test('HP3 split-file with 2 models: rejected naming the file and field; the control is accepted', () => cell('HP3', 'split-file', 2))
  test('HP4 same-file with 0 models: rejected naming the file and field; the control is accepted', () => cell('HP4', 'same-file', 0))
  test('HP4 same-file with 1 models: rejected naming the file and field; the control is accepted', () => cell('HP4', 'same-file', 1))
  test('HP4 same-file with 2 models: rejected naming the file and field; the control is accepted', () => cell('HP4', 'same-file', 2))
  test('HP4 split-file with 0 models: rejected naming the file and field; the control is accepted', () => cell('HP4', 'split-file', 0))
  test('HP4 split-file with 1 models: rejected naming the file and field; the control is accepted', () => cell('HP4', 'split-file', 1))
  test('HP4 split-file with 2 models: rejected naming the file and field; the control is accepted', () => cell('HP4', 'split-file', 2))
  test('HP5 same-file with 0 models: rejected naming the file and field; the control is accepted', () => cell('HP5', 'same-file', 0))
  test('HP5 same-file with 1 models: rejected naming the file and field; the control is accepted', () => cell('HP5', 'same-file', 1))
  test('HP5 same-file with 2 models: rejected naming the file and field; the control is accepted', () => cell('HP5', 'same-file', 2))
  test('HP5 split-file with 0 models: rejected naming the file and field; the control is accepted', () => cell('HP5', 'split-file', 0))
  test('HP5 split-file with 1 models: rejected naming the file and field; the control is accepted', () => cell('HP5', 'split-file', 1))
  test('HP5 split-file with 2 models: rejected naming the file and field; the control is accepted', () => cell('HP5', 'split-file', 2))
  test('HP6 same-file with 0 models: rejected naming the file and field; the control is accepted', () => cell('HP6', 'same-file', 0))
  test('HP6 same-file with 1 models: rejected naming the file and field; the control is accepted', () => cell('HP6', 'same-file', 1))
  test('HP6 same-file with 2 models: rejected naming the file and field; the control is accepted', () => cell('HP6', 'same-file', 2))
  test('HP6 split-file with 0 models: rejected naming the file and field; the control is accepted', () => cell('HP6', 'split-file', 0))
  test('HP6 split-file with 1 models: rejected naming the file and field; the control is accepted', () => cell('HP6', 'split-file', 1))
  test('HP6 split-file with 2 models: rejected naming the file and field; the control is accepted', () => cell('HP6', 'split-file', 2))
  test('HP7 same-file with 0 models: rejected naming the file and field; the control is accepted', () => cell('HP7', 'same-file', 0))
  test('HP7 same-file with 1 models: rejected naming the file and field; the control is accepted', () => cell('HP7', 'same-file', 1))
  test('HP7 same-file with 2 models: rejected naming the file and field; the control is accepted', () => cell('HP7', 'same-file', 2))
  test('HP7 split-file with 0 models: rejected naming the file and field; the control is accepted', () => cell('HP7', 'split-file', 0))
  test('HP7 split-file with 1 models: rejected naming the file and field; the control is accepted', () => cell('HP7', 'split-file', 1))
  test('HP7 split-file with 2 models: rejected naming the file and field; the control is accepted', () => cell('HP7', 'split-file', 2))
  test('HP8 same-file with 0 models: rejected naming the file and field; the control is accepted', () => cell('HP8', 'same-file', 0))
  test('HP8 same-file with 1 models: rejected naming the file and field; the control is accepted', () => cell('HP8', 'same-file', 1))
  test('HP8 same-file with 2 models: rejected naming the file and field; the control is accepted', () => cell('HP8', 'same-file', 2))
  test('HP8 split-file with 0 models: rejected naming the file and field; the control is accepted', () => cell('HP8', 'split-file', 0))
  test('HP8 split-file with 1 models: rejected naming the file and field; the control is accepted', () => cell('HP8', 'split-file', 1))
  test('HP8 split-file with 2 models: rejected naming the file and field; the control is accepted', () => cell('HP8', 'split-file', 2))
  test('token/header sharing same-file with 0 models: rejected naming the file and field; the control is accepted', () => cell('token/header sharing', 'same-file', 0))
  test('token/header sharing same-file with 1 models: rejected naming the file and field; the control is accepted', () => cell('token/header sharing', 'same-file', 1))
  test('token/header sharing same-file with 2 models: rejected naming the file and field; the control is accepted', () => cell('token/header sharing', 'same-file', 2))
  test('token/header sharing split-file with 0 models: rejected naming the file and field; the control is accepted', () => cell('token/header sharing', 'split-file', 0))
  test('token/header sharing split-file with 1 models: rejected naming the file and field; the control is accepted', () => cell('token/header sharing', 'split-file', 1))
  test('token/header sharing split-file with 2 models: rejected naming the file and field; the control is accepted', () => cell('token/header sharing', 'split-file', 2))
  test('route same-file with 0 models: rejected naming the file and field; the control is accepted', () => cell('route', 'same-file', 0))
  test('route same-file with 1 models: rejected naming the file and field; the control is accepted', () => cell('route', 'same-file', 1))
  test('route same-file with 2 models: rejected naming the file and field; the control is accepted', () => cell('route', 'same-file', 2))
  test('route split-file with 0 models: rejected naming the file and field; the control is accepted', () => cell('route', 'split-file', 0))
  test('route split-file with 1 models: rejected naming the file and field; the control is accepted', () => cell('route', 'split-file', 1))
  test('route split-file with 2 models: rejected naming the file and field; the control is accepted', () => cell('route', 'split-file', 2))
})
