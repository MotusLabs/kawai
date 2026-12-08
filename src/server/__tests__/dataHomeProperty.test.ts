// dataHomeProperty.test.ts - Property PH of rename-agentboard-to-kawai
// (design "Property PH", task 3.6), default mode: for a seeded random legacy
// listing, a random Kawai team file set, a random failing move or none, and a
// process death at a random rename, fsync, or record boundary of the real
// resolver run, the next start (after an optional record corruption or
// database deletion) gives the reference model's row, and afterwards every
// allowlisted entry sits at exactly one of its two paths, on the side the
// served directory names, with nothing outside the allowlist changed. Death
// is modeled by a hard-linked image of the home taken just before the
// boundary's operation, so file identities (the record's dev/ino) survive.
import { afterEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { formatStamp } from '../dbSafety/backupFiles'
import { planDataHomeMigration, type PlannedMove } from '../dataHome'
import { readRecord, realMoveOps, type MoveOps } from '../dbSafety/dataHomeApply'
import { resolveDataHomeUncached, type DataHomeRow } from '../dbSafety/dataHomeResolve'
import { tempHome, tree, kawaiRel } from './helpers/dataHomeFixture'
import { propertyCases } from './helpers/propertyCases'

const SEED = 0x4b415733
const CASES = 200
const homes: string[] = []

afterEach(() => {
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true })
})

function rng(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const SIBLING_DIRS = ['chat-wire', 'chat-workers', 'chat-tasks', 'chat-images']
const SIBLING_FILES = ['tmux-server.pid', 'tls-cert.pem', 'tls-key.pem']
const UNKNOWN = ['notes.txt', 'app/bin/agentboard', 'bin/agentboard', 'launchd.out.log', 'launchd.err.log']
const TEAM = ['groups/lead.md', 'teams.json', 'credentials.json', 'providers.json']

function write(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}

/** Seed a random legacy home and team set; return the files outside the allowlist. */
function seedRandomHome(home: string, random: () => number): string[] {
  const legacy = path.join(home, '.agentboard')
  const kawai = path.join(home, '.kawai')
  const pick = (p: number) => random() < p
  fs.mkdirSync(legacy, { recursive: true })
  const db = new Database(path.join(legacy, 'agentboard.db'))
  db.exec('CREATE TABLE t (x INTEGER)')
  db.exec('INSERT INTO t VALUES (7)')
  db.close()
  if (pick(0.3)) write(path.join(legacy, 'agentboard.db-journal'), '')
  write(path.join(legacy, 'agentboard.log'), 'log\n')
  for (let i = 1; i <= Math.floor(random() * 3); i += 1) write(path.join(legacy, `agentboard.log.${i}`), `log ${i}\n`)
  for (const dir of SIBLING_DIRS) if (pick(0.6)) write(path.join(legacy, dir, 'entry.json'), dir)
  for (const file of SIBLING_FILES) if (pick(0.4)) write(path.join(legacy, file), file)
  if (pick(0.7)) {
    write(path.join(legacy, 'backups', 'owner-copy.db'), 'owner')
    for (let i = 0; i < Math.floor(random() * 3); i += 1) {
      const stem = pick(0.7) ? 'agentboard' : 'kawai'
      const reason = pick(0.5) ? 'startup' : 'interval'
      // Disjoint days per stem: a same-named pair is the planner's H7 conflict, seeded separately.
      write(path.join(legacy, 'backups', `${stem}-${formatStamp(Date.UTC(2026, 0, (stem === 'kawai' ? 10 : 1) + Math.floor(random() * 4)))}-${reason}.db`), `${stem} ${i}`)
    }
  }
  const outside: string[] = []
  for (const file of UNKNOWN) if (pick(0.4)) { write(path.join(legacy, file), file); outside.push(path.join('.agentboard', file)) }
  fs.mkdirSync(kawai, { recursive: true })
  for (const file of TEAM) if (pick(0.6)) { write(path.join(kawai, file), file); outside.push(kawaiRel(file)) }
  // A rare conflicting destination (H7).
  if (pick(0.05)) { write(path.join(kawai, 'chat-wire', 'other.json'), 'other'); outside.push(kawaiRel('chat-wire', 'other.json')) }
  return outside
}

/** Each allowlisted entry's legacy and Kawai paths, relative to the home. */
function entryPaths(home: string): Array<{ legacy: string; kawai: string }> {
  const legacyDir = path.join(home, '.agentboard')
  const kawaiDir = path.join(home, '.kawai')
  const legacyBackups = fs.existsSync(path.join(legacyDir, 'backups')) ? fs.readdirSync(path.join(legacyDir, 'backups')) : []
  const plan = planDataHomeMigration({ legacyDir, kawaiDir, legacyEntries: fs.readdirSync(legacyDir), legacyBackups, kawaiEntries: [] })
  if (!plan.ok) throw new Error(plan.conflict)
  const rel = (file: string) => path.relative(home, file)
  const entries = plan.moves
    .filter((move) => path.basename(move.from) !== 'backups' && path.dirname(move.from) === legacyDir)
    .map((move) => ({ legacy: rel(move.from), kawai: rel(move.to) }))
  const renamed = new Map(plan.moves.filter((move) => path.dirname(move.from) !== legacyDir).map((move) => [path.basename(move.from), path.basename(move.to)]))
  for (const name of legacyBackups) entries.push({ legacy: path.join('.agentboard', 'backups', name), kawai: kawaiRel('backups', renamed.get(name) ?? name) })
  return entries
}

/** Ops that take a hard-linked image of the home just before operation number `crashAt`. */
function imagingOps(home: string, image: string, crashAt: number, failTo: string | null): { ops: MoveOps; taken: () => boolean } {
  let calls = 0
  let taken = false
  const boundary = () => {
    if (calls++ === crashAt) {
      const copy = Bun.spawnSync(['cp', '-al', home, image])
      if (copy.exitCode !== 0) throw new Error(`cp -al failed: ${copy.stderr.toString()}`)
      taken = true
    }
  }
  return {
    taken: () => taken,
    ops: {
      rename(from, to) {
        boundary()
        if (to === failTo) throw Object.assign(new Error('EXDEV: injected'), { code: 'EXDEV' })
        realMoveOps.rename(from, to)
      },
      fsyncDir(dir) {
        boundary()
        realMoveOps.fsyncDir(dir)
      },
    },
  }
}

/** The reference model: the row a start on `home` gives (tables H and X, default mode). */
function modelRow(home: string): DataHomeRow | 'H7|H8' {
  const kawaiDb = path.join(home, '.kawai', 'kawai.db')
  const legacyDb = path.join(home, '.agentboard', 'agentboard.db')
  const read = readRecord(path.join(home, '.kawai', '.data-home-migration.json'))
  if (read.kind === 'unparseable') return 'H14'
  if (read.kind === 'valid') {
    const record = read.record
    if (fs.existsSync(kawaiDb)) {
      const stat = fs.statSync(kawaiDb)
      const placed = stat.ino === record.identity.ino && stat.dev === record.identity.dev && !fs.existsSync(legacyDb) &&
        record.moves.every((move: PlannedMove) => fs.existsSync(move.to) && !fs.existsSync(move.from))
      return placed ? 'H12' : 'H12a'
    }
    return fs.existsSync(legacyDb) ? 'H13' : 'H15'
  }
  if (fs.existsSync(kawaiDb)) return 'H2'
  return fs.existsSync(legacyDb) ? 'H7|H8' : 'H3'
}

describe('property PH: no loss, single location (default mode)', () => {
  // @covers: runtime-naming › A data migration that cannot complete leaves the legacy data usable › A crash mid-migration recovers at the next start
  test('PH: a death at any rename or record boundary, then a restart, keeps every entry at one path (seed 0x4b415733, 200 cases)', () => {
    const total = propertyCases(CASES)
    const seen = new Set<string>()
    for (let index = 0; index < total; index += 1) {
      const random = rng(SEED + index)
      const home = tempHome(homes)
      const snapshot = `${home}-image`
      homes.push(snapshot, `${home}-ran`)
      const outside = seedRandomHome(home, random)
      const entries = entryPaths(home)
      const originalIno = fs.statSync(path.join(home, '.agentboard', 'agentboard.db')).ino
      const before = tree(home)
      const crashAt = Math.floor(random() * 30)
      const failing = random() < 0.3 ? entries[Math.floor(random() * entries.length)]! : null
      const { ops, taken } = imagingOps(home, snapshot, crashAt, failing ? path.join(home, failing.kawai) : null)
      resolveDataHomeUncached({ env: {}, homeDir: home, probe: () => ({ state: 'free', skipped: 0 }), ops })
      if (!taken()) Bun.spawnSync(['cp', '-al', home, snapshot])
      // The record names absolute paths, so the dead process's image restarts at the home's own path.
      fs.renameSync(home, `${home}-ran`)
      fs.renameSync(snapshot, home)
      const image = home

      // The restart, after an optional corruption of the record or deletion of a database.
      const record = path.join(image, '.kawai', '.data-home-migration.json')
      const fault = random()
      let deleted = false
      if (fault < 0.1 && fs.existsSync(record)) fs.writeFileSync(record, '{"version":1,')
      else if (fault < 0.2) {
        for (const db of [path.join(image, '.kawai', 'kawai.db'), path.join(image, '.agentboard', 'agentboard.db')]) {
          if (fs.existsSync(db)) { fs.rmSync(db); deleted = true; break }
        }
      }
      const expected = modelRow(image)
      const imageBefore = tree(image)
      const resolved = resolveDataHomeUncached({ env: {}, homeDir: image, probe: () => ({ state: 'free', skipped: 0 }) })
      const label = { index, crashAt, failing: failing?.legacy ?? null, fault: Number(fault.toFixed(2)), expected }
      seen.add(`${expected}->${resolved.row}`)
      if (expected === 'H7|H8') expect({ ...label, row: resolved.row }).toEqual({ ...label, row: resolved.row === 'H7' ? 'H7' : 'H8' })
      else expect({ ...label, row: resolved.row }).toEqual({ ...label, row: expected })

      if (resolved.refusal) {
        // Early refusals move nothing and create no database.
        expect({ ...label, when: resolved.refusal.when, unchanged: JSON.stringify(tree(image)) === JSON.stringify(imageBefore) }).toEqual({ ...label, when: 'early', unchanged: true })
        continue
      }
      if (resolved.row === 'H3') {
        // A fresh start (after an external deletion) creates nothing and moves nothing.
        expect({ ...label, unchanged: JSON.stringify(tree(image)) === JSON.stringify(imageBefore) }).toEqual({ ...label, unchanged: true })
        continue
      }
      const served = resolved.dbPath!
      expect({ ...label, ino: fs.statSync(served).ino }).toEqual({ ...label, ino: originalIno })
      const side = resolved.legacy ? 'legacy' : 'kawai'
      for (const entry of entries) {
        if (deleted && /\.db(-journal)?$/.test(entry.legacy) && !entry.legacy.includes('backups')) continue
        // A destination that existed before the run (H7's conflict) is the team's, not the entry's.
        if (outside.some((file) => file.startsWith(`${entry.kawai}${path.sep}`))) continue
        const at = { legacy: fs.existsSync(path.join(image, entry.legacy)), kawai: fs.existsSync(path.join(image, entry.kawai)) }
        expect({ ...label, entry: entry.legacy, at }).toEqual({ ...label, entry: entry.legacy, at: { legacy: side === 'legacy', kawai: side === 'kawai' } })
      }
      const after = tree(image)
      for (const file of outside) expect({ ...label, file, hash: after[file] }).toEqual({ ...label, file, hash: before[file] })
    }
    // The seeds reach the roll-forward, the roll-back, and a fresh migration.
    if (total === CASES) for (const reached of ['H12->H12', 'H13->H13', 'H7|H8->H8']) expect([...seen]).toContain(reached)
  }, 180_000) // 200 cases take about 9 s alone and 25 s at 50 cases under a loaded 4-worker check
})
