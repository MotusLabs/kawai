// The staging bound of the interval copier on the locked image
// (background-interval-backups D2, D8; oracles C9 and C10). The preflight
// `stat` approves the main file only: a WAL snapshot is sized by its page count
// in the read transaction before `serialize()`, a rollback image by the locked
// descriptor before the buffer exists, and the prefetch never reads past the
// approved size. A refusal is a visible copy failure that releases the lock,
// leaves no partial, and keeps the earlier backups and the next tick eligible.
import { expect, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { Database } from 'bun:sqlite'
import { logger } from '../logger'
import { DatabaseBackups, integrityCheck } from '../dbSafety/backups'
import type { SupervisorRequest } from '../dbSafety/backupProtocol'
import { prefetchFile } from '../dbSafety/snapshotWrite'
import { refusesWriter, sameFiles, setting, settingIn, snapshotFiles, tapLines, testRequest, useIntervalFixture } from './helpers/intervalBackupFixture'

const fx = useIntervalFixture()
const BLOB = 'b'.repeat(256 * 1024)

async function quietly<T>(run: () => Promise<T>): Promise<T> {
  const error = spyOn(logger, 'error').mockImplementation(() => {})
  try { return await run() } finally { error.mockRestore() }
}

const total = (db: Database) => (db.prepare('SELECT total_changes() AS n').get() as { n: number }).n
const logicalBytes = (db: Database) =>
  (db.prepare('PRAGMA page_count').get() as { page_count: number }).page_count *
  (db.prepare('PRAGMA page_size').get() as { page_size: number }).page_size

/** The copier's lines of one attempt, in order. */
const copierEvents = (events: string[]) => events.filter(event => event.startsWith('copier:'))

function expectRefusedAndReleased(events: string[]): void {
  const copier = copierEvents(events)
  expect(copier).toContain('copier:locked')
  expect(copier.indexOf('copier:released')).toBeGreaterThan(copier.indexOf('copier:locked'))
  expect(copier.at(-1)).toBe('copier:fail')
}

test('a WAL snapshot whose WAL-only frames pass the staging bound fails at copy in its read transaction, and a snapshot that fits exactly publishes', async () => {
  const live = fx.session()
  live.db.exec('PRAGMA journal_mode = wal')
  live.db.exec('PRAGMA wal_autocheckpoint = 0')
  let cap = 1 << 30
  const backups = new DatabaseBackups({
    db: live.db, dbPath: fx.dbPath,
    testRequest: (request: SupervisorRequest) => testRequest({ stagingMaxBytes: cap })(request),
  })
  setting(live.db, 'first')
  expect(await backups.tick()).toMatchObject({ ok: true })
  live.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  const main = fs.statSync(fx.dbPath).size
  const earlier = snapshotFiles(fx.backupsDir)
  cap = main + 16 * 1024
  setting(live.db, 'blob', BLOB)
  // The growth is in the WAL alone: the preflight's stat of the main file still fits.
  expect(fs.statSync(fx.dbPath).size).toBe(main)
  expect(logicalBytes(live.db)).toBeGreaterThan(cap)

  const tap = tapLines()
  let failed
  try { failed = await quietly(async () => (await backups.tick())!) } finally { tap.restore() }
  expect(failed).toEqual({ ok: false, reason: 'interval', path: null, error: 'copy: database larger than staging bound' })
  expectRefusedAndReleased(tap.events())
  expect(backups.files().filter(file => file.kind === 'partial')).toEqual([])
  expect(sameFiles(fx.backupsDir, earlier)).toBe(true)
  expect([...snapshotFiles(fx.backupsDir).keys()]).toEqual([...earlier.keys()])

  // The marker did not move: with no further commit, the next tick runs; a bound equal to the snapshot fits.
  cap = logicalBytes(live.db)
  const next = await backups.tick()
  expect(next).toMatchObject({ ok: true, reason: 'interval', changes: total(live.db) })
  const published = (next as { path: string }).path
  expect(integrityCheck(published)).toBeNull()
  expect(settingIn(published, 'blob')).toBe(BLOB)
  setting(live.db, 'serving-after')
}, 30_000)

test('a rollback database that grows past the staging bound between the preflight and the lock fails at copy under the lock, and growth that fits publishes', async () => {
  const live = fx.session()
  setting(live.db, 'before')
  const start = fs.statSync(fx.dbPath).size
  let cap = start + 8 * 1024
  const backups = new DatabaseBackups({
    db: live.db, dbPath: fx.dbPath,
    testRequest: (request: SupervisorRequest) => testRequest({ stall: 'pause-before-acquire', stagingMaxBytes: cap })(request),
  })
  const earlier = snapshotFiles(fx.backupsDir)
  let grow: string | null = 'grown'
  // The copier is paused for a second after `armed`, past its preflight and holding no lock.
  const tap = tapLines(line => {
    if (line.from === 'supervisor' && line.ev === 'armed' && grow) {
      setting(live.db, grow, BLOB)
      grow = null
    }
  })
  let failed
  try { failed = await quietly(async () => (await backups.tick())!) } finally { tap.restore() }
  expect(grow).toBeNull()
  expect(fs.statSync(fx.dbPath).size).toBeGreaterThan(cap)
  expect(failed).toEqual({ ok: false, reason: 'interval', path: null, error: 'copy: database larger than staging bound' })
  expectRefusedAndReleased(tap.events())
  expect(refusesWriter(fx.dbPath)).toBe(false)
  setting(live.db, 'serving-after')
  expect(backups.files().filter(file => file.kind === 'partial')).toEqual([])
  expect(sameFiles(fx.backupsDir, earlier)).toBe(true)

  // Control: the same growth before the lock, inside the bound; the copy is the locked, grown file.
  cap = 1 << 30
  grow = 'grown-again'
  const again = tapLines(line => {
    if (line.from === 'supervisor' && line.ev === 'armed' && grow) {
      setting(live.db, grow, BLOB)
      grow = null
    }
  })
  let next
  try { next = await backups.tick() } finally { again.restore() }
  expect(grow).toBeNull()
  expect(next).toMatchObject({ ok: true, reason: 'interval' })
  const published = (next as { path: string }).path
  expect(integrityCheck(published)).toBeNull()
  expect(settingIn(published, 'grown-again')).toBe(BLOB)
  expect(settingIn(published, 'serving-after')).toBe('v')
}, 30_000)

test('the prefetch stops at the approved size of a file that has grown past it', () => {
  const file = path.join(fx.dir, 'grown.bin')
  fs.mkdirSync(fx.dir, { recursive: true })
  fs.writeFileSync(file, Buffer.alloc(20 << 20, 1))
  expect(prefetchFile(file, 9 << 20)).toBe(9 << 20)
  expect(prefetchFile(file, 20 << 20)).toBe(20 << 20)
  fs.truncateSync(file, 3 << 20)
  expect(prefetchFile(file, 9 << 20)).toBe(3 << 20)
})
