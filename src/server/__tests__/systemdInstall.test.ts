// systemdInstall.test.ts - the systemd installer against a fixture home with
// stubbed systemctl and curl (no real unit is touched, I4): the generated
// kawai.service runs ~/.kawai/app/bin/kawai with Restart=always, a missing
// install downloads kawai-<platform>.tar.gz, an existing one is reused, and
// systemctl is driven through daemon-reload → enable → start. Table U rows
// U10 and U12 (rename-agentboard-to-kawai Decision 6): a legacy
// agentboard.service is stopped, disabled, and removed with its drop-in
// directory before kawai.service starts, and no data entry is copied or
// deleted.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const REPO_ROOT = path.join(import.meta.dir, '..', '..', '..')
const INSTALL_SH = path.join(REPO_ROOT, 'systemd', 'install.sh')

let workRoot = ''
let home = ''
let shimDir = ''
let systemctlCalls: string[][] = []
let curlCalls: string[] = []
let fixtureTarball = ''

beforeEach(async () => {
  workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-systemd-install-'))
  home = path.join(workRoot, 'home')
  shimDir = path.join(workRoot, 'shims')
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(shimDir, { recursive: true })
  systemctlCalls = []
  curlCalls = []

  // A real tarball fixture the fake curl "downloads".
  const fixtureRoot = path.join(workRoot, 'fixture')
  fs.mkdirSync(path.join(fixtureRoot, 'bin'), { recursive: true })
  fs.mkdirSync(path.join(fixtureRoot, 'dist', 'client'), { recursive: true })
  fs.writeFileSync(path.join(fixtureRoot, 'bin', 'kawai'), '#!/bin/sh\necho release\n', { mode: 0o755 })
  fs.writeFileSync(path.join(fixtureRoot, 'dist', 'client', 'index.html'), '<html>release</html>')
  fixtureTarball = path.join(workRoot, 'fixture.tar.gz')
  const tar = Bun.spawn(['tar', '-czf', fixtureTarball, '-C', fixtureRoot, 'bin', 'dist'], { stdout: 'ignore', stderr: 'ignore' })
  expect(await tar.exited).toBe(0)

  fs.writeFileSync(path.join(shimDir, 'systemctl'), '#!/bin/sh\necho "systemctl $*" >> "$SYSTEMD_CALLS_LOG"\nexit 0\n')
  fs.writeFileSync(
    path.join(shimDir, 'curl'),
    `#!/bin/sh\necho "$@" >> "$CURL_CALLS_LOG"\nOUT=""\nwhile [ $# -gt 0 ]; do\n  case "$1" in\n    -o) OUT="$2"; shift 2 ;;\n    *) shift ;;\n  esac\ndone\ncp "${fixtureTarball}" "$OUT"\n`,
  )
  fs.chmodSync(path.join(shimDir, 'systemctl'), 0o755)
  fs.chmodSync(path.join(shimDir, 'curl'), 0o755)
})

afterEach(() => {
  fs.rmSync(workRoot, { recursive: true, force: true })
})

async function runInstaller(extraEnv: Record<string, string> = {}): Promise<{ exitCode: number | null; stdout: string; stderr: string }> {
  const callsLog = path.join(workRoot, 'systemctl-calls.log')
  const curlLog = path.join(workRoot, 'curl-calls.log')
  fs.writeFileSync(callsLog, '')
  fs.writeFileSync(curlLog, '')
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== 'KAWAI_DIR' && key !== 'AGENTBOARD_DIR') env[key] = value
  }
  const proc = Bun.spawn(['bash', INSTALL_SH], {
    env: {
      ...env,
      ...extraEnv,
      HOME: home,
      PATH: `${shimDir}:${process.env.PATH ?? ''}`,
      SYSTEMD_CALLS_LOG: callsLog,
      CURL_CALLS_LOG: curlLog,
      // Keep the sandbox-visible temp dir out of the unit's PATH noise.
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
  systemctlCalls = fs.readFileSync(callsLog, 'utf8').split('\n').filter(Boolean).map((line) => line.split(' ').slice(1))
  curlCalls = fs.readFileSync(curlLog, 'utf8').split('\n').filter(Boolean)
  return { exitCode, stdout, stderr }
}

const unitDir = () => path.join(home, '.config', 'systemd', 'user')
const unitPath = () => path.join(unitDir(), 'kawai.service')

/** Every file under the fixture home except the unit tree, the install root, and download temp files. */
function dataEntries(): Record<string, string> {
  const out: Record<string, string> = {}
  for (const entry of fs.readdirSync(home, { recursive: true })) {
    const relative = String(entry)
    const full = path.join(home, relative)
    if ([path.join(home, '.config'), path.join(home, '.kawai', 'app')].some((skip) => full.startsWith(skip))) continue
    if (fs.statSync(full).isFile()) out[relative] = fs.readFileSync(full, 'utf8')
  }
  return out
}

/** A host that ran the legacy installer: its unit, an updater drop-in, its install root, and its data. */
function seedLegacyHost(): void {
  fs.mkdirSync(path.join(unitDir(), 'agentboard.service.d'), { recursive: true })
  fs.writeFileSync(path.join(unitDir(), 'agentboard.service'), '[Service]\nExecStart=/old\n')
  fs.writeFileSync(path.join(unitDir(), 'agentboard.service.d', '50-agentboard-update.conf'), '[Service]\n')
  fs.mkdirSync(path.join(home, '.agentboard', 'app', 'bin'), { recursive: true })
  fs.writeFileSync(path.join(home, '.agentboard', 'app', 'bin', 'agentboard'), 'legacy binary', { mode: 0o755 })
  fs.writeFileSync(path.join(home, '.agentboard', 'agentboard.db'), 'legacy database')
  fs.writeFileSync(path.join(home, '.agentboard', 'agentboard.log'), 'legacy log')
}

describe('systemd/install.sh', () => {
  test('U10 absent: downloads the release and installs only kawai.service running the binary with Restart=always', async () => {
    const result = await runInstaller()
    expect(result.stderr).toBe('')
    expect(result.exitCode).toBe(0)

    // The release tarball was fetched for this host platform and extracted.
    expect(curlCalls).toHaveLength(1)
    expect(curlCalls[0]).toContain('/releases/latest/download/kawai-')
    expect(fs.readFileSync(path.join(home, '.kawai', 'app', 'bin', 'kawai'), 'utf8')).toContain('release')
    expect(fs.readFileSync(path.join(home, '.kawai', 'app', 'dist', 'client', 'index.html'), 'utf8')).toContain('release')

    const unit = fs.readFileSync(unitPath(), 'utf8')
    expect(unit).toContain(`ExecStart=${home}/.kawai/app/bin/kawai`)
    expect(unit).toContain(`WorkingDirectory=${home}/.kawai/app`)
    // The policy that lets a clean exit (and a completed self-update
    // restart) bring the service back.
    expect(unit).toContain('Restart=always')
    expect(unit).toContain('Environment=KAWAI_SYSTEMD_UNIT=kawai.service')
    expect(fs.readdirSync(unitDir())).toEqual(['kawai.service'])

    // The unit is written into the user directory, not the checkout.
    expect(fs.existsSync(path.join(REPO_ROOT, 'systemd', 'kawai.service'))).toBe(false)

    // systemctl drove the full sequence, and nothing legacy.
    expect(systemctlCalls.map((args) => args.join(' '))).toEqual([
      '--user daemon-reload',
      '--user enable kawai.service',
      '--user start kawai.service',
    ])
    expect(result.stdout).not.toContain('rm -rf')
    expect(fs.existsSync(path.join(home, '.agentboard'))).toBe(false)
  })

  // @covers: runtime-naming › Service installers use Kawai service names › Re-running the installer on a legacy host
  // @covers: runtime-naming › Service installers use Kawai service names › Data is not duplicated by the installer
  test('U10 present and U12: a legacy unit is retired before kawai.service starts, and no data moves', async () => {
    seedLegacyHost()
    const dataBefore = dataEntries()
    const result = await runInstaller()
    expect(result.exitCode).toBe(0)

    expect(systemctlCalls.map((args) => args.join(' '))).toEqual([
      '--user disable --now agentboard.service',
      '--user daemon-reload',
      '--user daemon-reload',
      '--user enable kawai.service',
      '--user start kawai.service',
    ])
    expect(fs.readdirSync(unitDir())).toEqual(['kawai.service'])
    expect(fs.readFileSync(unitPath(), 'utf8')).toContain(`ExecStart=${home}/.kawai/app/bin/kawai`)
    // U12: the database and every other data entry stay where they were,
    // byte for byte, and nothing appears under ~/.kawai but the install root.
    expect(dataEntries()).toEqual(dataBefore)
    expect(fs.readdirSync(path.join(home, '.kawai'))).toEqual(['app'])
    // The old install root is kept, with its removal printed, not run.
    expect(fs.existsSync(path.join(home, '.agentboard', 'app', 'bin', 'agentboard'))).toBe(true)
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
    expect(fs.readFileSync(unitPath(), 'utf8')).toContain(`ExecStart=${home}/.kawai/app/bin/kawai`)
  })

  test('KAWAI_DIR picks the install home, and the legacy AGENTBOARD_DIR is still read', async () => {
    for (const [name, dir] of [['KAWAI_DIR', 'custom-kawai'], ['AGENTBOARD_DIR', 'custom-legacy']] as const) {
      const target = path.join(home, dir)
      fs.mkdirSync(target, { recursive: true })
      const result = await runInstaller({ [name]: target })
      expect(result.exitCode).toBe(0)
      expect(fs.existsSync(path.join(target, 'app', 'bin', 'kawai'))).toBe(true)
      expect(fs.readFileSync(unitPath(), 'utf8')).toContain(`ExecStart=${target}/app/bin/kawai`)
    }
  })
})
