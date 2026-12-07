// dataHomeGuard.ts - The data-home migration's in-use guard and exclusive
// lock (rename-agentboard-to-kawai Decision 2 step 1, card-c0369dbc,
// decision-35670881, task 3.3). `initDatabase` keeps SQLite's rollback
// journal, where an idle connection holds no lock, so no SQLite signal says
// another process has the legacy database open. The guard therefore looks for
// open handles directly: on Linux the `/proc/<pid>/fd` links of every other
// process whose fd directory we can read are compared with the database's
// (dev, ino); unreadable ones (another uid, or a non-dumpable process of
// ours) and exited ones are skipped and counted. On macOS `lsof -t` lists the
// holders. A holder means "held" (H4); a check that cannot run, any other
// read error, or a legacy directory that is not ours alone (owner uid, no
// group or other bits, as `ensureDataDir` leaves it) means "unavailable"
// (H5). Only then does the resolver open its own connection with
// `locking_mode=EXCLUSIVE` and `BEGIN EXCLUSIVE` (no busy wait), where
// `SQLITE_BUSY` is also "held". The lock is held through the backup and the
// last rename, and released by closing the connection. Imports no logger.
import fs from 'node:fs'
import path from 'node:path'
import { Database } from 'bun:sqlite'

export type ProbeResult =
  | { state: 'free'; skipped: number }
  | { state: 'held'; pids: number[]; skipped: number }
  | { state: 'unavailable'; why: string }

export interface ProbeOptions {
  platform?: NodeJS.Platform
  procRoot?: string
  selfPid?: number
  /** Our uid, for the legacy directory precondition. */
  uid?: number
  /** Directory listing and stat, for /proc and the precondition; tests inject errors. */
  readdir?: (dir: string) => string[]
  stat?: (file: string) => fs.Stats
  /** `lsof -t <file>`: exit code and stdout; tests substitute it. */
  runLsof?: (file: string) => { exitCode: number | null; stdout: string } | null
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const SKIPPED_CODES = new Set(['EACCES', 'EPERM'])

/** Whether another process has `dbPath` open, or the check cannot tell. */
export function probeDatabaseInUse(dbPath: string, options: ProbeOptions = {}): ProbeResult {
  const platform = options.platform ?? process.platform
  const selfPid = options.selfPid ?? process.pid
  const stat = options.stat ?? ((file: string) => fs.statSync(file))
  const ours = privateDirectory(path.dirname(dbPath), options.uid ?? process.getuid?.() ?? -1, stat)
  if (ours !== null) return { state: 'unavailable', why: ours }
  if (platform === 'linux') return probeProc(dbPath, options.procRoot ?? '/proc', selfPid, options.readdir ?? ((dir) => fs.readdirSync(dir)), stat)
  if (platform === 'darwin') return probeLsof(dbPath, selfPid, options.runLsof ?? runLsof)
  return { state: 'unavailable', why: `no open-handle check on ${platform}` }
}

/** Null when `dir` is owned by `uid` with no group or other bits; else why not. */
function privateDirectory(dir: string, uid: number, stat: (file: string) => fs.Stats): string | null {
  let info: fs.Stats
  try {
    info = stat(dir)
  } catch (error) {
    return `${dir}: ${errorText(error)}`
  }
  if (info.uid !== uid) return `${dir} is owned by uid ${info.uid}, not ${uid}`
  if ((info.mode & 0o077) !== 0) return `${dir} has mode ${(info.mode & 0o777).toString(8)}, not private to its owner`
  return null
}

function probeProc(dbPath: string, procRoot: string, selfPid: number, readdir: (dir: string) => string[], stat: (file: string) => fs.Stats): ProbeResult {
  let target: fs.Stats
  let pids: number[]
  try {
    target = stat(dbPath)
    pids = readdir(procRoot).filter((name) => /^\d+$/.test(name)).map(Number)
  } catch (error) {
    return { state: 'unavailable', why: errorText(error) }
  }
  const holders: number[] = []
  let skipped = 0
  for (const pid of pids) {
    if (pid === selfPid) continue
    const fdDir = path.join(procRoot, String(pid), 'fd')
    let fds: string[]
    try {
      fds = readdir(fdDir)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? ''
      // A process that exited meanwhile is gone, not a holder.
      if (code === 'ENOENT') continue
      // Another uid's process, or a non-dumpable one of ours: unseen, counted (decision-35670881).
      if (SKIPPED_CODES.has(code)) {
        skipped += 1
        continue
      }
      return { state: 'unavailable', why: `${fdDir}: ${errorText(error)}` }
    }
    let unseen = false
    for (const fd of fds) {
      let linked: fs.Stats
      try {
        linked = stat(path.join(fdDir, fd))
      } catch (error) {
        // The same policy as the fd directory: a descriptor closed meanwhile is
        // gone, a permission refusal leaves this process unseen and counted,
        // and any other error means the check cannot tell (H5).
        const code = (error as NodeJS.ErrnoException).code ?? ''
        if (code === 'ENOENT') continue
        if (SKIPPED_CODES.has(code)) {
          unseen = true
          continue
        }
        return { state: 'unavailable', why: `${path.join(fdDir, fd)}: ${errorText(error)}` }
      }
      if (linked.dev === target.dev && linked.ino === target.ino) {
        holders.push(pid)
        unseen = false
        break
      }
    }
    if (unseen) skipped += 1
  }
  return holders.length > 0 ? { state: 'held', pids: holders, skipped } : { state: 'free', skipped }
}

function runLsof(file: string): { exitCode: number | null; stdout: string } | null {
  try {
    const proc = Bun.spawnSync(['lsof', '-t', file], { stdout: 'pipe', stderr: 'ignore' })
    return { exitCode: proc.exitCode, stdout: proc.stdout.toString() }
  } catch {
    return null
  }
}

function probeLsof(dbPath: string, selfPid: number, run: NonNullable<ProbeOptions['runLsof']>): ProbeResult {
  const result = run(dbPath)
  if (result === null) return { state: 'unavailable', why: 'lsof could not run' }
  const pids = result.stdout.split(/\s+/).filter(Boolean).map(Number).filter((pid) => Number.isInteger(pid) && pid !== selfPid)
  // lsof exits 1 with no output when nothing has the file open.
  if (result.exitCode !== 0 && !(result.exitCode === 1 && result.stdout.trim() === '')) {
    return { state: 'unavailable', why: `lsof exited ${result.exitCode}` }
  }
  return pids.length > 0 ? { state: 'held', pids, skipped: 0 } : { state: 'free', skipped: 0 }
}

export type LockResult = { ok: true; db: Database } | { ok: false; state: 'held' | 'unavailable'; why: string }

/**
 * Open `dbPath` read-write on a connection of our own and take the exclusive
 * lock with no busy wait. `SQLITE_BUSY` is "held"; any other failure is
 * "unavailable". The caller holds `db` until its last rename, then closes it.
 */
export function takeExclusiveLock(dbPath: string): LockResult {
  let db: Database | null = null
  try {
    db = new Database(dbPath, { readwrite: true, create: false })
    db.exec('PRAGMA busy_timeout = 0')
    db.exec('PRAGMA locking_mode = EXCLUSIVE')
    db.exec('BEGIN EXCLUSIVE')
    return { ok: true, db }
  } catch (error) {
    db?.close()
    const busy = /SQLITE_BUSY|database is locked/i.test(errorText(error)) || (error as { code?: string }).code === 'SQLITE_BUSY'
    return { ok: false, state: busy ? 'held' : 'unavailable', why: errorText(error) }
  }
}

/**
 * Make the coming release keep the legacy journal file. A lock taken while a
 * hot journal sat at the legacy path replayed it, and closing would delete
 * the file; a record that still lists the journal must find it at the next
 * start. PERSIST keeps the file with its header zeroed (no longer hot) and
 * creates none. A failure leaves the ordinary release, which the next start
 * reads as a missing journal and refuses.
 */
export function keepJournalOnRelease(db: Database): void {
  try {
    db.exec('ROLLBACK')
    db.exec('PRAGMA journal_mode = PERSIST')
  } catch {
    // Fail closed: see above.
  }
}

/** End the lock: roll back the empty transaction and close the connection. */
export function releaseExclusiveLock(db: Database): void {
  try {
    db.exec('ROLLBACK')
  } catch {
    // Nothing was written; closing releases the lock either way.
  }
  db.close()
}
