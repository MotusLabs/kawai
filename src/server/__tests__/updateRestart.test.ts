// updateRestart.test.ts - supervisor detection and restart-verb selection:
// each launch mode maps to its own verb, a failed verb surfaces the named
// error, and bare mode exits after spawning the successor. Table U rows
// U7-U9 (rename-agentboard-to-kawai Decision 5): the unit is the override
// (new or legacy name), else the cgroup's own unit, else `kawai.service`; the
// launchd label is the override, else `$XPC_SERVICE_NAME`; the adoption
// drop-in is `50-kawai-update.conf` and replaces a stale legacy one.
import { describe, expect, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  detectRestartContext,
  LEGACY_UPDATE_DROP_IN_NAME,
  performRestart,
  planRestart,
  planRestartAfterInstall,
  planSystemdSourceAdoption,
  restartAfterInstall,
  unitFromCgroup,
  writeSystemdSourceAdoption,
  type SpawnedCommand,
  type SpawnResult,
} from '../updates/updateRestart'
import { legacyEnvWarning, resetEnvWarnings } from '../env'

const command = (result: SpawnResult): SpawnedCommand => ({ exited: Promise.resolve(result) })
const okCommand = (): SpawnedCommand => command({ exitCode: 0, stderr: '' })

const CGROUP_LEGACY = '0::/user.slice/user-1000.slice/user@1000.service/app.slice/agentboard.service\n'
const noCgroup = () => null
const systemdEnv = { INVOCATION_ID: 'abc123' } as NodeJS.ProcessEnv

describe('detectRestartContext, table U rows U7 and U8', () => {
  const U7: Array<[string, NodeJS.ProcessEnv, string | null, string, number]> = [
    ['KAWAI_SYSTEMD_UNIT', { ...systemdEnv, KAWAI_SYSTEMD_UNIT: 'custom.service', AGENTBOARD_SYSTEMD_UNIT: 'other.service' }, CGROUP_LEGACY, 'custom.service', 0],
    ['legacy only', { ...systemdEnv, AGENTBOARD_SYSTEMD_UNIT: 'agentboard.service' }, null, 'agentboard.service', 1],
    ['neither, cgroup *.service', systemdEnv, CGROUP_LEGACY, 'agentboard.service', 0],
    ['neither', systemdEnv, null, 'kawai.service', 0],
  ]
  for (const [name, env, cgroup, unit, warnings] of U7) {
    test(`U7 ${name}: restarts ${unit}`, () => {
      resetEnvWarnings()
      const warn = spyOn(console, 'warn').mockImplementation(() => {})
      try {
        expect(detectRestartContext(env, () => cgroup)).toEqual({ mode: 'systemd', systemdUnit: unit })
        expect(warn.mock.calls.map((call) => String(call[0]))).toEqual(
          warnings === 1 ? [legacyEnvWarning('SYSTEMD_UNIT')] : [],
        )
      } finally {
        warn.mockRestore()
        resetEnvWarnings()
      }
    })
  }

  // @covers: runtime-naming › Restarts target the supervisor that launched the process › Legacy unit restarts itself
  test('a legacy unit exporting AGENTBOARD_SYSTEMD_UNIT restarts agentboard.service', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    const commands: string[][] = []
    try {
      const context = detectRestartContext({ ...systemdEnv, AGENTBOARD_SYSTEMD_UNIT: 'agentboard.service' }, noCgroup)
      await restartAfterInstall(context, { root: '/opt/kawai', compiled: true }, {
        spawn: (command) => { commands.push(command); return okCommand() },
      })
    } finally {
      warn.mockRestore()
      resetEnvWarnings()
    }
    expect(commands).toEqual([['systemctl', '--user', 'restart', 'agentboard.service']])
  })

  // @covers: runtime-naming › Restarts target the supervisor that launched the process › Legacy unit without an override
  test('a legacy unit without an override restarts the unit its cgroup names, not kawai.service', async () => {
    const commands: string[][] = []
    const context = detectRestartContext(systemdEnv, () => CGROUP_LEGACY)
    await restartAfterInstall(context, { root: '/opt/kawai', compiled: true }, {
      spawn: (command) => { commands.push(command); return okCommand() },
    })
    expect(commands).toEqual([['systemctl', '--user', 'restart', 'agentboard.service']])
  })

  const U8: Array<[string, NodeJS.ProcessEnv, string]> = [
    ['KAWAI_LAUNCHD_LABEL', { XPC_SERVICE_NAME: 'whatever', KAWAI_LAUNCHD_LABEL: 'com.custom' }, 'com.custom'],
    ['legacy', { XPC_SERVICE_NAME: 'whatever', AGENTBOARD_LAUNCHD_LABEL: 'com.agentboard' }, 'com.agentboard'],
    ['XPC_SERVICE_NAME', { XPC_SERVICE_NAME: 'com.agentboard' }, 'com.agentboard'],
  ]
  for (const [name, env, label] of U8) {
    test(`U8 ${name}: kickstarts ${label}`, () => {
      const warn = spyOn(console, 'warn').mockImplementation(() => {})
      try {
        expect(detectRestartContext(env, noCgroup)).toEqual({ mode: 'launchd', launchdLabel: label })
      } finally {
        warn.mockRestore()
        resetEnvWarnings()
      }
    })
  }

  test('U8 none: a launchd context without a label kickstarts com.kawai', () => {
    expect(planRestart({ mode: 'launchd' }, { uid: 501 }).command).toEqual(['launchctl', 'kickstart', '-k', 'gui/501/com.kawai'])
  })

  test('the cgroup step reads only the last segment, never the user manager', () => {
    expect(unitFromCgroup(CGROUP_LEGACY)).toBe('agentboard.service')
    expect(unitFromCgroup('0::/user.slice/user-1000.slice/user@1000.service/app.slice/kawai.service\n')).toBe('kawai.service')
    expect(unitFromCgroup('0::/user.slice/user-1000.slice/user@1000.service\n')).toBeNull()
    expect(unitFromCgroup('0::/user.slice/user-1000.slice/user@1000.service/app.slice/run-r1.scope\n')).toBeNull()
    expect(unitFromCgroup('12:pids:/system.slice/foo@bar.service\n')).toBe('foo@bar.service')
    expect(unitFromCgroup('0::/\n')).toBeNull()
  })

  test('the cgroup step is skipped when an override is set', () => {
    let reads = 0
    detectRestartContext({ ...systemdEnv, KAWAI_SYSTEMD_UNIT: 'custom.service' }, () => { reads += 1; return CGROUP_LEGACY })
    expect(reads).toBe(0)
  })

  test('anything else is bare', () => {
    expect(detectRestartContext({}, noCgroup)).toEqual({ mode: 'bare' })
  })
})

describe('planRestart', () => {
  test('systemd restarts its unit', () => {
    const plan = planRestart({ mode: 'systemd', systemdUnit: 'kawai.service' })
    expect(plan.command).toEqual(['systemctl', '--user', 'restart', 'kawai.service'])
    expect(plan.exitsAfterSpawn).toBe(false)
  })

  test('launchd kickstarts the agent for the current uid', () => {
    const plan = planRestart({ mode: 'launchd', launchdLabel: 'com.kawai' }, { uid: 501 })
    expect(plan.command).toEqual(['launchctl', 'kickstart', '-k', 'gui/501/com.kawai'])
    expect(plan.exitsAfterSpawn).toBe(false)
  })

  test('bare re-execs the binary with the same argv after a grace period', () => {
    const plan = planRestart(
      { mode: 'bare' },
      { execPath: '/opt/kawai/bin/kawai', argv: ['--port', '4040'], bareDelayMs: 500 },
    )
    expect(plan.command).toEqual([
      'sh',
      '-c',
      'sleep 0.5; exec "$0" "$@"',
      '/opt/kawai/bin/kawai',
      '--port',
      '4040',
    ])
    expect(plan.exitsAfterSpawn).toBe(true)
    // No cwd pinned: the successor inherits this process's directory.
    expect(plan.cwd).toBeUndefined()
  })

  test('bare can pin the successor working directory', () => {
    const plan = planRestart({ mode: 'bare' }, { cwd: '/opt/kawai' })
    expect(plan.cwd).toBe('/opt/kawai')
  })
})

describe('planRestartAfterInstall', () => {
  test('a compiled install keeps its supervisor context', () => {
    const plan = planRestartAfterInstall(
      detectRestartContext(systemdEnv, noCgroup),
      { root: '/opt/kawai', compiled: true },
    )
    expect(plan.mode).toBe('systemd')
    expect(plan.command).toEqual(['systemctl', '--user', 'restart', 'kawai.service'])
    expect(plan.exitsAfterSpawn).toBe(false)
  })

  test('a source install under systemd adopts the unit instead of spawning a child', () => {
    // A bare successor would live in the unit's cgroup: service cleanup kills
    // it when this process exits (and Restart=always revives the source
    // build). The unit must be re-exec'd onto the installed binary itself.
    const plan = planRestartAfterInstall(
      detectRestartContext({ ...systemdEnv, KAWAI_SYSTEMD_UNIT: 'kawai.service' }, noCgroup),
      { root: '/home/dev/.kawai/app', compiled: false },
    )
    expect(plan.mode).toBe('systemd')
    expect(plan.command).toEqual([
      'sh',
      '-c',
      'systemctl --user daemon-reload && exec systemctl --user restart "$0"',
      'kawai.service',
    ])
    expect(plan.exitsAfterSpawn).toBe(false)
    // No bare successor is spawned for this mode at all.
    expect(plan.command.join(' ')).not.toContain('sleep')
  })

  test('a source install execs the freshly installed binary under launchd or bare', () => {
    // Restarting the agent (or this bun process) would restart the source
    // build; the successor must be the release binary that just landed.
    const plan = planRestartAfterInstall(
      detectRestartContext({ XPC_SERVICE_NAME: 'com.kawai' }, noCgroup),
      { root: '/home/dev/.kawai/app', compiled: false },
      { bareDelayMs: 500 },
    )
    expect(plan.mode).toBe('bare')
    expect(plan.command).toEqual([
      'sh',
      '-c',
      'sleep 0.5; exec "$0" "$@"',
      '/home/dev/.kawai/app/bin/kawai',
    ])
    expect(plan.exitsAfterSpawn).toBe(true)
    // The successor runs from the install root so the cwd-relative client
    // bundle resolves to the fresh release, not the source checkout.
    expect(plan.cwd).toBe('/home/dev/.kawai/app')
  })

  test('a source install carries no source argv into the successor', () => {
    const plan = planRestartAfterInstall(
      { mode: 'bare' },
      { root: '/home/dev/.kawai/app', compiled: false },
      { execPath: '/usr/local/bin/bun', argv: ['src/server/index.ts'], bareDelayMs: 0 },
    )
    expect(plan.command).toEqual([
      'sh',
      '-c',
      'sleep 0; exec "$0" "$@"',
      '/home/dev/.kawai/app/bin/kawai',
    ])
  })

  test('a compiled bare install also restarts from the install root', () => {
    const plan = planRestartAfterInstall({ mode: 'bare' }, { root: '/opt/kawai', compiled: true })
    expect(plan.mode).toBe('bare')
    expect(plan.cwd).toBe('/opt/kawai')
  })
})

describe('systemd source adoption', () => {
  const systemd = detectRestartContext(systemdEnv, noCgroup)
  const install = { root: '/home/dev/.kawai/app', compiled: false }

  test('plans a drop-in pointing the unit at the installed release', () => {
    const adoption = planSystemdSourceAdoption(systemd, install, { homeDir: '/home/dev' })
    expect(adoption.unitFile).toBe('kawai.service')
    expect(adoption.dropInPath).toBe(
      '/home/dev/.config/systemd/user/kawai.service.d/50-kawai-update.conf',
    )
    expect(adoption.contents).toContain('[Service]')
    expect(adoption.contents).toContain('WorkingDirectory=/home/dev/.kawai/app')
    // ExecStart is a list directive: the empty assignment must reset the
    // unit's own ExecStart immediately before the replacement is set, or
    // systemd rejects the unit for having two ExecStart entries.
    expect(adoption.contents).toContain(
      'ExecStart=\nExecStart=/home/dev/.kawai/app/bin/kawai\n',
    )
  })

  test('normalizes a suffix-less pinned unit and honors the pin', () => {
    const pinned = detectRestartContext({ ...systemdEnv, KAWAI_SYSTEMD_UNIT: 'custom' }, noCgroup)
    const adoption = planSystemdSourceAdoption(pinned, install, { homeDir: '/home/dev' })
    expect(adoption.unitFile).toBe('custom.service')
    expect(adoption.dropInPath).toBe(
      '/home/dev/.config/systemd/user/custom.service.d/50-kawai-update.conf',
    )
  })

  test('writes the drop-in directory and file', () => {
    const adoption = planSystemdSourceAdoption(systemd, install, { homeDir: '/home/dev' })
    const dirs: string[] = []
    const files: Array<{ path: string; contents: string }> = []
    const removed: string[] = []
    writeSystemdSourceAdoption(adoption, {
      mkdir: (dir) => dirs.push(dir),
      writeFile: (file, contents) => files.push({ path: file, contents }),
      removeFile: (file) => removed.push(file),
    })
    expect(removed).toEqual([`/home/dev/.config/systemd/user/kawai.service.d/${LEGACY_UPDATE_DROP_IN_NAME}`])
    expect(dirs).toEqual(['/home/dev/.config/systemd/user/kawai.service.d'])
    expect(files).toHaveLength(1)
    expect(files[0]?.path).toBe(adoption.dropInPath)
    expect(files[0]?.contents).toBe(adoption.contents)
  })

  test('restartAfterInstall writes the drop-in, then reloads and restarts the unit', async () => {
    const adoption = planSystemdSourceAdoption(systemd, install, { homeDir: '/home/dev' })
    const dirs: string[] = []
    const files: string[] = []
    const commands: string[][] = []
    const plan = await restartAfterInstall(systemd, install, {
      homeDir: '/home/dev',
      mkdir: (dir) => dirs.push(dir),
      writeFile: (file) => files.push(`write ${file}`),
      removeFile: (file) => files.push(`remove ${file}`),
      spawn: (command) => {
        commands.push(command)
        return { exited: Promise.resolve({ exitCode: 0, stderr: '' }) }
      },
    })
    expect(plan.mode).toBe('systemd')
    expect(dirs).toEqual([adoption.dropInPath.slice(0, adoption.dropInPath.lastIndexOf('/'))])
    expect(files).toEqual([`write ${adoption.dropInPath}`, `remove ${adoption.staleDropInPath}`])
    expect(commands).toEqual([[
      'sh',
      '-c',
      'systemctl --user daemon-reload && exec systemctl --user restart "$0"',
      'kawai.service',
    ]])
  })

  test('restartAfterInstall leaves non-systemd modes unprepared', async () => {
    const files: string[] = []
    const commands: string[][] = []
    await restartAfterInstall(
      { mode: 'bare' },
      { root: '/home/dev/.kawai/app', compiled: false },
      {
        mkdir: () => { throw new Error('no adoption expected') },
        writeFile: () => files.push('unexpected'),
        spawn: (command, cwd) => {
          commands.push([String(cwd), ...command])
          return { exited: new Promise<SpawnResult>(() => {}) }
        },
        exit: () => {},
      },
    )
    expect(files).toEqual([])
    expect(commands).toHaveLength(1)
    expect(commands[0]?.[0]).toBe('/home/dev/.kawai/app')
  })

  test('U9: a stale 50-agentboard-update.conf is removed when the new drop-in is written', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-dropin-'))
    try {
      const legacyUnit = detectRestartContext({ ...systemdEnv, KAWAI_SYSTEMD_UNIT: 'agentboard.service' }, noCgroup)
      const adoption = planSystemdSourceAdoption(legacyUnit, install, { homeDir: home })
      const dropInDir = path.dirname(adoption.dropInPath)
      fs.mkdirSync(dropInDir, { recursive: true })
      fs.writeFileSync(path.join(dropInDir, '50-agentboard-update.conf'), '[Service]\nExecStart=\nExecStart=/old\n')
      fs.writeFileSync(path.join(dropInDir, '10-operator.conf'), '[Service]\nEnvironment=A=1\n')
      writeSystemdSourceAdoption(adoption)
      expect(fs.readdirSync(dropInDir).sort()).toEqual(['10-operator.conf', '50-kawai-update.conf'])
      expect(fs.readFileSync(adoption.dropInPath, 'utf8')).toBe(adoption.contents)
      // A rerun with no stale file is a no-op.
      writeSystemdSourceAdoption(adoption)
      expect(fs.readdirSync(dropInDir).sort()).toEqual(['10-operator.conf', '50-kawai-update.conf'])
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })

  test('the generated drop-in passes systemd-analyze against a stock unit', async () => {
    const systemdAnalyze = Bun.which('systemd-analyze')
    if (systemdAnalyze === null) return // off-Linux: the reset-then-set shape is pinned above
    // Real install root so verify can check the ExecStart target exists.
    const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-adoption-'))
    try {
      fs.mkdirSync(path.join(workRoot, 'app', 'bin'), { recursive: true })
      const binPath = path.join(workRoot, 'app', 'bin', 'kawai')
      fs.writeFileSync(binPath, '#!/bin/sh\nexec sleep 9999\n', { mode: 0o755 })
      const adoption = planSystemdSourceAdoption(systemd, { root: path.join(workRoot, 'app'), compiled: false }, { homeDir: '/home/dev' })
      const unitDir = path.join(workRoot, 'units')
      fs.mkdirSync(path.join(unitDir, 'kawai.service.d'), { recursive: true })
      // The stock shape from systemd/install.sh, running a source command.
      fs.writeFileSync(
        path.join(unitDir, 'kawai.service'),
        '[Unit]\nDescription=Kawai\n\n[Service]\nType=simple\n' +
          `WorkingDirectory=${workRoot}/kawai\n` +
          'ExecStart=/usr/local/bin/bun run start\n',
      )
      fs.writeFileSync(path.join(unitDir, 'kawai.service.d', '50-kawai-update.conf'), adoption.contents)
      const proc = Bun.spawn([systemdAnalyze, 'verify', path.join(unitDir, 'kawai.service')], {
        stdout: 'pipe',
        stderr: 'pipe',
      })
      const [stderr, exitCode] = await Promise.all([
        new Response(proc.stderr).text(),
        proc.exited,
      ])
      expect(stderr).not.toContain('more than one ExecStart')
      expect(stderr).not.toContain('Refusing')
      expect(exitCode).toBe(0)
    } finally {
      fs.rmSync(workRoot, { recursive: true, force: true })
    }
  })
})

describe('performRestart', () => {
  test('a supervisor verb that succeeds resolves', async () => {
    await performRestart(planRestart({ mode: 'systemd', systemdUnit: 'kawai.service' }), {
      spawn: () => command({ exitCode: 0, stderr: '' }),
    })
  })

  test('a failed supervisor verb surfaces the named error', async () => {
    let refusal: unknown
    await performRestart(planRestart({ mode: 'systemd', systemdUnit: 'kawai.service' }), {
      spawn: () => command({ exitCode: 1, stderr: 'Unit not found' }),
    }).catch((cause) => { refusal = cause })
    expect(String((refusal as Error).message)).toContain('ERR_UPDATE_RESTART_FAILED')
    expect(String((refusal as Error).message)).toContain('Unit not found')
  })

  test('a spawn that throws surfaces the named error', async () => {
    const throwing = (): SpawnedCommand => { throw new Error('ENOENT systemctl') }
    let refusal: unknown
    await performRestart(planRestart({ mode: 'launchd', launchdLabel: 'com.kawai' }, { uid: 501 }), { spawn: throwing })
      .catch((cause) => { refusal = cause })
    expect(String((refusal as Error).message)).toContain('ERR_UPDATE_RESTART_FAILED')
    expect(String((refusal as Error).message)).toContain('ENOENT systemctl')
  })

  test('bare mode exits after spawning the successor, without awaiting it', async () => {
    const commands: string[][] = []
    const exits: number[] = []
    let successorResolved = false
    await performRestart(
      planRestart({ mode: 'bare' }, { execPath: '/opt/kawai/bin/kawai', bareDelayMs: 0 }),
      {
        // The successor never exits (it is a server); bare mode must not
        // wait for it.
        spawn: (cmd) => {
          commands.push(cmd)
          return { exited: new Promise<SpawnResult>(() => { successorResolved = true }) }
        },
        exit: (code) => exits.push(code),
      },
    )
    expect(commands).toHaveLength(1)
    expect(exits).toEqual([0])
    expect(successorResolved).toBe(true)
  })

  test('the successor working directory reaches the spawner', async () => {
    const spawned: Array<{ command: string[]; cwd?: string }> = []
    await performRestart(
      planRestartAfterInstall({ mode: 'bare' }, { root: '/home/dev/.kawai/app', compiled: false }, { bareDelayMs: 0 }),
      {
        spawn: (command, cwd) => {
          spawned.push({ command, cwd })
          return { exited: new Promise<SpawnResult>(() => {}) }
        },
        exit: () => {},
      },
    )
    expect(spawned).toHaveLength(1)
    expect(spawned[0]?.cwd).toBe('/home/dev/.kawai/app')
  })
})
