// The digest scheduler's start order through the real bootstrap (startup
// process_digest_failed, 2026-12-19): `startServer()` over a database whose
// heartbeat is three days old and that knows one team, so the startup
// catch-up writes its digest inside bootstrap. The server's own log is the
// witness. At the base the catch-up ran in the manager's constructor, before
// bootstrap created chatConnections, and logged `process_digest_failed`
// ("Cannot access 'chatConnections' before initialization") for the team.
// @reads: src/server/__tests__/helpers/digestStartupApp.ts, src/server/bootstrap.ts
import { afterEach, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const DAY = 86_400_000
/** A JSON line of the fixture server's log (`logger` writes the name as `event`). */
type Line = { event: string; [field: string]: unknown }
type DigestRow = {
  id: string; team_id: string; local_date: string; kind: string; scheduled_at: string; generated_at: string; time_zone: string; local_time: string
}
type MissRow = { id: string; team_id: string; down_from: string; down_until: string; skipped_dates_json: string; catch_up_digest_id: string; recorded_at: string }

let child: ReturnType<typeof Bun.spawn> | undefined
let root: string | undefined

afterEach(async () => {
  if (child) await stop(child)
  if (root) rmSync(root, { recursive: true, force: true })
})

async function stop(server: ReturnType<typeof Bun.spawn>): Promise<void> {
  server.kill('SIGTERM')
  const stopped = await Promise.race([server.exited.then(() => true), Bun.sleep(10_000).then(() => false)])
  if (!stopped) server.kill('SIGKILL')
  await server.exited
}

/** The default schedule's due instants (09:00 UTC) in `(from, to]`, earliest first. */
function dueBetween(from: number, to: number): Array<{ date: string; at: string }> {
  const due: Array<{ date: string; at: string }> = []
  for (let at = from; ; ) {
    const day = new Date(at)
    day.setUTCHours(9, 0, 0, 0)
    if (day.getTime() <= at) day.setUTCDate(day.getUTCDate() + 1)
    at = day.getTime()
    if (at > to) return due
    due.push({ date: day.toISOString().slice(0, 10), at: day.toISOString() })
  }
}

// @covers: process-recommendations › Each team receives one daily reassessment digest › Restart after scheduled time
test('the real bootstrap with a digest due at startup logs no process_digest_failed and writes the catch-up digest', async () => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'kawai-digest-startup-')))
  // Bootstrap's startup listing asks tmux, so tmux gets a socket directory of
  // the fixture's own: it finds no server there and reads no host session.
  const tmuxDir = path.join(root, 'tmux')
  mkdirSync(tmuxDir)
  const heartbeat = Date.now() - 3 * DAY
  const bootedAt = Date.now()
  const ready = Promise.withResolvers<number>()
  const proc = Bun.spawn([process.execPath, path.join(import.meta.dir, 'helpers', 'digestStartupApp.ts'), root], {
    env: {
      PATH: process.env.PATH,
      KAWAI_TEST_DB_TEMPLATE: process.env.KAWAI_TEST_DB_TEMPLATE,
      KAWAI_DIGEST_STARTUP_HEARTBEAT: String(heartbeat),
      HOME: root, XDG_CONFIG_HOME: root, CODEX_HOME: path.join(root, 'codex'),
      CLAUDE_CONFIG_DIR: path.join(root, 'claude'), KAWAI_DB_PATH: path.join(root, 'sessions.db'),
      LOG_FILE: path.join(root, 'server.log'), KAWAI_LOG_POLL_MS: '0',
      KAWAI_REMOTE_HOSTS: '', KAWAI_CHAT_ENV: '', KAWAI_WS_DEFLATE: 'false',
      KAWAI_PROJECT_DIR: root, PORT: '4046', HOSTNAME: '127.0.0.1', TMUX_TMPDIR: tmuxDir,
      TMUX_SESSION: 'digest-startup-fixture', TLS_CERT: '', TLS_KEY: '', NODE_ENV: 'test',
    },
    stdout: 'ignore', stderr: 'pipe',
    ipc(message) {
      if (message && typeof message === 'object' && 'port' in message && typeof message.port === 'number') {
        ready.resolve(message.port)
      }
    },
  })
  child = proc
  const stderr = new Response(proc.stderr).text()
  const port = await Promise.race([
    ready.promise,
    proc.exited.then(async code => { throw new Error(`Fixture server exited ${code}: ${await stderr}`) }),
  ])
  // The listener answers, so bootstrap has run to its end, the startup catch-up with it.
  const answered = await fetch(`http://127.0.0.1:${port}/api/chat/sessions/archived`)
  expect(answered.status).toBe(200)
  const listeningAt = Date.now()
  const stoppingAt = Date.now()
  await stop(proc)
  const stoppedAt = Date.now()
  child = undefined

  const lines = readFileSync(path.join(root, 'server.log'), 'utf8').split('\n').flatMap((line): Line[] => {
    try { return [JSON.parse(line) as Line] } catch { return [] }
  })
  // This boot's own lines are in the file, and none of them is a digest failure.
  expect(lines.map(line => line.event)).toContain('server_started')
  expect(lines.filter(line => line.event === 'process_digest_failed')).toEqual([])
  // No startup callback reached chatConnections before bootstrap declared it.
  expect(lines.filter(line => JSON.stringify(line).includes('before initialization'))).toEqual([])

  const db = new Database(path.join(root, 'sessions.db'), { readonly: true })
  try {
    const team = realpathSync(path.join(root, 'team'))
    const digests = db.prepare('SELECT id, team_id, local_date, kind, scheduled_at, generated_at, time_zone, local_time FROM process_digests').all() as DigestRow[]
    const misses = db.prepare('SELECT id, team_id, down_from, down_until, skipped_dates_json, catch_up_digest_id, recorded_at FROM process_digest_misses').all() as MissRow[]
    const beat = db.prepare("SELECT value FROM process_workflow_state WHERE key = 'heartbeat'").get() as { value: string } | null
    // Exactly one digest: the startup run's catch-up, written inside this boot.
    expect(digests).toHaveLength(1)
    const startedAt = String(digests[0]!.generated_at)
    expect(Date.parse(startedAt)).toBeGreaterThanOrEqual(bootedAt)
    expect(Date.parse(startedAt)).toBeLessThanOrEqual(listeningAt)
    // Over three days at least two dates fell due: one catch-up for the latest, the earlier ones named.
    const due = dueBetween(heartbeat, Date.parse(startedAt))
    expect(due.length).toBeGreaterThanOrEqual(2)
    const latest = due.at(-1)!
    expect(digests).toEqual([{
      id: expect.any(String), team_id: team, local_date: latest.date, kind: 'catch-up',
      scheduled_at: latest.at, generated_at: startedAt, time_zone: 'UTC', local_time: '09:00',
    }])
    expect(misses).toEqual([{
      id: expect.any(String), team_id: team, down_from: new Date(heartbeat).toISOString(), down_until: startedAt,
      skipped_dates_json: JSON.stringify(due.slice(0, -1).map(entry => entry.date)), catch_up_digest_id: digests[0]!.id, recorded_at: startedAt,
    }])
    // The shutdown that followed the start wrote the heartbeat: a later instant than the boot's, no later than the exit.
    expect(Number(beat!.value)).toBeGreaterThanOrEqual(stoppingAt)
    expect(Number(beat!.value)).toBeLessThanOrEqual(stoppedAt)
  } finally {
    db.close()
  }
}, 30_000)
