// Single flight and freshness of the interval backup (background-interval-
// backups D5; oracles F1–F7). The change count is read before the spawn and
// stored only when the checked copy is published, so a commit the copy may
// lack, or a failure, keeps the next tick eligible; one attempt runs at a time
// and its `.partial` is never shown or rotated away.
import { expect, spyOn, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { initDatabase } from '../db'
import { logger } from '../logger'
import { DatabaseBackups } from '../dbSafety/backups'
import { CHILD_ROLE_ENV, type SupervisorRequest } from '../dbSafety/backupProtocol'
import { setting, settingIn, tapLines, testRequest, useIntervalFixture, waitFor } from './helpers/intervalBackupFixture'

const fx = useIntervalFixture()

/** Counts the supervisors this process spawns. */
function countSupervisors() {
  const real = Bun.spawn
  let count = 0
  const spy = spyOn(Bun, 'spawn').mockImplementation(((command: string[], options?: { env?: Record<string, string> }) => {
    if (options?.env?.[CHILD_ROLE_ENV] === 'supervisor') count++
    return real(command, options as never)
  }) as never)
  return { count: () => count, restore: () => spy.mockRestore() }
}

async function quietly<T>(run: () => Promise<T>): Promise<T> {
  const error = spyOn(logger, 'error').mockImplementation(() => {})
  try { return await run() } finally { error.mockRestore() }
}

const total = (db: Database) => (db.prepare('SELECT total_changes() AS n').get() as { n: number }).n

test('a tick with no change after a backup takes nothing, and only one supervisor ran', async () => {
  const live = fx.session()
  setting(live.db, 'changed')
  const spawns = countSupervisors()
  try {
    expect(await live.backups!.tick()).toMatchObject({ ok: true, reason: 'interval' })
    expect(await live.backups!.tick()).toBeNull()
  } finally {
    spawns.restore()
  }
  expect(spawns.count()).toBe(1)
})

// @covers: database-safety › Interval backups run one at a time, stay fresh, and end › A tick during a running backup
test('a tick during a running backup starts nothing, and the running partial is neither shown nor rotated away', async () => {
  const live = fx.session()
  setting(live.db, 'changed')
  const backups = new DatabaseBackups({ db: live.db, dbPath: fx.dbPath, testRequest: testRequest({ stall: 'before-acquire' }) })
  const spawns = countSupervisors()
  const tap = tapLines()
  try {
    const running = quietly(() => backups.snapshot('interval'))
    await waitFor(() => tap.find('supervisor', 'armed'))
    setting(live.db, 'during')
    expect(await backups.tick()).toBeNull()
    const partial = backups.files().filter(file => file.kind === 'partial')
    expect(partial).toHaveLength(1)
    expect(backups.status().newest.some(entry => entry.reason === 'interval')).toBe(false)
    backups.rotate()
    expect(backups.files().filter(file => file.kind === 'partial')).toEqual(partial)
    backups.stop()
    expect(await running).toMatchObject({ ok: false, error: 'stopped' })
  } finally {
    tap.restore()
    spawns.restore()
  }
  expect(spawns.count()).toBe(1)
}, 30_000)

// @covers: database-safety › Interval backups run one at a time, stay fresh, and end › A change during the copy
test('a commit that waits for the copy\'s lock is not in that copy, and the next tick takes it with no further change', async () => {
  const live = fx.session()
  setting(live.db, 'before')
  const tap = tapLines(line => {
    if (line.from === 'copier' && line.ev === 'locked') setting(live.db, 'row-r', 'during-copy')
  })
  let first
  try { first = await live.backups!.tick() } finally { tap.restore() }
  expect(first).toMatchObject({ ok: true })
  expect(settingIn((first as { path: string }).path, 'row-r')).toBeNull()
  const second = await live.backups!.tick()
  expect(second).toMatchObject({ ok: true, changes: total(live.db) })
  expect(settingIn((second as { path: string }).path, 'row-r')).toBe('during-copy')
}, 30_000)

// @covers: database-safety › Interval backups run one at a time, stay fresh, and end › A failure keeps the next tick eligible
test('after a failure, the next tick takes the backup with no further change and stores the same count', async () => {
  const live = fx.session()
  let failNext = false
  const backups = new DatabaseBackups({
    db: live.db, dbPath: fx.dbPath,
    testRequest: (request: SupervisorRequest) => (failNext ? testRequest({ stagingMaxBytes: 1 })(request) : request),
  })
  expect(await backups.snapshot('interval')).toMatchObject({ ok: true })
  setting(live.db, 'changed')
  failNext = true
  const failed = await quietly(async () => (await backups.tick())!)
  failNext = false
  expect(failed).toMatchObject({ ok: false, error: 'copy: database larger than staging bound' })
  expect(backups.status().failures.map(failure => failure.error)).toEqual(['copy: database larger than staging bound'])
  const next = await backups.tick()
  expect(next).toMatchObject({ ok: true, changes: total(live.db) })
  expect(await backups.tick()).toBeNull()
}, 30_000)

test('with no marker yet, a tick spawns', async () => {
  const live = fx.session()
  const backups = new DatabaseBackups({ db: live.db, dbPath: fx.dbPath })
  const spawns = countSupervisors()
  try {
    expect(await backups.tick()).toMatchObject({ ok: true, reason: 'interval' })
  } finally {
    spawns.restore()
  }
  expect(spawns.count()).toBe(1)
}, 30_000)

test('a tick inside an open transaction fails without spawning', async () => {
  const live = fx.session()
  setting(live.db, 'changed')
  const spawns = countSupervisors()
  let outcome
  live.db.exec('BEGIN')
  try {
    outcome = await quietly(async () => (await live.backups!.tick())!)
  } finally {
    live.db.exec('ROLLBACK')
    spawns.restore()
  }
  expect(outcome).toEqual({ ok: false, reason: 'interval', path: null, error: 'a transaction is open on the connection' })
  expect(spawns.count()).toBe(0)
})

test('writes by another connection alone leave the tick skipped', async () => {
  // A restart: the first start migrates after its startup snapshot, the second does not.
  initDatabase({ path: fx.dbPath }).close()
  const live = fx.session()
  expect(await live.backups!.tick()).toBeNull()
  const outside = new Database(fx.dbPath)
  outside.exec('PRAGMA busy_timeout = 5000')
  outside.prepare("INSERT INTO app_settings (key, value) VALUES ('outside', 'v')").run()
  outside.close()
  expect(await live.backups!.tick()).toBeNull()
})
