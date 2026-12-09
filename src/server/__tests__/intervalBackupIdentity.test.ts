// Identity, journal modes, and the memory bound of the interval backup
// (background-interval-backups D2, D5, D8; oracles C3–C7 and P6). The serving
// connection refuses before any spawn when its file has moved or its journal
// mode is unsupported; the copier refuses a path replaced after it created its
// partial, a hot journal, and a file over the staging bound; a WAL database is
// copied with its WAL-only commits and normalized to a standalone file.
import { describe, expect, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { Database } from 'bun:sqlite'
import { logger } from '../logger'
import { DatabaseBackups, integrityCheck } from '../dbSafety/backups'
import { buildSupervisorRequest } from '../dbSafety/backupProtocol'
import { IntervalAttempt } from '../dbSafety/intervalAttempt'
import { namesIn, setting, settingIn, tapLines, testRequest, useIntervalFixture } from './helpers/intervalBackupFixture'

const fx = useIntervalFixture()

const intervals = () => namesIn(fx.backupsDir).filter(name => name.endsWith('-interval.db'))

/** Puts a byte-identical copy of the database at its path; open connections keep the old inode. */
function replaceAtPath(file: string): void {
  const other = `${file}.replacement`
  fs.copyFileSync(file, other)
  fs.renameSync(other, file)
}

async function quietly<T>(run: () => Promise<T>): Promise<T> {
  const error = spyOn(logger, 'error').mockImplementation(() => {})
  try { return await run() } finally { error.mockRestore() }
}

describe('the serving connection refuses before any spawn', () => {
  // @covers: database-safety › Backups are online, verified, and never fail a live commit › The database file is replaced at its path
  test('when the file at the path was replaced, with stage identity and no supervisor', async () => {
    const live = fx.session()
    setting(live.db, 'before-replace')
    replaceAtPath(fx.dbPath)
    const moved: unknown[] = []
    const error = spyOn(logger, 'error').mockImplementation((event: string) => { if (event === 'db_backup_source_moved') moved.push(event) })
    const tap = tapLines()
    let outcome
    try { outcome = await live.backups!.snapshot('interval') } finally { tap.restore(); error.mockRestore() }
    expect(outcome).toEqual({ ok: false, reason: 'interval', path: null, error: 'identity: the database file was replaced at its path' })
    expect(tap.lines).toEqual([])
    expect(moved).toHaveLength(1)
    expect(live.backups!.status().failures.map(failure => failure.error)).toEqual(['identity: the database file was replaced at its path'])
    expect(intervals()).toEqual([])
  }, 30_000)

  // Bun's SQLite refuses `journal_mode = off` (it stays `delete`), so for `off`
  // the serving connection's answer to the mode query is stubbed.
  async function refusesMode(mode: 'memory' | 'off') {
    const live = fx.session()
    setting(live.db, 'unsupported-mode')
    if (mode === 'memory') live.db.exec('PRAGMA journal_mode = memory')
    const realQuery = live.db.query.bind(live.db)
    const query = spyOn(live.db, 'query').mockImplementation(((sql: string) => sql === 'PRAGMA journal_mode' && mode === 'off'
      ? { get: () => ({ journal_mode: 'off' }) }
      : realQuery(sql)) as never)
    const tap = tapLines()
    let outcome
    try { outcome = await quietly(() => live.backups!.snapshot('interval')) } finally { tap.restore(); query.mockRestore() }
    expect(outcome).toEqual({ ok: false, reason: 'interval', path: null, error: `mode: journal mode ${mode} is not supported by interval backups` })
    expect(tap.lines).toEqual([])
    expect(intervals()).toEqual([])
  }

  test('when the journal mode is memory, with stage mode and no supervisor', () => refusesMode('memory'), 30_000)
  test('when the journal mode is off, with stage mode and no supervisor', () => refusesMode('off'), 30_000)
})

// @covers: database-safety › Backups are online, verified, and never fail a live commit › The database file is replaced at its path
test('a path replaced after the copier created its partial and before the lock fails in the copier with stage identity', async () => {
  const live = fx.session()
  setting(live.db, 'before-replace')
  const backups = new DatabaseBackups({ db: live.db, dbPath: fx.dbPath, testRequest: testRequest({ stall: 'pause-before-acquire' }) })
  const tap = tapLines(line => { if (line.from === 'supervisor' && line.ev === 'armed') replaceAtPath(fx.dbPath) })
  let outcome
  try { outcome = await quietly(() => backups.snapshot('interval')) } finally { tap.restore() }
  expect(outcome).toEqual({ ok: false, reason: 'interval', path: null, error: 'identity: the database file was replaced at its path' })
  // The copier refused on its own identity bracket under the lock, before any report.
  expect(tap.lines.map(entry => entry.line).find(line => line.ev === 'fail')).toEqual({
    from: 'copier', ev: 'fail', stage: 'identity', error: 'the database file was replaced at its path',
  })
  expect(tap.find('copier', 'report')).toBeNull()
  expect(namesIn(fx.backupsDir).filter(name => name.includes('-interval.db'))).toEqual([])
}, 30_000)

test('a hot journal beside the database fails the copier at acquire and leaves both files byte-identical', async () => {
  const dbPath = path.join(fx.dir, 'hot.db')
  const seed = new Database(dbPath)
  seed.exec('PRAGMA journal_mode = delete')
  seed.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, v BLOB)')
  seed.close()
  // A writer that spills an open transaction to the file, then dies without committing.
  const writer = Bun.spawn([process.execPath, '-e', `
    const { Database } = require('bun:sqlite')
    const db = new Database(${JSON.stringify(dbPath)})
    db.exec('PRAGMA cache_size = 1')
    db.exec('BEGIN')
    const insert = db.prepare('INSERT INTO t (v) VALUES (randomblob(1024))')
    for (let i = 0; i < 2000; i++) insert.run()
    process.kill(process.pid, 'SIGKILL')
  `], { env: { PATH: process.env.PATH ?? '' }, stdout: 'ignore', stderr: 'ignore' })
  expect(await writer.exited).not.toBe(0)
  const journal = `${dbPath}-journal`
  expect(fs.statSync(journal).size).toBeGreaterThan(0)
  const before = [fs.readFileSync(dbPath), fs.readFileSync(journal)]
  const stat = fs.statSync(dbPath, { bigint: true })
  fs.mkdirSync(fx.backupsDir, { mode: 0o700 })
  const request = buildSupervisorRequest({
    src: dbPath, partial: path.join(fx.backupsDir, 'hot-interval.db.partial'),
    expect: { dev: String(stat.dev), ino: String(stat.ino) }, mode: 'delete', stagingMaxBytes: 1 << 30,
  })
  const result = await new IntervalAttempt(request).done
  expect(result.judgement.reaped).toBe(true)
  // SQLite's read-only connection may not roll back a hot journal (SQLITE_READONLY_ROLLBACK).
  expect(result.judgement.outcome).toEqual({ ok: false, stage: 'acquire', error: 'attempt to write a readonly database' })
  expect(fs.readFileSync(dbPath).equals(before[0]!)).toBe(true)
  expect(fs.readFileSync(journal).equals(before[1]!)).toBe(true)
}, 30_000)

test('a database over the staging bound fails at copy before the copier opens it for reading', async () => {
  const live = fx.session()
  setting(live.db, 'staged')
  const backups = new DatabaseBackups({ db: live.db, dbPath: fx.dbPath, stagingMaxBytes: () => 4096 })
  const tap = tapLines()
  // Unreadable to any new opener: a read before the bound check would fail with EACCES instead.
  fs.chmodSync(fx.dbPath, 0o000)
  let outcome
  try {
    outcome = await quietly(() => backups.snapshot('interval'))
  } finally {
    fs.chmodSync(fx.dbPath, 0o600)
    tap.restore()
  }
  expect(outcome).toEqual({ ok: false, reason: 'interval', path: null, error: 'copy: database larger than staging bound' })
  expect(tap.find('copier', 'acquiring')).toBeNull()
  expect(namesIn(fx.backupsDir).filter(name => name.includes('-interval.db'))).toEqual([])
}, 30_000)

// @covers: database-safety › Backups are online, verified, and never fail a live commit › Committed WAL data is in the copy
test('a WAL database\'s commits that are only in the WAL are in a standalone copy, and the live files are unchanged', async () => {
  const live = fx.session()
  live.db.exec('PRAGMA journal_mode = wal')
  live.db.exec('PRAGMA wal_autocheckpoint = 0')
  live.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  for (let i = 0; i < 50; i++) setting(live.db, `wal-only-${i}`, `value-${i}`)
  const wal = `${fx.dbPath}-wal`
  expect(fs.statSync(wal).size).toBeGreaterThan(0)
  const before = [fs.readFileSync(fx.dbPath), fs.readFileSync(wal)]
  const outcome = await live.backups!.snapshot('interval')
  expect(outcome).toMatchObject({ ok: true, reason: 'interval' })
  expect(fs.readFileSync(fx.dbPath).equals(before[0]!)).toBe(true)
  expect(fs.readFileSync(wal).equals(before[1]!)).toBe(true)
  const alone = path.join(fx.dir, 'restored', 'kawai.db')
  fs.mkdirSync(path.dirname(alone))
  fs.copyFileSync((outcome as { path: string }).path, alone)
  expect(integrityCheck(alone)).toBeNull()
  expect(settingIn(alone, 'wal-only-0')).toBe('value-0')
  expect(settingIn(alone, 'wal-only-49')).toBe('value-49')
  // Rollback-format header: checking and reading it made no sidecars.
  expect(fs.readdirSync(path.dirname(alone))).toEqual(['kawai.db'])
}, 30_000)
