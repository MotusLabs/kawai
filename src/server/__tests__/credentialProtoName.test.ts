// refuse-proto-env-name (owner choice 2): the name table. __proto__,
// constructor, prototype, and a mixed-case legacy name run through every
// source that admits or composes an environment name, and each row asserts
// its refusal, skip, names-only log, or delivery. The refused row must never
// lose the name silently and its value must reach no refusal, log, or
// listing; the three admitted rows keep exactly what they had before (I2).
// The inherited-environment rows take a constructed env with own entries; the
// same two launch branches over a real inherited process.env run in
// credentialProtoNameInherited.test.ts, because a test process cannot put
// __proto__ into its own process.env. The client form's rows are in
// src/client/__tests__/chatProviderSettings.test.tsx (the client harness).
import { afterEach, beforeEach, describe, expect, spyOn, test, type Mock } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AgentRuntimeError } from '@motuslabs/agent-runtime'
import { resolveLaunch, type ResolvedLaunch } from '../../../packages/agent-runtime/src/process/launch'
import { spawnOwned, type OwnedProcess } from '../../../packages/agent-runtime/src/process/ownedProcess'
import { CredentialComposition } from '../chat/credentialComposition'
import { CHAT_PROVIDER_ENV_KEY, MIGRATION_STAMP_KEY, migrateLegacyProviderEnv } from '../chat/credentialMigration'
import { createCredentialStore, CredentialStoreError, type CredentialStore } from '../chat/credentialStore'
import { codexSpawnEnv } from '../chat/codexProfiles'
import { parseChatProviderEnv, validateChatProviderEnv, withoutCredentials } from '../chat/chatProviderEnv'
import type { SessionDatabase } from '../db'
import { freshTestDatabase } from './helpers/testDatabase'

const PROTO = '__proto__'
const PROTO_MESSAGE = 'launch.childEnv.__proto__ is refused: __proto__ is not a valid environment variable name'
const SEED_LINE = '[agentboard] Ignoring malformed AGENTBOARD_CHAT_ENV entry "__proto__": it is not a valid environment variable name.'
const CLAUDE_LINE = '[agentboard] Leaving __proto__ out of the launch environment: it is not a valid variable name.'
const CODEX_LINE = '[agentboard] Leaving __proto__ out of the Codex launch environment: it is not a valid variable name.'
/** A store a previous run left, a valid sibling beside the probe, and a registered name. */
const KEPT = 'Ok_Kept'
const SIBLING = 'Ok_Sibling'
const WITHHELD = new Set(['Ok_Withheld'])
const PRINT_ENV = 'process.stdout.write(JSON.stringify({ env: process.env }) + "\\n")'

type Row = Record<string, unknown>
type Probe = { name: string; value: string; refused: boolean }
const PROBES: Probe[] = [
  { name: PROTO, value: 'zq-value-proto', refused: true },
  { name: 'constructor', value: 'zq-value-constructor', refused: false },
  { name: 'prototype', value: 'zq-value-prototype', refused: false },
  { name: 'Mixed_Legacy_Name', value: 'zq-value-mixed', refused: false },
]

/** An object with own entries under computed keys: the literal `{ __proto__: … }` sets the prototype instead. */
const envOf = (...pairs: Array<[string, string]>): Record<string, string> => Object.fromEntries(pairs)
const entry = (value: string) => ({ kind: 'launch-env', value })
/** Own entries only, by descriptor: an inherited accessor (Object.prototype.constructor) never counts. */
const own = (object: object, name: string): unknown =>
  Object.hasOwn(object, name) ? Object.getOwnPropertyDescriptor(object, name)!.value : null
const ownEntries = (object: object): Row =>
  Object.fromEntries(Object.getOwnPropertyNames(object).sort().map(name => [name, own(object, name)]))
const pick = (object: object, ...names: string[]): Row => Object.fromEntries(names.map(name => [name, own(object, name)]))
const complete = (skipped: string[]): Row => ({ state: 'complete', text: null, skipped, ignored: [] })

/** How one call ended, without throwing: its value, a store refusal code, or the runtime error's category and message. */
type Ended = { returned: unknown } | { threw: string }
async function ended(run: () => unknown | Promise<unknown>): Promise<Ended> {
  try {
    return { returned: await run() }
  } catch (error) {
    if (error instanceof CredentialStoreError) return { threw: error.code }
    if (error instanceof AgentRuntimeError) return { threw: `${error.category}: ${error.message}` }
    throw error
  }
}

let root: string
let storePath: string
let db: SessionDatabase
let warn: Mock<typeof console.warn>
let retained: string[]
const spawned: OwnedProcess[] = []

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-proto-name-')))
  storePath = path.join(root, '.kawai', 'credentials.json')
  db = freshTestDatabase(path.join(root, 'test.db'))
  warn = spyOn(console, 'warn').mockImplementation(() => {})
  retained = []
})

afterEach(async () => {
  warn.mockRestore()
  for (const owned of spawned.splice(0)) await owned.terminate({ graceMs: 100, killMs: 2000 })
  db.close()
  fs.rmSync(root, { recursive: true, force: true })
})

const newStore = (): CredentialStore => createCredentialStore(storePath, {
  retainSecretNames: { retainSecretName: name => { retained.push(name) } },
})
/** A store holding KEPT, as a previous run left it; the registry calls of the probe start counting now. */
async function keptStore(): Promise<CredentialStore> {
  const store = newStore()
  expect(await store.set(KEPT, 'zq-kept', 'launch-env')).toEqual({ applied: true, durable: true })
  retained = []
  return store
}
const listed = (store: CredentialStore): string[] => store.list().entries.map(entry => entry.name).sort()
const warnLines = (): string[] => warn.mock.calls.map(call => call.join(' '))

/** A store row: how the call ended, the names listed after, whether the prior
 * bytes stand, and the registry calls it made. */
async function storeRow(store: CredentialStore, run: () => Promise<unknown>): Promise<Row> {
  const before = fs.readFileSync(storePath)
  const result = await ended(run)
  return { result, listed: listed(store), bytesStand: fs.readFileSync(storePath).equals(before), retained: [...retained] }
}

/** The delivery copy is typed with undefined allowed; every entry of the envs here is a string. */
const strings = (env: Record<string, string | undefined>): Record<string, string> =>
  Object.fromEntries(Object.entries(env).filter((pair): pair is [string, string] => typeof pair[1] === 'string'))
const launchInput = (childEnv: Record<string, string>) =>
  ({ cwd: root, childEnv, executablePath: process.execPath, homeDir: root, cacheDir: root, tempDir: root })

function readAll(stream: import('node:stream').Readable): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = ''
    stream.on('data', (chunk: Buffer) => { text += chunk.toString() })
    stream.on('end', () => resolve(text))
    stream.on('error', reject)
  })
}

/** A real child over one launch env: the refusal before any spawn, or the own
 * entries the child received and how it exited. */
async function child(childEnv: Record<string, string | undefined>, ...names: string[]): Promise<Row> {
  const resolved = await ended(() => resolveLaunch(launchInput(strings(childEnv))))
  if ('threw' in resolved) return resolved
  const owned = spawnOwned({ command: process.execPath, args: ['-e', PRINT_ENV], launch: resolved.returned as ResolvedLaunch, generation: 1 })
  spawned.push(owned)
  const text = await readAll(owned.stdout)
  const exit = await owned.leaderExit
  return { child: pick((JSON.parse(text) as { env: object }).env, ...names), exit: exit.kind === 'exited' ? exit.code : exit.kind }
}

/** The server environment a launch inherits: PATH, a valid sibling, a
 * registered name, and the probe's own entry. */
const inherited = (probe: Probe): Record<string, string> =>
  envOf(['PATH', '/usr/bin:/bin'], [SIBLING, 'zq-sibling'], ['Ok_Withheld', 'zq-withheld'], [probe.name, probe.value])
const siblingPair = (probe: Probe): Array<[string, string]> => [[SIBLING, 'zq-sibling'], [probe.name, probe.value]]

/** Both launch branches over the inherited env: what each hands the runtime as
 * childEnv — the Claude delivery copy, then the Codex spawn env. */
const branches = (probe: Probe) => {
  const env = inherited(probe)
  return { claude: withoutCredentials(env, WITHHELD), codex: codexSpawnEnv(env, '/srv/codex', WITHHELD) }
}

type Source = [label: string, run: (probe: Probe, kept: CredentialStore) => Promise<Row>]
const SOURCES: Source[] = [
  ['store set, launch-env', (p, store) => storeRow(store, () => store.set(p.name, p.value, 'launch-env'))],
  ['store set, secret-source', (p, store) => storeRow(store, () => store.set(p.name, p.value, 'secret-source'))],
  ['store reclassify, launch-env', (p, store) => storeRow(store, () => store.reclassify(p.name, 'launch-env'))],
  ['store reclassify, secret-source', (p, store) => storeRow(store, () => store.reclassify(p.name, 'secret-source'))],
  ['store import', (p, store) => storeRow(store, () => store.importLaunchEnv(envOf(...siblingPair(p))))],
  ['store document read', async (p) => {
    // A document a store cannot have written now (X3: nothing repairs it).
    const before = fs.readFileSync(storePath)
    fs.writeFileSync(storePath, JSON.stringify({ version: 1, entries: Object.fromEntries(siblingPair(p).map(([name, value]) => [name, entry(value)])) }))
    try {
      const fresh = newStore()
      return { status: fresh.status(), listed: listed(fresh) }
    } finally {
      fs.writeFileSync(storePath, before)
    }
  }],
  ['migration', async (p, store) => {
    db.deleteAppSetting(MIGRATION_STAMP_KEY)
    db.setAppSetting(CHAT_PROVIDER_ENV_KEY, JSON.stringify(envOf(...siblingPair(p))))
    const state = await migrateLegacyProviderEnv({ db, store })
    const composition = new CredentialComposition({ store, seed: {}, processEnv: () => ({}) })
    return { state, migration: composition.listing(new Set(), state).migration, listed: listed(store) }
  }],
  ['AGENTBOARD_CHAT_ENV', async (p) => ({
    env: ownEntries(parseChatProviderEnv(`${p.name}=${p.value};${SIBLING}=zq-sibling`)), warnings: warnLines(),
  })],
  ['server validator', async (p) => ({ verdict: validateChatProviderEnv(envOf([p.name, p.value])) })],
  ['inherited env, Claude delivery copy', async (p) => {
    // This branch alone runs, so the lines are its own.
    const claude = withoutCredentials(inherited(p), WITHHELD)
    return { delivered: ownEntries(claude), prototypeIntact: Object.getPrototypeOf(claude) === Object.prototype, warnings: warnLines() }
  }],
  ['inherited env, Codex spawn env', async (p) => {
    const codex = codexSpawnEnv(inherited(p), '/srv/codex', WITHHELD)
    return { delivered: ownEntries(codex), prototypeIntact: Object.getPrototypeOf(codex) === Object.prototype, warnings: warnLines() }
  }],
  ['launch resolution of each branch', async (p) => {
    const { claude, codex } = branches(p)
    return {
      claude: await ended(() => ownEntries(resolveLaunch(launchInput(strings(claude))).childEnv)),
      codex: await ended(() => ownEntries(resolveLaunch(launchInput(codex)).childEnv)),
    }
  }],
  ['real child through each branch', async (p) => {
    const { claude, codex } = branches(p)
    return { claude: await child(claude, SIBLING, p.name), codex: await child(codex, SIBLING, p.name) }
  }],
  ['resolveLaunch of a programmatic entry', async (p) => ({
    result: await ended(() => ownEntries(resolveLaunch(launchInput(envOf(['PATH', '/usr/bin:/bin'], ...siblingPair(p)))).childEnv)),
  })],
]

// What each source does with a probe. A refused probe (`__proto__`) is
// refused, skipped, or left out with one names-only line everywhere, and the
// two branches then launch without it; an admitted probe is stored and
// delivered as itself, and the catalog rule answers a secret-source request
// for a non-catalog name as it did before.
const PATH_PAIR: [string, string] = ['PATH', '/usr/bin:/bin']
const row = (...pairs: Array<[string, unknown]>): Row => Object.fromEntries(pairs)
const refusal = (code: string): Row => ({ threw: code })
const claudeDelivered = (p: Probe): Record<string, string> => envOf(PATH_PAIR, [SIBLING, 'zq-sibling'], ...(p.refused ? [] : [[p.name, p.value] as [string, string]]))
const codexDelivered = (p: Probe): Record<string, string> => envOf(PATH_PAIR, [SIBLING, 'zq-sibling'], ['CODEX_HOME', '/srv/codex'], ...(p.refused ? [] : [[p.name, p.value] as [string, string]]))
const delivery = (delivered: Record<string, string>, line: string, p: Probe): Row =>
  ({ delivered: ownEntries(delivered), prototypeIntact: true, warnings: p.refused ? [line] : [] })
const keptAnd = (...names: string[]): string[] => [KEPT, ...names].sort()

const EXPECTED: Record<string, (p: Probe) => Row> = {
  'store set, launch-env': p => (p.refused
    ? { result: refusal('invalid-name'), listed: [KEPT], bytesStand: true, retained: [] }
    : { result: { returned: { applied: true, durable: true } }, listed: keptAnd(p.name), bytesStand: false, retained: [] }),
  'store set, secret-source': p => ({ result: refusal(p.refused ? 'invalid-name' : 'name-not-catalog'), listed: [KEPT], bytesStand: true, retained: [] }),
  'store reclassify, launch-env': p => (p.refused
    ? { result: refusal('invalid-name'), listed: [KEPT], bytesStand: true, retained: [] }
    : { result: { returned: { applied: false, durable: false } }, listed: [KEPT], bytesStand: true, retained: [] }),
  'store reclassify, secret-source': p => ({ result: refusal(p.refused ? 'invalid-name' : 'name-not-catalog'), listed: [KEPT], bytesStand: true, retained: [] }),
  'store import': p => (p.refused
    ? { result: refusal('invalid-name'), listed: [KEPT], bytesStand: true, retained: [] }
    : { result: { returned: { applied: true, durable: true, skipped: [] } }, listed: keptAnd(SIBLING, p.name), bytesStand: false, retained: [] }),
  'store document read': p => (p.refused
    ? { status: { ok: false, reason: 'malformed' }, listed: [] }
    : { status: { ok: true }, listed: [SIBLING, p.name].sort() }),
  migration: p => {
    const skipped = p.refused ? [p.name] : []
    return { state: complete(skipped), migration: complete(skipped), listed: keptAnd(...(p.refused ? [SIBLING] : [SIBLING, p.name])) }
  },
  AGENTBOARD_CHAT_ENV: p => ({ env: envOf([SIBLING, 'zq-sibling'], ...(p.refused ? [] : [[p.name, p.value] as [string, string]])), warnings: p.refused ? [SEED_LINE] : [] }),
  'server validator': p => ({
    verdict: p.refused
      ? { ok: false, error: '"__proto__" is not a valid environment variable name.' }
      : { ok: true, env: envOf([p.name, p.value]) },
  }),
  'inherited env, Claude delivery copy': p => delivery(claudeDelivered(p), CLAUDE_LINE, p),
  'inherited env, Codex spawn env': p => delivery(codexDelivered(p), CODEX_LINE, p),
  'launch resolution of each branch': p => ({
    claude: { returned: ownEntries(claudeDelivered(p)) },
    codex: { returned: ownEntries(codexDelivered(p)) },
  }),
  'real child through each branch': p => {
    const received = p.refused
      ? { child: row([SIBLING, 'zq-sibling'], [PROTO, null]), exit: 0 }
      : { child: envOf(...siblingPair(p)), exit: 0 }
    return { claude: received, codex: received }
  },
  'resolveLaunch of a programmatic entry': p => ({
    result: p.refused ? refusal(`configuration: ${PROTO_MESSAGE}`) : { returned: ownEntries(envOf(PATH_PAIR, ...siblingPair(p))) },
  }),
}

/** One probe through every source. Each row starts from the same kept store
 * (the file removed and written again, so no earlier row's entry survives) and
 * from an empty log, and is compared whole; a failure names its row. */
async function runTable(probe: Probe): Promise<void> {
  for (const [label, run] of SOURCES) {
    warn.mockClear()
    fs.rmSync(storePath, { force: true })
    const at = `${probe.name} at "${label}"`
    let observed: Row
    try {
      observed = await run(probe, await keptStore())
      expect(observed).toEqual(EXPECTED[label]!(probe))
    } catch (error) {
      // A diff shows only the differing field and a thrown error only its own
      // line: name the row either way (the cause keeps the original stack).
      throw new Error(`${at}: ${(error as Error).message}`, { cause: error })
    }
    if (probe.refused) {
      // I1: the value appears in no refusal, skip, log, listing, or error.
      expect({ at, valueLeaked: JSON.stringify(observed).includes(probe.value) }).toEqual({ at, valueLeaked: false })
    }
  }
}

describe('refuse-proto-env-name: the name table', () => {
  test('every source has exactly one expectation row', () => {
    expect(Object.keys(EXPECTED)).toEqual(SOURCES.map(([label]) => label))
  })

  // @covers: provider-credentials › `__proto__` is not a credential or launch-env name › Store writes refuse `__proto__`
  // @covers: provider-credentials › `__proto__` is not a credential or launch-env name › Migration skips a legacy `__proto__` entry
  // @covers: provider-credentials › `__proto__` is not a credential or launch-env name › Environment sources leave `__proto__` out
  // @covers: provider-credentials › `__proto__` is not a credential or launch-env name › The runtime refuses a programmatic `__proto__`
  test('__proto__ is refused, skipped, or logged by name at every source, never dropped silently, and reaches no child', () => runTable(PROBES[0]!), 60_000)

  test('constructor keeps its admission and delivery at every source', () => runTable(PROBES[1]!), 60_000)

  test('prototype keeps its admission and delivery at every source', () => runTable(PROBES[2]!), 60_000)

  test('a mixed-case legacy name keeps its admission and delivery at every source', () => runTable(PROBES[3]!), 60_000)
})
