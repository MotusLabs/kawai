// Setup write path table SW (relay-setup-flow design, group 1): the owned
// catalog-edit path validates through the production parser, refuses whole
// naming the field, reports a stale stamp as a conflict, previews what
// replace mode drops before the first user-level save, keeps values out of
// the catalog, and re-serializes other entries untouched. SW3's crash case
// runs in a child process killed between the temp write and the rename; the
// cross-process lock and the startup sweep use a dead child's pid as the
// orphan and a live `sleep` as a running holder.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { catalogEditStamp, clearOrphanLock, droppedIds, pidAlive, readEditState, saveProviderEntry, sweepCatalogTemps, type CatalogEditDeps } from '../chat/catalogEdit'
import { resolveProfileCatalog } from '../chat/profileCatalog'

let home: string
let writes: Array<[string, string]>
const providersFile = () => path.join(home, '.kawai', 'providers.json')

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-catalogedit-'))
  writes = []
})
afterEach(() => fs.rmSync(home, { recursive: true, force: true }))

const deps = (extra: Partial<CatalogEditDeps> = {}): CatalogEditDeps => ({
  ctx: { homeDir: home },
  setCredential: async (name, value) => { writes.push([name, value]) },
  ...extra,
})

/** A user-level file already exists, so no replace preview interferes. */
function seedUserFile(doc: Record<string, unknown> = { keep: { label: 'Keep', env: { ANTHROPIC_BASE_URL: 'https://keep.example.test' }, models: { 'keep-a': { model: 'a' } } } }): string {
  fs.mkdirSync(path.join(home, '.kawai'), { recursive: true })
  const text = `${JSON.stringify(doc, null, 2)}\n`
  fs.writeFileSync(providersFile(), text)
  return text
}

const edit = (extra: Record<string, unknown> = {}) => ({
  stamp: catalogEditStamp(home),
  providerId: 'relay',
  label: 'Relay',
  baseUrl: 'https://relay.example.test/anthropic',
  authTokenEnv: 'RELAY_TOKEN',
  headers: { 'x-bf-vk': 'RELAY_VK' },
  models: [{ key: 'relay-sonnet', label: 'Relay Sonnet', model: 'claude-sonnet-5-5' }],
  ...extra,
})

describe('table SW', () => {
  /** SW1: one invalid entry is refused whole, naming its field; the file is unchanged. */
  async function sw1Case(change: Record<string, unknown>, field: string) {
    const before = seedUserFile()
    const outcome = await saveProviderEntry(deps(), edit(change))
    expect(outcome).toMatchObject({ kind: 'refused', field })
    expect(fs.readFileSync(providersFile(), 'utf8')).toBe(before)
    expect(writes).toEqual([])
  }

  // @covers: provider-setup › The setup write path is safe under failure and concurrency › Invalid entry refuses whole
  test('SW1 malformed base URL: refused whole naming baseUrl; file bytes unchanged', () => sw1Case({ baseUrl: 'relay.example.test' }, 'baseUrl'))
  // @covers: provider-setup › The setup write path is safe under failure and concurrency › Invalid entry refuses whole
  test('SW1 base URL with credentials: refused whole naming baseUrl; file bytes unchanged', () => sw1Case({ baseUrl: 'https://u:p@relay.example.test' }, 'baseUrl'))
  // @covers: provider-setup › The setup write path is safe under failure and concurrency › Invalid entry refuses whole
  test('SW1 unknown request field: refused whole naming projectPath; file bytes unchanged', () => sw1Case({ projectPath: '/tmp/x' }, 'projectPath'))
  // @covers: provider-setup › The setup write path is safe under failure and concurrency › Invalid entry refuses whole
  test('SW1 executable placement: refused whole naming executable; file bytes unchanged', () => sw1Case({ executable: '/bin/sh' }, 'executable'))
  // @covers: provider-setup › The setup write path is safe under failure and concurrency › Invalid entry refuses whole
  test('SW1 unknown model field: refused whole naming models[0].env; file bytes unchanged', () => sw1Case({ models: [{ key: 'm', env: { X: '1' } }] }, 'models[0].env'))
  // @covers: provider-setup › The setup write path is safe under failure and concurrency › Invalid entry refuses whole
  test('SW1 token variable the parser refuses: refused whole naming authTokenEnv; file bytes unchanged', () => sw1Case({ authTokenEnv: 'lower_case' }, 'authTokenEnv'))
  // @covers: provider-setup › The setup write path is safe under failure and concurrency › Invalid entry refuses whole
  test('SW1 header variable the parser refuses: refused whole naming headers; file bytes unchanged', () => sw1Case({ headers: { 'x-vk': 'bad name' } }, 'headers'))
  // @covers: provider-setup › The setup write path is safe under failure and concurrency › Invalid entry refuses whole
  test('SW1 credential for an undeclared variable: refused whole naming credentials.OTHER; file bytes unchanged', () => sw1Case({ credentials: { OTHER: 'v' } }, 'credentials.OTHER'))

  // @covers: provider-setup › The setup write path is safe under failure and concurrency › A concurrent edit conflicts instead of overwriting
  test('SW2 two saves race on one stamp: the second conflicts with the current stamp; nothing partial lands', async () => {
    seedUserFile()
    const stamp = catalogEditStamp(home)
    const [first, second] = await Promise.all([
      saveProviderEntry(deps(), edit({ stamp, credentials: { RELAY_TOKEN: 'first-token' } })),
      saveProviderEntry(deps(), edit({ stamp, providerId: 'other', credentials: undefined, models: [{ key: 'other-a' }] })),
    ])
    expect(first.kind).toBe('saved')
    const current = catalogEditStamp(home)
    expect(second).toEqual({ kind: 'conflict', stamp: current, error: expect.any(String) })
    const doc = JSON.parse(fs.readFileSync(providersFile(), 'utf8'))
    expect(Object.keys(doc).sort()).toEqual(['keep', 'relay'])
    expect(writes).toEqual([['RELAY_TOKEN', 'first-token']])
  })

  test('SW2 a stale stamp after an outside edit conflicts and writes no credential', async () => {
    seedUserFile()
    const stale = catalogEditStamp(home)
    fs.writeFileSync(providersFile(), `${JSON.stringify({ outside: { models: { 'outside-a': {} } } }, null, 2)}\n`)
    const outcome = await saveProviderEntry(deps(), edit({ stamp: stale, credentials: { RELAY_TOKEN: 't' } }))
    expect(outcome).toMatchObject({ kind: 'conflict', stamp: catalogEditStamp(home) })
    expect(writes).toEqual([])
  })

  test('SW3 a crash between the temp write and the rename keeps the previous catalog; restart leaves no temp file', async () => {
    const before = seedUserFile()
    const script = `
      import { saveProviderEntry, catalogEditStamp } from ${JSON.stringify(path.resolve(import.meta.dir, '../chat/catalogEdit.ts'))}
      const home = process.argv[2]
      await saveProviderEntry({ ctx: { homeDir: home }, setCredential: async () => {}, beforeRename: () => process.kill(process.pid, 'SIGKILL') },
        { stamp: catalogEditStamp(home), providerId: 'relay', baseUrl: 'https://relay.example.test', models: [{ key: 'relay-a' }] })
    `
    const scriptFile = path.join(home, 'crash.ts')
    fs.writeFileSync(scriptFile, script)
    const child = Bun.spawnSync([process.execPath, scriptFile, home], { stdout: 'pipe', stderr: 'pipe' })
    expect(child.signalCode).toBe('SIGKILL')
    const stranded = fs.readdirSync(path.join(home, '.kawai')).filter(name => name.endsWith('.tmp'))
    expect(stranded).toHaveLength(1)
    // The previous catalog keeps serving.
    expect(fs.readFileSync(providersFile(), 'utf8')).toBe(before)
    expect(resolveProfileCatalog({ homeDir: home }).profiles.has('keep-a')).toBe(true)
    expect(resolveProfileCatalog({ homeDir: home }).profiles.has('relay-a')).toBe(false)
    // Restart: the startup sweep removes the stranded temp file.
    // The dead writer's lock is still there until the restart clears it.
    expect(fs.existsSync(lockFile())).toBe(true)
    expect(sweepCatalogTemps(home)).toEqual(stranded)
    expect(fs.readdirSync(path.join(home, '.kawai')).filter(name => name.endsWith('.tmp'))).toEqual([])
    expect(fs.existsSync(lockFile())).toBe(false)
  })

  test('SW3 a failed rename in-process removes its temp file and leaves the target unchanged', async () => {
    const before = seedUserFile()
    await expect(saveProviderEntry(deps({ beforeRename: () => { throw new Error('rename refused') } }), edit())).rejects.toThrow('rename refused')
    expect(fs.readFileSync(providersFile(), 'utf8')).toBe(before)
    expect(fs.readdirSync(path.join(home, '.kawai')).filter(name => name.endsWith('.tmp'))).toEqual([])
  })

  // @covers: provider-setup › Relay setup configures a provider in one flow › One-flow setup
  test('SW4 a token value and a header value land in the store only; the entry holds names', async () => {
    seedUserFile()
    const outcome = await saveProviderEntry(deps(), edit({ credentials: { RELAY_TOKEN: 'sk-secret-token-1', RELAY_VK: 'vk-secret-2' } }))
    expect(outcome.kind).toBe('saved')
    const text = fs.readFileSync(providersFile(), 'utf8')
    expect(text).not.toContain('sk-secret-token-1')
    expect(text).not.toContain('vk-secret-2')
    expect(JSON.parse(text).relay).toEqual({
      label: 'Relay',
      env: { ANTHROPIC_BASE_URL: 'https://relay.example.test/anthropic' },
      authTokenEnv: 'RELAY_TOKEN',
      headers: { 'x-bf-vk': 'RELAY_VK' },
      models: { 'relay-sonnet': { label: 'Relay Sonnet', model: 'claude-sonnet-5-5' } },
    })
    expect(writes.sort()).toEqual([['RELAY_TOKEN', 'sk-secret-token-1'], ['RELAY_VK', 'vk-secret-2']])
  })

  // @covers: provider-setup › The setup write path is safe under failure and concurrency › A first save states what replace mode drops
  test('SW5 the first save previews every shipped id that stops being offered; unconfirmed writes nothing', async () => {
    const shipped = [...resolveProfileCatalog({ homeDir: home }).providers.values()].flatMap(p => p.models)
    expect(shipped.length).toBeGreaterThan(3)
    const unconfirmed = await saveProviderEntry(deps(), edit({ credentials: { RELAY_TOKEN: 't' } }))
    expect(unconfirmed.kind).toBe('replace-preview')
    const dropped = (unconfirmed as { dropped: string[] }).dropped
    // `default` always stays offered (the synthetic bare-environment entry), so it never drops.
    for (const id of shipped.filter(id => id !== 'default')) expect(dropped).toContain(id)
    expect(dropped).not.toContain('default')
    expect(dropped).not.toContain('relay-sonnet')
    expect(fs.existsSync(providersFile())).toBe(false)
    expect(writes).toEqual([])
    // A partial confirmation is not a confirmation.
    const partial = await saveProviderEntry(deps(), edit({ confirmReplace: dropped.slice(1) }))
    expect(partial.kind).toBe('replace-preview')
    expect(fs.existsSync(providersFile())).toBe(false)
    // Confirmed: written, and replace is in effect in the editor state.
    const confirmed = await saveProviderEntry(deps(), edit({ confirmReplace: [...dropped].reverse(), credentials: { RELAY_TOKEN: 't' } }))
    expect(confirmed).toMatchObject({ kind: 'saved', replaceInEffect: true })
    expect(readEditState({ homeDir: home }).userLevel).toBe(true)
    const offered = resolveProfileCatalog({ homeDir: home }).profiles
    expect(offered.has('relay-sonnet')).toBe(true)
    for (const id of dropped) expect(offered.has(id)).toBe(false)
    expect(offered.has('default')).toBe(true)
  })

  test('SW5 a profiles.json-only user level is already replace mode: no preview', async () => {
    fs.mkdirSync(path.join(home, '.kawai'), { recursive: true })
    fs.writeFileSync(path.join(home, '.kawai', 'profiles.json'), '{}\n')
    const outcome = await saveProviderEntry(deps(), edit())
    expect(outcome.kind).toBe('saved')
  })

  test('SW5 droppedIds resolves through the production catalog', () => {
    const candidate = JSON.stringify({ claude: { models: { opus: { model: 'claude-opus-5-5' } } } })
    const dropped = droppedIds({ homeDir: home }, candidate)
    expect(dropped).not.toContain('opus')
    expect(dropped).toContain('sonnet')
  })

  test('SW6 a save into an existing user file changes only the edited entry', async () => {
    const doc = {
      keep: { label: 'Keep', family: 'claude', env: { ANTHROPIC_BASE_URL: 'https://keep.example.test', ANTHROPIC_MODEL: 'x' }, models: { 'keep-a': { model: 'a', family: 'claude' } } },
      relay: { label: 'Old', limitResetTimeZone: 'Asia/Shanghai', env: { ANTHROPIC_BASE_URL: 'https://old.example.test', ANTHROPIC_DEFAULT_SONNET_MODEL: 's' }, models: { 'relay-sonnet': { label: 'Old', family: 'claude' } } },
    }
    seedUserFile(doc)
    expect((await saveProviderEntry(deps(), edit())).kind).toBe('saved')
    const after = JSON.parse(fs.readFileSync(providersFile(), 'utf8'))
    expect(JSON.stringify(after.keep, null, 2)).toBe(JSON.stringify(doc.keep, null, 2))
    expect(Object.keys(after)).toEqual(['keep', 'relay'])
    // Overlay: fields the editor does not set stay on the edited entry.
    expect(after.relay.limitResetTimeZone).toBe('Asia/Shanghai')
    expect(after.relay.env.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe('s')
    expect(after.relay.models['relay-sonnet']).toEqual({ label: 'Relay Sonnet', family: 'claude', model: 'claude-sonnet-5-5' })
  })
})

const lockFile = () => path.join(home, '.kawai', '.providers.json.lock')

/** A pid that existed and is now dead (reaped), and a live holder. */
function deadPid(): number {
  const child = Bun.spawnSync(['true'])
  return child.pid
}

describe('I4 and cross-process recovery', () => {
  // @covers: provider-setup › The setup write path is safe under failure and concurrency › A later save names the ids it removes
  test('I4 a later save that removes a model key previews it and writes nothing unconfirmed', async () => {
    seedUserFile({ relay: { label: 'Relay', env: { ANTHROPIC_BASE_URL: 'https://relay.example.test' }, models: { 'relay-a': { model: 'a' }, 'relay-b': { model: 'b' } } } })
    const before = fs.readFileSync(providersFile(), 'utf8')
    const outcome = await saveProviderEntry(deps(), edit({ authTokenEnv: undefined, headers: undefined, models: [{ key: 'relay-a' }] }))
    expect(outcome).toMatchObject({ kind: 'replace-preview', dropped: ['relay-b'] })
    expect(fs.readFileSync(providersFile(), 'utf8')).toBe(before)
    const confirmed = await saveProviderEntry(deps(), edit({ authTokenEnv: undefined, headers: undefined, models: [{ key: 'relay-a' }], confirmReplace: ['relay-b'] }))
    expect(confirmed.kind).toBe('saved')
    expect(resolveProfileCatalog({ homeDir: home }).profiles.has('relay-b')).toBe(false)
  })

  test('I4 the sibling profiles.json counts: a Codex id it defines is not reported as dropped', () => {
    fs.mkdirSync(path.join(home, '.kawai'), { recursive: true })
    fs.writeFileSync(path.join(home, '.kawai', 'profiles.json'), JSON.stringify({ cx: { label: 'Codex', runtime: 'codex' } }))
    const candidate = JSON.stringify({ relay: { env: { ANTHROPIC_BASE_URL: 'https://relay.example.test' }, models: { 'relay-a': {} } } })
    expect(droppedIds({ homeDir: home }, candidate)).not.toContain('cx')
  })

  test('SW2 a lock held by a live process refuses the save as a conflict; nothing is written', async () => {
    const before = seedUserFile()
    const holder = Bun.spawn(['sleep', '30'])
    try {
      fs.writeFileSync(lockFile(), `${holder.pid}\n`)
      const outcome = await saveProviderEntry(deps(), edit({ credentials: { RELAY_TOKEN: 't' } }))
      expect(outcome.kind).toBe('conflict')
      expect(fs.readFileSync(providersFile(), 'utf8')).toBe(before)
      expect(writes).toEqual([])
      // A live holder's lock is never cleared.
      expect(clearOrphanLock(home)).toBe(false)
      expect(fs.existsSync(lockFile())).toBe(true)
    } finally {
      holder.kill()
    }
  })

  test('SW2 a lock whose holder died is an orphan: the save clears it and proceeds, then releases', async () => {
    seedUserFile()
    const pid = deadPid()
    expect(pidAlive(pid)).toBe(false)
    fs.writeFileSync(lockFile(), `${pid}\n`)
    const outcome = await saveProviderEntry(deps(), edit())
    expect(outcome.kind).toBe('saved')
    expect(fs.existsSync(lockFile())).toBe(false)
    expect(fs.readdirSync(path.join(home, '.kawai')).filter(name => name.startsWith('.providers.json.lock'))).toEqual([])
  })

  test('SW3 the startup sweep removes a dead writer temp and keeps a live writer temp', () => {
    seedUserFile()
    const dir = path.join(home, '.kawai')
    const holder = Bun.spawn(['sleep', '30'])
    try {
      const dead = `.providers.json.${deadPid()}.abcdef.tmp`
      const live = `.providers.json.${holder.pid}.abcdef.tmp`
      const staged = `.providers.json.lock.${deadPid()}.abcdef`
      for (const name of [dead, live, staged]) fs.writeFileSync(path.join(dir, name), '{}')
      expect(sweepCatalogTemps(home).sort()).toEqual([dead, staged].sort())
      expect(fs.existsSync(path.join(dir, live))).toBe(true)
    } finally {
      holder.kill()
    }
  })

  test('SW3 a refused credential import leaves the catalog and no temp file', async () => {
    const before = seedUserFile()
    const outcome = await saveProviderEntry(deps({ setCredential: async () => { throw new Error('store full') } }), edit({ credentials: { RELAY_TOKEN: 't' } }))
    expect(outcome).toMatchObject({ kind: 'refused', field: 'credentials.RELAY_TOKEN' })
    expect(fs.readFileSync(providersFile(), 'utf8')).toBe(before)
    expect(fs.readdirSync(path.join(home, '.kawai')).filter(name => name.startsWith('.providers.json.'))).toEqual([])
  })
})
