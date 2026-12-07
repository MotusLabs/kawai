// dataHomePlan.test.ts - The pure parts of the data-home resolver
// (rename-agentboard-to-kawai Decision 2, task 3.2): the migration plan from
// a listing, the mode selection (W10, W10b), and the read-only passive home P.
import { describe, expect, test } from 'bun:test'
import path from 'node:path'
import { kawaiRel } from './helpers/dataHomeFixture'
import { passiveHome, planDataHomeMigration, selectDataHomeMode, type MigrationListing } from '../dataHome'

const LEGACY = '/h/.agentboard'
const KAWAI = '/h/.kawai'

function listing(overrides: Partial<MigrationListing> = {}): MigrationListing {
  return {
    legacyDir: LEGACY,
    kawaiDir: KAWAI,
    legacyEntries: [
      'agentboard.db', 'agentboard.db-journal', 'agentboard.log', 'agentboard.log.1', 'agentboard.log.2.gz',
      'chat-wire', 'chat-workers', 'chat-tasks', 'chat-images', 'backups', 'tmux-server.pid', 'tls-cert.pem', 'tls-key.pem',
      'app', 'bin', 'launchd.out.log', 'launchd.err.log', 'notes.txt', 'credentials.json',
    ],
    legacyBackups: [
      'agentboard-20260101T000000000Z-pre-migration-2.db',
      'agentboard-20260101T000000001Z-startup.db.corrupt',
      'agentboard-20260101T000000002Z-interval.db.partial',
      'my-own-copy.db',
      'agentboard-manual.db',
    ],
    kawaiEntries: ['groups', 'teams.json', 'credentials.json', 'outbound.json', 'profiles.json', 'routing'],
    ...overrides,
  }
}

const rel = (moves: Array<{ from: string; to: string }>) =>
  moves.map((move) => [path.relative('/h', move.from), path.relative('/h', move.to)])

describe('planDataHomeMigration (task 3.2)', () => {
  // @covers: runtime-naming › Existing database backups keep their rotation and recovery role › Migration backups stay findable
  // @covers: runtime-naming › Existing database backups keep their rotation and recovery role › Owner files are untouched
  test('moves the allowlist in order, renames legacy-stem backups, and moves the database last', () => {
    const plan = planDataHomeMigration(listing())
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(rel(plan.moves)).toEqual([
      ['.agentboard/agentboard.log', kawaiRel('kawai.log')],
      ['.agentboard/agentboard.log.1', kawaiRel('kawai.log.1')],
      ['.agentboard/agentboard.log.2.gz', kawaiRel('kawai.log.2.gz')],
      ['.agentboard/chat-wire', kawaiRel('chat-wire')],
      ['.agentboard/chat-workers', kawaiRel('chat-workers')],
      ['.agentboard/chat-tasks', kawaiRel('chat-tasks')],
      ['.agentboard/chat-images', kawaiRel('chat-images')],
      ['.agentboard/tmux-server.pid', kawaiRel('tmux-server.pid')],
      ['.agentboard/tls-cert.pem', kawaiRel('tls-cert.pem')],
      ['.agentboard/tls-key.pem', kawaiRel('tls-key.pem')],
      ['.agentboard/backups', kawaiRel('backups')],
      // Inside the moved directory: each backup the module wrote, corrupt and partial included.
      [kawaiRel('backups/agentboard-20260101T000000000Z-pre-migration-2.db'), kawaiRel('backups/kawai-20260101T000000000Z-pre-migration-2.db')],
      [kawaiRel('backups/agentboard-20260101T000000001Z-startup.db.corrupt'), kawaiRel('backups/kawai-20260101T000000001Z-startup.db.corrupt')],
      [kawaiRel('backups/agentboard-20260101T000000002Z-interval.db.partial'), kawaiRel('backups/kawai-20260101T000000002Z-interval.db.partial')],
      // The journal immediately before its database, and the database last.
      ['.agentboard/agentboard.db-journal', kawaiRel('kawai.db-journal')],
      ['.agentboard/agentboard.db', kawaiRel('kawai.db')],
    ])
  })

  // @covers: runtime-naming › Legacy data directory is migrated on first start › Program files stay in place
  // @covers: runtime-naming › Legacy data directory is migrated on first start › Existing Kawai team files are kept
  test('program files, launchd logs, unknown entries, and existing Kawai files are never planned', () => {
    const plan = planDataHomeMigration(listing())
    if (!plan.ok) throw new Error('expected a plan')
    const touched = new Set(plan.moves.flatMap((move) => [move.from, move.to]).map((file) => path.relative('/h', file)))
    for (const kept of ['.agentboard/app', '.agentboard/bin', '.agentboard/launchd.out.log', '.agentboard/launchd.err.log', '.agentboard/notes.txt']) {
      expect({ kept, planned: touched.has(kept) }).toEqual({ kept, planned: false })
    }
    for (const name of ['groups', 'teams.json', 'credentials.json', 'outbound.json', 'profiles.json', 'routing']) {
      expect({ name, targeted: touched.has(kawaiRel(name)) }).toEqual({ name, targeted: false })
    }
    // Backups the module did not write keep their names (they move with the directory).
    expect([...touched].some((file) => file.includes('my-own-copy') || file.includes('agentboard-manual'))).toBe(false)
  })

  test('H7: an existing destination aborts the plan, naming it', () => {
    expect(planDataHomeMigration(listing({ kawaiEntries: ['teams.json', 'kawai.log'] }))).toEqual({ ok: false, conflict: '/h/.kawai/kawai.log' })
    expect(planDataHomeMigration(listing({ kawaiEntries: ['backups'] }))).toEqual({ ok: false, conflict: '/h/.kawai/backups' })
    expect(planDataHomeMigration(listing({ kawaiEntries: ['chat-wire'] }))).toEqual({ ok: false, conflict: '/h/.kawai/chat-wire' })
    expect(planDataHomeMigration(listing({
      legacyBackups: ['agentboard-20260101T000000000Z-startup.db', 'kawai-20260101T000000000Z-startup.db'],
    }))).toEqual({ ok: false, conflict: '/h/.kawai/backups/kawai-20260101T000000000Z-startup.db' })
  })

  test('a database without a journal, log, or backups plans just the database', () => {
    const plan = planDataHomeMigration(listing({ legacyEntries: ['agentboard.db', 'app'], legacyBackups: [] }))
    expect(plan.ok && rel(plan.moves)).toEqual([['.agentboard/agentboard.db', kawaiRel('kawai.db')]])
  })
})

describe('selectDataHomeMode (Decision 2 "Mode first")', () => {
  test('a non-blank setting is explicit, trimmed; unset or blank is default', () => {
    expect(selectDataHomeMode({ KAWAI_DB_PATH: ' /tmp/x/k.db ' })).toEqual({ kind: 'explicit', value: '/tmp/x/k.db' })
    expect(selectDataHomeMode({ KAWAI_DB_PATH: ':memory:' })).toEqual({ kind: 'explicit', value: ':memory:' })
    expect(selectDataHomeMode({ AGENTBOARD_DB_PATH: '/tmp/legacy.db' })).toEqual({ kind: 'explicit', value: '/tmp/legacy.db' })
    expect(selectDataHomeMode({})).toEqual({ kind: 'default' })
  })

  test('W10: a whitespace-only KAWAI_DB_PATH is default mode', () => {
    expect(selectDataHomeMode({ KAWAI_DB_PATH: '   ' })).toEqual({ kind: 'default' })
  })

  test('W10b: a whitespace-only KAWAI_DB_PATH wins over AGENTBOARD_DB_PATH before the trim, so the legacy value is not consulted', () => {
    expect(selectDataHomeMode({ KAWAI_DB_PATH: '  ', AGENTBOARD_DB_PATH: '/tmp/x.db' })).toEqual({ kind: 'default' })
    // A literal empty new value still falls back (E6/E7's raw semantics).
    expect(selectDataHomeMode({ KAWAI_DB_PATH: '', AGENTBOARD_DB_PATH: '/tmp/x.db' })).toEqual({ kind: 'explicit', value: '/tmp/x.db' })
  })
})

describe('passiveHome P', () => {
  const exists = (present: string[]) => (file: string) => present.includes(file)
  test('kawai.db present gives ~/.kawai; else the legacy database gives ~/.agentboard; else ~/.kawai', () => {
    expect(passiveHome('/h', exists(['/h/.kawai/kawai.db', '/h/.agentboard/agentboard.db']))).toEqual({ dir: KAWAI, legacy: false, unknown: false })
    expect(passiveHome('/h', exists(['/h/.agentboard/agentboard.db']))).toEqual({ dir: LEGACY, legacy: true, unknown: false })
    expect(passiveHome('/h', exists([]))).toEqual({ dir: KAWAI, legacy: false, unknown: false })
  })

  test('W13: unreadable presence checks fall back to ~/.kawai and report unknown', () => {
    expect(passiveHome('/h', () => { throw new Error('EACCES') })).toEqual({ dir: KAWAI, legacy: false, unknown: true })
  })
})
