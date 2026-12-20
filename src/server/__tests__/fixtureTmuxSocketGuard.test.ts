// Guard for the fixture children that call the real startServer(): bootstrap's
// startup listing (logStartupState → listWindows → runTmux) asks tmux with the
// child's own environment, so every spawn must build that env through
// fixtureTmuxSocketEnv — TMUX_TMPDIR inside the fixture root, TMUX empty — or
// the child reads the host's live tmux. The first test pins the helper's env.
// The second runs the slow-link child end to end with a recording tmux shim
// first on PATH: the shim logs each call's tmux env and args and execs the
// real tmux only for the fixture's private socket directory, so a call without
// it is refused and can never reach the host socket.
// @reads: src/server/__tests__/helpers/slowLinkApp.ts, src/server/bootstrap.ts, src/server/__tests__/helpers/fixtureTmuxSocket.ts
import { afterAll, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fixtureTmuxSocketEnv } from './helpers/fixtureTmuxSocket'

let child: ReturnType<typeof Bun.spawn> | undefined
let root: string

afterAll(async () => {
  if (child) {
    child.kill('SIGTERM')
    const stopped = await Promise.race([child.exited.then(() => true), Bun.sleep(2_000).then(() => false)])
    if (!stopped) child.kill('SIGKILL')
    await child.exited
  }
  if (root) rmSync(root, { recursive: true, force: true })
})

test('fixtureTmuxSocketEnv creates the private socket directory before any spawn and its spread wins over inherited tmux vars', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'kawai-fixture-tmux-'))
  try {
    expect(existsSync(path.join(root, 'tmux'))).toBe(false)
    expect(fixtureTmuxSocketEnv(root)).toEqual({ TMUX: '', TMUX_TMPDIR: path.join(root, 'tmux') })
    expect(existsSync(path.join(root, 'tmux'))).toBe(true)
    // The spawn spreads it over its own env: a live TMUX socket or a foreign
    // TMUX_TMPDIR inherited from the suite process must not survive. (The
    // inherited pair goes through a Record so the deliberate overwrite is not
    // a TS2783 literal error.)
    const inherited: Record<string, string> = { TMUX: '/tmp/tmux-1000/default,42,0', TMUX_TMPDIR: '/tmp/tmux-1000' }
    expect({ ...inherited, ...fixtureTmuxSocketEnv(root) })
      .toEqual({ TMUX: '', TMUX_TMPDIR: path.join(root, 'tmux') })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// The recording shim: one line per tmux call — TMUX_TMPDIR, TMUX, then the args,
// joined with the ASCII unit separator. It execs the real tmux only when the
// call targets the fixture's own socket directory.
const SHIM = `#!/bin/sh
# Recording tmux shim (fixtureTmuxSocketGuard.test.ts): log the call's tmux env
# and args, then exec the real tmux only for the fixture's private socket
# directory, so a reverted spawn state can never reach the host socket.
{
  printf '%s\\037%s\\037' "\${TMUX_TMPDIR-}" "\${TMUX-}"
  for arg do printf '%s\\037' "$arg"
  done
  printf '\\n'
} >> "$KAWAI_TMUX_SHIM_LOG"
if [ -n "\${TMUX_TMPDIR-}" ] && [ "$TMUX_TMPDIR" = "\${KAWAI_TMUX_SHIM_SOCKET_DIR-}" ]; then
  exec "\${KAWAI_TMUX_SHIM_REAL-}" "$@"
fi
exit 1
`

test('the slow-link fixture child runs its every tmux call against the private socket directory', async () => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'kawai-slow-link-fixture-guard-')))
  const socketEnv = fixtureTmuxSocketEnv(root)
  const shimDir = path.join(root, 'tmux-shim')
  mkdirSync(shimDir)
  const shimLog = path.join(root, 'tmux-calls.log')
  const realTmux = Bun.which('tmux')
  expect(realTmux, 'the real tmux binary the shim forwards to').toBeString()
  const shim = path.join(shimDir, 'tmux')
  writeFileSync(shim, SHIM)
  chmodSync(shim, 0o755)

  const ready = Promise.withResolvers<number>()
  const proc = Bun.spawn([process.execPath, path.join(import.meta.dir, 'helpers', 'slowLinkApp.ts'), root], {
    env: {
      PATH: `${shimDir}${path.delimiter}${process.env.PATH}`,
      KAWAI_TEST_DB_TEMPLATE: process.env.KAWAI_TEST_DB_TEMPLATE,
      HOME: root, XDG_CONFIG_HOME: root, CODEX_HOME: path.join(root, 'codex'),
      CLAUDE_CONFIG_DIR: path.join(root, 'claude'), KAWAI_DB_PATH: path.join(root, 'team.db'),
      LOG_FILE: path.join(root, 'server.log'), KAWAI_LOG_POLL_MS: '0',
      KAWAI_PROJECT_DIR: root, PORT: '4040', HOSTNAME: '127.0.0.1',
      TMUX_SESSION: 'slow-link-fixture', NODE_ENV: 'test',
      KAWAI_TMUX_SHIM_LOG: shimLog, KAWAI_TMUX_SHIM_SOCKET_DIR: socketEnv.TMUX_TMPDIR, KAWAI_TMUX_SHIM_REAL: realTmux!,
      ...socketEnv,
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
    proc.exited.then(async code => { throw new Error(`Fixture child exited ${code}: ${await stderr}`) }),
  ])
  // logStartupState runs before Bun.serve, so the listing's calls are recorded
  // already; the listener answering proves bootstrap ran to its end.
  const answered = await fetch(`http://127.0.0.1:${port}/api/chat/sessions/archived`)
  expect(answered.status).toBe(200)
  const deadline = Date.now() + 5_000
  while (Date.now() < deadline && !existsSync(shimLog)) await Bun.sleep(20)

  const calls = readFileSync(shimLog, 'utf8').split('\n').filter(line => line.length > 0).map(line => line.split('\u001f'))
  // At least the startup listing ran, and every call used the private socket.
  expect(calls.length).toBeGreaterThan(0)
  for (const [tmuxTmpdir, tmux] of calls) {
    expect(tmuxTmpdir).toBe(socketEnv.TMUX_TMPDIR)
    expect(tmux).toBe('')
  }
  const commands = calls.flatMap(call => call.slice(2))
  expect(commands.some(arg => arg === 'has-session' || arg === 'list-sessions' || arg === 'list-windows')).toBe(true)
}, 30_000)
