// Lock release of the interval backup (background-interval-backups D3; oracles
// L1–L3, L10, and C2). The copier's own timer ends a slow read under the lock;
// the supervisor's SIGKILL, armed before the copier's first SQLite call, ends a
// copier that cannot run; a held write lock fails the copier's short busy wait;
// a copier never armed opens no connection; and serving commits every 10 ms on
// a 50 MB database all succeed while the copy stays a gap-free prefix.
import { expect, spyOn, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { logger } from '../logger'
import { DatabaseBackups } from '../dbSafety/backups'
import { refusesWriter, setting, tapLines, testRequest, useIntervalFixture, waitFor } from './helpers/intervalBackupFixture'

const fx = useIntervalFixture()

async function quietly<T>(run: () => Promise<T>): Promise<T> {
  const error = spyOn(logger, 'error').mockImplementation(() => {})
  try { return await run() } finally { error.mockRestore() }
}

/** Commits on the serving connection when the copier says it holds the lock; returns the commit's end. */
function commitOnLocked(db: Database) {
  const commit: { started: number; ended: number; error: unknown } = { started: 0, ended: 0, error: null }
  const tap = tapLines(line => {
    if (line.from !== 'copier' || line.ev !== 'locked') return
    commit.started = performance.now()
    try { setting(db, 'serving-commit') } catch (error) { commit.error = error }
    commit.ended = performance.now()
  })
  return { tap, commit }
}

// @covers: database-safety › Interval backup locks are released under the supported operating model › A lock held too long is released
test('a read that outlasts the lock budget is ended by the copier\'s own timer, with no kill, and the serving commit succeeds', async () => {
  const live = fx.session()
  setting(live.db, 'before')
  const backups = new DatabaseBackups({
    db: live.db, dbPath: fx.dbPath, testRequest: testRequest({ stall: 'last-read', acquireBusyMs: 200, lockBudgetMs: 500 }),
  })
  const { tap, commit } = commitOnLocked(live.db)
  let outcome
  try { outcome = await quietly(() => backups.snapshot('interval')) } finally { tap.restore() }
  expect(commit.error).toBeNull()
  expect(commit.ended - commit.started).toBeLessThan(500 + 250)
  expect(outcome).toEqual({ ok: false, reason: 'interval', path: null, error: 'copy: read lock budget exceeded' })
  expect(tap.find('copier', 'released')).not.toBeNull()
  expect(tap.find('supervisor', 'supervisor-killed')).toBeNull()
  expect(tap.find('supervisor', 'copier-exit')?.line).toMatchObject({ code: 0, signal: null })
  expect(live.db.prepare("SELECT value FROM app_settings WHERE key = 'serving-commit'").get()).toEqual({ value: 'v' })
}, 30_000)

// @covers: database-safety › Interval backup locks are released under the supported operating model › A stalled copy is stopped
test('a copier stopped while it holds the lock is killed by the supervisor within its bound, and the serving commit succeeds', async () => {
  const live = fx.session()
  setting(live.db, 'before')
  const backups = new DatabaseBackups({
    db: live.db, dbPath: fx.dbPath, testRequest: testRequest({ stall: 'stop-after-lock', acquireBusyMs: 200, lockBudgetMs: 500 }),
  })
  const { tap, commit } = commitOnLocked(live.db)
  let outcome
  try { outcome = await quietly(() => backups.snapshot('interval')) } finally { tap.restore() }
  const armedAt = tap.find('supervisor', 'armed')!.at
  expect(commit.error).toBeNull()
  // The kill comes 200 + 500 + 500 ms after `armed`; the waiting commit ends within 400 ms of it.
  expect(commit.ended - armedAt).toBeLessThan(200 + 500 + 500 + 400)
  expect(outcome).toEqual({
    ok: false, reason: 'interval', path: null, error: 'report: copier killed by the supervisor (lock), exit SIGKILL',
  })
  expect(tap.find('supervisor', 'copier-exit')?.line).toMatchObject({ code: null, signal: 'SIGKILL' })
  expect(tap.find('copier', 'report')).toBeNull()
  expect(live.db.prepare("SELECT value FROM app_settings WHERE key = 'serving-commit'").get()).toEqual({ value: 'v' })
}, 30_000)

test('a writer holding the database past the acquisition wait fails the copier at acquire, and its own commit succeeds', async () => {
  const live = fx.session()
  setting(live.db, 'before')
  const holder = Bun.spawn([process.execPath, '-e', `
    const { Database } = require('bun:sqlite')
    const db = new Database(${JSON.stringify(fx.dbPath)})
    db.exec('BEGIN EXCLUSIVE')
    db.prepare("INSERT INTO app_settings (key, value) VALUES ('holder', 'v')").run()
    console.log('held')
    Bun.sleepSync(3000)
    db.exec('COMMIT')
    db.close()
  `], { env: { PATH: process.env.PATH ?? '' }, stdout: 'pipe', stderr: 'pipe' })
  const reader = holder.stdout.getReader()
  expect(new TextDecoder().decode((await reader.read()).value)).toBe('held\n')
  const backups = new DatabaseBackups({ db: live.db, dbPath: fx.dbPath, testRequest: testRequest({ acquireBusyMs: 300 }) })
  const tap = tapLines()
  let outcome
  try { outcome = await quietly(() => backups.snapshot('interval')) } finally { tap.restore() }
  expect(outcome).toEqual({ ok: false, reason: 'interval', path: null, error: 'acquire: database is locked' })
  const waited = tap.lines.find(entry => entry.line.ev === 'fail')!.at - tap.find('supervisor', 'armed')!.at
  expect(waited).toBeGreaterThan(250)
  expect(waited).toBeLessThan(300 + 700)
  expect(await holder.exited).toBe(0)
  // The copier held nothing: a writer that never waits commits at once.
  const second = new Database(fx.dbPath)
  second.exec('PRAGMA busy_timeout = 0')
  second.prepare("INSERT INTO app_settings (key, value) VALUES ('second', 'v')").run()
  second.close()
  expect(live.db.prepare("SELECT key FROM app_settings WHERE key IN ('holder', 'second') ORDER BY key").all())
    .toEqual([{ key: 'holder' }, { key: 'second' }])
}, 30_000)

test('a copier that never receives armed fails at supervisor and opens no connection', async () => {
  const live = fx.session()
  setting(live.db, 'before')
  // A kill bound past the copier's 5 s arm wait (2,000 + 3,000 + 500 ms), so the copier's own refusal is seen.
  const backups = new DatabaseBackups({
    db: live.db, dbPath: fx.dbPath,
    testRequest: testRequest({ supervisorStall: 'withhold-armed', acquireBusyMs: 2_000, lockBudgetMs: 3_000 }),
  })
  const tap = tapLines()
  let refused = false
  let settled = false
  try {
    const outcome = quietly(() => backups.snapshot('interval')).finally(() => { settled = true })
    while (!settled) {
      refused ||= refusesWriter(fx.dbPath)
      await Bun.sleep(20)
    }
    expect(await outcome).toEqual({
      ok: false, reason: 'interval', path: null, error: 'supervisor: the supervisor did not arm the lock bound',
    })
  } finally {
    tap.restore()
  }
  expect(refused).toBe(false)
  expect(tap.find('copier', 'locked')).toBeNull()
  expect(tap.find('supervisor', 'armed')).toBeNull()
  const failedAt = tap.lines.find(entry => entry.line.ev === 'fail')!.at
  expect(failedAt - tap.find('copier', 'acquiring')!.at).toBeGreaterThan(4_500)
}, 30_000)

// @covers: database-safety › Backups are online, verified, and never fail a live commit › A backup during activity
test('serving commits every 10 ms during a backup of a 50 MB database all succeed, and the copy is a gap-free prefix', async () => {
  const live = fx.session()
  live.db.exec('CREATE TABLE bulk (id INTEGER PRIMARY KEY, v BLOB)')
  live.db.exec('CREATE TABLE c2 (k INTEGER PRIMARY KEY)')
  const fill = live.db.prepare('INSERT INTO bulk (v) VALUES (randomblob(1048576))')
  live.db.transaction(() => { for (let i = 0; i < 52; i++) fill.run() })()
  // With full fsyncs a commit on this file takes ~24 ms on the development host,
  // so a 10 ms writer never leaves the file idle and the copier cannot take its
  // read lock at all (the C1 behaviour). Unsynced commits keep the cadence the
  // oracle assumes: short commits with idle gaps between them.
  live.db.exec('PRAGMA synchronous = OFF')
  const insert = live.db.prepare('INSERT INTO c2 (k) VALUES (?)')
  let next = 0
  const errors: unknown[] = []
  const writer = setInterval(() => {
    try { insert.run(next++) } catch (error) { errors.push(error) }
  }, 10)
  // As in C1, a dense writer may keep the copier from its read lock within the
  // 500 ms acquisition wait: such an attempt fails visibly at acquire, and the
  // next one runs. Attempts repeat while the writer runs until one publishes.
  const attempts: string[] = []
  let outcome
  try {
    await waitFor(() => (next >= 5 ? true : null))
    for (let i = 0; i < 20 && !outcome?.ok; i++) {
      outcome = await quietly(async () => (await live.backups!.tick())!)
      attempts.push(outcome.ok ? 'ok' : outcome.error)
    }
    await Bun.sleep(50)
  } finally {
    clearInterval(writer)
  }
  expect(errors).toEqual([])
  expect(attempts.slice(0, -1).every(error => error.startsWith('acquire: '))).toBe(true)
  expect(outcome).toMatchObject({ ok: true, reason: 'interval' })
  const copy = new Database((outcome as { path: string }).path, { readonly: true })
  const keys = (copy.prepare('SELECT k FROM c2 ORDER BY k').all() as Array<{ k: number }>).map(row => row.k)
  copy.close()
  expect(keys.length).toBeGreaterThanOrEqual(5)
  expect(keys).toEqual(Array.from({ length: keys.length }, (_, i) => i))
  expect(live.db.prepare('SELECT count(*) AS n FROM c2').get()).toEqual({ n: next })
}, 60_000)
