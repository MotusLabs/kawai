// Online database backups (execution-safety-recovery D15). A snapshot runs on
// the server's own connection, never inside a transaction: `serialize()`
// copies the database under SQLite's shared lock for a few milliseconds (bun:
// sqlite is synchronous, so none of the server's own statements can run
// meanwhile, and an outside writer waits within its busy timeout), then the
// bytes go to `<name>.partial`, are fsynced, and are renamed into place. The
// copy is integrity-checked over a separate read-only connection; a copy that
// fails is renamed `.corrupt` (else removed, else remembered as known-bad),
// logged, recorded for the status, and never counted as good; a message that
// names a backup to restore re-checks it first (`newestGood`). Nothing is
// attached to the live connection and the live file is never copied. Backups
// stay in the directory given here and are never sent anywhere.
//
// Schedule: `startup` and `pre-migration-<n>` are taken synchronously by
// `migrateSchema` (nothing else runs yet, and a migration must wait for its
// checked backup); `interval` runs hourly, skipped when the connection's
// `total_changes()` still equals the value stored by the last snapshot of this
// process (the counter restarts with each process, and the startup snapshot
// stores the first value).
//
// The interval backup runs out of process (background-interval-backups D1–D5):
// a supervised copier takes the read lock, copies, writes, flushes, and checks
// the owned `.partial`; this thread checks identity before the spawn, then
// publishes only that checked file, in one synchronous block, after the
// supervisor has proved the copier reaped (`intervalBackup.ts`).
import fs from 'node:fs'
import path from 'node:path'
import { Database } from 'bun:sqlite'
import { logger } from '../logger'
import {
  backupFileName,
  formatStamp,
  newestBackup,
  parseBackupFile,
  rotationVictims,
  type BackupFile,
  type BackupReason,
} from './backupFiles'
import { integrityCheck, writeSnapshotFileSync } from './snapshotWrite'
import { IntervalAttempt, type AttemptOptions } from './intervalAttempt'
import { prepareInterval, settleInterval, type IntervalHost } from './intervalBackup'
import type { SupervisorRequest } from './backupProtocol'

export { integrityCheck }

export const BACKUP_INTERVAL_MS = 60 * 60 * 1000

/** Fixture-only cadence for the compiled-server witness (background-interval-backups D9). */
export const FIXTURE_INTERVAL_ENV = 'KAWAI_DB_BACKUP_FIXTURE_INTERVAL_MS'

/**
 * The interval a test fixture asks for: a whole number of milliseconds from
 * 1,000 to 600,000, else undefined (the hourly default). Not an operator setting.
 */
export function fixtureBackupIntervalMs(env: Record<string, string | undefined>): number | undefined {
  const raw = env[FIXTURE_INTERVAL_ENV]
  if (raw === undefined || !/^[0-9]+$/.test(raw)) return undefined
  const ms = Number(raw)
  return ms >= 1_000 && ms <= 600_000 ? ms : undefined
}

export type BackupOutcome =
  | { ok: true; reason: BackupReason; path: string; bytes: number; changes: number }
  | { ok: false; reason: BackupReason; path: string | null; error: string }

/** The read-only status the audit footer shows (D9): server-wide, newest per reason. */
export interface BackupStatus {
  dir: string
  newest: Array<{ reason: BackupReason; name: string; bytes: number; checked: 'ok' }>
  failures: Array<{ reason: BackupReason; path: string | null; error: string; at: string }>
}

export interface DatabaseBackupsOptions {
  db: Database
  /** The live database file; its stem names the backups. */
  dbPath: string
  /** Defaults to `backups/` beside the database. */
  dir?: string
  now?: () => number
  /** The copy step; tests substitute a torn copy. Defaults to `db.serialize()`. */
  serialize?: () => Uint8Array
  /** How a copy that failed its check is set aside; tests make these throw. Defaults to `fs`. */
  fileOps?: Pick<typeof fs, 'renameSync' | 'unlinkSync'>
  /** The backups-dir tightening step; tests make it throw. Defaults to `fs.chmodSync`. */
  chmod?: (path: string, mode: number) => void
  /** Interval attempt seams: the child command and the deadline. */
  attempt?: AttemptOptions
  /** Test-only: rewrites the supervisor request (stall hooks, small budgets). The server never sets it. */
  testRequest?: (request: SupervisorRequest) => SupervisorRequest
  /** Test-only: runs after the supervisor has exited and before settlement (the P8 window). */
  testBeforeSettle?: () => void | Promise<void>
  /** The copier's staging bound; defaults to half the available memory (D8). */
  stagingMaxBytes?: () => number
}

const MAX_FAILURES = 20
const SERIALIZE_ATTEMPTS = 3

export class DatabaseBackups {
  readonly dir: string
  private readonly stem: string
  private readonly now: () => number
  private lastStamp = ''
  /** `total_changes()` stored by this process's last good snapshot. */
  private lastChanges: number | null = null
  private inFlight: Promise<BackupOutcome> | null = null
  private attempt: IntervalAttempt | null = null
  /** The copier's reaping was never proved: the slot stays taken until restart (D5). */
  private unresolved = false
  /** The `.partial` an interval attempt is writing; rotation never deletes it. */
  private writing: string | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  private readonly failures: BackupStatus['failures'] = []
  /** Copies that failed their check but could be neither renamed nor removed: never good. */
  private readonly knownBad = new Set<string>()

  constructor(private readonly options: DatabaseBackupsOptions) {
    this.dir = options.dir ?? path.join(path.dirname(options.dbPath), 'backups')
    this.stem = path.basename(options.dbPath).replace(/\.[^.]*$/, '')
    this.now = options.now ?? Date.now
  }

  /** Take one backup, writing synchronously; returns once it is renamed and checked. */
  snapshotSync(reason: BackupReason): BackupOutcome {
    const taken = this.take(reason)
    if ('error' in taken) return this.fail(reason, null, taken.error)
    try {
      writeSnapshotFileSync(taken.final, taken.bytes)
    } catch (error) {
      return this.fail(reason, taken.partial, errorText(error))
    }
    return this.finish(reason, taken)
  }

  /**
   * Take one backup out of process (the interval path). Resolves once the
   * attempt has settled: published, or failed with the copier reaped. While an
   * attempt is in flight it resolves with that attempt.
   */
  snapshot(reason: BackupReason): Promise<BackupOutcome> {
    if (this.inFlight) return this.inFlight
    if (this.unresolved) return Promise.resolve({ ok: false, reason, path: null, error: 'cleanup unresolved' })
    const prepared = prepareInterval(this.host(), reason)
    if ('error' in prepared) return Promise.resolve(this.fail(reason, null, prepared.error))
    this.writing = path.basename(prepared.partial)
    const request = this.options.testRequest?.(prepared.request) ?? prepared.request
    const attempt = new IntervalAttempt(request, this.options.attempt)
    this.attempt = attempt
    const run = attempt.done.then(async result => {
      await this.options.testBeforeSettle?.()
      return settleInterval(this.host(), reason, prepared, result)
    })
    this.inFlight = run
    void run.finally(() => {
      if (this.inFlight !== run) return
      this.attempt = null
      if (this.unresolved) return
      this.inFlight = null
      this.writing = null
    })
    return run
  }

  /** One interval tick: null when skipped (unchanged, a backup still in flight, or cleanup unresolved). */
  async tick(): Promise<BackupOutcome | null> {
    if (this.inFlight || this.unresolved) return null
    if (this.lastChanges !== null && this.totalChanges() === this.lastChanges) return null
    return this.snapshot('interval')
  }

  /** Start the hourly interval backups. */
  start(intervalMs = BACKUP_INTERVAL_MS): void {
    if (this.timer) return
    this.timer = setInterval(() => {
      void this.tick().catch(error => logger.error('db_backup_tick_failed', { error: errorText(error) }))
    }, intervalMs)
    this.timer.unref?.()
  }

  /** Stop the schedule and cancel an attempt in flight; its promise settles once the supervisor exits. */
  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.attempt?.cancel('stopped')
  }

  /** Every backup file of this database, parsed; unrelated files are ignored. */
  files(): BackupFile[] {
    return listBackupFiles(this.dir, this.stem)
      .map(file => this.knownBad.has(file.name) ? { ...file, kind: 'corrupt' as const } : file)
  }

  /**
   * The newest backup for `reason` that passes its integrity check now, for a
   * message that tells the owner to restore it (D14): a copy left torn under
   * its good name by an earlier process is skipped, never named.
   */
  newestGood(reason: BackupReason): BackupFile | null {
    const candidates = this.files()
    for (let file = newestBackup(candidates, reason); file; file = newestBackup(candidates, reason)) {
      if (integrityCheck(path.join(this.dir, file.name)) === null) return file
      candidates.splice(candidates.indexOf(file), 1)
    }
    return null
  }

  /** Delete leftovers and rotated-out backups (startup and after each snapshot). */
  rotate(): void {
    for (const name of rotationVictims(this.files(), this.writing)) {
      try {
        fs.unlinkSync(path.join(this.dir, name))
      } catch (error) {
        logger.warn('db_backup_rotate_failed', { name, error: errorText(error) })
      }
    }
  }

  status(): BackupStatus {
    const files = this.files()
    const reasons = [...new Set(files.filter(file => file.kind === 'good').map(file => file.reason))].sort()
    const newest = reasons.flatMap(reason => {
      const file = newestBackup(files, reason)
      if (!file) return []
      let bytes = 0
      try { bytes = fs.statSync(path.join(this.dir, file.name)).size } catch { return [] }
      return [{ reason, name: file.name, bytes, checked: 'ok' as const }]
    })
    return { dir: this.dir, newest, failures: [...this.failures] }
  }

  /**
   * `serialize()` waits on the busy handler, but under a concurrent outside
   * writer it rarely returns no copy (bun reports "Out of memory"); measured
   * about once in 800 copies. Only that error is retried, each retry logged;
   * any other error fails the snapshot on the first try.
   */
  private copy(): Uint8Array {
    const serialize = this.options.serialize ?? (() => this.options.db.serialize())
    for (let attempt = 1; ; attempt++) {
      try {
        return serialize()
      } catch (error) {
        if (attempt >= SERIALIZE_ATTEMPTS || !isSpuriousSerializeError(error)) throw error
        logger.warn('db_backup_serialize_retry', { attempt, error: errorText(error) })
      }
    }
  }

  private totalChanges(): number {
    return Number((this.options.db.prepare('SELECT total_changes() AS n').get() as { n: number }).n)
  }

  /** Serialize under the shared lock; outside any transaction only (D15 step 1). */
  private take(reason: BackupReason):
    | { partial: string; final: string; bytes: Uint8Array; changes: number }
    | { error: string } {
    const { db } = this.options
    if (db.inTransaction) return { error: 'a transaction is open on the connection' }
    try {
      this.ensureDir()
      const changes = this.totalChanges()
      const bytes = this.copy()
      const { final, partial } = this.nextNames(reason)
      return { partial, final, bytes, changes }
    } catch (error) {
      return { error: errorText(error) }
    }
  }

  /** Create `backups/` owner-only. */
  private ensureDir(): void {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    // mkdir's mode applies only to a directory it creates; tighten one that
    // existed. A refusal here (an odd mount, an outside owner) must not fail
    // a backup the directory can still hold: log it and go on.
    try {
      ;(this.options.chmod ?? fs.chmodSync)(this.dir, 0o700)
    } catch (error) {
      logger.warn('db_backup_chmod_skipped', { dir: this.dir, error: errorText(error) })
    }
  }

  private nextNames(reason: BackupReason): { final: string; partial: string } {
    const final = path.join(this.dir, backupFileName(this.stem, this.nextStamp(), reason))
    return { final, partial: `${final}.partial` }
  }

  /** The narrow surface `intervalBackup.ts` works through. */
  private host(): IntervalHost {
    return {
      db: this.options.db,
      dbPath: this.options.dbPath,
      dir: this.dir,
      cancelled: () => this.attempt?.cancelled ?? null,
      stagingMaxBytes: this.options.stagingMaxBytes,
      ensureDir: () => this.ensureDir(),
      totalChanges: () => this.totalChanges(),
      nextNames: reason => this.nextNames(reason),
      setAside: (file, target) => this.setAside(file, target),
      fail: (reason, file, error) => this.fail(reason, file, error),
      published: changes => { this.lastChanges = changes; this.rotate() },
      rotate: () => this.rotate(),
      unresolved: () => { this.unresolved = true },
    }
  }

  private finish(reason: BackupReason, taken: { final: string; bytes: Uint8Array; changes: number }): BackupOutcome {
    const check = integrityCheck(taken.final)
    if (check !== null) {
      const { path: kept, note } = this.setAside(taken.final)
      const outcome = this.fail(reason, kept, `integrity check failed: ${check}${note}`)
      this.rotate()
      return outcome
    }
    this.lastChanges = taken.changes
    this.rotate()
    logger.info('db_backup_written', { reason, path: taken.final, bytes: taken.bytes.byteLength })
    return { ok: true, reason, path: taken.final, bytes: taken.bytes.byteLength, changes: taken.changes }
  }

  /**
   * Take a copy that failed its check out of the good set: renamed `.corrupt`
   * (kept for diagnosis), else removed, else remembered as known-bad so
   * `files()`, `newestGood`, and `status()` never count it.
   */
  private setAside(file: string, corrupt = `${file}.corrupt`): { path: string | null; note: string } {
    const ops = this.options.fileOps ?? fs
    let renameError: string
    try {
      ops.renameSync(file, corrupt)
      return { path: corrupt, note: '' }
    } catch (error) {
      renameError = errorText(error)
    }
    try {
      ops.unlinkSync(file)
      return { path: null, note: `; renaming it .corrupt failed (${renameError}), so it was removed` }
    } catch (error) {
      this.knownBad.add(path.basename(file))
      return { path: file, note: `; renaming it .corrupt failed (${renameError}) and removing it failed (${errorText(error)}), so it is kept out of the good backups` }
    }
  }

  private fail(reason: BackupReason, file: string | null, error: string): BackupOutcome {
    logger.error('db_backup_failed', { reason, path: file, error })
    this.failures.push({ reason, path: file, error, at: new Date(this.now()).toISOString() })
    if (this.failures.length > MAX_FAILURES) this.failures.shift()
    return { ok: false, reason, path: file, error }
  }

  /** Strictly increasing stamps, so two snapshots in one millisecond never collide. */
  private nextStamp(): string {
    let ms = this.now()
    let stamp = formatStamp(ms)
    while (stamp <= this.lastStamp) stamp = formatStamp(++ms)
    this.lastStamp = stamp
    return stamp
  }
}

/** Every backup file for `stem` in `dir`; a missing directory has none. */
export function listBackupFiles(dir: string, stem: string): BackupFile[] {
  let names: string[]
  try { names = fs.readdirSync(dir) } catch { return [] }
  return names.flatMap(name => parseBackupFile(stem, name) ?? [])
}

/** bun's report for a `serialize()` that returned no copy under a concurrent writer. */
function isSpuriousSerializeError(error: unknown): boolean {
  return errorText(error) === 'Out of memory'
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
