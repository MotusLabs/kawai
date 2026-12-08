// dataHomeComposition.test.ts - Default-mode data-home rows through the
// production composition (rename-agentboard-to-kawai Decision 2, tasks 3.5,
// 3.6, 3.7, checkpoint 3.10): a child process on a disposable HOME runs the
// startup module bootstrap imports first, then the real `config.ts` and
// `initDatabase` (fixtures/dataHomeProbe.ts). H8 moves the home and the
// moved rows read back from `kawai.db`; H4 (a real holder process) and H13 (a
// crash before the database move) serve their stated homes; the real
// `startServer` refuses H14a before opening or creating any database.
import { afterEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { crashAfter, readRows, seedLegacyHome, tempHome, tree } from './helpers/dataHomeFixture'
import { watchOpens } from './helpers/openWatch'

const PROBE = path.join(import.meta.dir, 'fixtures', 'dataHomeProbe.ts')
const homes: string[] = []
const children: Array<ReturnType<typeof Bun.spawn>> = []

afterEach(() => {
  for (const child of children.splice(0)) child.kill()
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true })
})

/** The probe's environment: the disposable HOME and only the variables a row names. */
function probeEnv(home: string, extra: Record<string, string> = {}): Record<string, string> {
  // No transpiler cache: Bun would write it under the disposable HOME.
  return { HOME: home, PATH: process.env.PATH ?? '', TMPDIR: process.env.TMPDIR ?? '/tmp', BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0', ...extra }
}

function runProbe(mode: 'open' | 'start', home: string, extra: Record<string, string> = {}): { exit: number; json: Record<string, unknown> | null; stderr: string } {
  // `start` runs with no tools on PATH and a private tmux directory: a start that wrongly
  // passed the refusal stops at the tmux preflight and never reaches a real tmux server.
  const env = mode === 'start' ? { ...probeEnv(home, extra), PATH: path.join(home, 'no-tools'), TMUX_TMPDIR: home } : probeEnv(home, extra)
  const run = Bun.spawnSync([process.execPath, PROBE, mode], { env, stdout: 'pipe', stderr: 'pipe' })
  const line = run.stdout.toString().split('\n').find((text) => text.startsWith('PROBE '))?.slice('PROBE '.length) ?? ''
  let json: Record<string, unknown> | null = null
  try {
    json = JSON.parse(line) as Record<string, unknown>
  } catch {
    json = null
  }
  return { exit: run.exitCode, json, stderr: run.stderr.toString() }
}

/** Where inotify exists (Linux, every CI runner): elsewhere the diagnostics and the footprint checks still run. */
const CAN_WATCH_OPENS = process.platform === 'linux'

/**
 * `startServer` while every open of the given databases is recorded by inotify
 * (helpers/openWatch.ts). The files stay readable, so an open the code tried
 * and then swallowed still succeeds and is seen; the caller has already read
 * the tree, and the watch is armed after that read. Without inotify `opened`
 * is empty and the tree comparison alone stands for "never opened".
 */
function startWatchingOpens(home: string, databases: string[]): ReturnType<typeof runProbe> & { opened: string[] } {
  const watch = CAN_WATCH_OPENS ? watchOpens(databases) : null
  try {
    const run = runProbe('start', home)
    return { ...run, opened: watch?.opened() ?? [] }
  } finally {
    watch?.close()
  }
}

describe('default-mode rows through startup, config.ts, and initDatabase', () => {
  test.if(CAN_WATCH_OPENS)('the open watch sees a read-only open by another process, so an empty list from it means no open', () => {
    const home = tempHome(homes)
    const file = path.join(home, 'watched.db')
    fs.writeFileSync(file, '')
    const watch = watchOpens([file])
    try {
      expect(watch.opened()).toEqual([])
      Bun.spawnSync([process.execPath, '-e', `try { new (require('bun:sqlite').Database)(${JSON.stringify(file)}, { readonly: true }).close() } catch {}`])
      expect(watch.opened()).toEqual([file])
    } finally {
      watch.close()
    }
  })

  // @covers: runtime-naming › Legacy data directory is migrated on first start › Existing sessions survive the move
  test('H8 composed: the legacy home moves before config.ts loads; the log, pid file, and database are under ~/.kawai and the rows read back', () => {
    const home = tempHome(homes)
    seedLegacyHome(home)
    const rows = readRows(path.join(home, '.agentboard', 'agentboard.db'))
    const { exit, json, stderr } = runProbe('open', home)
    expect({ exit, stderr: exit === 0 ? '' : stderr }).toEqual({ exit: 0, stderr: '' })
    const kawai = path.join(home, '.kawai')
    expect(json).toMatchObject({
      row: 'H8', dir: kawai, dbPath: path.join(kawai, 'kawai.db'), dataDir: kawai,
      logFile: path.join(kawai, 'kawai.log'), pidFile: path.join(kawai, 'tmux-server.pid'), opened: { ok: true },
    })
    expect(readRows(path.join(kawai, 'kawai.db'))).toEqual(rows)
    expect(fs.existsSync(path.join(home, '.agentboard', 'agentboard.db'))).toBe(false)
  })

  // @covers: runtime-naming › Default data lives in the Kawai home directory › Fresh install uses the Kawai home
  test('H3 composed control: a fresh HOME opens a new ~/.kawai/kawai.db and logs under ~/.kawai', () => {
    const home = tempHome(homes)
    const { exit, json } = runProbe('open', home)
    expect(exit).toBe(0)
    expect(json).toMatchObject({ row: 'H3', logFile: path.join(home, '.kawai', 'kawai.log'), opened: { ok: true } })
    expect(fs.existsSync(path.join(home, '.kawai', 'kawai.db'))).toBe(true)
    expect(fs.existsSync(path.join(home, '.agentboard'))).toBe(false)
  })

  // @covers: runtime-naming › The migration never runs while another process holds the legacy database › Old instance still running
  test('H4 composed: an old instance holding the legacy database keeps the legacy home, its names, and its log', async () => {
    const home = tempHome(homes)
    seedLegacyHome(home)
    const file = path.join(home, '.agentboard', 'agentboard.db')
    const holder = Bun.spawn([process.execPath, '-e', `const { Database } = require('bun:sqlite'); const d = new Database(${JSON.stringify(file)}); d.prepare('SELECT 1').get(); console.log('open'); setInterval(() => {}, 1000)`], { stdout: 'pipe', stderr: 'ignore' })
    children.push(holder)
    await holder.stdout.getReader().read()
    const before = tree(home)
    const { exit, json } = runProbe('open', home)
    expect(exit).toBe(0)
    const legacy = path.join(home, '.agentboard')
    expect(json).toMatchObject({ row: 'H4', dir: legacy, dbPath: file, dataDir: legacy, logFile: path.join(legacy, 'agentboard.log'), opened: { ok: true } })
    expect(String((json!.notes as string[])[0])).toContain(`held by pid ${holder.pid}`)
    // Nothing moved: every earlier file is where it was (the open adds only its own backups).
    const after = tree(home)
    for (const file of Object.keys(before).filter((name) => !name.endsWith('.db'))) expect({ file, hash: after[file] }).toEqual({ file, hash: before[file] })
    expect(fs.existsSync(path.join(home, '.kawai', 'kawai.db'))).toBe(false)
  })

  // @covers: runtime-naming › A data migration that cannot complete leaves the legacy data usable › A crash mid-migration recovers at the next start
  test('H13 composed: after a crash before the database move, the restart rolls back, migrates again, and opens the moved rows', () => {
    const home = tempHome(homes)
    seedLegacyHome(home)
    const rows = readRows(path.join(home, '.agentboard', 'agentboard.db'))
    crashAfter(home, 3)
    const { exit, json } = runProbe('open', home)
    expect(exit).toBe(0)
    expect(json).toMatchObject({ row: 'H13', dbPath: path.join(home, '.kawai', 'kawai.db'), logFile: path.join(home, '.kawai', 'kawai.log'), opened: { ok: true } })
    // The host decides how many processes the in-use check cannot read; that note may come first.
    expect((json!.notes as string[]).filter((note) => !note.startsWith('in-use check skipped')).slice(0, 2)).toEqual(['rolled back interrupted data-home migration', 're-run: H8'])
    expect(readRows(path.join(home, '.kawai', 'kawai.db'))).toEqual(rows)
    expect(fs.existsSync(path.join(home, '.kawai', '.data-home-migration.json'))).toBe(false)
  })

  // @covers: runtime-naming › A damaged migration record stops startup › Unreadable record with the migrated database present
  test('H14a through startServer: an unparseable record beside kawai.db exits non-zero before any database is opened or created', () => {
    const home = tempHome(homes)
    const kawai = path.join(home, '.kawai')
    fs.mkdirSync(kawai, { recursive: true })
    fs.writeFileSync(path.join(kawai, 'kawai.db'), 'kawai bytes, never opened')
    fs.writeFileSync(path.join(kawai, '.data-home-migration.json'), '{"version":1,')
    fs.mkdirSync(path.join(kawai, 'backups'), { recursive: true })
    const preRename = path.join(kawai, 'backups', 'kawai-20261201T000000000Z-pre-rename.db')
    fs.writeFileSync(preRename, 'backup bytes')
    const before = tree(home)
    const { exit, json, stderr, opened } = startWatchingOpens(home, [path.join(kawai, 'kawai.db'), preRename])
    expect([exit, json, opened]).toEqual([1, null, []])
    expect(stderr).toContain(`the newest pre-rename backup ${preRename}`)
    expect(stderr).toContain(path.join(kawai, '.data-home-migration.json'))
    expect(stderr).toContain(`${path.join(kawai, 'kawai.db')} (present)`)
    expect(stderr).toContain(`${path.join(home, '.agentboard', 'agentboard.db')} (absent)`)
    expect(fs.existsSync(path.join(home, '.agentboard'))).toBe(false)
    // The whole tree is as it was: kawai.db's bytes (it was never opened), the record, the backup, and no new file.
    expect(tree(home)).toEqual(before)
  })

  // @covers: runtime-naming › A damaged migration record stops startup › Readable record with both databases present
  test('H12a through startServer: a valid record with both databases exits non-zero before either is opened, naming the record, both databases with presence, and the backups', () => {
    const home = tempHome(homes)
    seedLegacyHome(home)
    const crashed = crashAfter(home, Number.MAX_SAFE_INTEGER)
    const kawaiDb = path.join(home, '.kawai', 'kawai.db')
    const legacyDb = path.join(home, '.agentboard', 'agentboard.db')
    fs.copyFileSync(kawaiDb, legacyDb)
    const movedBackup = path.join(home, '.kawai', 'backups', path.basename(crashed.backup).replace(/^agentboard-/, 'kawai-'))
    expect(fs.existsSync(movedBackup)).toBe(true)
    const before = tree(home)
    const { exit, json, stderr, opened } = startWatchingOpens(home, [kawaiDb, legacyDb, movedBackup])
    expect([exit, json, opened]).toEqual([1, null, []])
    for (const needle of [`Migration record: ${crashed.record}`, `${kawaiDb} (present)`, `${legacyDb} (present)`,
      `the record's pre-rename backup ${crashed.backup}`, `the newest pre-rename backup ${movedBackup}`]) {
      expect({ needle, found: stderr.includes(needle) }).toEqual({ needle, found: true })
    }
    // Nothing moved, opened, or created: both databases, the record, and every other entry are as they were.
    expect(tree(home)).toEqual(before)
  })
})
