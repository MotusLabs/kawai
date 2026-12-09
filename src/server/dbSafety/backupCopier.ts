// The interval backup's copier role (background-interval-backups D2), started
// by the supervisor as this executable with `KAWAI_DB_BACKUP_CHILD=copier`. It
// does all SQLite work of an interval backup: it creates the owned `.partial`,
// takes the shared lock only after the supervisor has armed its kill bound,
// reads the locked file into memory within the lock budget, writes and flushes
// the copy, and checks it. It never writes the live database, its journal, or
// its WAL. Imports stay to `node:*`, `bun:sqlite`, and the logger-free
// `snapshotWrite.ts` and `backupProtocol.ts` (D7).
import fs from 'node:fs'
import { Database } from 'bun:sqlite'
import {
  ARM_WAIT_MS,
  HOLD_AFTER_LOCK_MS,
  PAUSE_BEFORE_ACQUIRE_MS,
  parseCopierRequest,
  type CopierLine,
  type CopierRequest,
  type FailStage,
  type FileIdentity,
} from './backupProtocol'
import { integrityCheck, prefetchFile } from './snapshotWrite'

const CHUNK = 8 << 20
const SQLITE_FCNTL_HAS_MOVED = 20
const SERIALIZE_ATTEMPTS = 3
const PPID_POLL_MS = 500
const SQLITE_MAGIC = Buffer.from('SQLite format 3\0', 'latin1')

class StageError extends Error {
  constructor(readonly stage: FailStage, message: string) { super(message) }
}

function emit(line: CopierLine): void {
  writeAll(1, `${JSON.stringify(line)}\n`)
}

function writeAll(fd: number, text: string): void {
  const bytes = Buffer.from(text)
  for (let offset = 0; offset < bytes.length;) {
    try {
      offset += fs.writeSync(fd, bytes, offset)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EAGAIN') throw error
      Bun.sleepSync(1)
    }
  }
}

const identityOf = (stat: fs.BigIntStats): FileIdentity => ({ dev: String(stat.dev), ino: String(stat.ino) })
const sameIdentity = (a: FileIdentity, b: FileIdentity) => a.dev === b.dev && a.ino === b.ino
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error)

/** Lines on stdin: the request first, then `armed`. */
class StdinLines {
  private readonly reader = Bun.stdin.stream().getReader()
  private readonly decoder = new TextDecoder()
  private buffer = ''

  async next(timeoutMs: number | null): Promise<string | null> {
    const deadline = timeoutMs === null ? null : Date.now() + timeoutMs
    for (;;) {
      const index = this.buffer.indexOf('\n')
      if (index >= 0) {
        const line = this.buffer.slice(0, index)
        this.buffer = this.buffer.slice(index + 1)
        return line
      }
      const read = this.reader.read()
      const chunk = deadline === null
        ? await read
        : await Promise.race([read, Bun.sleep(Math.max(0, deadline - Date.now())).then(() => null)])
      if (chunk === null || chunk.done) return null
      this.buffer += this.decoder.decode(chunk.value, { stream: true })
    }
  }
}

function hasMoved(db: Database): boolean {
  const out = new Int32Array(2)
  db.fileControl(SQLITE_FCNTL_HAS_MOVED, out)
  return out[0] !== 0
}

/** Step 3.5: the path, the copier's SQLite file, and (rollback) the raw descriptor are one inode. */
function checkIdentity(request: CopierRequest, db: Database, fd: number | null): void {
  const before = identityOf(fs.statSync(request.src, { bigint: true }))
  const moved = hasMoved(db)
  const after = identityOf(fs.statSync(request.src, { bigint: true }))
  const raw = fd === null ? request.expect : identityOf(fs.fstatSync(fd, { bigint: true }))
  if (moved || !sameIdentity(before, after) || !sameIdentity(before, raw) || !sameIdentity(before, request.expect)) {
    throw new StageError('identity', 'the database file was replaced at its path')
  }
}

function acquire(request: CopierRequest): Database {
  let db: Database | null = null
  try {
    db = new Database(request.src, { readonly: true })
    db.exec(`PRAGMA busy_timeout = ${request.acquireBusyMs}`)
    db.exec('BEGIN')
    db.prepare('PRAGMA schema_version').get()
    return db
  } catch (error) {
    try { db?.close() } catch { /* already failing */ }
    throw new StageError('acquire', errorText(error))
  }
}

/** Rollback modes (step 3): parallel reads of the locked file, ended by the lock budget. */
async function copyRollback(request: CopierRequest, lines: StdinLines): Promise<{ image: Buffer; holdMs: number }> {
  const fd = fs.openSync(request.src, 'r')
  let db: Database | null = null
  try {
    await waitForArmed(lines)
    await stallBeforeAcquire(request)
    db = acquire(request)
    if (request.stall === 'after-acquire') Bun.sleepSync(60_000)
    emit({ ev: 'locked' })
    const lockedAt = performance.now()
    const budget = new Promise<'budget'>(resolve => setTimeout(() => resolve('budget'), request.lockBudgetMs))
    let image: Buffer
    try {
      checkIdentity(request, db, fd)
      const header = Buffer.alloc(2)
      fs.readSync(fd, header, 0, 2, 18)
      if (header[0] !== 1 || header[1] !== 1) throw new StageError('identity', 'journal mode changed')
      if (request.stall === 'stop-after-lock') process.kill(process.pid, 'SIGSTOP')
      // The locked file's own size, not the preflight's: it may have grown in between.
      const size = Number(fs.fstatSync(fd).size)
      withinStagingBound(request, size)
      image = Buffer.allocUnsafe(size)
      const winner = await Promise.race([readAll(fd, image, request.stall === 'last-read'), budget])
      if (winner === 'budget') throw new StageError('copy', 'read lock budget exceeded')
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      emit({ ev: 'released' })
      throw error
    }
    emit({ ev: 'released' })
    return { image, holdMs: Math.round(performance.now() - lockedAt) }
  } finally {
    // The connection closes before the raw descriptor: closing any descriptor
    // on the file drops this process's POSIX locks on it.
    db?.close()
    fs.closeSync(fd)
  }
}

function readAll(fd: number, image: Buffer, stallLast: boolean): Promise<'done'> {
  const jobs: Promise<void>[] = []
  for (let offset = 0; offset < image.length; offset += CHUNK) {
    const length = Math.min(CHUNK, image.length - offset)
    if (stallLast && offset + length >= image.length) { jobs.push(new Promise(() => {})); continue }
    jobs.push(new Promise((resolve, reject) => fs.read(fd, image, offset, length, offset, (error, read) => {
      if (error) reject(error)
      else if (read !== length) reject(new StageError('copy', 'short read'))
      else resolve()
    })))
  }
  return Promise.all(jobs).then(() => 'done' as const)
}

/** WAL mode (step 4): one read transaction never blocks commits; serialize inside it. */
async function copyWal(request: CopierRequest, lines: StdinLines): Promise<{ image: Buffer; holdMs: number; retries: number }> {
  await waitForArmed(lines)
  await stallBeforeAcquire(request)
  const db = acquire(request)
  try {
    if (request.stall === 'after-acquire') Bun.sleepSync(60_000)
    emit({ ev: 'locked' })
    const lockedAt = performance.now()
    let image: Buffer
    let retries = 0
    try {
      checkIdentity(request, db, null)
      // The snapshot's logical size, WAL frames included; the main file's size says nothing of them.
      const pages = db.prepare('PRAGMA page_count').get() as { page_count: number }
      const pageSize = db.prepare('PRAGMA page_size').get() as { page_size: number }
      withinStagingBound(request, pages.page_count * pageSize.page_size)
      // A WAL reader blocks no commit; the test hold lets commits land during the capture (P10).
      if (request.stall === 'hold-after-lock') await Bun.sleep(HOLD_AFTER_LOCK_MS)
      for (;;) {
        try {
          image = Buffer.from(db.serialize())
          break
        } catch (error) {
          if (retries + 1 >= SERIALIZE_ATTEMPTS || errorText(error) !== 'Out of memory') throw new StageError('copy', errorText(error))
          retries++
        }
      }
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      emit({ ev: 'released' })
      throw error
    }
    emit({ ev: 'released' })
    // A standalone copy: rollback journal format, so checking it makes no sidecars.
    image[18] = 1
    image[19] = 1
    return { image, holdMs: Math.round(performance.now() - lockedAt), retries }
  } finally {
    db.close()
  }
}

/** D8: the locked image must fit the staging bound before any buffer for it exists. */
function withinStagingBound(request: CopierRequest, bytes: number): void {
  if (bytes > request.stagingMaxBytes) throw new StageError('copy', 'database larger than staging bound')
}

async function waitForArmed(lines: StdinLines): Promise<void> {
  emit({ ev: 'acquiring' })
  const line = await lines.next(ARM_WAIT_MS)
  if (line !== 'armed') throw new StageError('supervisor', 'the supervisor did not arm the lock bound')
}

/** Test-only waits after `armed`, before any SQLite call (oracles F2, L4, C4). */
async function stallBeforeAcquire(request: CopierRequest): Promise<void> {
  // The open stdin reader keeps the process alive while it waits.
  if (request.stall === 'before-acquire') await new Promise(() => {})
  if (request.stall === 'pause-before-acquire') await Bun.sleep(PAUSE_BEFORE_ACQUIRE_MS)
}

/** Step 5: the image is one whole SQLite file. */
function validateImage(image: Buffer): void {
  if (image.length < 100 || !image.subarray(0, 16).equals(SQLITE_MAGIC)) throw new StageError('copy', 'not a SQLite image')
  const raw = image.readUInt16BE(16)
  const pageSize = raw === 1 ? 65536 : raw
  if (pageSize < 512 || (pageSize & (pageSize - 1)) !== 0) throw new StageError('copy', `bad page size ${raw}`)
  if (image.length % pageSize !== 0) throw new StageError('copy', 'image length is not a whole number of pages')
  if (image.readUInt32BE(92) === image.readUInt32BE(24) && image.readUInt32BE(28) !== image.length / pageSize) {
    throw new StageError('copy', 'in-header page count does not match the image')
  }
}

/** Step 6: chunked writes, each followed by fdatasync, so little dirty data waits for a flush. */
function writeImage(out: number, image: Buffer): void {
  for (let offset = 0; offset < image.length;) {
    const length = Math.min(CHUNK, image.length - offset)
    let written = 0
    while (written < length) written += fs.writeSync(out, image, offset + written, length - written, offset + written)
    offset += length
    fs.fdatasyncSync(out)
  }
  fs.fsyncSync(out)
}

function ownedRegularFile(partial: string, created: FileIdentity): boolean {
  const stat = fs.lstatSync(partial, { bigint: true })
  return stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1n && sameIdentity(identityOf(stat), created)
}

async function run(request: CopierRequest, lines: StdinLines): Promise<void> {
  let out: number
  try {
    const flags = fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW | fs.constants.O_WRONLY
    out = fs.openSync(request.partial, flags, 0o600)
  } catch (error) {
    throw new StageError('write', errorText(error))
  }
  try {
    const created = identityOf(fs.fstatSync(out, { bigint: true }))
    emit({ ev: 'created', ...created })
    const source = fs.statSync(request.src, { bigint: true })
    if (!sameIdentity(identityOf(source), request.expect)) throw new StageError('identity', 'the database file was replaced at its path')
    if (source.size > BigInt(request.stagingMaxBytes)) throw new StageError('copy', 'database larger than staging bound')
    // Warms the page cache without a lock, no further than the size just approved.
    prefetchFile(request.src, Number(source.size))
    const copied = request.mode === 'wal'
      ? await copyWal(request, lines)
      : { ...(await copyRollback(request, lines)), retries: 0 }
    validateImage(copied.image)
    writeImage(out, copied.image)
    fs.closeSync(out)
    out = -1
    const checkStarted = performance.now()
    if (!ownedRegularFile(request.partial, created)) throw new StageError('check', 'the partial is no longer the file this copier created')
    const check = integrityCheck(request.partial)
    if (!ownedRegularFile(request.partial, created)) throw new StageError('check', 'the partial is no longer the file this copier created')
    if (check !== null) throw new StageError('check', `integrity check failed: ${check}`)
    emit({
      ev: 'report', ok: true, bytes: copied.image.length, holdMs: copied.holdMs,
      checkMs: Math.round(performance.now() - checkStarted), retries: copied.retries, mode: request.mode,
    })
  } finally {
    if (out !== -1) fs.closeSync(out)
  }
}

async function main(): Promise<void> {
  const parent = process.ppid
  // The supervisor may itself be killed; an orphaned copier ends on its own.
  setInterval(() => { if (process.ppid !== parent) process.exit(1) }, PPID_POLL_MS).unref()
  const lines = new StdinLines()
  const request = parseCopierRequest((await lines.next(ARM_WAIT_MS)) ?? '')
  if (!request) {
    emit({ ev: 'fail', stage: 'request', error: 'missing or invalid copier request' })
    process.exit(2)
  }
  try {
    await run(request, lines)
  } catch (error) {
    emit({ ev: 'fail', stage: error instanceof StageError ? error.stage : 'copy', error: errorText(error) })
  }
  process.exit(0)
}

await main()
