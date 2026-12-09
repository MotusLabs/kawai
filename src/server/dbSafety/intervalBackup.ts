// The server's two halves of an interval backup (background-interval-backups
// D4, D5). `prepareInterval` runs the pre-spawn guards on the serving
// connection: no open transaction, a supported journal mode, the serving file
// still at its path (`HAS_MOVED`), its identity (`expect`), and the marker read
// before the copy. `settleInterval` judges the finished attempt and publishes
// the copier's checked `.partial` in one synchronous block: the cancellation
// check, the serving identity, a no-follow `lstat` proving the file is the one
// the copier created, the rename, and only then the marker. Cleanup touches
// only a file that still matches the copier's `created` identity.
import fs from 'node:fs'
import path from 'node:path'
import type { Database } from 'bun:sqlite'
import { logger } from '../logger'
import type { BackupReason } from './backupFiles'
import { buildSupervisorRequest, type FileIdentity, type JournalMode, type SupervisorRequest } from './backupProtocol'
import { stagingMaxBytes, type AttemptResult, type CancelReason } from './intervalAttempt'
import type { BackupOutcome } from './backups'

const SQLITE_FCNTL_HAS_MOVED = 20
const ROLLBACK_MODES: readonly string[] = ['delete', 'truncate', 'persist']

export interface IntervalHost {
  db: Database
  dbPath: string
  dir: string
  cancelled: () => CancelReason | null
  stagingMaxBytes?: () => number
  ensureDir: () => void
  totalChanges: () => number
  nextNames: (reason: BackupReason) => { final: string; partial: string }
  setAside: (file: string, target: string) => { path: string | null; note: string }
  fail: (reason: BackupReason, file: string | null, error: string) => BackupOutcome
  /** Publication happened: store the marker and rotate. */
  published: (changes: number) => void
  /** Apply retention: leftover, corrupt, and per-reason caps. */
  rotate: () => void
  /** Reaping is unproven: keep the single-flight slot until restart. */
  unresolved: () => void
}

export interface PreparedInterval {
  final: string
  partial: string
  changes: number
  expect: FileIdentity
  request: SupervisorRequest
}

export function servingHasMoved(db: Database): boolean {
  const out = new Int32Array(2)
  db.fileControl(SQLITE_FCNTL_HAS_MOVED, out)
  return out[0] !== 0
}

function identityOf(file: string): FileIdentity {
  const stat = fs.statSync(file, { bigint: true })
  return { dev: String(stat.dev), ino: String(stat.ino) }
}

const sameIdentity = (a: FileIdentity, b: FileIdentity) => a.dev === b.dev && a.ino === b.ino
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error)

export function prepareInterval(host: IntervalHost, reason: BackupReason): PreparedInterval | { error: string } {
  const { db } = host
  if (db.inTransaction) return { error: 'a transaction is open on the connection' }
  try {
    const mode = String((db.query('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode).toLowerCase()
    if (!ROLLBACK_MODES.includes(mode) && mode !== 'wal') return { error: `mode: journal mode ${mode} is not supported by interval backups` }
    if (servingHasMoved(db)) {
      logger.error('db_backup_source_moved', { path: host.dbPath })
      return { error: 'identity: the database file was replaced at its path' }
    }
    const src = path.resolve(host.dbPath)
    const expect = identityOf(src)
    const changes = host.totalChanges()
    host.ensureDir()
    const { final, partial } = host.nextNames(reason)
    const request = buildSupervisorRequest({
      src, partial, expect, mode: mode as JournalMode,
      stagingMaxBytes: (host.stagingMaxBytes ?? stagingMaxBytes)(),
    })
    return { final, partial, changes, expect, request }
  } catch (error) {
    return { error: errorText(error) }
  }
}

/** Does `file` (not followed) still hold the copier's own regular file? */
function ownedFile(file: string, created: FileIdentity, bytes?: number): boolean {
  try {
    const stat = fs.lstatSync(file, { bigint: true })
    return stat.isFile() && stat.nlink === 1n && sameIdentity({ dev: String(stat.dev), ino: String(stat.ino) }, created)
      && (bytes === undefined || ((Number(stat.mode) & 0o777) === 0o600 && stat.size === BigInt(bytes)))
  } catch {
    return false
  }
}

export async function settleInterval(
  host: IntervalHost,
  reason: BackupReason,
  prepared: PreparedInterval,
  result: AttemptResult,
): Promise<BackupOutcome> {
  const { judgement } = result
  const pids = { supervisorPid: result.supervisorPid, copierPid: judgement.copierPid }
  if (!judgement.reaped) {
    host.unresolved()
    logger.error('db_backup_cleanup_unresolved', { reason, ...pids })
    const cause = judgement.outcome.ok ? 'no copier-exit' : `${judgement.outcome.stage}: ${judgement.outcome.error}`
    return host.fail(reason, null, `cleanup unresolved (${cause})`)
  }
  // Every reaped failure ends with rotation, so repeated failures stay under
  // the `.corrupt` and `.partial` caps (as `finish()` does for the synchronous path).
  const failed = (error: string, check = false): BackupOutcome => {
    const outcome = cleanUp(error, check)
    host.rotate()
    return outcome
  }
  const cleanUp = (error: string, check: boolean): BackupOutcome => {
    if (result.stderr) logger.warn('db_backup_child_stderr', { reason, ...pids, stderr: result.stderr })
    const created = judgement.created
    if (!created || !ownedFile(prepared.partial, created)) return host.fail(reason, null, error)
    if (check) {
      const { path: kept, note } = host.setAside(prepared.partial, `${prepared.final}.corrupt`)
      return host.fail(reason, kept, `${error}${note}`)
    }
    try {
      fs.unlinkSync(prepared.partial)
    } catch (unlinkError) {
      logger.warn('db_backup_partial_unlink_failed', { path: prepared.partial, error: errorText(unlinkError) })
    }
    return host.fail(reason, null, error)
  }
  if (result.cancelled) return failed(result.cancelled)
  if (!judgement.outcome.ok) {
    const { stage, error } = judgement.outcome
    return failed(`${stage}: ${error}`, stage === 'check')
  }
  const { report } = judgement.outcome
  // The publication block: synchronous, so `stop()` cannot interleave (D4 step 3).
  if (host.cancelled()) return failed(host.cancelled()!)
  let serving: FileIdentity | null = null
  try { serving = identityOf(path.resolve(host.dbPath)) } catch { /* replaced or gone */ }
  if (servingHasMoved(host.db) || !serving || !sameIdentity(serving, prepared.expect)) {
    return failed('identity: the database file was replaced at its path')
  }
  if (!ownedFile(prepared.partial, judgement.created!, report.bytes)) {
    const outcome = host.fail(reason, null, 'publication: the partial is no longer the file the copier created')
    host.rotate()
    return outcome
  }
  try {
    fs.renameSync(prepared.partial, prepared.final)
  } catch (error) {
    return failed(`publication: ${errorText(error)}`)
  }
  host.published(prepared.changes)
  logger.info('db_backup_written', {
    reason, path: prepared.final, bytes: report.bytes, ...pids, holdMs: report.holdMs, checkMs: report.checkMs,
  })
  // Durability of the new name across power loss; the backup is published either way.
  try {
    const dirFd = await fs.promises.open(host.dir, 'r')
    try { await dirFd.sync() } finally { await dirFd.close() }
  } catch (error) {
    logger.warn('db_backup_dir_fsync_failed', { dir: host.dir, error: errorText(error) })
  }
  return { ok: true, reason, path: prepared.final, bytes: report.bytes, changes: prepared.changes }
}
