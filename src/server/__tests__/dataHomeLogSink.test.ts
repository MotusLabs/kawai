// dataHomeLogSink.test.ts - The deferred log sink of rename-agentboard-to-kawai
// (Decision 2, "Deferred log sink", task 3.7) with the real logger in
// production mode, where it writes a file. A child process on a disposable
// HOME runs the startup module, `config.ts`, `initDatabase`, and the logger
// (fixtures/dataHomeProbe.ts, `PROBE_LOG=1`), or the real `startServer`. The
// file opens only in the settled home: after an H13 rollback and re-run the
// log lives at ~/.kawai/kawai.log alone, after H10 at the served legacy home
// alone, and an explicit start (W1) logs to P's file. An early refusal (H14a,
// H15) opens no log file at all, so its tree is byte-identical.
import { afterEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { crashAfter, seedLegacyHome, tempHome, tree } from './helpers/dataHomeFixture'

const PROBE = path.join(import.meta.dir, 'fixtures', 'dataHomeProbe.ts')
const homes: string[] = []

afterEach(() => {
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true })
})

/**
 * One probe run in production mode. `start` has no tools on PATH and a
 * private tmux directory, so a start that passes the refusal stops at the
 * tmux preflight and never reaches a real tmux server.
 */
function run(mode: 'open' | 'start', home: string, extra: Record<string, string> = {}) {
  const env: Record<string, string> = {
    HOME: home, PATH: process.env.PATH ?? '', TMPDIR: process.env.TMPDIR ?? '/tmp', BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
    NODE_ENV: 'production', PROBE_LOG: '1', ...extra,
  }
  if (mode === 'start') Object.assign(env, { PATH: path.join(home, 'no-tools'), TMUX_TMPDIR: home })
  const child = Bun.spawnSync([process.execPath, PROBE, mode], { env, stdout: 'pipe', stderr: 'pipe' })
  const line = child.stdout.toString().split('\n').find((text) => text.startsWith('PROBE '))
  return { exit: child.exitCode, json: line ? JSON.parse(line.slice('PROBE '.length)) as Record<string, unknown> : null, stderr: child.stderr.toString() }
}

const read = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null)

describe('the log file opens only in the settled data home', () => {
  // @covers: runtime-naming › A data migration that cannot complete leaves the legacy data usable › A crash mid-migration recovers at the next start
  test('H13 with the real logger: after a crash that moved the log, the restart puts it back, migrates again, and the log lives at ~/.kawai/kawai.log alone; the pre-rename backup is kept', () => {
    const home = tempHome(homes)
    seedLegacyHome(home)
    const crashed = crashAfter(home, -1)
    const kawaiLog = path.join(home, '.kawai', 'kawai.log')
    const legacyLog = path.join(home, '.agentboard', 'agentboard.log')
    expect([read(kawaiLog), read(legacyLog)]).toEqual(['log line\n', null])
    const { exit, json } = run('open', home)
    expect(exit).toBe(0)
    expect(json).toMatchObject({ row: 'H13', dbPath: path.join(home, '.kawai', 'kawai.db'), logOpen: true, opened: { ok: true } })
    const log = read(kawaiLog)!
    expect(log.startsWith('log line\n')).toBe(true)
    expect(log).toContain('"event":"probe_logged"')
    expect(read(legacyLog)).toBeNull()
    expect(fs.existsSync(path.join(home, '.kawai', 'backups', path.basename(crashed.backup).replace(/^agentboard-/, 'kawai-')))).toBe(true)
  })

  // @covers: runtime-naming › A data migration that cannot complete leaves the legacy data usable › Cross-device move fails
  test('H10 with the real logger: a failed database move and a failed unrelated undo serve the legacy home, and the log opens at ~/.agentboard/agentboard.log alone, after its old lines', () => {
    const home = tempHome(homes)
    seedLegacyHome(home)
    const faults = { renameTo: path.join(home, '.kawai', 'kawai.db'), undoTo: [path.join(home, '.agentboard', 'chat-wire')] }
    const { exit, json } = run('open', home, { PROBE_FAULTS: JSON.stringify(faults) })
    expect(exit).toBe(0)
    expect(json).toMatchObject({ row: 'H10', dir: path.join(home, '.agentboard'), refusal: null, logOpen: true, opened: { ok: true } })
    const log = read(path.join(home, '.agentboard', 'agentboard.log'))!
    expect(log.startsWith('log line\n')).toBe(true)
    expect(log).toContain('"event":"probe_logged"')
    expect(read(path.join(home, '.kawai', 'kawai.log'))).toBeNull()
  })

  // @covers: runtime-naming › An explicit database path is used as given › An explicit path inside the Kawai home is honored
  test('W1 with the real logger: an explicit start at ~/.kawai/kawai.db logs to ~/.agentboard/agentboard.log after its old lines and creates no ~/.kawai/kawai.log', () => {
    const home = tempHome(homes)
    seedLegacyHome(home)
    const target = path.join(home, '.kawai', 'kawai.db')
    const { exit, json } = run('open', home, { KAWAI_DB_PATH: target })
    expect(exit).toBe(0)
    expect(json).toMatchObject({ row: 'X', mode: 'explicit', dbPath: target, logFile: path.join(home, '.agentboard', 'agentboard.log'), logOpen: true })
    const log = read(path.join(home, '.agentboard', 'agentboard.log'))!
    expect(log.startsWith('log line\n')).toBe(true)
    expect(log).toContain('"event":"probe_logged"')
    expect(read(path.join(home, '.kawai', 'kawai.log'))).toBeNull()
  })

  // @covers: runtime-naming › Legacy data directory is migrated on first start › Existing sessions survive the move
  test('H8 through startServer: the log opens after the home settles, in ~/.kawai/kawai.log with its moved lines and the data_home note, and no agentboard.log is left', () => {
    const home = tempHome(homes)
    seedLegacyHome(home)
    const { exit, stderr } = run('start', home)
    // No tmux on PATH: the start stops at the preflight, after the log opened.
    expect(exit).not.toBe(0)
    expect(stderr).toContain('tmux is required to run Kawai')
    const log = read(path.join(home, '.kawai', 'kawai.log'))!
    expect(log.startsWith('log line\n')).toBe(true)
    expect(log).toContain('"event":"data_home"')
    expect(log).toContain('"row":"H8"')
    expect(read(path.join(home, '.agentboard', 'agentboard.log'))).toBeNull()
  })

  // @covers: runtime-naming › A damaged migration record stops startup › Unreadable record with the migrated database present
  test('H14a through startServer in production: the refusal goes to stderr and opens no log file, so the tree is byte-identical', () => {
    const home = tempHome(homes)
    const kawai = path.join(home, '.kawai')
    fs.mkdirSync(kawai, { recursive: true })
    fs.writeFileSync(path.join(kawai, 'kawai.db'), 'kawai bytes, never opened')
    fs.writeFileSync(path.join(kawai, '.data-home-migration.json'), '{"version":1,')
    const before = tree(home)
    const { exit, json, stderr } = run('start', home)
    expect([exit, json]).toEqual([1, null])
    expect(stderr).toContain('the data-home migration record cannot be read')
    expect(tree(home)).toEqual(before)
    expect(fs.existsSync(path.join(kawai, 'kawai.log'))).toBe(false)
  })

  // @covers: runtime-naming › A damaged migration record stops startup › Record with neither database present
  test('H15 through startServer in production: the refusal leaves the moved kawai.log byte-identical and creates no agentboard.log', () => {
    const home = tempHome(homes)
    seedLegacyHome(home)
    crashAfter(home, Number.MAX_SAFE_INTEGER)
    fs.rmSync(path.join(home, '.kawai', 'kawai.db'))
    const before = tree(home)
    const { exit, json, stderr } = run('start', home)
    expect([exit, json]).toEqual([1, null])
    expect(stderr).toContain('neither database does')
    expect(tree(home)).toEqual(before)
    expect(read(path.join(home, '.agentboard', 'agentboard.log'))).toBeNull()
  })
})
