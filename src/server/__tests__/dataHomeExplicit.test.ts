// dataHomeExplicit.test.ts - Explicit-mode witnesses W1–W13 of
// rename-agentboard-to-kawai (design tables X and W, task 3.5) through the
// production composition: a child process on a disposable HOME with only the
// row's database-path variables runs the startup module, the real
// `config.ts`, and `initDatabase` (fixtures/dataHomeProbe.ts). A non-blank
// path is served, created, or fails exactly as `initDatabase` does; no
// migration-owned effect occurs; the passive home P names the log and pid
// file; every pre-existing entry outside the target's footprint is unchanged.
import { afterEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { crashAfter, seedLegacyHome, tempHome, tree, kawaiRel } from './helpers/dataHomeFixture'
import { TEMPLATE_ENV } from './helpers/testDatabase'

const PROBE = path.join(import.meta.dir, 'fixtures', 'dataHomeProbe.ts')
const homes: string[] = []
const locked: string[] = []

afterEach(() => {
  for (const dir of locked.splice(0)) fs.chmodSync(dir, 0o700)
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true })
})

type Probe = { exit: number; json: Record<string, unknown>; stderr: string }

function open(home: string, vars: Record<string, string> = {}): Probe {
  const run = Bun.spawnSync([process.execPath, PROBE, 'open'], {
    env: { HOME: home, PATH: process.env.PATH ?? '', TMPDIR: process.env.TMPDIR ?? '/tmp', BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0', ...vars }, stdout: 'pipe', stderr: 'pipe',
  })
  const line = run.stdout.toString().split('\n').find((text) => text.startsWith('PROBE '))
  if (!line) throw new Error(`probe printed no result (exit ${run.exitCode}): ${run.stderr.toString()}`)
  return { exit: run.exitCode, json: JSON.parse(line.slice('PROBE '.length)) as Record<string, unknown>, stderr: run.stderr.toString() }
}

const at = (home: string, ...parts: string[]) => path.join(home, ...parts)
const RECORD = ['.kawai', '.data-home-migration.json'] as const

/** A database file with the current schema, never opened in this process. */
function existingDatabase(file: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.copyFileSync(process.env[TEMPLATE_ENV]!, file)
}

/** Every entry of `before` outside `footprint` (path prefixes, relative to the home) is unchanged. */
function expectUnchangedOutside(home: string, before: Record<string, string>, footprint: string[]): void {
  const after = tree(home)
  for (const file of Object.keys(before)) {
    if (footprint.some((prefix) => file === prefix || file.startsWith(`${prefix}`))) continue
    expect({ file, hash: after[file] }).toEqual({ file, hash: before[file] })
  }
}

/** Every path the run added, changed, or removed under the home, as `added <path>` etc., sorted. */
function changedPaths(before: Record<string, string>, after: Record<string, string>): string[] {
  const out: string[] = []
  for (const file of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (!(file in before)) out.push(`added ${file}`)
    else if (!(file in after)) out.push(`removed ${file}`)
    else if (before[file] !== after[file]) out.push(`changed ${file}`)
  }
  return out.sort()
}

/**
 * The changes an explicit open of `~/.kawai/kawai.db` may make, and no other:
 * the target itself and the backups `initDatabase` writes beside it (its
 * ordinary startup and pre-migration snapshots). Nothing is changed or removed.
 */
function expectOnlyTargetFootprint(changes: string[]): void {
  const backups = `${kawaiRel('backups')}/`
  const ordinary = /^kawai-\d{8}T\d{9}Z-(startup|pre-migration-\d+)\.db$/
  const outside = changes.filter((change) => {
    if (!change.startsWith('added ')) return true
    const file = change.slice('added '.length)
    return file !== kawaiRel('kawai.db') && !(file.startsWith(backups) && ordinary.test(file.slice(backups.length)))
  })
  expect(outside).toEqual([])
  expect(changes).toContain(`added ${kawaiRel('kawai.db')}`)
}

describe('explicit mode: witnesses W1–W13 through startup, config.ts, and initDatabase', () => {
  // @covers: runtime-naming › An explicit database path is used as given › An explicit path inside the Kawai home is honored
  test('W1: an alias of ~/.kawai/kawai.db beside a damaged record and the legacy home is created and served, the record untouched; later default starts refuse at H14, then serve H2', () => {
    const home = tempHome(homes)
    seedLegacyHome(home)
    fs.writeFileSync(at(home, ...RECORD), '{"version":1,')
    const before = tree(home)
    const target = at(home, '.kawai', 'kawai.db')
    const run = open(home, { KAWAI_DB_PATH: target })
    expect(run.json).toMatchObject({ row: 'X', mode: 'explicit', dir: at(home, '.agentboard'), dbPath: target, logFile: at(home, '.agentboard', 'agentboard.log'), opened: { ok: true } })
    const notes = (run.json.notes as string[]).join(' ')
    expect(notes).toContain('is unparseable')
    expect(notes).toContain(`the explicit database path ${target} is the Kawai default database's path`)
    expect(fs.existsSync(target)).toBe(true)
    // The target's footprint (kawai.db and its ordinary backups) is the whole changed-path set: record bytes and the legacy home are as they were.
    expectOnlyTargetFootprint(changedPaths(before, tree(home)))
    expect(open(home).json).toMatchObject({ row: 'H14', refusal: { when: 'early' } })
    fs.rmSync(at(home, ...RECORD))
    const legacyBefore = tree(at(home, '.agentboard'))
    expect(open(home).json).toMatchObject({ row: 'H2', dbPath: target, opened: { ok: true } })
    expect(tree(at(home, '.agentboard'))).toEqual(legacyBefore)
  })

  // @covers: runtime-naming › A damaged migration record stops startup › Readable record with both databases present
  test('W1b: as W1 with a valid record; a later default start refuses at H12a, keeping both databases and the record', () => {
    const home = tempHome(homes)
    seedLegacyHome(home)
    crashAfter(home, 0)
    const recordBytes = fs.readFileSync(at(home, ...RECORD))
    const target = at(home, '.kawai', 'kawai.db')
    const seeded = tree(home)
    expect(open(home, { KAWAI_DB_PATH: target }).json).toMatchObject({ row: 'X', dbPath: target, opened: { ok: true } })
    expectOnlyTargetFootprint(changedPaths(seeded, tree(home)))
    const before = tree(home)
    const later = open(home)
    expect(later.json).toMatchObject({ row: 'H12a', dbPath: null, refusal: { when: 'early' } })
    expect(tree(home)).toEqual(before)
    expect(fs.readFileSync(at(home, ...RECORD))).toEqual(recordBytes)
  })

  // @covers: runtime-naming › An explicit database path is used as given › A new explicit database path is created
  test('W2 and W4: an absent custom path is created; P is the legacy home beside a legacy database, else ~/.kawai, and nothing appears under ~/.kawai', () => {
    for (const legacy of [true, false]) {
      const home = tempHome(homes)
      if (legacy) seedLegacyHome(home)
      const before = tree(home)
      const target = at(home, 'custom', 'new', 'k.db')
      const run = open(home, { KAWAI_DB_PATH: target })
      const p = legacy ? at(home, '.agentboard') : at(home, '.kawai')
      expect({ legacy, json: run.json }).toMatchObject({ legacy, json: { row: 'X', dir: p, dbPath: target, dataDir: path.dirname(target), opened: { ok: true } } })
      expect(fs.existsSync(target)).toBe(true)
      expectUnchangedOutside(home, before, ['custom/'])
      expect(Object.keys(tree(home)).filter((file) => file.startsWith(kawaiRel('') + path.sep) && !(file in before))).toEqual([])
    }
  })

  // @covers: runtime-naming › An explicit database path is used as given › Explicit database path is honored
  test('W3: an existing override beside an unparseable record and kawai.db is served; P is ~/.kawai and the record bytes are identical', () => {
    const home = tempHome(homes)
    existingDatabase(at(home, '.kawai', 'kawai.db'))
    fs.writeFileSync(at(home, ...RECORD), 'not json')
    const target = at(home, 'srv', 'board.db')
    existingDatabase(target)
    const before = tree(home)
    expect(open(home, { KAWAI_DB_PATH: target }).json).toMatchObject({ row: 'X', dir: at(home, '.kawai'), dbPath: target, opened: { ok: true } })
    expectUnchangedOutside(home, before, ['srv/'])
  })

  test('W5: an absent custom path beside an unparseable or valid record and the legacy database runs no undo or roll-forward', () => {
    for (const record of ['unparseable', 'valid'] as const) {
      const home = tempHome(homes)
      seedLegacyHome(home)
      const crashed = crashAfter(home, record === 'valid' ? 2 : 0)
      if (record === 'unparseable') fs.writeFileSync(crashed.record, '{')
      const before = tree(home)
      const target = at(home, 'custom', 'k.db')
      expect({ record, json: open(home, { KAWAI_DB_PATH: target }).json }).toMatchObject({ record, json: { row: 'X', dbPath: target, opened: { ok: true } } })
      expectUnchangedOutside(home, before, ['custom/'])
    }
  })

  test('W6: an alias of the legacy database is served in place, with agentboard-stem backups in the legacy backups and no migration', () => {
    const home = tempHome(homes)
    seedLegacyHome(home)
    const target = at(home, '.agentboard', 'agentboard.db')
    const before = tree(home)
    const run = open(home, { KAWAI_DB_PATH: target })
    expect(run.json).toMatchObject({ row: 'X', dir: at(home, '.agentboard'), dbPath: target, opened: { ok: true } })
    expect((run.json.notes as string[]).join(' ')).toContain("the legacy database's path")
    expect(fs.existsSync(at(home, '.kawai', 'kawai.db'))).toBe(false)
    expect(fs.readdirSync(at(home, '.agentboard', 'backups')).some((name) => /^agentboard-.*-startup\.db$/.test(name))).toBe(true)
    expectUnchangedOutside(home, before, ['.agentboard/agentboard.db', '.agentboard/backups/'])
  })

  test('W7 and W12: :memory: beside H15\'s state does not refuse and keeps its stores under P; a failing in-memory migration fails as today and creates no file', () => {
    const home = tempHome(homes)
    seedLegacyHome(home)
    crashAfter(home, 0)
    fs.rmSync(at(home, '.agentboard', 'agentboard.db'))
    const before = tree(home)
    expect(open(home, { KAWAI_DB_PATH: ':memory:' }).json).toMatchObject({ row: 'X', dir: at(home, '.kawai'), dbPath: ':memory:', dataDir: at(home, '.kawai'), refusal: null, opened: { ok: true } })
    const failed = open(home, { KAWAI_DB_PATH: ':memory:', PROBE_FAIL_MIGRATION: '1' })
    expect(failed.json).toMatchObject({ row: 'X', opened: { ok: false } })
    expect(tree(home)).toEqual(before)
  })

  test('W8 and W9: an absent target under a regular file, and a target newer than the build, fail as initDatabase does and leave the home unchanged', () => {
    const home = tempHome(homes)
    seedLegacyHome(home)
    fs.writeFileSync(at(home, 'plain-file'), 'x')
    const newer = at(home, 'newer.db')
    existingDatabase(newer)
    const db = new Database(newer)
    const columns = db.prepare('PRAGMA table_info(schema_migrations)').all() as Array<{ name: string; type: string }>
    db.prepare(`INSERT INTO schema_migrations (${columns.map((c) => c.name).join(',')}) VALUES (${columns.map(() => '?').join(',')})`)
      .run(...columns.map((c) => (c.name === 'version' ? 9999 : /INT/i.test(c.type) ? 0 : 'from-a-newer-build')))
    db.close(true)
    const before = tree(home)
    const underFile = open(home, { KAWAI_DB_PATH: at(home, 'plain-file', 'k.db') })
    expect(underFile.json).toMatchObject({ row: 'X', opened: { ok: false } })
    const fromNewer = open(home, { KAWAI_DB_PATH: newer })
    expect(fromNewer.json).toMatchObject({ row: 'X', opened: { ok: false, kind: 'DatabaseStartupError' } })
    expect(tree(home)).toEqual(before)
  })

  test('W10 and W10b: a whitespace-only KAWAI_DB_PATH is default mode, and a legacy AGENTBOARD_DB_PATH beside it is not consulted', () => {
    const home = tempHome(homes)
    seedLegacyHome(home)
    const legacyTarget = at(home, 'legacy-var', 'x.db')
    const run = open(home, { KAWAI_DB_PATH: '  ', AGENTBOARD_DB_PATH: legacyTarget })
    expect(run.json).toMatchObject({ row: 'H8', mode: 'default', dbPath: at(home, '.kawai', 'kawai.db'), opened: { ok: true } })
    expect(fs.existsSync(legacyTarget)).toBe(false)
    const fresh = tempHome(homes)
    expect(open(fresh, { KAWAI_DB_PATH: '  ' }).json).toMatchObject({ row: 'H3', mode: 'default', dbPath: at(fresh, '.kawai', 'kawai.db') })
  })

  test('W11: an alias of the record path creates SQLite there as initDatabase does, reports the alias, and a later default start refuses at H14', () => {
    const home = tempHome(homes)
    seedLegacyHome(home)
    const target = at(home, ...RECORD)
    const run = open(home, { KAWAI_DB_PATH: target })
    expect(run.json).toMatchObject({ row: 'X', dbPath: target, opened: { ok: true } })
    expect((run.json.notes as string[]).join(' ')).toContain("the migration record's path")
    expect(fs.readFileSync(target).subarray(0, 15).toString()).toBe('SQLite format 3')
    expect(open(home).json).toMatchObject({ row: 'H14', refusal: { when: 'early' } })
  })

  test('W13: an existing override with the default-home presence checks unreadable serves the target; P falls back to ~/.kawai and is reported unknown', () => {
    const home = tempHome(homes)
    fs.mkdirSync(at(home, '.kawai'), { mode: 0o700 })
    const target = at(home, 'srv', 'board.db')
    existingDatabase(target)
    fs.chmodSync(at(home, '.kawai'), 0o000)
    locked.push(at(home, '.kawai'))
    const run = open(home, { KAWAI_DB_PATH: target })
    expect(run.json).toMatchObject({ row: 'X', dir: at(home, '.kawai'), unknown: true, dbPath: target, opened: { ok: true } })
    expect((run.json.notes as string[]).join(' ')).toContain('could not be inspected')
  })
})
