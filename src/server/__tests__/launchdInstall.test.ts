// launchdInstall.test.ts - the launchd installer against a fixture home with
// stubbed launchctl and curl (no real agent is touched, I4): the wrapper
// execs ~/.kawai/app/bin/kawai from the app root, the plist keeps the agent
// alive across clean exits (so a completed self-update restarts), a missing
// install downloads kawai-<platform>.tar.gz, and an existing one is reused.
// Table U rows U11 and U12 (rename-agentboard-to-kawai Decision 6): the
// legacy com.agentboard and com.agentboard.logrotate agents are unloaded and
// removed before com.kawai and com.kawai.logrotate load, the log rotation
// covers kawai.log, and no data entry is copied or deleted.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const REPO_ROOT = path.join(import.meta.dir, '..', '..', '..')
const INSTALL_SH = path.join(REPO_ROOT, 'launchd', 'install.sh')

let workRoot = ''
let home = ''
let shimDir = ''
let launchctlCalls: string[][] = []
let curlCalls: string[] = []
let fixtureTarball = ''

beforeEach(async () => {
  workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-launchd-install-'))
  home = path.join(workRoot, 'home')
  shimDir = path.join(workRoot, 'shims')
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(shimDir, { recursive: true })
  launchctlCalls = []
  curlCalls = []

  const fixtureRoot = path.join(workRoot, 'fixture')
  fs.mkdirSync(path.join(fixtureRoot, 'bin'), { recursive: true })
  fs.mkdirSync(path.join(fixtureRoot, 'dist', 'client'), { recursive: true })
  fs.writeFileSync(path.join(fixtureRoot, 'bin', 'kawai'), '#!/bin/sh\necho release\n', { mode: 0o755 })
  fs.writeFileSync(path.join(fixtureRoot, 'dist', 'client', 'index.html'), '<html>release</html>')
  fixtureTarball = path.join(workRoot, 'fixture.tar.gz')
  const tar = Bun.spawn(['tar', '-czf', fixtureTarball, '-C', fixtureRoot, 'bin', 'dist'], { stdout: 'ignore', stderr: 'ignore' })
  expect(await tar.exited).toBe(0)

  fs.writeFileSync(path.join(shimDir, 'launchctl'), '#!/bin/sh\necho "launchctl $*" >> "$LAUNCHCTL_CALLS_LOG"\nexit 0\n')
  fs.writeFileSync(
    path.join(shimDir, 'curl'),
    `#!/bin/sh\necho "$@" >> "$CURL_CALLS_LOG"\nOUT=""\nwhile [ $# -gt 0 ]; do\n  case "$1" in\n    -o) OUT="$2"; shift 2 ;;\n    *) shift ;;\n  esac\ndone\ncp "${fixtureTarball}" "$OUT"\n`,
  )
  fs.chmodSync(path.join(shimDir, 'launchctl'), 0o755)
  fs.chmodSync(path.join(shimDir, 'curl'), 0o755)
})

afterEach(() => {
  fs.rmSync(workRoot, { recursive: true, force: true })
})

async function runInstaller(): Promise<{ exitCode: number | null; stdout: string; stderr: string }> {
  const launchctlLog = path.join(workRoot, 'launchctl-calls.log')
  const curlLog = path.join(workRoot, 'curl-calls.log')
  fs.writeFileSync(launchctlLog, '')
  fs.writeFileSync(curlLog, '')
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== 'KAWAI_DIR' && key !== 'AGENTBOARD_DIR') env[key] = value
  }
  const proc = Bun.spawn(['bash', INSTALL_SH], {
    env: {
      ...env,
      HOME: home,
      PATH: `${shimDir}:${process.env.PATH ?? ''}`,
      LAUNCHCTL_CALLS_LOG: launchctlLog,
      CURL_CALLS_LOG: curlLog,
      TMPDIR: workRoot,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout as ReadableStream<Uint8Array>).text(),
    new Response(proc.stderr as ReadableStream<Uint8Array>).text(),
    proc.exited,
  ])
  launchctlCalls = fs.readFileSync(launchctlLog, 'utf8').split('\n').filter(Boolean).map((line) => line.split(' ').slice(1))
  curlCalls = fs.readFileSync(curlLog, 'utf8').split('\n').filter(Boolean)
  return { exitCode, stdout, stderr }
}

const agents = () => path.join(home, 'Library', 'LaunchAgents')

/** Every file under the fixture home except the agents, the new install root and wrappers. */
function dataEntries(): Record<string, string> {
  const out: Record<string, string> = {}
  for (const entry of fs.readdirSync(home, { recursive: true })) {
    const relative = String(entry)
    const full = path.join(home, relative)
    if ([path.join(home, 'Library'), path.join(home, '.kawai', 'app'), path.join(home, '.kawai', 'bin')].some((skip) => full.startsWith(skip))) continue
    if (fs.statSync(full).isFile()) out[relative] = fs.readFileSync(full, 'utf8')
  }
  return out
}

describe('launchd/install.sh', () => {
  test('U11 absent: downloads the release, wraps the binary, and loads only the com.kawai agents', async () => {
    const result = await runInstaller()
    expect(result.stderr).toBe('')
    expect(result.exitCode).toBe(0)

    // The platform tarball was fetched and extracted into the app root.
    expect(curlCalls).toHaveLength(1)
    expect(curlCalls[0]).toContain('/releases/latest/download/kawai-')
    expect(fs.readFileSync(path.join(home, '.kawai', 'app', 'bin', 'kawai'), 'utf8')).toContain('release')

    // The wrapper execs the installed binary from the app root, with the
    // label pinned for the updater's kickstart verb.
    const wrapper = fs.readFileSync(path.join(home, '.kawai', 'bin', 'kawai-run.sh'), 'utf8')
    expect(wrapper).toContain(`exec "${home}/.kawai/app/bin/kawai"`)
    expect(wrapper).toContain(`cd "${home}/.kawai/app"`)
    expect(wrapper).toContain('export KAWAI_LAUNCHD_LABEL=com.kawai')
    expect(wrapper).not.toContain('bun run start')

    const plist = fs.readFileSync(path.join(agents(), 'com.kawai.plist'), 'utf8')
    expect(plist).toContain('<key>Label</key><string>com.kawai</string>')
    expect(plist).toContain(`${home}/.kawai/bin/kawai-run.sh`)
    expect(plist).toContain(`<string>${home}/.kawai/app</string>`)
    expect(plist).toContain(`<string>${home}/.kawai/launchd.out.log</string>`)
    expect(plist).toContain('<key>SuccessfulExit</key><true/>')
    const rotatePlist = fs.readFileSync(path.join(agents(), 'com.kawai.logrotate.plist'), 'utf8')
    expect(rotatePlist).toContain(`${home}/.kawai/bin/kawai-log-rotate.sh`)
    expect(fs.readFileSync(path.join(home, '.kawai', 'bin', 'kawai-log-rotate.sh'), 'utf8')).toContain('rotate_if_large "$LOG_DIR/kawai.log"')
    expect(fs.readdirSync(agents()).sort()).toEqual(['com.kawai.logrotate.plist', 'com.kawai.plist'])

    // Both agents were loaded, and nothing legacy was touched.
    expect(launchctlCalls.map((args) => args.join(' '))).toEqual([
      `unload ${agents()}/com.kawai.plist`,
      `load -w ${agents()}/com.kawai.plist`,
      `unload ${agents()}/com.kawai.logrotate.plist`,
      `load -w ${agents()}/com.kawai.logrotate.plist`,
    ])
    expect(fs.existsSync(path.join(home, '.agentboard'))).toBe(false)
  })

  test('U11 present and U12: both legacy agents are retired before the com.kawai agents load, and no data moves', async () => {
    fs.mkdirSync(agents(), { recursive: true })
    for (const label of ['com.agentboard', 'com.agentboard.logrotate']) {
      fs.writeFileSync(path.join(agents(), `${label}.plist`), `<plist>${label}</plist>`)
    }
    fs.mkdirSync(path.join(home, '.agentboard', 'bin'), { recursive: true })
    fs.writeFileSync(path.join(home, '.agentboard', 'bin', 'agentboard-run.sh'), 'legacy wrapper')
    fs.writeFileSync(path.join(home, '.agentboard', 'agentboard.db'), 'legacy database')
    fs.writeFileSync(path.join(home, '.agentboard', 'agentboard.log'), 'legacy log')
    const dataBefore = dataEntries()

    const result = await runInstaller()
    expect(result.exitCode).toBe(0)
    expect(launchctlCalls.map((args) => args.join(' '))).toEqual([
      `unload -w ${agents()}/com.agentboard.plist`,
      `unload -w ${agents()}/com.agentboard.logrotate.plist`,
      `unload ${agents()}/com.kawai.plist`,
      `load -w ${agents()}/com.kawai.plist`,
      `unload ${agents()}/com.kawai.logrotate.plist`,
      `load -w ${agents()}/com.kawai.logrotate.plist`,
    ])
    expect(fs.readdirSync(agents()).sort()).toEqual(['com.kawai.logrotate.plist', 'com.kawai.plist'])
    // U12: the data entries are byte-identical where they were.
    expect(dataEntries()).toEqual(dataBefore)
    expect(fs.readdirSync(path.join(home, '.kawai')).sort()).toEqual(['app', 'bin'])
    expect(result.stdout).toContain(`rm -rf "${home}/.agentboard/app" "${home}/.agentboard/bin"`)
  })

  test('reuses an existing install instead of downloading again', async () => {
    const appBin = path.join(home, '.kawai', 'app', 'bin')
    fs.mkdirSync(appBin, { recursive: true })
    fs.writeFileSync(path.join(appBin, 'kawai'), '#!/bin/sh\necho already here\n', { mode: 0o755 })

    const result = await runInstaller()
    expect(result.exitCode).toBe(0)
    expect(curlCalls).toEqual([])
    expect(fs.readFileSync(path.join(appBin, 'kawai'), 'utf8')).toContain('already here')
  })
})
