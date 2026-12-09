// Publication and ownership of the interval backup (background-interval-
// backups D4; oracles P3, P4, P5, P8, P9). The copier reports on a `.partial`
// it created; the server publishes only that file, proved by a no-follow
// `lstat` against the copier's `created` identity, and cleanup touches only a
// file that still matches it. The test hook between the supervisor's exit and
// settlement swaps the file; a stop that lands after the rename leaves the
// backup published.
import { describe, expect, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { logger } from '../logger'
import { DatabaseBackups } from '../dbSafety/backups'
import { backupFileName, formatStamp } from '../dbSafety/backupFiles'
import { corruptIndexPage, namesIn, seedIndexedTable, setting, useIntervalFixture } from './helpers/intervalBackupFixture'

const fx = useIntervalFixture()

const partials = () => namesIn(fx.backupsDir).filter(name => name.endsWith('.partial'))
const intervals = () => namesIn(fx.backupsDir).filter(name => name.endsWith('-interval.db'))
const quiet = () => spyOn(logger, 'error').mockImplementation(() => {})

describe('a copy that fails its check and cannot be renamed corrupt', () => {
  const failingCheck = async (unlinkSync: (file: fs.PathLike) => void) => {
    const live = fx.session()
    seedIndexedTable(live.db)
    const good = await new DatabaseBackups({ db: live.db, dbPath: fx.dbPath }).snapshot('interval')
    if (!good.ok) throw new Error(`the first backup failed: ${good.error}`)
    setting(live.db, 'after-good')
    corruptIndexPage(live.db, fx.dbPath, 'p2_k')
    const backups = new DatabaseBackups({
      db: live.db, dbPath: fx.dbPath,
      fileOps: { renameSync: () => { throw new Error('EACCES: rename refused') }, unlinkSync },
    })
    const log = quiet()
    try {
      const outcome = await backups.snapshot('interval')
      if (outcome.ok) throw new Error('the corrupt copy passed')
      return { good: path.basename(good.path), outcome, backups }
    } finally {
      log.mockRestore()
    }
  }

  test('is removed, and the earlier good backup stays the newest', async () => {
    const { good, outcome, backups } = await failingCheck(fs.unlinkSync)
    expect(outcome.path).toBeNull()
    expect(outcome.error).toMatch(/^check: integrity check failed: .*renaming it \.corrupt failed \(EACCES: rename refused\), so it was removed$/)
    expect(partials()).toEqual([])
    expect(intervals()).toEqual([good])
    expect(backups.newestGood('interval')?.name).toBe(good)
    expect(backups.status().newest.filter(entry => entry.reason === 'interval').map(entry => entry.name)).toEqual([good])
  }, 30_000)

  test('and cannot be removed is known-bad: never newest, never offered', async () => {
    const { good, outcome, backups } = await failingCheck(() => { throw new Error('EPERM: unlink refused') })
    expect(outcome.error).toMatch(/removing it failed \(EPERM: unlink refused\), so it is kept out of the good backups$/)
    const kept = path.basename(outcome.path!)
    expect(kept).toMatch(/-interval\.db\.partial$/)
    expect(backups.files().find(file => file.name === kept)?.kind).toBe('corrupt')
    expect(backups.newestGood('interval')?.name).toBe(good)
    expect(backups.status().newest.filter(entry => entry.reason === 'interval').map(entry => entry.name)).toEqual([good])
  }, 30_000)
})

/** A DatabaseBackups whose hook swaps the reported `.partial` before settlement. */
function swapping(swap: (partial: string) => void) {
  const live = fx.session()
  setting(live.db, 'before-swap')
  let swapped: string | null = null
  const backups = new DatabaseBackups({
    db: live.db, dbPath: fx.dbPath,
    testBeforeSettle: () => {
      const [name] = partials()
      if (!name) throw new Error('no partial to swap')
      swapped = path.join(fx.backupsDir, name)
      swap(swapped)
    },
  })
  return { live, backups, swapped: () => swapped! }
}

describe('publication', () => {
  test('refuses a same-size file that replaced the partial, and leaves the replacement untouched', async () => {
    let replacement: { ino: bigint; bytes: Buffer } | null = null
    const { backups, swapped } = swapping(partial => {
      const other = `${partial}.other`
      fs.copyFileSync(partial, other)
      fs.chmodSync(other, 0o600)
      fs.renameSync(other, partial)
      replacement = { ino: fs.statSync(partial, { bigint: true }).ino, bytes: fs.readFileSync(partial) }
    })
    const log = quiet()
    let outcome
    try { outcome = await backups.snapshot('interval') } finally { log.mockRestore() }
    expect(outcome).toEqual({
      ok: false, reason: 'interval', path: null, error: 'publication: the partial is no longer the file the copier created',
    })
    expect(intervals()).toEqual([])
    const after = fs.statSync(swapped(), { bigint: true })
    expect(after.ino).toBe(replacement!.ino)
    expect(fs.readFileSync(swapped()).equals(replacement!.bytes)).toBe(true)
    // The marker did not move: the next tick runs with no further change.
    expect(await backups.tick()).toMatchObject({ ok: true, reason: 'interval' })
  }, 30_000)

  test('refuses a symbolic link to the copier\'s own file, and leaves the link and its target untouched', async () => {
    let target = ''
    const { backups, swapped } = swapping(partial => {
      target = path.join(path.dirname(partial), 'moved-aside.db')
      fs.renameSync(partial, target)
      fs.symlinkSync(target, partial)
    })
    const log = quiet()
    let outcome
    try { outcome = await backups.snapshot('interval') } finally { log.mockRestore() }
    expect(outcome).toMatchObject({ ok: false, error: 'publication: the partial is no longer the file the copier created' })
    expect(intervals()).toEqual([])
    expect(fs.lstatSync(swapped()).isSymbolicLink()).toBe(true)
    expect(fs.readlinkSync(swapped())).toBe(target)
    expect(fs.statSync(target).isFile()).toBe(true)
  }, 30_000)

  test('a stop after the rename keeps the backup published and the marker stored', async () => {
    const live = fx.session()
    setting(live.db, 'published')
    const backups = new DatabaseBackups({ db: live.db, dbPath: fx.dbPath })
    const real = logger.info.bind(logger)
    const info = spyOn(logger, 'info').mockImplementation((event: string, fields?: Record<string, unknown>) => {
      if (event === 'db_backup_written') backups.stop()
      real(event, fields)
    })
    let outcome
    try { outcome = await backups.snapshot('interval') } finally { info.mockRestore() }
    expect(outcome).toMatchObject({ ok: true, reason: 'interval' })
    expect(fs.existsSync((outcome as { path: string }).path)).toBe(true)
    expect(backups.status().failures).toEqual([])
    expect(await backups.tick()).toBeNull()
  }, 30_000)
})

test('a partial already at the computed name fails the copier at write and is left byte-identical', async () => {
  const live = fx.session()
  setting(live.db, 'pre-existing')
  const now = Date.parse('2026-03-01T00:00:00.000Z')
  const backups = new DatabaseBackups({ db: live.db, dbPath: fx.dbPath, now: () => now })
  const foreign = path.join(fx.backupsDir, `${backupFileName('kawai', formatStamp(now), 'interval')}.partial`)
  const bytes = Buffer.from('not the copier\'s file\n')
  fs.writeFileSync(foreign, bytes)
  const log = quiet()
  let outcome
  try { outcome = await backups.snapshot('interval') } finally { log.mockRestore() }
  expect(outcome).toMatchObject({ ok: false, reason: 'interval', path: null })
  expect((outcome as { error: string }).error).toMatch(/^write: .*EEXIST/)
  expect(fs.readFileSync(foreign).equals(bytes)).toBe(true)
  expect(intervals()).toEqual([])
}, 30_000)
