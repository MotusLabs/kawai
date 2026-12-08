// dataHomeJournal.test.ts - Rule J of the data-home reconciliation
// (rename-agentboard-to-kawai Decision 2 step 6, the 3.1 binding as corrected
// in note-ea8e2e6c): the legacy database is served, or backed up again, only
// with the journal the record moves with it back at its legacy path alone.
// A real hot journal (a spilled transaction copied mid-flight) cut before the
// database move goes back and is replayed before the re-run's backup reads;
// a failed inverse of the journal, or a journal at neither path, refuses
// early with the record, the backups, and every entry kept. A journal back
// in place while the record stays (a stray elsewhere) is dropped from the
// record before the legacy database is served, so the open that replays and
// removes it does not make the next start refuse (note-1789ceba). When that
// rewrite fails, the refusal keeps the journal: the lock replayed one that
// was at the legacy path, and its release must not delete it (note-9f2fb8c3).
import { afterEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { initDatabase } from '../db'
import { legacyDatabaseInPlace, readRecord, recordedJournalPlace } from '../dbSafety/dataHomeApply'
import { resolveDataHomeUncached, type ResolveOptions } from '../dbSafety/dataHomeResolve'
import { crashAfter, faultyOps, seedLegacyHome, tempHome, tree } from './helpers/dataHomeFixture'

const homes: string[] = []

afterEach(() => {
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true })
})

const free: Pick<ResolveOptions, 'probe'> = { probe: () => ({ state: 'free', skipped: 0 }) }
const held: Pick<ResolveOptions, 'probe'> = { probe: () => ({ state: 'held', pids: [4242], skipped: 0 }) }
const ROWS = 2000

function layout(home: string) {
  const legacyDb = path.join(home, '.agentboard', 'agentboard.db')
  return {
    legacyDb,
    legacyJournal: `${legacyDb}-journal`,
    kawaiDb: path.join(home, '.kawai', 'kawai.db'),
    kawaiJournal: path.join(home, '.kawai', 'kawai.db-journal'),
    record: path.join(home, '.kawai', '.data-home-migration.json'),
  }
}

/** Rows of the spilled table whose value the interrupted transaction changed. */
function changedRows(file: string): number {
  const db = new Database(file, { readonly: true })
  try {
    return (db.prepare("SELECT count(*) AS n FROM rule_j WHERE v = 'after'").get() as { n: number }).n
  } finally {
    db.close(true)
  }
}

/**
 * A legacy home whose database carries a hot journal: `ROWS` committed rows,
 * then an UPDATE of every row spilled to the file under `cache_size=1`,
 * copied with its journal while the transaction was open. Placed after the
 * pre-rename backup and before the plan, then cut `k` moves as `crashAfter`
 * takes it: -1 after the journal's move, -2 just before it.
 */
function hotJournalCut(home: string, k = -1) {
  seedLegacyHome(home)
  const paths = layout(home)
  seedSpilledTable(paths.legacyDb)
  const crashed = crashAfter(home, k, () => spillHotJournal(paths))
  return { ...paths, ...crashed }
}

/** `ROWS` committed rows of the table the interrupted transaction changes. */
function seedSpilledTable(legacyDb: string): void {
  const db = new Database(legacyDb)
  db.exec('CREATE TABLE rule_j (id INTEGER PRIMARY KEY, v TEXT)')
  const insert = db.prepare('INSERT INTO rule_j (v) VALUES (?)')
  db.transaction(() => { for (let i = 0; i < ROWS; i++) insert.run(`before-${'x'.repeat(200)}`) })()
  insert.finalize()
  db.close(true)
}

/** Leave the legacy database as a crash mid-UPDATE would: spilled pages and their hot journal. */
function spillHotJournal(paths: ReturnType<typeof layout>): void {
  const image = `${paths.legacyDb}.image`
  const live = new Database(paths.legacyDb)
  live.exec('PRAGMA cache_size = 1')
  live.exec('BEGIN')
  live.exec("UPDATE rule_j SET v = 'after'")
  fs.copyFileSync(paths.legacyDb, image)
  fs.copyFileSync(paths.legacyJournal, `${image}-journal`)
  live.exec('ROLLBACK')
  live.close(true)
  fs.copyFileSync(image, paths.legacyDb)
  fs.renameSync(`${image}-journal`, paths.legacyJournal)
  fs.rmSync(image)
}

function backupsUnder(dir: string): string[] {
  const backups = path.join(dir, 'backups')
  return fs.existsSync(backups) ? fs.readdirSync(backups).filter((name) => name.endsWith('-pre-rename.db')).sort() : []
}

/** Every pre-rename backup in either home: a refusal takes no new one, wherever the moved backups sit. */
const preRenameCount = (home: string) => backupsUnder(path.join(home, '.agentboard')).length + backupsUnder(path.join(home, '.kawai')).length

describe('rule J: the recorded journal decides legacy service and a new backup', () => {
  // @covers: runtime-naming › A data migration that cannot complete leaves the legacy data usable › A crash mid-migration recovers at the next start
  test('a hot journal cut before the database move goes back and is replayed before the re-run backs up: the backup and the served database hold the pre-transaction rows', () => {
    const home = tempHome(homes)
    const cut = hotJournalCut(home)
    expect(recordedJournalPlace(cut.moves, cut.legacyDb)).toBe('destination')
    expect(fs.statSync(cut.kawaiJournal).size).toBeGreaterThan(0)
    // The control: the database without its journal is torn.
    const torn = path.join(home, 'torn.db')
    fs.copyFileSync(cut.legacyDb, torn)
    expect(changedRows(torn)).toBeGreaterThan(0)

    const resolved = resolveDataHomeUncached({ env: {}, homeDir: home, ...free })
    expect([resolved.row, resolved.dbPath, resolved.refusal]).toEqual(['H13', cut.kawaiDb, null])
    expect(resolved.notes.slice(0, 2)).toEqual(['rolled back interrupted data-home migration', 're-run: H8'])
    expect(fs.existsSync(cut.record)).toBe(false)
    const backups = backupsUnder(path.join(home, '.kawai'))
    expect(backups).toHaveLength(2)
    expect(changedRows(path.join(home, '.kawai', 'backups', backups[1]!))).toBe(0)
    expect(changedRows(cut.kawaiDb)).toBe(0)
  })

  // @covers: runtime-naming › A data migration that cannot complete leaves the legacy data usable › A crash mid-migration recovers at the next start
  test('a journal whose inverse move fails refuses early: the journal stays at its destination, the record and backups are kept, and no new backup is taken', () => {
    const home = tempHome(homes)
    const cut = hotJournalCut(home)
    const before = tree(home)
    const resolved = resolveDataHomeUncached({ env: {}, homeDir: home, ...free, ops: faultyOps({ undoTo: [cut.legacyJournal] }) })
    expect([resolved.row, resolved.dbPath, resolved.refusal?.when]).toEqual(['H13', null, 'early'])
    expect(resolved.refusal!.message).toContain(`its recorded journal ${cut.legacyJournal} is still at its destination (${cut.kawaiJournal})`)
    expect(resolved.refusal!.message).toContain(`Migration record: ${cut.record}`)
    expect(resolved.refusal!.message).toContain(`the record's pre-rename backup ${cut.backup}`)
    expect([fs.existsSync(cut.kawaiJournal), fs.existsSync(cut.legacyJournal), fs.existsSync(cut.record), fs.existsSync(cut.kawaiDb)]).toEqual([true, false, true, false])
    expect(backupsUnder(path.join(home, '.agentboard'))).toEqual([path.basename(cut.backup)])
    // Only the inverse moves that worked changed the tree; the journal kept its bytes.
    expect(tree(home)[path.relative(home, cut.kawaiJournal)]).toBe(before[path.relative(home, cut.kawaiJournal)])
  })

  // @covers: runtime-naming › A data migration that cannot complete leaves the legacy data usable › A crash mid-migration recovers at the next start
  test('a recorded journal missing at both paths refuses under a free guard and under a held one: no backup is taken and the record stays', () => {
    for (const guard of [free, held]) {
      const home = tempHome(homes)
      const cut = hotJournalCut(home)
      fs.rmSync(cut.kawaiJournal)
      if (guard === held) {
        // Every other entry already back (a held guard rolls nothing back): only the journal can refuse.
        for (const move of [...cut.moves].reverse()) if (fs.existsSync(move.to)) fs.renameSync(move.to, move.from)
      }
      const resolved = resolveDataHomeUncached({ env: {}, homeDir: home, ...guard })
      const label = guard === free ? 'free' : 'held'
      expect({ label, row: resolved.row, dbPath: resolved.dbPath, when: resolved.refusal?.when }).toEqual({ label, row: guard === free ? 'H13' : 'H13a', dbPath: null, when: 'early' })
      expect({ label, names: resolved.refusal!.message.includes(`its recorded journal ${cut.legacyJournal} is at neither its legacy path nor its destination`) }).toEqual({ label, names: true })
      expect({ label, record: fs.existsSync(cut.record), backups: preRenameCount(home), kawaiDb: fs.existsSync(cut.kawaiDb) }).toEqual({ label, record: true, backups: 1, kawaiDb: false })
    }
  })

  // Review F1: the refusal comes before the real lock would open SQLite, replay the legacy hot journal, and delete it on close.
  // @covers: runtime-naming › A data migration that cannot complete leaves the legacy data usable › A crash mid-migration recovers at the next start
  test('a hot journal at both its legacy path and its destination refuses early under the real lock: no connection opens, the database, both journals, and the record keep their bytes', () => {
    const home = tempHome(homes)
    const cut = hotJournalCut(home)
    fs.copyFileSync(cut.kawaiJournal, cut.legacyJournal)
    expect(recordedJournalPlace(cut.moves, cut.legacyDb)).toBe('both')
    const before = tree(home)
    const resolved = resolveDataHomeUncached({ env: {}, homeDir: home, ...free })
    expect([resolved.row, resolved.dbPath, resolved.refusal?.when]).toEqual(['H13', null, 'early'])
    expect(resolved.refusal!.message).toContain(`its recorded journal ${cut.legacyJournal} is at both its legacy path and its destination (${cut.kawaiJournal})`)
    expect(resolved.refusal!.message).toContain(`the record's pre-rename backup ${cut.backup}`)
    // The whole tree, the legacy database and its hot journal included, is byte for byte as it was.
    expect(tree(home)).toEqual(before)
    expect(preRenameCount(home)).toBe(1)
  })

  test('legacyDatabaseInPlace: the legacy database counts as in place only with its recorded journal at the legacy path alone', () => {
    const home = tempHome(homes)
    const dir = path.join(home, 'h')
    fs.mkdirSync(path.join(dir, 'k'), { recursive: true })
    const legacyDb = path.join(dir, 'agentboard.db')
    const journal = { from: `${legacyDb}-journal`, to: path.join(dir, 'k', 'kawai.db-journal') }
    fs.writeFileSync(legacyDb, '')
    const cases: Array<[string, boolean, boolean, boolean]> = [
      ['none-recorded', false, false, true], ['legacy', true, false, true], ['destination', false, true, false],
      ['both', true, true, false], ['missing', false, false, false],
    ]
    for (const [place, atLegacy, atDestination, inPlace] of cases) {
      fs.rmSync(journal.from, { force: true })
      fs.rmSync(journal.to, { force: true })
      if (atLegacy) fs.writeFileSync(journal.from, '')
      if (atDestination) fs.writeFileSync(journal.to, '')
      const moves = place === 'none-recorded' ? [] : [journal]
      expect({ place, got: recordedJournalPlace(moves, legacyDb) as string, inPlace: legacyDatabaseInPlace(moves, legacyDb) }).toEqual({ place, got: place, inPlace })
    }
  })
})

/** The record's moves, read back from disk. */
function recordedMoves(file: string): Array<{ from: string; to: string }> {
  const read = readRecord(file)
  if (read.kind !== 'valid') throw new Error(`record ${read.kind}`)
  return read.record.moves
}

describe('two starts: a settled journal leaves the kept record before the legacy database is served', () => {
  /** Start 1 with a failed unrelated inverse, the server's open and close, then start 2 with the same record. */
  function twoStarts(k: number): void {
    const home = tempHome(homes)
    const cut = hotJournalCut(home, k)
    const strayLog = path.join(home, '.agentboard', 'agentboard.log')
    const first = resolveDataHomeUncached({ env: {}, homeDir: home, ...free, ops: faultyOps({ undoTo: [strayLog] }) })
    expect([first.row, first.dbPath, first.refusal]).toEqual(['H13', cut.legacyDb, null])
    expect(recordedMoves(cut.record).some((move) => move.from === cut.legacyJournal)).toBe(false)
    expect(recordedMoves(cut.record).map((move) => move.from)).toContain(strayLog)
    // The server opens the served database: SQLite replays the journal and may remove it.
    initDatabase({ path: cut.legacyDb }).close()
    expect(changedRows(cut.legacyDb)).toBe(0)
    const second = resolveDataHomeUncached({ env: {}, homeDir: home, ...free })
    expect([second.row, second.dbPath, second.refusal]).toEqual(['H13', cut.kawaiDb, null])
    expect(fs.existsSync(cut.record)).toBe(false)
    expect(changedRows(cut.kawaiDb)).toBe(0)
  }

  // @covers: runtime-naming › A data migration that cannot complete leaves the legacy data usable › A crash mid-migration recovers at the next start
  test('two starts, the journal moved and the database not: a failed unrelated inverse serves legacy with the journal dropped from the record; the open replays it, and the next start rolls back and migrates', () => {
    twoStarts(-1)
  })

  // @covers: runtime-naming › A data migration that cannot complete leaves the legacy data usable › A crash mid-migration recovers at the next start
  test('two starts, the journal not yet moved: the lock replays it, the record drops it before legacy is served, and the next start rolls back and migrates', () => {
    twoStarts(-2)
  })

  // @covers: runtime-naming › A data migration that cannot complete leaves the legacy data usable › Cross-device move fails
  test('H10 two starts: the database move and an unrelated undo fail with the journal back; the record drops it, and the next start rolls back and migrates', () => {
    const home = tempHome(homes)
    seedLegacyHome(home)
    const { legacyDb, legacyJournal, kawaiDb, record } = layout(home)
    fs.writeFileSync(legacyJournal, '')
    const strayLog = path.join(home, '.agentboard', 'agentboard.log')
    const first = resolveDataHomeUncached({ env: {}, homeDir: home, ...free, ops: faultyOps({ renameTo: kawaiDb, undoTo: [strayLog] }) })
    expect([first.row, first.dbPath, first.refusal]).toEqual(['H10', legacyDb, null])
    expect(recordedMoves(record).some((move) => move.from === legacyJournal)).toBe(false)
    initDatabase({ path: legacyDb }).close()
    fs.rmSync(legacyJournal, { force: true })
    const second = resolveDataHomeUncached({ env: {}, homeDir: home, ...free })
    expect([second.row, second.dbPath, second.refusal]).toEqual(['H13', kawaiDb, null])
    expect(fs.existsSync(record)).toBe(false)
  })

  /** Start 1 whose record rewrite fails, then start 2 with every operation working. */
  function rewriteFailsThenRestart(home: string, paths: ReturnType<typeof layout>, faults: { renameTo?: string }, row: 'H10' | 'H13', when: 'early' | 'late'): void {
    const strayLog = path.join(home, '.agentboard', 'agentboard.log')
    let recordWrites = 0
    const ops = {
      rename(from: string, to: string) {
        if (to === paths.record && ++recordWrites > (row === 'H10' ? 1 : 0)) throw new Error('EIO: record rewrite failed')
        faultyOps({ ...faults, undoTo: [strayLog] }).rename(from, to)
      },
      fsyncDir: (dir: string) => faultyOps({}).fsyncDir(dir),
    }
    const first = resolveDataHomeUncached({ env: {}, homeDir: home, ...free, ops })
    expect([first.row, first.dbPath, first.refusal?.when]).toEqual([row, null, when])
    expect(first.refusal!.message).toContain('Rewriting the record without the journal that is back in place failed')
    expect(fs.existsSync(`${paths.record}.tmp`)).toBe(false)
    // The record still lists the journal, so the released lock kept it at the legacy path.
    expect(recordedMoves(paths.record).some((move) => move.from === paths.legacyJournal)).toBe(true)
    expect(fs.existsSync(paths.legacyJournal)).toBe(true)
    const second = resolveDataHomeUncached({ env: {}, homeDir: home, ...free })
    expect([second.row, second.dbPath, second.refusal]).toEqual(['H13', paths.kawaiDb, null])
    expect(changedRows(paths.kawaiDb)).toBe(0)
  }

  test('a failed rewrite of the kept record, the journal moved: refuses before the legacy database is opened, keeps the journal recorded and in place, and the next start migrates', () => {
    const home = tempHome(homes)
    rewriteFailsThenRestart(home, hotJournalCut(home, -1), {}, 'H13', 'early')
  })

  test('a failed rewrite of the kept record, the journal not yet moved: the lock replayed it, its release keeps the file, and the next start migrates', () => {
    const home = tempHome(homes)
    rewriteFailsThenRestart(home, hotJournalCut(home, -2), {}, 'H13', 'early')
  })

  test('a start killed after the lock replayed a journal not yet moved, before the record rewrite: the journal stays at the legacy path and the next start migrates', () => {
    const home = tempHome(homes)
    const cut = hotJournalCut(home, -2)
    const strayLog = path.join(home, '.agentboard', 'agentboard.log')
    const child = Bun.spawnSync([process.execPath, path.join(import.meta.dir, 'fixtures', 'dataHomeKilledAtRewrite.ts'), home, cut.record, strayLog], { env: { PATH: process.env.PATH ?? '', HOME: home }, stdout: 'pipe', stderr: 'pipe' })
    expect([child.signalCode, child.stdout.toString()]).toEqual(['SIGKILL', ''])
    expect(recordedMoves(cut.record).some((move) => move.from === cut.legacyJournal)).toBe(true)
    expect(recordedJournalPlace(cut.moves, cut.legacyDb)).toBe('legacy')
    const second = resolveDataHomeUncached({ env: {}, homeDir: home, ...free })
    expect([second.row, second.dbPath, second.refusal]).toEqual(['H13', cut.kawaiDb, null])
    expect(changedRows(cut.kawaiDb)).toBe(0)
  })

  test('a failed rewrite whose temp cleanup fails too still keeps the replayed journal, and the refusal names both failures', () => {
    const home = tempHome(homes)
    const cut = hotJournalCut(home, -2)
    // A non-empty directory at the temp path: the rewrite cannot open it and the cleanup cannot remove it.
    fs.mkdirSync(`${cut.record}.tmp`)
    fs.writeFileSync(path.join(`${cut.record}.tmp`, 'blocker'), '')
    const strayLog = path.join(home, '.agentboard', 'agentboard.log')
    const first = resolveDataHomeUncached({ env: {}, homeDir: home, ...free, ops: faultyOps({ undoTo: [strayLog] }) })
    expect([first.row, first.dbPath, first.refusal?.when]).toEqual(['H13', null, 'early'])
    expect(first.refusal!.message).toContain('Rewriting the record without the journal that is back in place failed (')
    expect(first.refusal!.message).toContain(`Removing ${cut.record}.tmp failed too (`)
    expect(fs.existsSync(cut.legacyJournal)).toBe(true)
    fs.rmSync(`${cut.record}.tmp`, { recursive: true })
    const second = resolveDataHomeUncached({ env: {}, homeDir: home, ...free })
    expect([second.row, second.dbPath, second.refusal]).toEqual(['H13', cut.kawaiDb, null])
    expect(changedRows(cut.kawaiDb)).toBe(0)
  })

  test('H10 with a hot journal and a failed rewrite of the record: refuses late, the release keeps the replayed journal, and the next start migrates', () => {
    const home = tempHome(homes)
    seedLegacyHome(home)
    const paths = layout(home)
    seedSpilledTable(paths.legacyDb)
    spillHotJournal(paths)
    rewriteFailsThenRestart(home, paths, { renameTo: paths.kawaiDb }, 'H10', 'late')
  })
})
