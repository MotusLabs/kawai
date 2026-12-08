// dataHomeResolve.ts - The memoized data-home resolver (rename-agentboard-to-kawai
// Decision 2, tasks 3.5 and 3.6): the mode first, then in explicit mode the
// given target with the passive home P and no migration step; in default mode
// the record rows (H14, H15, H12, H12a, H13a, H13) and then H2–H11. Every
// outcome carries its table row, the directory it serves, and the lines to
// log once the logger is ready; an early refusal (H12a, H13a, H14, H15) and
// the late one (H11) serve nothing, and startServer exits on them before
// initDatabase. Imports no logger and no config.
import fs from 'node:fs'
import path from 'node:path'
import type { Database } from 'bun:sqlite'
import { resolveProjectPath } from '../paths'
import {
  defaultHomeDir, homeDirs, homeFileNames, KAWAI_STEM, LEGACY_STEM, passiveHome, planDataHomeMigration, RECORD_NAME,
  selectDataHomeMode, type PassiveHome,
} from '../dataHome'
import { backupFileName, formatStamp, parseBackupFile } from './backupFiles'
import { integrityCheck, writeSnapshotFileSync } from './snapshotWrite'
import { keepJournalOnRelease, probeDatabaseInUse, releaseExclusiveLock, takeExclusiveLock, type LockResult, type ProbeResult } from './dataHomeGuard'
import {
  applyMoves, journalAllowsLegacy, legacyDatabaseInPlace, movedEntries, placementComplete, readRecord, realMoveOps,
  recordedJournalPlace, removeRecord, rollBackRecorded, withoutSettledJournal, writeRecord, type DataHomeRecord, type JournalPlace,
  type MoveOps,
} from './dataHomeApply'

export type DataHomeRow =
  | 'X' | 'H2' | 'H3' | 'H4' | 'H5' | 'H6' | 'H7' | 'H8' | 'H9' | 'H10' | 'H11' | 'H12' | 'H12a' | 'H13' | 'H13a' | 'H14' | 'H15'

export interface DataHome {
  mode: 'explicit' | 'default'
  row: DataHomeRow
  /** The home for the log, the pid file, and `:memory:`'s sibling stores. */
  dir: string
  /** True when `dir` is the legacy home, which keeps legacy file names. */
  legacy: boolean
  /** The database `initDatabase` opens; null when startup is refused. */
  dbPath: string | null
  /** Set on a refusal: `early` (no migration effect) or `late` (H11). */
  refusal: { when: 'early' | 'late'; message: string } | null
  /** Lines to log once the logger is ready (or to stderr on a refusal). */
  notes: string[]
  passive: PassiveHome
}

export interface ResolveOptions {
  env?: Record<string, string | undefined>
  homeDir?: string
  probe?: (dbPath: string) => ProbeResult
  lock?: (dbPath: string) => LockResult
  /** The `pre-rename` backup through the lock-holding connection; returns its path or throws. */
  backup?: (db: Database, legacyDir: string) => string
  ops?: MoveOps
  now?: () => number
}

const exists = (file: string): boolean => fs.existsSync(file)

function listNames(dir: string): string[] {
  try {
    return fs.readdirSync(dir)
  } catch {
    return []
  }
}

/** The `pre-rename` backup: serialize under the lock, write `.partial`, fsync, rename, integrity check. */
export function writePreRenameBackup(db: Database, legacyDir: string, now: () => number = Date.now): string {
  const dir = path.join(legacyDir, 'backups')
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const final = path.join(dir, backupFileName(LEGACY_STEM, formatStamp(now()), 'pre-rename'))
  writeSnapshotFileSync(final, db.serialize())
  const problem = integrityCheck(final)
  if (problem !== null) {
    try {
      fs.renameSync(final, `${final}.corrupt`)
    } catch {
      // Left under its name; the refusal below names it as failing.
    }
    throw new Error(`the pre-rename backup failed its integrity check: ${problem}`)
  }
  return final
}

/** The newest `pre-rename` backup under either home, or null. */
function newestPreRename(kawaiDir: string, legacyDir: string): string | null {
  const found: Array<{ stamp: string; file: string }> = []
  for (const [dir, stem] of [[kawaiDir, KAWAI_STEM], [legacyDir, LEGACY_STEM]] as const) {
    for (const name of listNames(path.join(dir, 'backups'))) {
      const parsed = parseBackupFile(stem, name)
      if (parsed?.reason === 'pre-rename' && parsed.kind === 'good') found.push({ stamp: parsed.stamp, file: path.join(dir, 'backups', name) })
    }
  }
  return found.sort((a, b) => (a.stamp < b.stamp ? 1 : -1))[0]?.file ?? null
}

interface Paths {
  kawaiDir: string
  legacyDir: string
  kawaiDb: string
  legacyDb: string
  record: string
}

function refusalMessage(paths: Paths, why: string, recordBackup: string | null): string {
  const presence = (file: string) => `${file} (${exists(file) ? 'present' : 'absent'})`
  const newest = newestPreRename(paths.kawaiDir, paths.legacyDir)
  const backups = [recordBackup ? `the record's pre-rename backup ${recordBackup}` : null,
    newest && newest !== recordBackup ? `the newest pre-rename backup ${newest}` : null,
    !recordBackup && !newest ? 'no pre-rename backup was found' : null].filter(Boolean).join('; ')
  return `Kawai will not start: ${why}. Migration record: ${paths.record}. Databases: ${presence(paths.kawaiDb)}, ${presence(paths.legacyDb)}. ${backups}. ` +
    'Inspect both directories, then remove the record to continue (see the README upgrade notes).'
}

let memo: DataHome | null = null

/** The resolved home of this process, or null before the resolver ran. */
export function currentDataHome(): DataHome | null {
  return memo
}

/** Forget the memo (tests only). */
export function resetDataHomeForTests(): void {
  memo = null
}

/**
 * The home for the log, the pid file, and the sibling stores: the resolved
 * one, else the passive `P` (tests and tools that never run the resolver).
 */
export function servedHome(env: Record<string, string | undefined> = process.env): { dir: string; legacy: boolean } {
  if (memo) return { dir: memo.dir, legacy: memo.legacy }
  const passive = passiveHome(defaultHomeDir(env))
  return { dir: passive.dir, legacy: passive.legacy }
}

/**
 * The default-mode database: the resolved one, else `P`'s. A refused start
 * has none and throws; `startServer` exits on the refusal before asking.
 */
export function defaultDatabasePath(env: Record<string, string | undefined> = process.env): string {
  if (memo?.mode === 'default') {
    if (memo.dbPath === null) throw new Error(memo.refusal?.message ?? 'the data home was refused')
    return memo.dbPath
  }
  const home = servedHome(env)
  return path.join(home.dir, homeFileNames(home.legacy).db)
}

/** Resolve once per process: the first call decides, later calls return it. */
export function resolveDataHome(options: ResolveOptions = {}): DataHome {
  memo ??= resolveDataHomeUncached(options)
  return memo
}

export function resolveDataHomeUncached(options: ResolveOptions = {}): DataHome {
  const env = options.env ?? process.env
  const homeDir = options.homeDir ?? defaultHomeDir(env)
  const { kawai: kawaiDir, legacy: legacyDir } = homeDirs(homeDir)
  const paths: Paths = {
    kawaiDir, legacyDir,
    kawaiDb: path.join(kawaiDir, `${KAWAI_STEM}.db`),
    legacyDb: path.join(legacyDir, `${LEGACY_STEM}.db`),
    record: path.join(kawaiDir, RECORD_NAME),
  }
  const passive = passiveHome(homeDir)
  const mode = selectDataHomeMode(env)

  if (mode.kind === 'explicit') {
    const target = mode.value === ':memory:' ? ':memory:' : resolveProjectPath(mode.value)
    const notes: string[] = []
    const record = readRecord(paths.record)
    if (record.kind !== 'absent') notes.push(`data-home migration record ${paths.record} is ${record.kind}; explicit database path in use, the record is left as it is`)
    for (const [file, what] of [[paths.kawaiDb, 'the Kawai default database'], [paths.legacyDb, 'the legacy database'], [paths.record, 'the migration record']] as const) {
      if (target === file) notes.push(`the explicit database path ${target} is ${what}'s path`)
    }
    if (passive.unknown) notes.push('the default home could not be inspected; logs and the pid file use ~/.kawai')
    return { mode: 'explicit', row: 'X', dir: passive.dir, legacy: passive.legacy, dbPath: target, refusal: null, notes, passive }
  }

  const serve = (row: DataHomeRow, legacy: boolean, notes: string[]): DataHome => ({
    mode: 'default', row, dir: legacy ? legacyDir : kawaiDir, legacy,
    dbPath: legacy ? paths.legacyDb : paths.kawaiDb, refusal: null, notes, passive,
  })
  const refuse = (row: DataHomeRow, when: 'early' | 'late', message: string): DataHome => ({
    mode: 'default', row, dir: passive.dir, legacy: passive.legacy, dbPath: null, refusal: { when, message }, notes: [message], passive,
  })

  const record = readRecord(paths.record)
  if (record.kind === 'unparseable') return refuse('H14', 'early', refusalMessage(paths, `the data-home migration record cannot be read (${record.why})`, null))
  if (record.kind === 'valid') return reconcile(record.record, paths, options, serve, refuse)

  if (exists(paths.kawaiDb)) return serve('H2', false, [])
  if (!exists(paths.legacyDb)) return serve('H3', false, [])
  return migrate(paths, options, serve, refuse, null)
}

type Serve = (row: DataHomeRow, legacy: boolean, notes: string[]) => DataHome
type Refuse = (row: DataHomeRow, when: 'early' | 'late', message: string) => DataHome

type Guard = { ok: true; db: Database; note: string | null } | { ok: false; state: 'held' | 'unavailable'; why: string }

type Probed = { ok: true; note: string | null } | { ok: false; state: 'held' | 'unavailable'; why: string }

/** Step 1's in-use probe, which opens no SQLite connection; `note` counts the processes it could not inspect. */
function probeLegacy(paths: Paths, options: ResolveOptions): Probed {
  const probe = (options.probe ?? ((file) => probeDatabaseInUse(file)))(paths.legacyDb)
  if (probe.state === 'held') return { ok: false, state: 'held', why: `held by pid ${probe.pids.join(', ')}` }
  if (probe.state === 'unavailable') return { ok: false, state: 'unavailable', why: probe.why }
  return { ok: true, note: probe.skipped > 0 ? `in-use check skipped ${probe.skipped} process(es) whose open files it cannot read (decision-35670881)` : null }
}

/** Step 1's exclusive lock after a free probe. */
function lockLegacy(paths: Paths, options: ResolveOptions, note: string | null): Guard {
  const lock = (options.lock ?? takeExclusiveLock)(paths.legacyDb)
  if (!lock.ok) return { ok: false, state: lock.state, why: lock.why }
  return { ok: true, db: lock.db, note }
}

/** Step 1: the in-use probe, then the exclusive lock. */
function guardAndLock(paths: Paths, options: ResolveOptions): Guard {
  const probed = probeLegacy(paths, options)
  return probed.ok ? lockLegacy(paths, options, probed.note) : probed
}

const withNote = (resolved: DataHome, note: string | null): DataHome => (note === null ? resolved : { ...resolved, notes: [note, ...resolved.notes] })

/** Steps 1–5. `held` is a lock the caller already took (H13's re-run). */
function migrate(paths: Paths, options: ResolveOptions, serve: Serve, refuse: Refuse, held: Database | null): DataHome {
  let db = held
  let note: string | null = null
  if (db === null) {
    const guard = guardAndLock(paths, options)
    if (!guard.ok) return serve(guard.state === 'held' ? 'H4' : 'H5', true, [`data-home migration skipped: the legacy database is ${guard.state} (${guard.why}); retried next start`])
    db = guard.db
    note = guard.note
  }
  try {
    return withNote(migrateLocked(paths, options, serve, refuse, db), note)
  } finally {
    if (held === null) releaseExclusiveLock(db)
  }
}

function migrateLocked(paths: Paths, options: ResolveOptions, serve: Serve, refuse: Refuse, db: Database): DataHome {
  const ops = options.ops ?? realMoveOps
  let backup: string
  try {
    backup = (options.backup ?? ((lockDb, dir) => writePreRenameBackup(lockDb, dir, options.now)))(db, paths.legacyDir)
  } catch (error) {
    return serve('H6', true, [`data-home migration skipped: the pre-rename backup failed (${error instanceof Error ? error.message : String(error)})`])
  }
  const plan = planDataHomeMigration({
    legacyDir: paths.legacyDir, kawaiDir: paths.kawaiDir,
    legacyEntries: listNames(paths.legacyDir), legacyBackups: listNames(path.join(paths.legacyDir, 'backups')),
    kawaiEntries: listNames(paths.kawaiDir),
  })
  if (!plan.ok) return serve('H7', true, [`data-home migration skipped: ${plan.conflict} already exists; nothing was moved (backup ${backup})`])
  const stat = fs.statSync(paths.legacyDb)
  const record: DataHomeRecord = { version: 1, moves: plan.moves, backup, identity: { dev: stat.dev, ino: stat.ino } }
  try {
    writeRecord(paths.record, record, ops)
  } catch (error) {
    fs.rmSync(`${paths.record}.tmp`, { force: true })
    return serve('H9', true, [`data-home migration skipped: writing its record failed (${error instanceof Error ? error.message : String(error)}); nothing was moved`])
  }
  const applied = applyMoves(plan.moves, ops)
  if (applied.ok) {
    try {
      removeRecord(paths.record, ops)
    } catch (error) {
      return serve('H8', false, [`data-home migrated to ${paths.kawaiDir} (pre-rename backup ${backup}); removing its record failed (${String(error)}), the next start completes it`])
    }
    return serve('H8', false, [`data-home migrated from ${paths.legacyDir} to ${paths.kawaiDir}; pre-rename backup now under ${path.join(paths.kawaiDir, 'backups')}`])
  }
  const cause = `moving ${applied.failed.from} to ${applied.failed.to} failed (${applied.cause})`
  if (applied.strays.length === 0) {
    removeRecord(paths.record, ops)
    return serve('H9', true, [`data-home migration undone: ${cause}; every entry is back in ${paths.legacyDir}`])
  }
  const strays = applied.strays.map((stray) => `${stray.to} (belongs at ${stray.from}: ${stray.error})`).join('; ')
  if (legacyDatabaseInPlace(plan.moves, paths.legacyDb)) {
    const settled = settleJournalInRecord(record, paths, ops, db)
    if (settled !== null) {
      return refuse('H10', 'late', `Kawai stops: ${cause}; not put back: ${strays}. ${settled} The pre-rename backup is ${backup}; the record ${paths.record} and every entry are kept as they are`)
    }
    return serve('H10', true, [`data-home migration partly undone: ${cause}; not put back: ${strays}. The record ${paths.record} stays, so the next start rolls them back`])
  }
  return refuse('H11', 'late', `Kawai stops: ${cause}, and putting entries back failed: ${strays}. The legacy database is not in place. The pre-rename backup is ${backup}; the record ${paths.record} and every entry are kept as they are`)
}

function reconcile(record: DataHomeRecord, paths: Paths, options: ResolveOptions, serve: Serve, refuse: Refuse): DataHome {
  const kawaiPresent = exists(paths.kawaiDb)
  const legacyPresent = exists(paths.legacyDb)
  const ops = options.ops ?? realMoveOps
  if (kawaiPresent) {
    if (placementComplete(record, paths.kawaiDb, paths.legacyDb)) {
      removeRecord(paths.record, ops)
      return serve('H12', false, ['completed interrupted data-home migration'])
    }
    return refuse('H12a', 'early', refusalMessage(paths, 'a data-home migration record exists but does not show its move finished', record.backup))
  }
  if (!legacyPresent) return refuse('H15', 'early', refusalMessage(paths, 'a data-home migration record exists but neither database does', record.backup))

  const probed = probeLegacy(paths, options)
  // Rule J before the lock (review F1): opening SQLite on the legacy database
  // replays a hot journal at its legacy path and closing deletes it, so a
  // journal no rollback can settle (at both paths, or at neither) is refused
  // before any connection opens. A journal still at its destination alone is
  // left to the rollback below, which puts it back before a fresh lock.
  const unsettled = recordedJournalPlace(record.moves, paths.legacyDb)
  if (probed.ok && (unsettled === 'both' || unsettled === 'missing')) {
    return withNote(refuse('H13', 'early', refusalMessage(paths,
      `an interrupted data-home migration cannot be rolled back without the journal the legacy database needs: ${journalProblem(record, paths)}; nothing was moved and no database was opened`,
      record.backup)), probed.note)
  }
  const guard = probed.ok ? lockLegacy(paths, options, probed.note) : probed
  if (!guard.ok) {
    const moved = movedEntries(record)
    const journal = journalProblem(record, paths)
    if (moved.length === 0 && journal === null) {
      removeRecord(paths.record, ops)
      return serve('H13a', true, [`data-home migration skipped: the legacy database is ${guard.state} (${guard.why}); retried next start`])
    }
    const why = [moved.length > 0 ? `moved entries: ${moved.map((move) => move.to).join(', ')}` : null, journal].filter(Boolean).join('; ')
    return refuse('H13a', 'early', refusalMessage(paths,
      `an interrupted data-home migration cannot be rolled back while the legacy database is ${guard.state} (${guard.why}); ${why}`,
      record.backup))
  }
  // The lock connection opened while a recorded journal may have been away;
  // locking_mode EXCLUSIVE never looks for a hot journal again, so after
  // putting one back the lock is taken afresh, and that first lock replays it
  // before the re-run's backup reads the database.
  const journalWasAway = recordedJournalPlace(record.moves, paths.legacyDb) === 'destination'
  let lock: Database | null = guard.db
  let note = guard.note
  try {
    const { strays, bothPaths } = rollBackRecorded(record, ops)
    const notes = ['rolled back interrupted data-home migration']
    if (bothPaths.length > 0) notes.push(`left at both paths: ${bothPaths.map((move) => `${move.from} and ${move.to}`).join('; ')}`)
    if (strays.length > 0) notes.push(`not put back: ${strays.map((stray) => `${stray.to} (belongs at ${stray.from}: ${stray.error})`).join('; ')}`)
    const journal = journalProblem(record, paths)
    if (journal !== null) {
      return withNote(refuse('H13', 'early', refusalMessage(paths,
        `rolling back an interrupted data-home migration left the legacy database without the journal it needs: ${journal}${notes.length > 1 ? ` (${notes.slice(1).join('; ')})` : ''}`,
        record.backup)), note)
    }
    if (movedEntries(record).length > 0) {
      // Something still sits at a destination: keep the record and serve the legacy home.
      const settled = settleJournalInRecord(record, paths, ops, guard.db)
      if (settled !== null) return withNote(refuse('H13', 'early', refusalMessage(paths, `${notes.slice(1).join('; ')}. ${settled}`, record.backup)), note)
      return withNote(serve('H13', true, notes), note)
    }
    removeRecord(paths.record, ops)
    if (journalWasAway) {
      releaseExclusiveLock(lock)
      lock = null
      const again = guardAndLock(paths, options)
      if (!again.ok) {
        const skipped = serve(again.state === 'held' ? 'H4' : 'H5', true, [`data-home migration skipped: the legacy database is ${again.state} (${again.why}); retried next start`])
        return withNote({ ...skipped, row: 'H13', notes: [...notes, `re-run: ${skipped.row}`, ...skipped.notes] }, note)
      }
      lock = again.db
      note = note ?? again.note
    }
    const rerun = migrateLocked(paths, options, serve, refuse, lock)
    return withNote({ ...rerun, row: rerun.refusal ? rerun.row : 'H13', notes: [...notes, `re-run: ${rerun.row}`, ...rerun.notes] }, note)
  } finally {
    if (lock !== null) releaseExclusiveLock(lock)
  }
}

/**
 * Before serving the legacy home with the record kept (H10, H13): drop the
 * recorded journal from the record once it is back at its legacy path alone,
 * since the open that follows may replay and remove it, and a later start
 * must not read that as a journal that never came back. Null on success (or
 * nothing to drop); otherwise why the rewrite failed, and the caller refuses.
 * On failure the record still lists the journal, so the lock's release must
 * not delete it: the lock replayed a journal that was at the legacy path when
 * it was taken, and closing would remove it (note-9f2fb8c3).
 */
function settleJournalInRecord(record: DataHomeRecord, paths: Paths, ops: MoveOps, lock: Database): string | null {
  const settled = withoutSettledJournal(record, paths.legacyDb)
  if (settled === null) return null
  try {
    writeRecord(paths.record, settled, ops)
    return null
  } catch (error) {
    // The journal first: a failed temp cleanup must not leave it to the release.
    keepJournalOnRelease(lock)
    const primary = `Rewriting the record without the journal that is back in place failed (${error instanceof Error ? error.message : String(error)}), so the legacy database is not opened.`
    try {
      fs.rmSync(`${paths.record}.tmp`, { force: true })
      return primary
    } catch (cleanup) {
      return `${primary} Removing ${paths.record}.tmp failed too (${cleanup instanceof Error ? cleanup.message : String(cleanup)}).`
    }
  }
}

const JOURNAL_PLACES: Record<Exclude<JournalPlace, 'none-recorded' | 'legacy'>, string> = {
  destination: 'still at its destination',
  both: 'at both its legacy path and its destination',
  missing: 'at neither its legacy path nor its destination',
}

/** Rule J's refusal reason, or null when the recorded journal (if any) is back at its legacy path alone. */
function journalProblem(record: DataHomeRecord, paths: Paths): string | null {
  const place = recordedJournalPlace(record.moves, paths.legacyDb)
  if (journalAllowsLegacy(place)) return null
  const journal = record.moves.find((move) => move.from === `${paths.legacyDb}-journal`)!
  return `its recorded journal ${journal.from} is ${JOURNAL_PLACES[place as keyof typeof JOURNAL_PLACES]} (${journal.to})`
}
