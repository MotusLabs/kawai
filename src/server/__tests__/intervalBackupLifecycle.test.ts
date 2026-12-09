// How an interval backup ends (background-interval-backups D5; oracles L4–L7,
// L9, and S1). The deadline and `stop()` cancel through the supervisor, and the
// slot clears only once the supervisor has reported the copier's exit and has
// exited itself; a server killed outright leaves its children to their parent
// polls and only a `.partial` behind; a missing executable fails at spawn; and
// a supervisor that exits without proving the copier reaped, or is killed
// while its copier waits, keeps the slot until a restart. The startup backup
// stays synchronous, checks its copy before returning, and spawns nothing.
import { expect, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { Database } from 'bun:sqlite'
import { initDatabase } from '../db'
import { logger } from '../logger'
import { DatabaseBackups, integrityCheck } from '../dbSafety/backups'
import { backupFileName, formatStamp } from '../dbSafety/backupFiles'
import { CHILD_ROLE_ENV } from '../dbSafety/backupProtocol'
import { corruptIndexPage, seedIndexedTable, setting, settingIn, tapLines, testRequest, useIntervalFixture, waitFor } from './helpers/intervalBackupFixture'

const fx = useIntervalFixture()
const SRC = path.resolve(import.meta.dir, '..')

async function quietly<T>(run: () => Promise<T>): Promise<T> {
  const error = spyOn(logger, 'error').mockImplementation(() => {})
  try { return await run() } finally { error.mockRestore() }
}

/** Gone, or a zombie its new parent has yet to reap: either way it runs no code. */
function gone(pid: number): boolean {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8')
    return /^[ZX]$/.test(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0]!)
  } catch {
    return true
  }
}

function childrenOf(pid: number): number[] {
  return fs.readdirSync('/proc').filter(name => /^\d+$/.test(name)).flatMap(name => {
    try {
      const stat = fs.readFileSync(`/proc/${name}/stat`, 'utf8')
      return Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]) === pid ? [Number(name)] : []
    } catch {
      return []
    }
  })
}

const intervals = () => fs.readdirSync(fx.backupsDir).filter(name => name.endsWith('-interval.db'))

// @covers: database-safety › Interval backups run one at a time, stay fresh, and end › A backup that exceeds its deadline
test('an attempt past its deadline is stopped, settles only after the copier is reaped, and the next tick runs', async () => {
  const live = fx.session()
  setting(live.db, 'changed')
  const backups = new DatabaseBackups({
    db: live.db, dbPath: fx.dbPath, attempt: { deadlineMs: 300 }, testRequest: testRequest({ stall: 'before-acquire' }),
  })
  const tap = tapLines()
  let outcome
  try {
    const running = quietly(() => backups.snapshot('interval'))
    expect(await backups.tick()).toBeNull()
    outcome = await running
  } finally {
    tap.restore()
  }
  expect(outcome).toEqual({ ok: false, reason: 'interval', path: null, error: 'deadline exceeded' })
  expect(backups.status().failures.map(failure => failure.error)).toEqual(['deadline exceeded'])
  expect(tap.find('supervisor', 'copier-exit')?.line).toMatchObject({ signal: 'SIGKILL' })
  expect(gone(Number(tap.find('supervisor', 'spawned')!.line.copierPid))).toBe(true)
  expect(intervals()).toEqual([])
  expect(fs.readdirSync(fx.backupsDir).filter(name => name.endsWith('.partial'))).toEqual([])
  const next = await new DatabaseBackups({ db: live.db, dbPath: fx.dbPath }).tick()
  expect(next).toMatchObject({ ok: true })
}, 30_000)

// @covers: database-safety › Interval backups run one at a time, stay fresh, and end › The server stops during a backup
test('stop() with an attempt in flight fails it as stopped, holds the slot until the copier is reaped, and names nothing', async () => {
  const live = fx.session()
  setting(live.db, 'changed')
  const backups = new DatabaseBackups({ db: live.db, dbPath: fx.dbPath, testRequest: testRequest({ stall: 'before-acquire' }) })
  const tap = tapLines()
  let outcome
  try {
    const running = quietly(() => backups.snapshot('interval'))
    await waitFor(() => tap.find('supervisor', 'armed'))
    backups.stop()
    setting(live.db, 'after-stop')
    expect(await backups.tick()).toBeNull()
    outcome = await running
  } finally {
    tap.restore()
  }
  expect(outcome).toEqual({ ok: false, reason: 'interval', path: null, error: 'stopped' })
  expect(tap.find('supervisor', 'copier-exit')).not.toBeNull()
  expect(gone(Number(tap.find('supervisor', 'spawned')!.line.copierPid))).toBe(true)
  expect(intervals()).toEqual([])
}, 30_000)

// @covers: database-safety › Interval backups run one at a time, stay fresh, and end › The server stops during a backup
test('a server killed outright leaves no child running and only a partial, kept as a leftover under rotation', async () => {
  initDatabase({ path: fx.dbPath }).close()
  const older = [1, 2, 3].map(day => path.join(fx.backupsDir, `${backupFileName('kawai', formatStamp(Date.parse(`2020-01-0${day}T00:00:00.000Z`)), 'interval')}.partial`))
  for (const file of older) fs.writeFileSync(file, 'leftover')
  const script = path.join(fx.dir, 'server.ts')
  fs.writeFileSync(script, `
    import { initDatabase } from ${JSON.stringify(path.join(SRC, 'db'))}
    import { DatabaseBackups } from ${JSON.stringify(path.join(SRC, 'dbSafety/backups'))}
    import { LineCollector } from ${JSON.stringify(path.join(SRC, 'dbSafety/backupProtocol'))}
    const dbPath = process.argv[2]
    const session = initDatabase({ path: dbPath })
    session.db.prepare("INSERT INTO app_settings (key, value) VALUES ('l6', 'v')").run()
    const push = LineCollector.prototype.push
    LineCollector.prototype.push = function (chunk) { const done = push.call(this, chunk); for (const line of done) console.log(line); return done }
    const backups = new DatabaseBackups({ db: session.db, dbPath, testRequest: request => ({ ...request, copier: { ...request.copier, stall: 'before-acquire' } }) })
    void backups.snapshot('interval')
    setInterval(() => {}, 1000)
  `)
  const server = Bun.spawn([process.execPath, script, fx.dbPath], { env: { ...process.env }, stdout: 'pipe', stderr: 'pipe' })
  const reader = server.stdout.getReader()
  let text = ''
  while (!text.includes('"armed"')) {
    const chunk = await reader.read()
    if (chunk.done) throw new Error(`the server script ended: ${text}`)
    text += new TextDecoder().decode(chunk.value)
  }
  const copierPid = Number((JSON.parse(text.split('\n').find(line => line.includes('"spawned"'))!) as { copierPid: number }).copierPid)
  const [supervisorPid] = childrenOf(server.pid)
  expect(supervisorPid).toBeGreaterThan(0)
  expect(childrenOf(supervisorPid!)).toEqual([copierPid])
  server.kill('SIGKILL')
  await server.exited
  const killedAt = performance.now()
  await waitFor(() => (gone(supervisorPid!) && gone(copierPid) ? true : null), 5_000)
  expect(performance.now() - killedAt).toBeLessThan(2_000)
  const names = fs.readdirSync(fx.backupsDir)
  expect(names.filter(name => name.endsWith('-interval.db'))).toEqual([])
  const partials = names.filter(name => name.endsWith('.partial') && !older.includes(path.join(fx.backupsDir, name)))
  expect(partials).toHaveLength(1)
  const db = new Database(fx.dbPath)
  try {
    const restarted = new DatabaseBackups({ db, dbPath: fx.dbPath })
    expect(restarted.files().filter(file => file.kind === 'partial').map(file => file.name)).toContain(partials[0]!)
    restarted.rotate()
    expect(restarted.files().filter(file => file.kind === 'partial').map(file => file.name).sort())
      .toEqual([path.basename(older[1]!), path.basename(older[2]!), partials[0]!].sort())
  } finally {
    db.close()
  }
}, 30_000)

test('a supervisor executable that does not exist fails at spawn and stores no marker', async () => {
  const live = fx.session()
  setting(live.db, 'changed')
  const backups = new DatabaseBackups({ db: live.db, dbPath: fx.dbPath, attempt: { command: [path.join(fx.dir, 'no-such-kawai')] } })
  const outcome = await quietly(async () => (await backups.tick())!)
  expect(outcome).toMatchObject({ ok: false, reason: 'interval', path: null })
  expect((outcome as { error: string }).error).toMatch(/^spawn: /)
  // No marker: with no further change the next tick runs again.
  expect(await quietly(async () => (await backups.tick())!)).toMatchObject({ ok: false, error: expect.stringMatching(/^spawn: /) })
}, 30_000)

// @covers: database-safety › Interval backups run one at a time, stay fresh, and end › Cleanup that cannot be confirmed keeps the slot
test('a supervisor that exits without reporting the copier\'s exit keeps the slot until a restart', async () => {
  const live = fx.session()
  setting(live.db, 'changed')
  const backups = new DatabaseBackups({ db: live.db, dbPath: fx.dbPath, testRequest: testRequest({ supervisorStall: 'exit-before-reap' }) })
  const unresolved: unknown[] = []
  const error = spyOn(logger, 'error').mockImplementation((event: string) => { if (event === 'db_backup_cleanup_unresolved') unresolved.push(event) })
  try {
    const outcome = await backups.snapshot('interval')
    expect(outcome.ok === false && outcome.path).toBeNull()
    expect(outcome.ok === false && outcome.error).toMatch(/^cleanup unresolved \(/)
    setting(live.db, 'later')
    expect(await backups.tick()).toBeNull()
    const again = await backups.snapshot('interval')
    expect(again.ok === false && again.error).toMatch(/^cleanup unresolved/)
  } finally {
    error.mockRestore()
  }
  expect(unresolved).toHaveLength(1)
  expect(backups.status().failures[0]!.error).toMatch(/^cleanup unresolved \(/)
  expect(intervals()).toEqual([])
  // A restart: a new DatabaseBackups runs ticks again.
  expect(await new DatabaseBackups({ db: live.db, dbPath: fx.dbPath }).tick()).toMatchObject({ ok: true })
}, 30_000)

// @covers: database-safety › Interval backups run one at a time, stay fresh, and end › Startup and pre-migration backups still wait for their check
test('the startup backup is written and checked before initDatabase returns, and spawns no process', () => {
  const spawn = spyOn(Bun, 'spawn')
  const spawnSync = spyOn(Bun, 'spawnSync')
  let calls: number
  try {
    initDatabase({ path: fx.dbPath }).close()
    calls = spawn.mock.calls.length + spawnSync.mock.calls.length
  } finally {
    spawn.mockRestore()
    spawnSync.mockRestore()
  }
  expect(calls).toBe(0)
  const startup = fs.readdirSync(fx.backupsDir).filter(name => name.endsWith('-startup.db'))
  expect(startup).toHaveLength(1)
  expect(integrityCheck(path.join(fx.backupsDir, startup[0]!))).toBeNull()
})

test('a startup copy of a database with a corrupted index page fails its check before initDatabase returns, and spawns no process', () => {
  initDatabase({ path: fx.dbPath }).close()
  const seeded = new Database(fx.dbPath)
  try {
    seedIndexedTable(seeded)
    corruptIndexPage(seeded, fx.dbPath, 'p2_k')
  } finally {
    seeded.close()
  }
  const before = fs.readdirSync(fx.backupsDir).filter(name => name.endsWith('-startup.db'))
  const failed: Array<Record<string, unknown>> = []
  const error = spyOn(logger, 'error').mockImplementation((event: string, fields?: Record<string, unknown>) => {
    if (event === 'db_backup_failed') failed.push(fields ?? {})
  })
  const spawn = spyOn(Bun, 'spawn')
  const spawnSync = spyOn(Bun, 'spawnSync')
  let calls: number
  try {
    initDatabase({ path: fx.dbPath }).close()
    calls = spawn.mock.calls.length + spawnSync.mock.calls.length
  } finally {
    spawn.mockRestore()
    spawnSync.mockRestore()
    error.mockRestore()
  }
  expect(calls).toBe(0)
  // Recorded during the call: the check ran in the startup path, before initDatabase returned.
  expect(failed).toHaveLength(1)
  expect(failed[0]!.reason).toBe('startup')
  expect(String(failed[0]!.error)).toMatch(/^integrity check failed: /)
  expect(String(failed[0]!.path)).toMatch(/-startup\.db\.corrupt$/)
  expect(fs.existsSync(String(failed[0]!.path))).toBe(true)
  expect(fs.readdirSync(fx.backupsDir).filter(name => name.endsWith('-startup.db'))).toEqual(before)
})

/** Kills each supervisor and its copier (the one seen, and any child still listed) and waits until all are gone. */
async function settleChildren(procs: Array<ReturnType<typeof Bun.spawn>>, seenCopier: number): Promise<void> {
  const copiers = new Set(seenCopier > 0 ? [seenCopier] : [])
  for (const proc of procs) for (const child of childrenOf(proc.pid)) copiers.add(child)
  for (const proc of procs) {
    try { proc.kill('SIGKILL') } catch { /* already gone */ }
    await proc.exited
  }
  for (const pid of copiers) {
    if (!gone(pid)) try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ }
    await waitFor(() => gone(pid) || null, 10_000)
  }
}

/** Records the supervisors this process spawns. */
function captureSupervisors() {
  const real = Bun.spawn
  const procs: Array<ReturnType<typeof Bun.spawn>> = []
  const spy = spyOn(Bun, 'spawn').mockImplementation(((command: string[], options?: { env?: Record<string, string> }) => {
    const proc = real(command, options as never)
    if (options?.env?.[CHILD_ROLE_ENV] === 'supervisor') procs.push(proc)
    return proc
  }) as never)
  return { procs, restore: () => spy.mockRestore() }
}

// @covers: database-safety › Interval backups run one at a time, stay fresh, and end › Cleanup that cannot be confirmed keeps the slot
test('a supervisor killed while its armed copier waits before acquiring leaves no reap receipt, and the slot stays taken after the orphan exits until a restart', async () => {
  const live = fx.session()
  setting(live.db, 'changed')
  const backups = new DatabaseBackups({ db: live.db, dbPath: fx.dbPath, testRequest: testRequest({ stall: 'before-acquire' }) })
  const supervisors = captureSupervisors()
  const tap = tapLines()
  const error = spyOn(logger, 'error').mockImplementation(() => {})
  let copierPid = 0
  try {
    const outcome = backups.snapshot('interval')
    copierPid = (await waitFor(() => tap.find('supervisor', 'spawned'))).line.copierPid as number
    await waitFor(() => tap.find('supervisor', 'armed'))
    expect(supervisors.procs).toHaveLength(1)
    const supervisor = supervisors.procs[0]!
    expect(copierPid).toBeGreaterThan(0)
    expect(copierPid).not.toBe(supervisor.pid)
    expect(gone(copierPid)).toBe(false)
    supervisor.kill('SIGKILL')
    const settled = await outcome
    expect(settled.ok === false && settled.error).toMatch(/^cleanup unresolved \(/)
    expect(tap.find('supervisor', 'copier-exit')).toBeNull()
    expect(tap.find('copier', 'locked')).toBeNull()
    // The orphan sees its new parent and exits on its own; the slot stays taken.
    await waitFor(() => gone(copierPid) || null, 10_000)
    setting(live.db, 'later')
    expect(await backups.tick()).toBeNull()
    const again = await backups.snapshot('interval')
    expect(again.ok === false && again.error).toMatch(/^cleanup unresolved \(report: no final line \(supervisor exit 137\)\)$/)
    expect(backups.status().failures[0]!.error).toMatch(/^cleanup unresolved \(/)
  } finally {
    tap.restore()
    supervisors.restore()
    error.mockRestore()
    // On every path, an early assertion included: kill and wait for both owned children before the fixture goes.
    await settleChildren(supervisors.procs, copierPid)
  }
  expect(intervals()).toEqual([])
  // A restart: a new DatabaseBackups runs ticks again and takes the owed change.
  const restarted = await new DatabaseBackups({ db: live.db, dbPath: fx.dbPath }).tick()
  expect(restarted).toMatchObject({ ok: true, reason: 'interval' })
  expect(settingIn((restarted as { path: string }).path, 'later')).toBe('v')
}, 30_000)
