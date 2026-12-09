// A WAL database through the scheduled interval path (background-interval-
// backups D2 step 4, D4; oracle P10). The real `start()` timer runs ticks while
// the serving connection keeps committing; the copier holds its read
// transaction open for a test-only pause after `locked`, so commits provably
// land while the snapshot is taken. Every serving commit succeeds, and the
// published copy is checked, standalone, holds every WAL-only row written
// before the tick, and holds a gap-free prefix of the rows written meanwhile.
import { expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { Database } from 'bun:sqlite'
import { DatabaseBackups, integrityCheck } from '../dbSafety/backups'
import { HOLD_AFTER_LOCK_MS } from '../dbSafety/backupProtocol'
import { setting, settingIn, tapLines, testRequest, useIntervalFixture, waitFor } from './helpers/intervalBackupFixture'

const fx = useIntervalFixture()
const key = (n: number) => `k${String(n).padStart(5, '0')}`

// @covers: database-safety › Backups are online, verified, and never fail a live commit › Committed WAL data is in the copy
test('a scheduled tick on a WAL database with serving commits running publishes a checked standalone copy with its WAL-only rows and a gap-free prefix', async () => {
  const live = fx.session()
  live.db.exec('PRAGMA journal_mode = wal')
  live.db.exec('PRAGMA wal_autocheckpoint = 0')
  live.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  for (let i = 0; i < 50; i++) setting(live.db, `wal-only-${i}`, `value-${i}`)
  // The rows are in the WAL alone: the main file by itself lacks them.
  const mainAlone = path.join(fx.dir, 'main-alone', 'kawai.db')
  fs.mkdirSync(path.dirname(mainAlone))
  fs.copyFileSync(fx.dbPath, mainAlone)
  expect(settingIn(mainAlone, 'wal-only-0')).toBeNull()

  const backups = new DatabaseBackups({ db: live.db, dbPath: fx.dbPath, testRequest: testRequest({ stall: 'hold-after-lock' }) })
  const committed: Array<{ n: number; at: number }> = []
  const failures: unknown[] = []
  const commit = () => {
    const n = committed.length + failures.length
    try {
      setting(live.db, key(n))
      committed.push({ n, at: performance.now() })
    } catch (error) {
      failures.push(error)
    }
  }
  const tap = tapLines()
  const writer = setInterval(commit, 10)
  let name: string
  try {
    backups.start(1_000)
    name = await waitFor(() => backups.status().newest.find(entry => entry.reason === 'interval')?.name ?? null, 20_000)
  } finally {
    backups.stop()
    clearInterval(writer)
    tap.restore()
  }
  expect(failures).toEqual([])

  // The commits that finished while the copier's read transaction was open.
  const locked = tap.find('copier', 'locked')!
  const released = tap.find('copier', 'released')!
  expect(released.at - locked.at).toBeGreaterThanOrEqual(HOLD_AFTER_LOCK_MS - 50)
  const during = committed.filter(entry => entry.at > locked.at && entry.at < released.at)
  expect(during.length).toBeGreaterThanOrEqual(5)

  // The copy restores alone: no WAL beside it, and in rollback format.
  const alone = path.join(fx.dir, 'restored', 'kawai.db')
  fs.mkdirSync(path.dirname(alone))
  fs.copyFileSync(path.join(fx.backupsDir, name), alone)
  expect(integrityCheck(alone)).toBeNull()
  const bytes = fs.readFileSync(alone)
  expect([bytes[18], bytes[19]]).toEqual([1, 1])
  for (let i = 0; i < 50; i++) expect(settingIn(alone, `wal-only-${i}`)).toBe(`value-${i}`)
  const copy = new Database(alone, { readonly: true })
  let keys: string[]
  try {
    keys = (copy.prepare("SELECT key FROM app_settings WHERE key LIKE 'k%' ORDER BY key").all() as Array<{ key: string }>).map(row => row.key)
  } finally {
    copy.close()
  }
  expect(keys).toEqual(keys.map((_, i) => key(i)))
  // Rows committed during the hold are after the snapshot, so none of them is in it.
  for (const entry of during) expect(keys).not.toContain(key(entry.n))
  expect(fs.readdirSync(path.dirname(alone))).toEqual(['kawai.db'])
}, 30_000)
