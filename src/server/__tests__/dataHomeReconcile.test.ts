// dataHomeReconcile.test.ts - The data-home resolver's startup reconciliation
// (rename-agentboard-to-kawai Decision 2 step 6, task 3.6): rows H12, H12a,
// H13, H13a, H14 (with H14a), and H15 on disposable homes left as a process
// killed mid-apply leaves them, with the real record, backup, and renames.
// Every refusal is early: nothing moves, no database is created, and the
// message names the record, both databases with presence, and the backups.
import { afterEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { resolveDataHomeUncached, type ResolveOptions } from '../dbSafety/dataHomeResolve'
import { takeExclusiveLock } from '../dbSafety/dataHomeGuard'
import { crashAfter, readRows, seedLegacyHome, tempHome, tree } from './helpers/dataHomeFixture'

const homes: string[] = []

afterEach(() => {
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true })
})

const free: Pick<ResolveOptions, 'probe'> = { probe: () => ({ state: 'free', skipped: 0 }) }
const held: Pick<ResolveOptions, 'probe'> = { probe: () => ({ state: 'held', pids: [4242], skipped: 0 }) }

function layout(home: string) {
  return {
    kawaiDb: path.join(home, '.kawai', 'kawai.db'),
    legacyDb: path.join(home, '.agentboard', 'agentboard.db'),
    record: path.join(home, '.kawai', '.data-home-migration.json'),
  }
}

/** Every legacy data entry the plan names sits at exactly one of its two paths. */
function expectSingleLocation(moves: ReadonlyArray<{ from: string; to: string }>): void {
  for (const move of moves) expect({ move, at: [fs.existsSync(move.from), fs.existsSync(move.to)].filter(Boolean).length }).toEqual({ move, at: 1 })
}

describe('startup reconciliation H12–H15', () => {
  // @covers: runtime-naming › A data migration that cannot complete leaves the legacy data usable › A crash mid-migration recovers at the next start
  test('H12: a crash after the database move rolls forward, removes the record, and serves the moved rows', () => {
    const home = tempHome(homes)
    seedLegacyHome(home)
    const { kawaiDb, legacyDb, record } = layout(home)
    const rows = readRows(legacyDb)
    const crashed = crashAfter(home, Number.MAX_SAFE_INTEGER)
    const resolved = resolveDataHomeUncached({ env: {}, homeDir: home, ...held })
    expect([resolved.row, resolved.dbPath, resolved.refusal]).toEqual(['H12', kawaiDb, null])
    expect(resolved.notes).toEqual(['completed interrupted data-home migration'])
    expect(fs.existsSync(record)).toBe(false)
    expect(readRows(kawaiDb)).toEqual(rows)
    expectSingleLocation(crashed.moves)
  })

  // @covers: runtime-naming › A data migration that cannot complete leaves the legacy data usable › A crash mid-migration recovers at the next start
  test('H13: a crash before the database move puts the moved entries back under the lock and migrates again', () => {
    for (const k of [1, 3]) {
      const home = tempHome(homes)
      seedLegacyHome(home)
      const { kawaiDb, legacyDb, record } = layout(home)
      const rows = readRows(legacyDb)
      const crashed = crashAfter(home, k)
      let lockedAt = -1
      const resolved = resolveDataHomeUncached({
        env: {}, homeDir: home, ...free,
        lock: (file) => {
          // The guard and lock come before the first inverse move: nothing is back yet.
          lockedAt = crashed.moves.filter((move) => fs.existsSync(move.to)).length
          return takeExclusiveLock(file)
        },
      })
      expect({ k, lockedAt }).toEqual({ k, lockedAt: k })
      expect({ k, row: resolved.row, dbPath: resolved.dbPath }).toEqual({ k, row: 'H13', dbPath: kawaiDb })
      expect(resolved.notes.slice(0, 2)).toEqual(['rolled back interrupted data-home migration', 're-run: H8'])
      expect(fs.existsSync(record)).toBe(false)
      expect(readRows(kawaiDb)).toEqual(rows)
      expectSingleLocation(crashed.moves)
    }
  })

  test('H13: an entry present at both paths is left and reported, the record stays, and the legacy home is served', () => {
    const home = tempHome(homes)
    seedLegacyHome(home)
    const { legacyDb, record } = layout(home)
    const crashed = crashAfter(home, 2)
    const twice = crashed.moves[0]!
    fs.mkdirSync(path.dirname(twice.from), { recursive: true })
    fs.writeFileSync(twice.from, 'recreated meanwhile')
    const resolved = resolveDataHomeUncached({ env: {}, homeDir: home, ...free })
    expect([resolved.row, resolved.dbPath, resolved.refusal]).toEqual(['H13', legacyDb, null])
    expect(resolved.notes.join(' ')).toContain(`left at both paths: ${twice.from} and ${twice.to}`)
    expect(fs.existsSync(record)).toBe(true)
    expect(fs.existsSync(crashed.moves[1]!.from)).toBe(true)
    expect(fs.existsSync(crashed.moves[1]!.to)).toBe(false)
  })

  test('H13a: a held or uninspectable legacy database serves it when nothing moved, and refuses early when something did', () => {
    for (const probe of [held.probe!, () => ({ state: 'unavailable' as const, why: 'EACCES' })]) {
      const nothingMoved = tempHome(homes)
      seedLegacyHome(nothingMoved)
      crashAfter(nothingMoved, 0)
      const served = resolveDataHomeUncached({ env: {}, homeDir: nothingMoved, probe })
      expect([served.row, served.dbPath, served.refusal]).toEqual(['H13a', layout(nothingMoved).legacyDb, null])
      expect(fs.existsSync(layout(nothingMoved).record)).toBe(false)

      const someMoved = tempHome(homes)
      seedLegacyHome(someMoved)
      const crashed = crashAfter(someMoved, 2)
      const before = tree(someMoved)
      const refused = resolveDataHomeUncached({ env: {}, homeDir: someMoved, probe })
      expect([refused.row, refused.dbPath, refused.refusal?.when]).toEqual(['H13a', null, 'early'])
      expect(refused.refusal!.message).toContain(crashed.moves[1]!.to)
      expect(refused.refusal!.message).toContain(crashed.backup)
      expect(tree(someMoved)).toEqual(before)
    }
  })

  // @covers: runtime-naming › A damaged migration record stops startup › Readable record with both databases present
  test('H12a: a valid record with kawai.db present but placement unproven refuses early and keeps both databases and the record', () => {
    const cases: Array<[string, (home: string) => void]> = [
      ['both databases present', (home) => { crashAfter(home, 0); fs.writeFileSync(layout(home).kawaiDb, '') }],
      ['identity mismatch', (home) => {
        crashAfter(home, Number.MAX_SAFE_INTEGER)
        const { kawaiDb } = layout(home)
        fs.copyFileSync(kawaiDb, `${kawaiDb}.copy`)
        fs.renameSync(`${kawaiDb}.copy`, kawaiDb)
      }],
      ['a recorded move not at its destination', (home) => {
        const crashed = crashAfter(home, Number.MAX_SAFE_INTEGER)
        fs.renameSync(crashed.moves[0]!.to, crashed.moves[0]!.from)
      }],
    ]
    for (const [state, arrange] of cases) {
      const home = tempHome(homes)
      seedLegacyHome(home)
      arrange(home)
      const before = tree(home)
      const resolved = resolveDataHomeUncached({ env: {}, homeDir: home, ...free })
      expect({ state, row: resolved.row, dbPath: resolved.dbPath, when: resolved.refusal?.when }).toEqual({ state, row: 'H12a', dbPath: null, when: 'early' })
      const { kawaiDb, legacyDb, record } = layout(home)
      expect(resolved.refusal!.message).toContain(record)
      expect(resolved.refusal!.message).toContain(`${kawaiDb} (present)`)
      expect(resolved.refusal!.message).toContain(legacyDb)
      expect(tree(home)).toEqual(before)
    }
  })

  // @covers: runtime-naming › A damaged migration record stops startup › Unreadable record with the migrated database present
  test('H14 and H14a: an unparseable record refuses early in every database placement, creating no database', () => {
    for (const [kawai, legacy] of [[true, false], [true, true], [false, true], [false, false]] as const) {
      const home = tempHome(homes)
      seedLegacyHome(home)
      const { kawaiDb, legacyDb, record } = layout(home)
      const backup = crashAfter(home, 0).backup
      if (kawai) fs.writeFileSync(kawaiDb, 'kawai bytes')
      if (!legacy) fs.rmSync(legacyDb)
      fs.writeFileSync(record, '{"version":1,"moves":[')
      const before = tree(home)
      const resolved = resolveDataHomeUncached({ env: {}, homeDir: home, ...free })
      const placement = { kawai, legacy }
      expect({ placement, row: resolved.row, dbPath: resolved.dbPath, when: resolved.refusal?.when }).toEqual({ placement, row: 'H14', dbPath: null, when: 'early' })
      const message = resolved.refusal!.message
      expect(message).toContain(record)
      expect(message).toContain(`${kawaiDb} (${kawai ? 'present' : 'absent'})`)
      expect(message).toContain(`${legacyDb} (${legacy ? 'present' : 'absent'})`)
      expect(message).toContain(`the newest pre-rename backup ${backup}`)
      expect(tree(home)).toEqual(before)
      expect({ placement, legacyCreated: !legacy && fs.existsSync(legacyDb) }).toEqual({ placement, legacyCreated: false })
    }
  })

  // @covers: runtime-naming › A damaged migration record stops startup › Record with neither database present
  test('H15: a valid record with neither database refuses early, names its backup, and creates no database', () => {
    const home = tempHome(homes)
    seedLegacyHome(home)
    const { kawaiDb, legacyDb, record } = layout(home)
    const { backup } = crashAfter(home, 0)
    fs.rmSync(legacyDb)
    const before = tree(home)
    const resolved = resolveDataHomeUncached({ env: {}, homeDir: home, ...free })
    expect([resolved.row, resolved.dbPath, resolved.refusal?.when]).toEqual(['H15', null, 'early'])
    expect(resolved.refusal!.message).toContain(record)
    expect(resolved.refusal!.message).toContain(`the record's pre-rename backup ${backup}`)
    expect(tree(home)).toEqual(before)
    expect([fs.existsSync(kawaiDb), fs.existsSync(legacyDb)]).toEqual([false, false])
  })
})
