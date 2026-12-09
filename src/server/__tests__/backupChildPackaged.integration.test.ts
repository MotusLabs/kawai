// @reads: .github/workflows/release.yml
// The interval backup through a compiled binary (background-interval-backups
// D7; oracles B1–B3, and R's "another role value starts the server"). The test
// compiles the release entry points read from `release.yml` into an installed
// layout (`<root>/kawai/bin/kawai`), then runs the copier role on rollback and
// WAL databases with an empty HOME, the supervisor role through the server's
// own attempt with the stop-after-lock stall, and the whole server on a
// disposable data home with the fixture-only two-second cadence: a persisted
// mutation reaches a checked interval backup taken by a copier process.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { Database } from 'bun:sqlite'
import { integrityCheck } from '../dbSafety/backups'
import { buildSupervisorRequest, type CopierRequest, type JournalMode } from '../dbSafety/backupProtocol'
import { IntervalAttempt } from '../dbSafety/intervalAttempt'
import { canBindLocalhost, createTmuxTmpDir, isTmuxAvailable } from './testEnvironment'

const REPO = path.resolve(import.meta.dir, '../../..')
const host = '127.0.0.1'

/** The entry points of release.yml's `bun build … --compile` command. */
function releaseEntryPoints(): string[] {
  const workflow = fs.readFileSync(path.join(REPO, '.github/workflows/release.yml'), 'utf8')
  const start = workflow.indexOf('bun build src/')
  const command = workflow.slice(start, workflow.indexOf('--compile', start))
  const entries: string[] = command.match(/src\/\S+\.ts/g) ?? []
  if (!entries.includes('src/server/index.ts')) throw new Error(`release.yml names no server entry point: ${command}`)
  return entries
}

let root: string
let bin: string
beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-packaged-')))
  bin = path.join(root, 'kawai', 'bin', 'kawai')
  fs.mkdirSync(path.dirname(bin), { recursive: true })
  const build = Bun.spawnSync([
    process.execPath, 'build', ...releaseEntryPoints(),
    '--define', 'process.env.KAWAI_BUILD_VERSION="0.0.0-packaged-test"',
    '--compile', '--outfile', bin,
  ], { cwd: REPO, env: { ...process.env }, stdout: 'pipe', stderr: 'pipe' })
  if (build.exitCode !== 0) throw new Error(`compile failed: ${build.stderr.toString().slice(-2000)}`)
}, 300_000)
afterAll(() => { fs.rmSync(root, { recursive: true, force: true }) })

function identity(file: string) {
  const stat = fs.statSync(file, { bigint: true })
  return { dev: String(stat.dev), ino: String(stat.ino) }
}

/** A database with `rows` settings rows; WAL mode keeps the writer open so rows stay in the WAL. */
function generated(dir: string, mode: JournalMode): { file: string; writer: Database } {
  fs.mkdirSync(path.join(dir, 'backups'), { recursive: true, mode: 0o700 })
  const file = path.join(dir, 'kawai.db')
  const writer = new Database(file)
  writer.exec(`PRAGMA journal_mode = ${mode}`)
  writer.exec('PRAGMA wal_autocheckpoint = 0')
  writer.exec('CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT)')
  const insert = writer.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)')
  for (let i = 0; i < 20; i++) insert.run(`packaged-${i}`, mode)
  return { file, writer }
}

async function runCopier(request: CopierRequest, home: string): Promise<Array<Record<string, unknown>>> {
  const child = Bun.spawn([bin], {
    env: { KAWAI_DB_BACKUP_CHILD: 'copier', HOME: home, PATH: process.env.PATH ?? '' },
    stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
  })
  child.stdin.write(`${JSON.stringify(request)}\narmed\n`)
  await child.stdin.end()
  const timer = setTimeout(() => child.kill('SIGKILL'), 30_000)
  const text = await new Response(child.stdout).text()
  await child.exited
  clearTimeout(timer)
  return text.split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>)
}

describe('the compiled binary', () => {
  async function copiesAlone(mode: JournalMode) {
    const dir = path.join(root, `b1-${mode}`)
    const { file, writer } = generated(dir, mode)
    const home = path.join(dir, 'home')
    fs.mkdirSync(home)
    const partial = path.join(dir, 'backups', 'kawai-20260101T000000000Z-interval.db.partial')
    const request = buildSupervisorRequest({ src: file, partial, expect: identity(file), mode, stagingMaxBytes: 1 << 30 }).copier
    let lines
    try { lines = await runCopier(request, home) } finally { writer.close() }
    expect(lines.map(line => line.ev)).toEqual(['created', 'acquiring', 'locked', 'released', 'report'])
    expect(lines.at(-1)).toMatchObject({ ev: 'report', ok: true, mode })
    expect(fs.readdirSync(home)).toEqual([])
    const alone = path.join(dir, 'restored', 'kawai.db')
    fs.mkdirSync(path.dirname(alone))
    fs.copyFileSync(partial, alone)
    expect(integrityCheck(alone)).toBeNull()
    const copy = new Database(alone, { readonly: true })
    expect(copy.prepare('SELECT count(*) AS n FROM app_settings').get()).toEqual({ n: 20 })
    copy.close()
    expect(fs.readdirSync(path.dirname(alone))).toEqual(['kawai.db'])
  }

  test('runs the copier role on a delete database with an empty HOME, and the copy restores alone', () => copiesAlone('delete'), 60_000)
  test('runs the copier role on a wal database with an empty HOME, and the copy restores alone', () => copiesAlone('wal'), 60_000)

  test('runs the supervisor role, which starts its copier from the same binary and kills it when it stops under the lock', async () => {
    const dir = path.join(root, 'b2')
    const { file, writer } = generated(dir, 'delete')
    writer.close()
    const built = buildSupervisorRequest({
      src: file, partial: path.join(dir, 'backups', 'kawai-20260101T000000000Z-interval.db.partial'),
      expect: identity(file), mode: 'delete', stagingMaxBytes: 1 << 30,
    })
    const request = { ...built, copier: { ...built.copier, acquireBusyMs: 200, lockBudgetMs: 500, stall: 'stop-after-lock' as const } }
    const result = await new IntervalAttempt(request, { command: [bin] }).done
    expect(result.judgement.reaped).toBe(true)
    expect(result.judgement.copierPid).not.toBe(result.supervisorPid)
    expect(result.judgement.outcome).toEqual({ ok: false, stage: 'report', error: 'copier killed by the supervisor (lock), exit SIGKILL' })
  }, 60_000)
})

async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.once('error', reject)
    server.listen({ port: 0, host }, () => {
      const address = server.address()
      server.close(() => (address && typeof address === 'object' ? resolve(address.port) : reject(new Error('no port'))))
    })
  })
}

const serverRunnable = isTmuxAvailable() && canBindLocalhost()

describe.skipIf(!serverRunnable)('the compiled server', () => {
  // @covers: database-safety › Backups are online, verified, and never fail a live commit › The interval copy and check run off the server thread
  test('takes a checked interval backup of a persisted mutation in a copier process, and an unknown role value boots it', async () => {
    const data = path.join(root, 'b3', 'data')
    const home = path.join(root, 'b3', 'home')
    fs.mkdirSync(data, { recursive: true })
    fs.mkdirSync(home, { recursive: true })
    const tmuxTmpDir = createTmuxTmpDir()
    const port = await freePort()
    const logFile = path.join(data, 'kawai.log')
    const server = Bun.spawn([bin], {
      cwd: path.join(root, 'kawai'),
      env: {
        PATH: process.env.PATH ?? '',
        HOME: home,
        PORT: String(port),
        TMUX_SESSION: `kawai-packaged-${process.pid}`,
        TMUX_TMPDIR: tmuxTmpDir,
        DISCOVER_PREFIXES: '',
        KAWAI_LOG_POLL_MS: '0',
        KAWAI_DB_PATH: path.join(data, 'kawai.db'),
        KAWAI_TMUX_PID_FILE: path.join(data, 'tmux-server.pid'),
        LOG_FILE: logFile,
        CLAUDE_CONFIG_DIR: path.join(root, 'b3', 'claude-config'),
        CODEX_HOME: path.join(root, 'b3', 'codex-home'),
        KAWAI_DB_BACKUP_FIXTURE_INTERVAL_MS: '2000',
        KAWAI_DB_BACKUP_CHILD: 'not-a-role',
      },
      stdout: 'ignore', stderr: 'ignore',
    })
    try {
      const base = `http://${host}:${port}`
      const started = Date.now()
      for (;;) {
        try { if ((await fetch(`${base}/api/health`)).ok) break } catch { /* not up yet */ }
        if (Date.now() - started > 60_000) throw new Error('the compiled server did not start')
        await Bun.sleep(150)
      }
      const put = await fetch(`${base}/api/settings/history-max-age-hours`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ hours: 37 }),
      })
      expect(put.status).toBe(200)
      const backup = await waitForBackup(logFile, (file: string) => settingOf(file, 'inactive_max_age_hours') === '37', 30_000)
      // Both children ran: real pids, distinct from each other and from the server
      // (the synchronous path logs neither).
      expect(Number.isInteger(backup.copierPid) && backup.copierPid! > 0).toBe(true)
      expect(Number.isInteger(backup.supervisorPid) && backup.supervisorPid! > 0).toBe(true)
      expect(new Set([backup.copierPid, backup.supervisorPid, server.pid]).size).toBe(3)
      const alone = path.join(root, 'b3', 'restored', 'kawai.db')
      fs.mkdirSync(path.dirname(alone))
      fs.copyFileSync(backup.path, alone)
      expect(integrityCheck(alone)).toBeNull()
      expect(settingOf(alone, 'inactive_max_age_hours')).toBe('37')
    } finally {
      server.kill()
      await server.exited
      Bun.spawnSync(['tmux', 'kill-server'], { stdout: 'ignore', stderr: 'ignore', env: { ...process.env, TMUX_TMPDIR: tmuxTmpDir } })
      fs.rmSync(tmuxTmpDir, { recursive: true, force: true })
    }
  }, 120_000)
})

function settingOf(file: string, key: string): string | null {
  const db = new Database(file, { readonly: true })
  try {
    return (db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as { value: string } | null)?.value ?? null
  } finally {
    db.close()
  }
}

/** The first logged interval backup whose file satisfies `holds`. */
async function waitForBackup(logFile: string, holds: (file: string) => boolean, timeoutMs: number) {
  const started = Date.now()
  const seen = new Set<string>()
  for (;;) {
    const text = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : ''
    for (const line of text.split('\n')) {
      if (!line.includes('db_backup_written')) continue
      const event = JSON.parse(line) as { reason?: string; path?: string; copierPid?: number; supervisorPid?: number }
      if (event.reason !== 'interval' || !event.path || seen.has(event.path)) continue
      seen.add(event.path)
      if (fs.existsSync(event.path) && holds(event.path)) {
        return { path: event.path, copierPid: event.copierPid, supervisorPid: event.supervisorPid }
      }
    }
    if (Date.now() - started > timeoutMs) throw new Error(`no interval backup held the mutation; log tail: ${text.slice(-1500)}`)
    await Bun.sleep(200)
  }
}
