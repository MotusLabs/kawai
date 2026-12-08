// dataHomeCompleteness.test.ts - The completeness test over the axes of
// rename-agentboard-to-kawai tables X and H (task 3.6): explicit mode ×
// target kind × prior existence × `initDatabase` outcome × the 12 default-home
// states (record absent/valid/unparseable × `kawai.db` × legacy database),
// unreachable alias tuples excluded, plus default mode × the 12 states. Every
// reachable tuple maps to its row: explicit mode runs no migration step (the
// probe, lock, backup, and moves throw if touched), leaves the home exactly as
// it was, and then `initDatabase` opens, creates, or fails at the target as
// today with every entry outside the target's footprint unchanged; default
// mode gives the H row the table names for the state.
import { afterEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { initDatabase } from '../db'
import type { Migration } from '../dbSafety/migrations'
import { resolveDataHomeUncached, type DataHomeRow, type ResolveOptions } from '../dbSafety/dataHomeResolve'
import { crashAfter, seedLegacyHome, tempHome, tree } from './helpers/dataHomeFixture'
import { propertyCases } from './helpers/propertyCases'
import { TEMPLATE_ENV } from './helpers/testDatabase'

const CASES = 120
const homes: string[] = []

afterEach(() => {
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true })
})

type RecordState = 'absent' | 'valid' | 'unparseable'
interface HomeState { record: RecordState; kawai: boolean; legacy: boolean }
type Kind = 'custom' | 'alias-kawai' | 'alias-legacy' | 'alias-record' | 'memory'
interface Tuple { kind: Kind; present: boolean; outcome: 'returns' | 'throws'; state: HomeState }

const STATES: HomeState[] = (['absent', 'valid', 'unparseable'] as const).flatMap((record) =>
  [true, false].flatMap((kawai) => [true, false].map((legacy) => ({ record, kawai, legacy }))))

/** Whether a tuple can exist: an alias's presence is the default-home state's, and a record's bytes are no database. */
function reachable(tuple: Tuple): boolean {
  const { kind, present, outcome, state } = tuple
  if (kind === 'alias-kawai' && present !== state.kawai) return false
  if (kind === 'alias-legacy' && present !== state.legacy) return false
  if (kind === 'alias-record' && present !== (state.record !== 'absent')) return false
  if (kind === 'alias-record' && present && outcome === 'returns') return false
  if (kind === 'memory' && !present) return false
  // An absent alias sits in the home's own directory, which every state can create in: it cannot throw.
  if (kind.startsWith('alias-') && !present && outcome === 'throws') return false
  // A present alias of a default database is the state's own file: it throws only as damaged bytes, set below.
  return true
}

const TUPLES: Tuple[] = (['custom', 'alias-kawai', 'alias-legacy', 'alias-record', 'memory'] as const).flatMap((kind) =>
  [true, false].flatMap((present) => (['returns', 'throws'] as const).flatMap((outcome) =>
    STATES.map((state) => ({ kind, present, outcome, state })))))
  .filter(reachable)

/** A database file that opens (the run's migrated template) or one that does not (`throws`). */
function databaseFile(file: string, opens: boolean): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  if (opens) fs.copyFileSync(process.env[TEMPLATE_ENV]!, file)
  else fs.writeFileSync(file, 'these bytes are not a database')
}

/** Seed a home in `state`; a default database the tuple's target aliases opens or not per the outcome. */
function seedState(home: string, state: HomeState, damaged: 'kawai' | 'legacy' | null): void {
  if (state.legacy || state.record !== 'absent') seedLegacyHome(home)
  else fs.mkdirSync(path.join(home, '.kawai'), { recursive: true })
  if (state.record !== 'absent') {
    const crashed = crashAfter(home, 0)
    if (state.record === 'unparseable') fs.writeFileSync(crashed.record, '{"version":1,')
  }
  const legacyDb = path.join(home, '.agentboard', 'agentboard.db')
  if (!state.legacy) fs.rmSync(legacyDb, { force: true })
  else if (damaged === 'legacy') fs.writeFileSync(legacyDb, 'these bytes are not a database')
  if (state.kawai) databaseFile(path.join(home, '.kawai', 'kawai.db'), damaged !== 'kawai')
}

const untouchable = (what: string) => () => { throw new Error(`explicit mode must not reach the migration's ${what}`) }
const NO_MIGRATION: Omit<ResolveOptions, 'env' | 'homeDir'> = {
  probe: untouchable('probe'), lock: untouchable('lock'), backup: untouchable('backup'),
  ops: { rename: untouchable('rename'), fsyncDir: untouchable('fsync') },
}
const FAILING: Migration[] = [{ version: 1, name: 'completeness-fails', up: () => { throw new Error('injected migration failure') } }]

function defaultRow(state: HomeState): DataHomeRow {
  if (state.record === 'unparseable') return 'H14'
  if (state.record === 'valid') return state.kawai ? 'H12a' : state.legacy ? 'H13' : 'H15'
  return state.kawai ? 'H2' : state.legacy ? 'H8' : 'H3'
}

describe('completeness over the axes of tables X and H', () => {
  test('explicit mode × target kind × prior existence × initDatabase outcome × the 12 default-home states (120 reachable tuples)', () => {
    expect(TUPLES).toHaveLength(CASES)
    // Seeded order, so a reduced run still reaches every kind.
    const order = TUPLES.map((tuple, index) => ({ tuple, key: (index * 2654435761) % 4294967296 })).sort((a, b) => a.key - b.key)
    for (const { tuple } of order.slice(0, propertyCases(CASES))) {
      const home = tempHome(homes)
      const { kind, present, outcome, state } = tuple
      const damaged = outcome === 'throws' && present ? (kind === 'alias-kawai' ? 'kawai' : kind === 'alias-legacy' ? 'legacy' : null) : null
      seedState(home, state, damaged)
      const target = {
        custom: path.join(home, 'srv', 'board.db'),
        'alias-kawai': path.join(home, '.kawai', 'kawai.db'),
        'alias-legacy': path.join(home, '.agentboard', 'agentboard.db'),
        'alias-record': path.join(home, '.kawai', '.data-home-migration.json'),
        memory: ':memory:',
      }[kind]
      if (kind === 'custom' && present) databaseFile(target, outcome === 'returns')
      // An absent target that cannot be created: its parent is a regular file.
      const servedTarget = kind === 'custom' && !present && outcome === 'throws' ? path.join(home, 'plain-file', 'k.db') : target
      if (servedTarget !== target) fs.writeFileSync(path.join(home, 'plain-file'), 'x')
      const before = tree(home)

      const resolved = resolveDataHomeUncached({ env: { KAWAI_DB_PATH: servedTarget }, homeDir: home, ...NO_MIGRATION })
      const label = { kind, present, outcome, ...state }
      expect({ label, row: resolved.row, dbPath: resolved.dbPath, refusal: resolved.refusal }).toEqual({ label, row: 'X', dbPath: servedTarget, refusal: null })
      expect({ label, unchanged: JSON.stringify(tree(home)) === JSON.stringify(before) }).toEqual({ label, unchanged: true })

      let opened: 'returns' | 'throws' = 'returns'
      try {
        initDatabase({ path: servedTarget, ...(kind === 'memory' && outcome === 'throws' ? { migrations: FAILING } : {}) }).close()
      } catch {
        opened = 'throws'
      }
      expect({ label, opened }).toEqual({ label, opened: outcome })
      // Outside the target's footprint (the file, its journal, its backups, created parents) nothing changed.
      const footprint = servedTarget === ':memory:' ? [] : [path.relative(home, servedTarget), path.relative(home, path.join(path.dirname(servedTarget), 'backups'))]
      const after = tree(home)
      for (const file of Object.keys(before)) {
        if (footprint.some((prefix) => file.startsWith(prefix))) continue
        expect({ label, file, hash: after[file] }).toEqual({ label, file, hash: before[file] })
      }
    }
  }, 120_000) // the full 120 tuples take about 15 s alone and exceeded 20 s under a loaded 4-worker check

  test('default mode × the 12 default-home states: each state gives its H row', () => {
    for (const state of STATES) {
      const home = tempHome(homes)
      seedState(home, state, null)
      const resolved = resolveDataHomeUncached({ env: {}, homeDir: home, probe: () => ({ state: 'free', skipped: 0 }) })
      expect({ state, row: resolved.row }).toEqual({ state, row: defaultRow(state) })
      expect({ state, refused: resolved.refusal !== null }).toEqual({ state, refused: ['H12a', 'H14', 'H15'].includes(defaultRow(state)) })
    }
  })
})
