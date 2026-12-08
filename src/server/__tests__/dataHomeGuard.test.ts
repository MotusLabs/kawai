// dataHomeGuard.test.ts - The data-home migration's in-use guard and
// exclusive lock (rename-agentboard-to-kawai Decision 2 step 1, task 3.3):
// the /proc fd scan and the lsof path over injected inputs, and two real
// processes against the legacy database in the rollback-journal mode
// initDatabase uses: a holder from before the guard skips the migration (H4),
// and a process that opens the database between the guard and the backup
// waits or gets SQLITE_BUSY, losing no row.
import { afterEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { probeDatabaseInUse } from '../dbSafety/dataHomeGuard'
import { resolveDataHomeUncached } from '../dbSafety/dataHomeResolve'

const dirs: string[] = []
const children: Array<ReturnType<typeof Bun.spawn>> = []

const locked: string[] = []

afterEach(() => {
  for (const child of children.splice(0)) child.kill()
  for (const dir of locked.splice(0)) fs.chmodSync(dir, 0o700)
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

/** A fake /proc: each pid's fd directory holds symlinks to the given files. */
function fakeProc(pids: Record<number, string[] | 'unreadable'>): string {
  const root = tempDir('kawai-fake-proc-')
  for (const [pid, links] of Object.entries(pids)) {
    const fdDir = path.join(root, pid, 'fd')
    fs.mkdirSync(fdDir, { recursive: true })
    if (links === 'unreadable') {
      fs.chmodSync(fdDir, 0o000)
      locked.push(fdDir)
      continue
    }
    links.forEach((target, index) => fs.symlinkSync(target, path.join(fdDir, String(index))))
  }
  fs.mkdirSync(path.join(root, 'self'))
  return root
}

function legacyDb(): string {
  const dir = tempDir('kawai-guard-db-')
  const file = path.join(dir, 'agentboard.db')
  const db = new Database(file)
  db.exec('CREATE TABLE t (x INTEGER)')
  db.exec('INSERT INTO t VALUES (1)')
  db.close()
  return file
}

describe('probeDatabaseInUse over /proc (Linux)', () => {
  // @covers: runtime-naming › The migration never runs while another process holds the legacy database › Old instance still running
  test('another holder is held; our own pid and other files are ignored; an exited pid is skipped', () => {
    const db = legacyDb()
    const other = legacyDb()
    const procRoot = fakeProc({ 100: [db], 200: [other], 300: [db] })
    expect(probeDatabaseInUse(db, { platform: 'linux', procRoot, selfPid: 300 })).toEqual({ state: 'held', pids: [100], skipped: 0 })
    expect(probeDatabaseInUse(db, { platform: 'linux', procRoot: fakeProc({ 200: [other] }), selfPid: 1 })).toEqual({ state: 'free', skipped: 0 })
  })

  // decision-35670881 condition (1): the population table over an injected /proc.
  test('decision-35670881 table: unreadable fd dirs are skipped and counted, gone ones skipped, other errors and enumeration failures are unavailable', () => {
    const db = legacyDb()
    const target = fs.statSync(db)
    const errno = (code: string) => Object.assign(new Error(`${code}: injected`), { code })
    // pid 10 holds the database; the others fail as named.
    const fdErrors: Record<string, string> = { 20: 'EACCES', 21: 'EPERM', 30: 'ENOENT', 40: 'EIO' }
    const run = (pids: string[], enumerate: 'ok' | 'fail' = 'ok'): ReturnType<typeof probeDatabaseInUse> => probeDatabaseInUse(db, {
      platform: 'linux', procRoot: '/fake-proc', selfPid: 1,
      readdir: (dir) => {
        if (dir === '/fake-proc') {
          if (enumerate === 'fail') throw errno('EACCES')
          return [...pids, 'self', 'meminfo']
        }
        const pid = dir.split('/')[2]!
        if (fdErrors[pid]) throw errno(fdErrors[pid]!)
        return pid === '10' ? ['3'] : ['0']
      },
      // pid 10's fd links to the database; every other fd links elsewhere; real paths stat as they are.
      stat: (file) => (file.startsWith('/fake-proc/10/') ? target : file.startsWith('/fake-proc/') ? fs.statSync(os.tmpdir()) : fs.statSync(file)),
    })
    const rows: Array<[string, string[], 'ok', unknown]> = [
      ['unreadable (EACCES, EPERM) skipped with their count', ['20', '21', '50'], 'ok', { state: 'free', skipped: 2 }],
      ['an exited process (ENOENT) is skipped uncounted', ['30'], 'ok', { state: 'free', skipped: 0 }],
      ['a readable holder is held, beside skipped ones', ['10', '20'], 'ok', { state: 'held', pids: [10], skipped: 1 }],
    ]
    for (const [name, pids, enumerate, expected] of rows) expect({ name, probe: run(pids, enumerate) }).toEqual({ name, probe: expected as never })
    expect(run(['20', '40'])).toEqual({ state: 'unavailable', why: '/fake-proc/40/fd: EIO: injected' })
    expect(run(['10'], 'fail')).toEqual({ state: 'unavailable', why: 'EACCES: injected' })
  })

  // Review F2: a listed descriptor whose stat fails follows the fd-directory policy, never "free".
  test('a listed fd that fails to stat: closed meanwhile is skipped, a permission refusal is counted, any other error is unavailable', () => {
    const db = legacyDb()
    const target = fs.statSync(db)
    const errno = (code: string) => Object.assign(new Error(`${code}: injected`), { code })
    const run = (fdError: string, holderAfter = false): ReturnType<typeof probeDatabaseInUse> => probeDatabaseInUse(db, {
      platform: 'linux', procRoot: '/fake-proc', selfPid: 1,
      readdir: (dir) => (dir === '/fake-proc' ? ['42'] : holderAfter ? ['3', '4'] : ['3']),
      stat: (file) => {
        if (file === '/fake-proc/42/fd/3') throw errno(fdError)
        if (file === '/fake-proc/42/fd/4') return target
        return fs.statSync(file)
      },
    })
    expect(run('EIO')).toEqual({ state: 'unavailable', why: '/fake-proc/42/fd/3: EIO: injected' })
    expect(run('ELOOP')).toEqual({ state: 'unavailable', why: '/fake-proc/42/fd/3: ELOOP: injected' })
    expect(run('ENOENT')).toEqual({ state: 'free', skipped: 0 })
    expect(run('EACCES')).toEqual({ state: 'free', skipped: 1 })
    expect(run('EACCES', true)).toEqual({ state: 'held', pids: [42], skipped: 0 })
    expect(run('EIO', true)).toEqual({ state: 'unavailable', why: '/fake-proc/42/fd/3: EIO: injected' })
  })

  test('the legacy directory must be ours with no group or other bits, else the check is unavailable', () => {
    const db = legacyDb()
    const procRoot = fakeProc({ 100: [db] })
    expect(probeDatabaseInUse(db, { platform: 'linux', procRoot, selfPid: 1, uid: process.getuid!() + 1 })).toEqual({
      state: 'unavailable', why: expect.stringContaining('is owned by uid'),
    })
    for (const mode of [0o750, 0o705]) {
      fs.chmodSync(path.dirname(db), mode)
      expect(probeDatabaseInUse(db, { platform: 'linux', procRoot, selfPid: 1 })).toEqual({ state: 'unavailable', why: expect.stringContaining('not private to its owner') })
      expect(probeDatabaseInUse(db, { platform: 'darwin', selfPid: 1, runLsof: () => ({ exitCode: 1, stdout: '' }) }).state).toBe('unavailable')
    }
    fs.chmodSync(path.dirname(db), 0o700)
    expect(probeDatabaseInUse(db, { platform: 'linux', procRoot, selfPid: 1 })).toEqual({ state: 'held', pids: [100], skipped: 0 })
  })

  test('a missing /proc or database makes the check unavailable', () => {
    expect(probeDatabaseInUse(legacyDb(), { platform: 'linux', procRoot: '/nonexistent-proc', selfPid: 1 }).state).toBe('unavailable')
    expect(probeDatabaseInUse('/nonexistent/agentboard.db', { platform: 'linux', procRoot: fakeProc({}), selfPid: 1 }).state).toBe('unavailable')
  })

  // SQLite opens the file on the first statement, so the child runs one, as any server has.
  test('the real /proc sees an idle connection of another process', async () => {
    const db = legacyDb()
    const child = Bun.spawn([process.execPath, '-e', `const { Database } = require('bun:sqlite'); const d = new Database(${JSON.stringify(db)}); d.prepare('SELECT count(*) FROM t').get(); console.log('open'); setInterval(() => {}, 1000)`], { stdout: 'pipe', stderr: 'ignore' })
    children.push(child)
    const reader = child.stdout.getReader()
    await reader.read()
    expect(probeDatabaseInUse(db)).toEqual({ state: 'held', pids: [child.pid], skipped: expect.any(Number) })
  })
})

describe('probeDatabaseInUse over lsof (macOS)', () => {
  test('holders, our own pid ignored, nothing open, and lsof failing', () => {
    const run = (exitCode: number | null, stdout: string) => () => ({ exitCode, stdout })
    const db = legacyDb()
    expect(probeDatabaseInUse(db, { platform: 'darwin', selfPid: 7, runLsof: run(0, '7\n42\n') })).toEqual({ state: 'held', pids: [42], skipped: 0 })
    expect(probeDatabaseInUse(db, { platform: 'darwin', selfPid: 7, runLsof: run(1, '') })).toEqual({ state: 'free', skipped: 0 })
    expect(probeDatabaseInUse(db, { platform: 'darwin', selfPid: 7, runLsof: run(127, '') }).state).toBe('unavailable')
    expect(probeDatabaseInUse(db, { platform: 'darwin', selfPid: 7, runLsof: () => null }).state).toBe('unavailable')
    expect(probeDatabaseInUse(db, { platform: 'win32' }).state).toBe('unavailable')
  })
})

describe('the exclusive lock against a second process', () => {
  function legacyHome(): string {
    const home = tempDir('kawai-guard-home-')
    fs.mkdirSync(path.join(home, '.agentboard'), { mode: 0o700 })
    const db = new Database(path.join(home, '.agentboard', 'agentboard.db'))
    db.exec('CREATE TABLE t (x INTEGER)')
    db.exec('INSERT INTO t VALUES (1)')
    db.close()
    return home
  }

  test('a process that opens the legacy database between the guard and the backup gets SQLITE_BUSY, and no row is lost', () => {
    const home = legacyHome()
    const file = path.join(home, '.agentboard', 'agentboard.db')
    let childSaw = ''
    const resolved = resolveDataHomeUncached({
      env: {}, homeDir: home,
      probe: () => ({ state: 'free', skipped: 0 }),
      backup: (db, legacyDir) => {
        // The guard ran and the lock is held: another process tries to write now.
        const child = Bun.spawnSync([process.execPath, '-e',
          `const { Database } = require('bun:sqlite'); const d = new Database(${JSON.stringify(file)}); d.exec('PRAGMA busy_timeout = 300'); try { d.exec('INSERT INTO t VALUES (2)'); console.log('wrote') } catch (e) { console.log(e.code || e.message) }`,
        ], { stdout: 'pipe', stderr: 'pipe' })
        childSaw = child.stdout.toString().trim()
        const target = path.join(legacyDir, 'backups', 'agentboard-20260101T000000000Z-pre-rename.db')
        fs.mkdirSync(path.dirname(target), { recursive: true })
        fs.writeFileSync(target, db.serialize())
        return target
      },
    })
    expect(childSaw).toBe('SQLITE_BUSY')
    expect(resolved.row).toBe('H8')
    const moved = new Database(path.join(home, '.kawai', 'kawai.db'), { readonly: true })
    expect(moved.prepare('SELECT x FROM t ORDER BY x').all()).toEqual([{ x: 1 }])
    moved.close()
  })

  test('H4: a process holding the database before the guard skips the migration', async () => {
    const home = legacyHome()
    const file = path.join(home, '.agentboard', 'agentboard.db')
    const child = Bun.spawn([process.execPath, '-e', `const { Database } = require('bun:sqlite'); const d = new Database(${JSON.stringify(file)}); d.prepare('SELECT count(*) FROM t').get(); console.log('open'); setInterval(() => {}, 1000)`], { stdout: 'pipe', stderr: 'ignore' })
    children.push(child)
    await child.stdout.getReader().read()
    const resolved = resolveDataHomeUncached({ env: {}, homeDir: home })
    expect([resolved.row, resolved.dir]).toEqual(['H4', path.join(home, '.agentboard')])
    expect(fs.existsSync(path.join(home, '.kawai'))).toBe(false)
  })
})
