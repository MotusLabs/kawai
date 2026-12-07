// dataHomeResolve.test.ts - Default-mode rows H2–H11 of the data-home
// resolver (rename-agentboard-to-kawai Decision 2, task 3.5) on disposable
// homes: a real legacy database seeded with a session, a task, mail, a plan,
// and strategy rows, the real backup, plan, record, and renames, with the
// probe, lock, and filesystem steps injected only where a row needs a fault.
import { afterEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { resolveDataHomeUncached, type ResolveOptions } from '../dbSafety/dataHomeResolve'
import { faultyOps, readRows, seedLegacyHome, tempHome as makeHome, tree, kawaiRel } from './helpers/dataHomeFixture'

const homes: string[] = []

afterEach(() => {
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true })
})

const tempHome = (): string => makeHome(homes)

const free: Pick<ResolveOptions, 'probe'> = { probe: () => ({ state: 'free', skipped: 0 }) }

describe('default-mode rows H2–H11', () => {
  // @covers: runtime-naming › Default data lives in the Kawai home directory › Fresh install uses the Kawai home
  test('H3: with neither database and no record, the Kawai home is served fresh and nothing is created', () => {
    const home = tempHome()
    const resolved = resolveDataHomeUncached({ env: {}, homeDir: home })
    expect([resolved.row, resolved.dbPath, resolved.refusal]).toEqual(['H3', path.join(home, '.kawai', 'kawai.db'), null])
    expect(fs.readdirSync(home)).toEqual([])
  })

  // @covers: runtime-naming › Legacy data directory is migrated on first start › Already migrated
  test('H2: kawai.db present serves the Kawai home and leaves a legacy database untouched', () => {
    const home = tempHome()
    seedLegacyHome(home)
    fs.writeFileSync(path.join(home, '.kawai', 'kawai.db'), '')
    const before = tree(home)
    const resolved = resolveDataHomeUncached({ env: {}, homeDir: home, ...free })
    expect([resolved.row, resolved.dir]).toEqual(['H2', path.join(home, '.kawai')])
    expect(tree(home)).toEqual(before)
  })

  // @covers: runtime-naming › Legacy data directory is migrated on first start › Existing sessions survive the move
  // @covers: runtime-naming › Legacy data directory is migrated on first start › Background-task outcomes survive the move
  // @covers: runtime-naming › The legacy database is backed up before it moves › Backup precedes the move
  test('H8: a legacy-only home moves to ~/.kawai with its rows, siblings, and renamed backups, and the record is gone', () => {
    const home = tempHome()
    seedLegacyHome(home)
    const rows = readRows(path.join(home, '.agentboard', 'agentboard.db'))
    const before = tree(home)
    const resolved = resolveDataHomeUncached({ env: {}, homeDir: home })
    expect([resolved.row, resolved.dbPath, resolved.legacy]).toEqual(['H8', path.join(home, '.kawai', 'kawai.db'), false])
    expect(readRows(path.join(home, '.kawai', 'kawai.db'))).toEqual(rows)
    const after = tree(home)
    expect(after[kawaiRel('chat-tasks/s1.json')]).toBe(before['.agentboard/chat-tasks/s1.json']!)
    expect(after[kawaiRel('kawai.log')]).toBe(before['.agentboard/agentboard.log']!)
    expect(after[kawaiRel('kawai.log.1')]).toBe(before['.agentboard/agentboard.log.1']!)
    expect(after[kawaiRel('backups/my-own-copy.db')]).toBe(before['.agentboard/backups/my-own-copy.db']!)
    // Program files, launchd logs, and the existing team files are unchanged; the record is removed.
    for (const kept of ['.agentboard/app/bin/agentboard', '.agentboard/launchd.out.log', kawaiRel('groups/lead.md'), kawaiRel('teams.json')]) {
      expect({ kept, hash: after[kept] }).toEqual({ kept, hash: before[kept] })
    }
    expect(fs.existsSync(path.join(home, '.kawai', '.data-home-migration.json'))).toBe(false)
    // The pre-rename backup was taken before any move, passes its check, and now has the kawai stem.
    const preRename = fs.readdirSync(path.join(home, '.kawai', 'backups')).filter((name) => name.endsWith('-pre-rename.db'))
    expect(preRename).toHaveLength(1)
    expect(preRename[0]!.startsWith('kawai-')).toBe(true)
    expect(readRows(path.join(home, '.kawai', 'backups', preRename[0]!))).toEqual(rows)
    expect(fs.readdirSync(path.join(home, '.kawai', 'backups')).some((name) => name.startsWith('agentboard-'))).toBe(false)
    // Every legacy data entry is at exactly one path: nothing allowlisted is left behind.
    expect(Object.keys(after).filter((file) => file.startsWith('.agentboard/')).sort()).toEqual(['.agentboard/app/bin/agentboard', '.agentboard/launchd.out.log'])
  })

  // @covers: runtime-naming › The migration never runs while another process holds the legacy database › Old instance still running
  test('H4 and H5: a held or unavailable probe, or a busy lock, serves the legacy home and moves nothing', () => {
    for (const [expected, options] of [
      ['H4', { probe: () => ({ state: 'held', pids: [4242], skipped: 0 }) }],
      ['H5', { probe: () => ({ state: 'unavailable', why: '/proc/1/fd: EACCES' }) }],
      ['H4', { ...free, lock: () => ({ ok: false, state: 'held', why: 'database is locked' }) }],
    ] as const) {
      const home = tempHome()
      seedLegacyHome(home)
      const before = tree(home)
      const resolved = resolveDataHomeUncached({ env: {}, homeDir: home, ...(options as ResolveOptions) })
      expect({ expected, row: resolved.row, dir: resolved.dir }).toEqual({ expected, row: expected, dir: path.join(home, '.agentboard') })
      expect(resolved.notes.join(' ')).toContain(expected === 'H4' ? 'held' : 'unavailable')
      expect(tree(home)).toEqual(before)
    }
  })

  test('H8 with processes the in-use check could not read: the migration runs and the skipped count is logged first', () => {
    const home = tempHome()
    seedLegacyHome(home)
    const resolved = resolveDataHomeUncached({ env: {}, homeDir: home, probe: () => ({ state: 'free', skipped: 3 }) })
    expect(resolved.row).toBe('H8')
    expect(resolved.notes[0]).toBe('in-use check skipped 3 process(es) whose open files it cannot read (decision-35670881)')
  })

  // @covers: runtime-naming › The legacy database is backed up before it moves › Failed backup stops the migration
  test('H6: a failing backup serves the legacy home and moves nothing', () => {
    const home = tempHome()
    seedLegacyHome(home)
    const before = tree(home)
    const resolved = resolveDataHomeUncached({ env: {}, homeDir: home, ...free, backup: () => { throw new Error('ENOSPC') } })
    expect([resolved.row, resolved.dbPath]).toEqual(['H6', path.join(home, '.agentboard', 'agentboard.db')])
    expect(resolved.notes.join(' ')).toContain('ENOSPC')
    expect(tree(home)).toEqual(before)
  })

  test('H7: an existing destination serves the legacy home, keeps it as it was, and leaves the backup under the legacy backups', () => {
    const home = tempHome()
    seedLegacyHome(home)
    fs.writeFileSync(path.join(home, '.kawai', 'kawai.log'), 'a log someone left')
    const before = tree(home)
    const resolved = resolveDataHomeUncached({ env: {}, homeDir: home, ...free })
    expect(resolved.row).toBe('H7')
    expect(resolved.notes.join(' ')).toContain(path.join(home, '.kawai', 'kawai.log'))
    const after = tree(home)
    const added = Object.keys(after).filter((file) => !(file in before))
    expect(added).toHaveLength(1)
    expect(added[0]!).toMatch(/^\.agentboard\/backups\/agentboard-\d{8}T\d{9}Z-pre-rename\.db$/)
    for (const file of Object.keys(before)) expect({ file, hash: after[file] }).toEqual({ file, hash: before[file] })
  })

  // @covers: runtime-naming › A data migration that cannot complete leaves the legacy data usable › Cross-device move fails
  test('H9: moving the database fails (EXDEV); every moved entry is put back and the legacy home is served', () => {
    const home = tempHome()
    seedLegacyHome(home)
    const resolved = resolveDataHomeUncached({ env: {}, homeDir: home, ...free, ops: faultyOps({ renameTo: path.join(home, '.kawai', 'kawai.db') }) })
    expect([resolved.row, resolved.dbPath]).toEqual(['H9', path.join(home, '.agentboard', 'agentboard.db')])
    expect(resolved.notes.join(' ')).toContain('EXDEV')
    const after = tree(home)
    expect(Object.keys(after).filter((file) => file.startsWith(kawaiRel('') + path.sep)).sort()).toEqual([kawaiRel('groups/lead.md'), kawaiRel('teams.json')])
    expect(after['.agentboard/chat-tasks/s1.json']).toBeDefined()
    expect(fs.existsSync(path.join(home, '.kawai', '.data-home-migration.json'))).toBe(false)
  })

  test('H10: the database move fails and an undo fails too, the legacy database is in place: the legacy home is served, strays named, record kept', () => {
    const home = tempHome()
    seedLegacyHome(home)
    const resolved = resolveDataHomeUncached({
      env: {}, homeDir: home, ...free,
      ops: faultyOps({ renameTo: path.join(home, '.kawai', 'kawai.db'), undoTo: [path.join(home, '.agentboard', 'chat-tasks')] }),
    })
    expect([resolved.row, resolved.dbPath, resolved.refusal]).toEqual(['H10', path.join(home, '.agentboard', 'agentboard.db'), null])
    const notes = resolved.notes.join(' ')
    expect(notes).toContain(path.join(home, '.kawai', 'chat-tasks'))
    expect(notes).toContain(path.join(home, '.agentboard', 'chat-tasks'))
    expect(fs.existsSync(path.join(home, '.kawai', 'chat-tasks', 's1.json'))).toBe(true)
    expect(fs.existsSync(path.join(home, '.kawai', '.data-home-migration.json'))).toBe(true)
  })

  // @covers: runtime-naming › A data migration that cannot complete leaves the legacy data usable › Undo fails with the database still moved
  test('H11: the database rename took effect, the fsync after it failed, and renaming it back failed: a late refusal keeping the backup and strays', () => {
    const home = tempHome()
    seedLegacyHome(home)
    const kawaiDb = path.join(home, '.kawai', 'kawai.db')
    const resolved = resolveDataHomeUncached({
      env: {}, homeDir: home, ...free,
      ops: faultyOps({ fsyncAfterRenameTo: kawaiDb, undoTo: [path.join(home, '.agentboard', 'agentboard.db')] }),
    })
    expect([resolved.row, resolved.dbPath, resolved.refusal?.when]).toEqual(['H11', null, 'late'])
    const message = resolved.refusal!.message
    expect(message).toMatch(/pre-rename backup is .*agentboard-\d{8}T\d{9}Z-pre-rename\.db/)
    expect(message).toContain(kawaiDb)
    // Both the database (at its new path) and the verified backup still exist; nothing was deleted.
    expect(fs.existsSync(kawaiDb)).toBe(true)
    const backups = fs.readdirSync(path.join(home, '.agentboard', 'backups')).filter((name) => name.endsWith('-pre-rename.db'))
    expect(backups).toHaveLength(1)
    expect(fs.existsSync(path.join(home, '.kawai', '.data-home-migration.json'))).toBe(true)
  })
})
