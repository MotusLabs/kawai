// The interval backup's production path (background-interval-backups,
// "Production witness"): `initDatabase` on generated rollback data, a known
// commit through the serving connection, then the real `start(intervalMs)`
// timer, which spawns the supervisor and the copier from source with the
// production command. Spies on `Database.prototype` are armed only after
// startup and prove the server thread neither serializes nor runs an
// integrity check. The P2 control corrupts an index page so the scheduled copy
// fails its check, and the L8 control stalls the copier after it takes the
// read lock and before it says so: the supervisor's bound, armed before the
// copier's first SQLite call, still ends it, and a serving commit succeeds.
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Database } from 'bun:sqlite'
import { initDatabase, type SessionDatabase } from '../db'
import { logger } from '../logger'
import { DatabaseBackups, integrityCheck } from '../dbSafety/backups'
import type { SupervisorRequest } from '../dbSafety/backupProtocol'
import { tapLines } from './helpers/intervalBackupFixture'

let dir: string
let dbPath: string
let backupsDir: string
let session: SessionDatabase | null = null
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-interval-'))
  dbPath = path.join(dir, 'kawai.db')
  backupsDir = path.join(dir, 'backups')
})
afterEach(() => {
  session?.close()
  session = null
  fs.rmSync(dir, { recursive: true, force: true })
})

const intervalNames = () => fs.readdirSync(backupsDir).filter(name => name.includes('-interval.db')).sort()

async function waitFor<T>(probe: () => T | null | undefined, timeoutMs = 20_000): Promise<T> {
  const started = Date.now()
  for (;;) {
    const value = probe()
    if (value !== null && value !== undefined) return value
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting')
    await Bun.sleep(20)
  }
}

/** Server-thread spies on every Database entry point, armed after startup. */
function armServerSpies() {
  const proto = Database.prototype as unknown as Record<string, (...args: unknown[]) => unknown>
  const statements: string[] = []
  const spies = (['prepare', 'query', 'exec', 'run'] as const).map(name => {
    const real = proto[name]!
    return spyOn(proto, name).mockImplementation(function (this: unknown, ...args: unknown[]) {
      if (typeof args[0] === 'string') statements.push(args[0])
      return real.apply(this, args)
    })
  })
  const serialize = spyOn(Database.prototype, 'serialize')
  return {
    serializeCalls: () => serialize.mock.calls.length,
    integrityStatements: () => statements.filter(sql => /integrity_check|quick_check/i.test(sql)),
    restore: () => { for (const spy of [...spies, serialize]) spy.mockRestore() },
  }
}

function startSession(): SessionDatabase {
  session = initDatabase({ path: dbPath })
  return session
}

// @covers: database-safety › Backups are online, verified, and never fail a live commit › The interval copy and check run off the server thread
test('the scheduled interval backup is copied and checked by a separate copier, and holds the known commit', async () => {
  const live = startSession()
  live.db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)').run('witness-known-row', 'committed')
  const written: Array<Record<string, unknown>> = []
  const info = spyOn(logger, 'info').mockImplementation((event: string, fields?: Record<string, unknown>) => {
    if (event === 'db_backup_written') written.push(fields ?? {})
  })
  const spies = armServerSpies()
  let file: string
  try {
    live.backups!.start(200)
    file = await waitFor(() => (written[0]?.reason === 'interval' ? String(written[0].path) : null))
    live.backups!.stop()
  } finally {
    spies.restore()
    info.mockRestore()
  }
  expect(spies.serializeCalls()).toBe(0)
  expect(spies.integrityStatements()).toEqual([])
  const event = written[0]!
  expect(typeof event.copierPid).toBe('number')
  expect(typeof event.supervisorPid).toBe('number')
  expect(new Set([event.copierPid, event.supervisorPid, process.pid]).size).toBe(3)
  expect(path.dirname(file)).toBe(backupsDir)
  expect(fs.readdirSync(backupsDir).filter(name => name.endsWith('.partial'))).toEqual([])
  expect(fs.statSync(file).mode & 0o777).toBe(0o600)
  // Verified after the spies are disarmed, and from a copy alone.
  const alone = path.join(dir, 'restored', 'kawai.db')
  fs.mkdirSync(path.dirname(alone))
  fs.copyFileSync(file, alone)
  expect(integrityCheck(alone)).toBeNull()
  const copy = new Database(alone, { readonly: true })
  expect(copy.prepare("SELECT value FROM app_settings WHERE key = 'witness-known-row'").get()).toEqual({ value: 'committed' })
  copy.close()
  expect(fs.readdirSync(path.dirname(alone))).toEqual(['kawai.db'])
  expect(live.backups!.status().failures).toEqual([])
}, 30_000)

/** Overwrite the cell area of an index's root page, outside SQLite. */
function corruptIndexPage(db: Database, file: string, index: string): void {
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

// @covers: database-safety › Backups are online, verified, and never fail a live commit › An interval copy is named only after its check
test('a scheduled copy of a database with a corrupted index page fails its check and gets no backup name', async () => {
  const live = startSession()
  live.db.exec('CREATE TABLE p2 (id INTEGER PRIMARY KEY, k TEXT)')
  live.db.exec('CREATE INDEX p2_k ON p2 (k)')
  const insert = live.db.prepare('INSERT INTO p2 (k) VALUES (?)')
  live.db.transaction(() => { for (let i = 0; i < 400; i++) insert.run(`key-${String(i).padStart(5, '0')}`) })()
  const earlier = fs.readdirSync(backupsDir).map(name => [name, fs.readFileSync(path.join(backupsDir, name))] as const)
  corruptIndexPage(live.db, dbPath, 'p2_k')
  const spies = armServerSpies()
  const errorLog = spyOn(logger, 'error').mockImplementation(() => {})
  let failure: { path: string | null; error: string }
  try {
    live.backups!.start(200)
    failure = await waitFor(() => live.backups!.status().failures[0])
    live.backups!.stop()
  } finally {
    spies.restore()
    errorLog.mockRestore()
  }
  expect(spies.serializeCalls()).toBe(0)
  expect(spies.integrityStatements()).toEqual([])
  expect(failure.error).toMatch(/^check: integrity check failed: /)
  expect(failure.path).toMatch(/-interval\.db\.corrupt$/)
  expect(fs.existsSync(failure.path!)).toBe(true)
  expect(intervalNames().filter(name => name.endsWith('-interval.db'))).toEqual([])
  expect(live.backups!.status().newest.some(entry => entry.reason === 'interval')).toBe(false)
  for (const [name, bytes] of earlier) expect(fs.readFileSync(path.join(backupsDir, name)).equals(bytes)).toBe(true)
}, 30_000)

const smallBudgets = (stall: SupervisorRequest['copier']['stall']) => (request: SupervisorRequest): SupervisorRequest => ({
  ...request, copier: { ...request.copier, acquireBusyMs: 200, lockBudgetMs: 500, stall },
})

/** Poll with a zero-timeout connection until a commit-level lock is refused. */
async function waitForReadLock(file: string, timeoutMs = 10_000): Promise<number> {
  const started = performance.now()
  for (;;) {
    const probe = new Database(file)
    try {
      probe.exec('PRAGMA busy_timeout = 0')
      probe.exec('BEGIN EXCLUSIVE')
      probe.exec('ROLLBACK')
    } catch (error) {
      if ((error as { code?: string }).code === 'SQLITE_BUSY') return performance.now()
      throw error
    } finally {
      probe.close()
    }
    if (performance.now() - started > timeoutMs) throw new Error('the copier never took the read lock')
    await Bun.sleep(5)
  }
}

/** L8's protocol evidence: no `locked`, the lock-phase kill, and the copier's SIGKILL exit after it. */
function expectKilledBeforeLocked(tap: ReturnType<typeof tapLines>) {
  expect(tap.find('copier', 'locked')).toBeNull()
  const armed = tap.find('supervisor', 'armed')!
  const killed = tap.find('supervisor', 'supervisor-killed')!
  const exit = tap.find('supervisor', 'copier-exit')!
  expect(killed.line.phase).toBe('lock')
  expect(exit.line).toMatchObject({ code: null, signal: 'SIGKILL' })
  expect(exit.at).toBeGreaterThanOrEqual(killed.at)
  return { armed, killed }
}

// @covers: database-safety › Interval backup locks are released under the supported operating model › A stall right after the lock is taken
test('a copier that stalls after taking the read lock and before reporting it is killed, and a serving commit succeeds', async () => {
  const live = startSession()
  // The serving connection's own DatabaseBackups, with test budgets and the stall hook.
  const backups = new DatabaseBackups({ db: live.db, dbPath, testRequest: smallBudgets('after-acquire') })
  live.db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)').run('before-stall', 'v')
  const errorLog = spyOn(logger, 'error').mockImplementation(() => {})
  const tap = tapLines()
  try {
    const outcome = backups.snapshot('interval')
    const lockSeen = await waitForReadLock(dbPath)
    const commitStarted = performance.now()
    live.db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)').run('serving-commit', 'v')
    const waited = performance.now() - commitStarted
    const settled = await outcome
    // The commit waits inside its busy timeout for the kill: 1,200 ms from `armed`, plus exit and one busy step.
    expect(waited).toBeLessThan(1_200 + 1_000)
    expect(lockSeen).toBeGreaterThan(0)
    expect(settled).toMatchObject({ ok: false, reason: 'interval' })
    expect(settled.ok === false && settled.error).toMatch(/^report: copier killed by the supervisor \(lock\), exit SIGKILL$/)
    // This thread was blocked in the commit, so line receipt times here are not the supervisor's clock;
    // the timing is the next test's.
    expectKilledBeforeLocked(tap)
  } finally {
    tap.restore()
    errorLog.mockRestore()
  }
  expect(live.db.prepare("SELECT value FROM app_settings WHERE key = 'serving-commit'").get()).toEqual({ value: 'v' })
  expect(intervalNames()).toEqual([])
}, 30_000)

test('a copier that stalls after taking the read lock is killed 1,200 ms after armed, within 100 ms, with no locked line', async () => {
  const live = startSession()
  const backups = new DatabaseBackups({ db: live.db, dbPath, testRequest: smallBudgets('after-acquire') })
  live.db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)').run('before-stall', 'v')
  const errorLog = spyOn(logger, 'error').mockImplementation(() => {})
  const tap = tapLines()
  try {
    // No serving commit and no synchronous work here: this thread stays idle, so each line's
    // receipt time is its arrival time, and the gap between two lines is the supervisor's gap.
    const outcome = backups.snapshot('interval')
    await waitForReadLock(dbPath)
    const settled = await outcome
    expect(settled.ok === false && settled.error).toMatch(/^report: copier killed by the supervisor \(lock\), exit SIGKILL$/)
    const { armed, killed } = expectKilledBeforeLocked(tap)
    // acquireBusyMs + lockBudgetMs + 500 = 1,200 ms from `armed`, plus 100 ms (L8).
    expect(killed.at - armed.at).toBeGreaterThanOrEqual(1_200 - 20)
    expect(killed.at - armed.at).toBeLessThan(1_200 + 100)
  } finally {
    tap.restore()
    errorLog.mockRestore()
  }
  expect(intervalNames()).toEqual([])
}, 30_000)

// @covers: database-safety › Interval backups run one at a time, stay fresh, and end › The server stops during a backup
test('a stop after the supervisor exits and before publication names no copy and keeps the marker', async () => {
  const live = startSession()
  let stopNext = false
  let backups: DatabaseBackups
  backups = new DatabaseBackups({ db: live.db, dbPath, testBeforeSettle: () => { if (stopNext) backups.stop() } })
  live.db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)').run('first', 'v')
  expect(await backups.snapshot('interval')).toMatchObject({ ok: true })
  live.db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)').run('before-stop', 'v')
  const errorLog = spyOn(logger, 'error').mockImplementation(() => {})
  try {
    const before = intervalNames()
    stopNext = true
    const outcome = await backups.snapshot('interval')
    stopNext = false
    expect(outcome).toEqual({ ok: false, reason: 'interval', path: null, error: 'stopped' })
    expect(intervalNames()).toEqual(before)
    expect(backups.status().failures.map(failure => failure.error)).toEqual(['stopped'])
  } finally {
    errorLog.mockRestore()
  }
  // The marker stayed at the first snapshot: with no further change, the next tick still runs.
  const next = await backups.tick()
  expect(next).toMatchObject({ ok: true, reason: 'interval' })
  const copy = new Database((next as { path: string }).path, { readonly: true })
  expect(copy.prepare("SELECT value FROM app_settings WHERE key = 'before-stop'").get()).toEqual({ value: 'v' })
  copy.close()
}, 30_000)

// @covers: database-safety › Backups are online, verified, and never fail a live commit › A failed check
test('repeated interval check failures keep only the newest three corrupt copies and every earlier good backup', async () => {
  const live = startSession()
  live.db.exec('CREATE TABLE p2 (id INTEGER PRIMARY KEY, k TEXT)')
  live.db.exec('CREATE INDEX p2_k ON p2 (k)')
  const insert = live.db.prepare('INSERT INTO p2 (k) VALUES (?)')
  live.db.transaction(() => { for (let i = 0; i < 400; i++) insert.run(`key-${String(i).padStart(5, '0')}`) })()
  const backups = new DatabaseBackups({ db: live.db, dbPath })
  const good = await backups.snapshot('interval')
  expect(good).toMatchObject({ ok: true })
  insert.run('after-good')
  const goodNames = fs.readdirSync(backupsDir).filter(name => !name.endsWith('.corrupt') && !name.endsWith('.partial'))
  corruptIndexPage(live.db, dbPath, 'p2_k')
  const errorLog = spyOn(logger, 'error').mockImplementation(() => {})
  const failures: string[] = []
  try {
    for (let i = 0; i < 5; i++) {
      const outcome = await backups.tick()
      failures.push(outcome && !outcome.ok ? outcome.error : 'unexpected')
    }
  } finally {
    errorLog.mockRestore()
  }
  expect(failures.every(error => error.startsWith('check: integrity check failed: '))).toBe(true)
  const names = fs.readdirSync(backupsDir)
  expect(names.filter(name => name.endsWith('.corrupt'))).toHaveLength(3)
  expect(names.filter(name => name.endsWith('.partial'))).toEqual([])
  expect(names.filter(name => !name.endsWith('.corrupt')).sort()).toEqual(goodNames.sort())
}, 60_000)
