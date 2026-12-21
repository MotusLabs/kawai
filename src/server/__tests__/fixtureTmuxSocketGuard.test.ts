// Guard for the fixture children that call the real startServer(): bootstrap's
// startup listing (logStartupState → listWindows → runTmux) asks tmux with the
// child's own environment, so every spawn must build that env through
// fixtureTmuxSocketEnv — TMUX_TMPDIR inside the fixture root, TMUX empty — or
// the child reads the host's live tmux. The first test pins the helper's env.
// The second runs the slow-link child end to end with a recording tmux shim
// first on PATH: the shim logs each call's tmux env and args and execs the
// real tmux only when the call's TMUX_TMPDIR is the fixture's private directory
// and its TMUX is empty, so any other call is logged and refused.
// The third pins the shim's refusal itself: tmux prefers a nonempty TMUX socket
// path over TMUX_TMPDIR, and a foreign TMUX_TMPDIR must be refused even with an
// empty TMUX, where only the directory-equality gate stands. The fourth proves
// each child script ends before its first tmux call when its env lacks the
// private TMUX_TMPDIR or carries a nonempty TMUX — whichever launcher started it.
// @reads: src/server/__tests__/helpers/slowLinkApp.ts, src/server/__tests__/helpers/boundedChatApp.ts, src/server/__tests__/helpers/digestStartupApp.ts, src/server/bootstrap.ts, src/server/__tests__/helpers/fixtureTmuxSocket.ts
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
// call's TMUX_TMPDIR is the fixture's private directory AND its TMUX is empty:
// tmux prefers a nonempty TMUX socket path over TMUX_TMPDIR, so a call carrying
// either would leave the fixture root. Every other call is logged and refused.
const SHIM = `#!/bin/sh
# Recording tmux shim (fixtureTmuxSocketGuard.test.ts): log the call's tmux env
# and args, then exec the real tmux only for the fixture's private socket
# directory with no TMUX override, so a reverted spawn state can never reach a
# socket outside the fixture root.
{
  printf '%s\\037%s' "\${TMUX_TMPDIR-}" "\${TMUX-}"
  for arg do printf '\\037%s' "$arg"
  done
  printf '\\n'
} >> "$KAWAI_TMUX_SHIM_LOG"
if [ -n "\${TMUX_TMPDIR-}" ] && [ "$TMUX_TMPDIR" = "\${KAWAI_TMUX_SHIM_SOCKET_DIR-}" ] && [ -z "\${TMUX-}" ]; then
  exec "\${KAWAI_TMUX_SHIM_REAL-}" "$@"
fi
exit 1
`

/** Write the recording shim into `<root>/tmux-shim/tmux` and resolve the real
 * tmux binary the shim may forward to; an explicit `real` (a sentinel) is
 * forwarded to instead when the case must never reach the real tmux. */
function writeShim(root: string, real?: string): { shim: string; realTmux: string } {
  const shimDir = path.join(root, 'tmux-shim')
  mkdirSync(shimDir)
  const shim = path.join(shimDir, 'tmux')
  writeFileSync(shim, SHIM)
  chmodSync(shim, 0o755)
  const realTmux = real ?? Bun.which('tmux')
  expect(realTmux, 'the real tmux binary the shim forwards to').toBeString()
  return { shim, realTmux: realTmux! }
}

test('the slow-link fixture child runs its every tmux call against the private socket directory', async () => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'kawai-slow-link-fixture-guard-')))
  const socketEnv = fixtureTmuxSocketEnv(root)
  const shimLog = path.join(root, 'tmux-calls.log')
  const { shim, realTmux } = writeShim(root)

  const ready = Promise.withResolvers<number>()
  const proc = Bun.spawn([process.execPath, path.join(import.meta.dir, 'helpers', 'slowLinkApp.ts'), root], {
    env: {
      PATH: `${path.dirname(shim)}${path.delimiter}${process.env.PATH}`,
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

test('the recording shim refuses a call whose TMUX is a nonempty scratch path and forwards only with an empty TMUX', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'kawai-fixture-tmux-shim-'))
  try {
    const socketEnv = fixtureTmuxSocketEnv(root)
    const { shim, realTmux } = writeShim(root)
    const shimLog = path.join(root, 'tmux-calls.log')
    const scratch = '/tmp/kawai-guard-f2-scratch/tmux-0/default,42,0'
    const baseEnv = {
      PATH: process.env.PATH!, KAWAI_TMUX_SHIM_LOG: shimLog,
      KAWAI_TMUX_SHIM_SOCKET_DIR: socketEnv.TMUX_TMPDIR, KAWAI_TMUX_SHIM_REAL: realTmux,
      TMUX_TMPDIR: socketEnv.TMUX_TMPDIR,
    }
    // A nonempty TMUX names a socket path tmux prefers over TMUX_TMPDIR, so
    // this call must be logged and refused, never forwarded.
    const refused = Bun.spawnSync([shim, 'has-session', '-t', '=guarded'], {
      env: { ...baseEnv, TMUX: scratch }, stdout: 'ignore', stderr: 'pipe',
    })
    expect(refused.exitCode).toBe(1)
    expect(refused.stderr.toString()).toBe('')
    // The empty-TMUX twin reaches the real tmux: its no-server failure exits
    // non-zero and names the private socket directory ("no server running" —
    // or, before any server ever ran there, "error connecting"), where a shim
    // refusal would print nothing at all.
    const forwarded = Bun.spawnSync([shim, 'has-session', '-t', '=guarded'], {
      env: { ...baseEnv, TMUX: '' }, stdout: 'ignore', stderr: 'pipe',
    })
    expect(forwarded.exitCode).not.toBe(0)
    const forwardedErr = forwarded.stderr.toString()
    expect(forwardedErr).toContain(socketEnv.TMUX_TMPDIR)
    expect(forwardedErr).toMatch(/error connecting|no server/i)
    const calls = readFileSync(shimLog, 'utf8').split('\n').filter(line => line.length > 0).map(line => line.split('\u001f'))
    expect(calls).toEqual([
      [socketEnv.TMUX_TMPDIR, scratch, 'has-session', '-t', '=guarded'],
      [socketEnv.TMUX_TMPDIR, '', 'has-session', '-t', '=guarded'],
    ])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// F3 (findings-59d75c8c on result-7ea431f1): no earlier case reached the
// directory-equality gate — every committed case either matched
// KAWAI_TMUX_SHIM_SOCKET_DIR or carried a nonempty TMUX — so a shim with the
// equality test removed passed the whole file. This case makes only that gate
// decide: a foreign TMUX_TMPDIR with an empty TMUX must be logged and refused,
// and a sentinel (never the real tmux) is the only forward target.
test('the recording shim refuses a foreign TMUX_TMPDIR even with an empty TMUX', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'kawai-fixture-tmux-shim-'))
  try {
    // Scratch dirs A and B are both nonempty and different; TMUX is empty.
    const socketDir = path.join(root, 'scratch-a')
    const foreignTmpdir = path.join(root, 'scratch-b')
    mkdirSync(socketDir)
    mkdirSync(foreignTmpdir)
    const marker = path.join(root, 'sentinel-ran')
    const sentinel = path.join(root, 'sentinel-tmux')
    writeFileSync(sentinel, '#!/bin/sh\n: > "$KAWAI_TMUX_SENTINEL_MARKER"\n')
    chmodSync(sentinel, 0o755)
    const { shim } = writeShim(root, sentinel)
    const shimLog = path.join(root, 'tmux-calls.log')
    const refused = Bun.spawnSync([shim, 'has-session', '-t', '=guarded'], {
      env: {
        PATH: process.env.PATH!, KAWAI_TMUX_SHIM_LOG: shimLog,
        KAWAI_TMUX_SHIM_SOCKET_DIR: socketDir, KAWAI_TMUX_SHIM_REAL: sentinel,
        KAWAI_TMUX_SENTINEL_MARKER: marker, TMUX_TMPDIR: foreignTmpdir, TMUX: '',
      },
      stdout: 'ignore', stderr: 'pipe',
    })
    expect(refused.exitCode, 'a foreign TMUX_TMPDIR must be refused even with an empty TMUX').not.toBe(0)
    expect(refused.stderr.toString(), 'a shim refusal prints nothing').toBe('')
    const calls = readFileSync(shimLog, 'utf8').split('\n').filter(line => line.length > 0).map(line => line.split('\u001f'))
    expect(calls).toEqual([[foreignTmpdir, '', 'has-session', '-t', '=guarded']])
    expect(existsSync(marker), 'the sentinel must never run').toBe(false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

const START_SERVER_CHILDREN = [
  {
    helper: 'slowLinkApp.ts', prefix: 'kawai-slow-link-fixture-',
    env: (root: string) => ({
      HOME: root, XDG_CONFIG_HOME: root, KAWAI_DB_PATH: path.join(root, 'team.db'), KAWAI_PROJECT_DIR: root,
      LOG_FILE: path.join(root, 'server.log'), KAWAI_LOG_POLL_MS: '0', PORT: '4040', HOSTNAME: '127.0.0.1',
      TMUX_SESSION: 'slow-link-fixture', NODE_ENV: 'test',
    }),
  },
  {
    helper: 'boundedChatApp.ts', prefix: 'kawai-bounded-chat-',
    env: (root: string) => ({
      HOME: root, KAWAI_DB_PATH: path.join(root, 'chat.db'), CLAUDE_CONFIG_DIR: path.join(root, 'claude'), NODE_ENV: 'test',
    }),
  },
  {
    helper: 'digestStartupApp.ts', prefix: 'kawai-digest-startup-',
    env: (root: string) => ({
      HOME: root, KAWAI_DB_PATH: path.join(root, 'sessions.db'), NODE_ENV: 'test',
    }),
  },
]

test('each startServer() fixture child ends before its first tmux call when its env lacks the private TMUX_TMPDIR or carries a nonempty TMUX', () => {
  for (const { helper, prefix, env } of START_SERVER_CHILDREN) {
    for (const label of ['no private TMUX_TMPDIR', 'a nonempty TMUX'] as const) {
      const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), `${prefix}guard-`)))
      try {
        const { shim, realTmux } = writeShim(root)
        const shimLog = path.join(root, 'tmux-calls.log')
        const privateDir = path.join(root, 'tmux')
        // The refusing shim is first on PATH for every reverted launch, and
        // case two carries the private TMUX_TMPDIR with a scratch TMUX path.
        const tmuxEnv: Record<string, string> = label === 'no private TMUX_TMPDIR'
          ? {}
          : { TMUX_TMPDIR: privateDir, TMUX: '/tmp/kawai-guard-v4-scratch/tmux-0/default,42,0' }
        const proc = Bun.spawnSync([process.execPath, path.join(import.meta.dir, 'helpers', helper), root], {
          env: {
            PATH: `${path.dirname(shim)}${path.delimiter}${process.env.PATH}`,
            KAWAI_TEST_DB_TEMPLATE: process.env.KAWAI_TEST_DB_TEMPLATE,
            KAWAI_TMUX_SHIM_LOG: shimLog, KAWAI_TMUX_SHIM_SOCKET_DIR: privateDir, KAWAI_TMUX_SHIM_REAL: realTmux,
            ...env(root), ...tmuxEnv,
          },
          stdout: 'ignore', stderr: 'pipe',
        })
        expect(proc.exitCode, `${helper} with ${label} must exit non-zero`).not.toBe(0)
        expect(proc.stderr.toString(), `${helper} with ${label}`).toContain('refusing to start')
        const logged = existsSync(shimLog) ? readFileSync(shimLog, 'utf8') : ''
        expect(logged, `${helper} with ${label} must leave no tmux call in the shim's log`).toBe('')
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    }
  }
}, 60_000)
