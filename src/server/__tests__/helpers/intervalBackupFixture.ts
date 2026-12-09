// Shared fixture for the interval backup tests (background-interval-backups,
// "Acceptance oracles"): a temporary data directory per test, a serving
// `initDatabase` session, a line tap on the server's view of the supervisor's
// stdout, the test budgets and stall hooks, and the lock and corruption probes.
// Everything runs the real supervisor and copier from source.
import { afterEach, beforeEach, spyOn } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Database } from 'bun:sqlite'
import { initDatabase, type SessionDatabase } from '../../db'
import { LineCollector, type CopierStall, type SupervisorRequest, type SupervisorStall } from '../../dbSafety/backupProtocol'

export interface IntervalFixture {
  dir: string
  dbPath: string
  backupsDir: string
  /** Opens the serving database (startup backup included) once per test. */
  session: () => SessionDatabase
}

/** Registers per-test setup and teardown; read the fields inside a test. */
export function useIntervalFixture(): IntervalFixture {
  let current: SessionDatabase | null = null
  const fixture: IntervalFixture = {
    dir: '', dbPath: '', backupsDir: '',
    session: () => (current ??= initDatabase({ path: fixture.dbPath })),
  }
  beforeEach(() => {
    fixture.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-interval-'))
    fixture.dbPath = path.join(fixture.dir, 'kawai.db')
    fixture.backupsDir = path.join(fixture.dir, 'backups')
  })
  afterEach(() => {
    current?.close()
    current = null
    fs.rmSync(fixture.dir, { recursive: true, force: true })
  })
  return fixture
}

export async function waitFor<T>(probe: () => T | null | undefined, timeoutMs = 20_000): Promise<T> {
  const started = Date.now()
  for (;;) {
    const value = probe()
    if (value !== null && value !== undefined) return value
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting')
    await Bun.sleep(10)
  }
}

export interface TappedLine { at: number; line: Record<string, unknown> }

/**
 * Records every line the server reads from a supervisor, with its arrival
 * time, and calls `onLine` for each. Restore it in `finally`.
 */
export function tapLines(onLine: (line: Record<string, unknown>) => void = () => {}) {
  const seen: TappedLine[] = []
  const real = LineCollector.prototype.push
  const spy = spyOn(LineCollector.prototype, 'push').mockImplementation(function (this: LineCollector, chunk: Uint8Array) {
    const done = real.call(this, chunk)
    for (const text of done) {
      let line: Record<string, unknown>
      try { line = JSON.parse(text) as Record<string, unknown> } catch { line = { unparsed: text } }
      seen.push({ at: performance.now(), line })
      onLine(line)
    }
    return done
  })
  return {
    lines: seen,
    find: (from: string, ev: string) => seen.find(entry => entry.line.from === from && entry.line.ev === ev) ?? null,
    events: () => seen.map(entry => `${String(entry.line.from)}:${String(entry.line.ev)}`),
    restore: () => spy.mockRestore(),
  }
}

/** Rewrites the production request with test budgets and stall hooks. */
export function testRequest(options: {
  stall?: CopierStall
  supervisorStall?: SupervisorStall
  acquireBusyMs?: number
  lockBudgetMs?: number
  stagingMaxBytes?: number
}) {
  return (request: SupervisorRequest): SupervisorRequest => {
    const copier = { ...request.copier }
    if (options.acquireBusyMs !== undefined) copier.acquireBusyMs = options.acquireBusyMs
    if (options.lockBudgetMs !== undefined) copier.lockBudgetMs = options.lockBudgetMs
    if (options.stagingMaxBytes !== undefined) copier.stagingMaxBytes = options.stagingMaxBytes
    if (options.stall) copier.stall = options.stall
    return options.supervisorStall ? { ...request, copier, stall: options.supervisorStall } : { ...request, copier }
  }
}

/** Polls with a zero-timeout connection until a commit-level lock is refused; returns that time. */
export async function waitForReadLock(file: string, timeoutMs = 10_000): Promise<number> {
  const started = performance.now()
  for (;;) {
    if (refusesWriter(file)) return performance.now()
    if (performance.now() - started > timeoutMs) throw new Error('the copier never took the read lock')
    await Bun.sleep(5)
  }
}

/** Does a `busy_timeout = 0` writer find the database locked right now? */
export function refusesWriter(file: string): boolean {
  const probe = new Database(file)
  try {
    probe.exec('PRAGMA busy_timeout = 0')
    probe.exec('BEGIN EXCLUSIVE')
    probe.exec('ROLLBACK')
    return false
  } catch (error) {
    if ((error as { code?: string }).code === 'SQLITE_BUSY') return true
    throw error
  } finally {
    probe.close()
  }
}

/** Overwrites the cell area of an index's root page, outside SQLite. */
export function corruptIndexPage(db: Database, file: string, index: string): void {
  const { rootpage } = db.prepare('SELECT rootpage FROM sqlite_master WHERE name = ?').get(index) as { rootpage: number }
  const { page_size: pageSize } = db.prepare('PRAGMA page_size').get() as { page_size: number }
  const fd = fs.openSync(file, 'r+')
  try {
    fs.writeSync(fd, Buffer.alloc(pageSize / 2, 0x7a), 0, pageSize / 2, rootpage * pageSize - pageSize / 2)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
}

/** A table with an index, filled, so `corruptIndexPage` makes the check fail. */
export function seedIndexedTable(db: Database, rows = 400): void {
  db.exec('CREATE TABLE p2 (id INTEGER PRIMARY KEY, k TEXT)')
  db.exec('CREATE INDEX p2_k ON p2 (k)')
  const insert = db.prepare('INSERT INTO p2 (k) VALUES (?)')
  db.transaction(() => { for (let i = 0; i < rows; i++) insert.run(`key-${String(i).padStart(5, '0')}`) })()
}

export const setting = (db: Database, key: string, value = 'v') =>
  db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)').run(key, value)

/** Reads one setting from a backup file, read-only. */
export function settingIn(file: string, key: string): string | null {
  const copy = new Database(file, { readonly: true })
  try {
    const row = copy.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as { value: string } | null
    return row?.value ?? null
  } finally {
    copy.close()
  }
}

export const namesIn = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [])

/** Every file in `dir` with its bytes, to prove later that none changed. */
export function snapshotFiles(dir: string): Map<string, Buffer> {
  return new Map(namesIn(dir).map(name => [name, fs.readFileSync(path.join(dir, name))]))
}

export function sameFiles(dir: string, before: Map<string, Buffer>): boolean {
  return [...before].every(([name, bytes]) => fs.existsSync(path.join(dir, name)) && fs.readFileSync(path.join(dir, name)).equals(bytes))
}
