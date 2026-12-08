// legacyEnvComposition.test.ts - Checkpoint 1.7 of rename-agentboard-to-kawai
// through the production composition: a child process loads the real
// `config.ts` and builds the consumers bootstrap.ts builds
// (fixtures/legacyEnvCompositionProbe.ts). A legacy-only
// `AGENTBOARD_REMOTE_HOSTS` reaches the remote poller (E2), `KAWAI_WS_DEFLATE`
// beats `AGENTBOARD_WS_DEFLATE` at the WebSocket handlers (E4), and a
// secret-shaped legacy `AGENTBOARD_CHAT_ENV` configures chat while no byte of
// its value reaches stderr, stdout, or any file under the child's HOME (PE),
// even when some of its entries are malformed: those are reported by position
// and defect only, while the valid entries still reach config (invariant I1).
import { afterEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { malformedEntryWarning } from '../chat/chatProviderEnv'
import { legacyEnvWarning } from '../env'

const PROBE = path.join(import.meta.dir, 'fixtures', 'legacyEnvCompositionProbe.ts')
const homes: string[] = []

afterEach(() => {
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true })
})

interface ProbeRun {
  result: { remoteHosts: string[]; perMessageDeflate: boolean; wsDeflate: string; chatEnvKeys: string[] }
  stdout: string
  stderr: string
  home: string
}

/** Runs `probe` with every KAWAI_/AGENTBOARD_ name removed, then `vars` set. */
function runProbe(vars: Record<string, string>, probe = PROBE): ProbeRun {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-env-composition-'))
  homes.push(home)
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined || key.startsWith('KAWAI_') || key.startsWith('AGENTBOARD_')) continue
    env[key] = value
  }
  Object.assign(env, vars, { HOME: home })
  const child = Bun.spawnSync([process.execPath, probe], { env, stdout: 'pipe', stderr: 'pipe' })
  const stdout = child.stdout.toString()
  const stderr = child.stderr.toString()
  const line = stdout.split('\n').find((entry) => entry.startsWith('PROBE '))
  if (child.exitCode !== 0 || !line) {
    throw new Error(`probe failed: exit ${child.exitCode}, probe line ${line ? 'present' : 'absent'}`)
  }
  return { result: JSON.parse(line.slice('PROBE '.length)), stdout, stderr, home }
}

function warningLines(stderr: string, name: string): string[] {
  return stderr.split('\n').filter((line) => line.includes(`_${name} `))
}

/** Every regular file under `root`, read as text. */
function filesUnder(root: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(root, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) out.push(fs.readFileSync(path.join(entry.parentPath, entry.name), 'utf8'))
  }
  return out
}

describe('checkpoint 1.7: legacy names through the real config and its consumers', () => {
  test('control: with neither name the poller has no hosts and deflate is negotiated', () => {
    const run = runProbe({})
    expect(run.result.remoteHosts).toEqual([])
    expect(run.result.perMessageDeflate).toBe(true)
    expect(run.result.wsDeflate).toBe('large')
    expect(run.stderr).not.toContain('is deprecated')
  })

  // @covers: runtime-naming › Operator environment variables use the KAWAI_ prefix › Legacy name still configures the server
  // @covers: runtime-naming › Operator environment variables use the KAWAI_ prefix › New name wins over legacy name
  test('AGENTBOARD_REMOTE_HOSTS reaches the remote poller and KAWAI_WS_DEFLATE wins at the socket handlers', () => {
    const run = runProbe({
      AGENTBOARD_REMOTE_HOSTS: 'host-a',
      KAWAI_WS_DEFLATE: 'true',
      AGENTBOARD_WS_DEFLATE: 'false',
    })
    expect(run.result.remoteHosts).toEqual(['host-a'])
    expect(run.result.perMessageDeflate).toBe(true)
    expect(warningLines(run.stderr, 'REMOTE_HOSTS')).toEqual([legacyEnvWarning('REMOTE_HOSTS')])
    expect(warningLines(run.stderr, 'WS_DEFLATE')).toEqual([])
  })

  // @covers: terminal-streaming › WebSocket compression applies to large non-terminal messages › The current setting takes precedence over the alias
  test('C7–C10: Rename fallback and precedence choose the effective compression mode at the handlers', () => {
    for (const [current, legacy, mode, warns] of [
      ['false', 'true', 'off', false], ['TRUE', 'false', 'large', false],
      ['', 'true', 'all', true], [undefined, 'false', 'off', true],
    ] as const) {
      const vars: Record<string, string> = { AGENTBOARD_WS_DEFLATE: legacy }
      if (current !== undefined) vars.KAWAI_WS_DEFLATE = current
      const run = runProbe(vars)
      expect(run.result).toMatchObject({ wsDeflate: mode, perMessageDeflate: mode !== 'off' })
      expect(warningLines(run.stderr, 'WS_DEFLATE')).toEqual(warns ? [legacyEnvWarning('WS_DEFLATE')] : [])
    }
  })

  // @covers: runtime-naming › Legacy environment names log a deprecation warning › One warning per legacy variable
  test('a worker thread that loads config.ts again adds no second warning: one per legacy name per process', () => {
    const probe = path.join(import.meta.dir, 'fixtures', 'legacyEnvWorkerProbe.ts')
    const run = runProbe({ AGENTBOARD_PROJECT_DIR: '/srv/legacy-project', AGENTBOARD_PREFER_WINDOW_NAME: 'false' }, probe)
    expect(run.result as unknown).toEqual({ worker: true })
    for (const name of ['PROJECT_DIR', 'PREFER_WINDOW_NAME']) {
      expect({ name, lines: warningLines(run.stderr, name) }).toEqual({ name, lines: [legacyEnvWarning(name)] })
    }
  })

  // @covers: runtime-naming › Legacy environment names log a deprecation warning › Secrets are not logged
  test('a secret-shaped AGENTBOARD_CHAT_ENV configures chat and its value reaches no output or file', () => {
    const secret = 'sk-ant-legacy-composition-5d1e'
    const model = 'legacy-composition-model'
    const run = runProbe({ AGENTBOARD_CHAT_ENV: `ANTHROPIC_API_KEY=${secret};ANTHROPIC_MODEL=${model}` })
    expect(run.result.chatEnvKeys).toEqual(['ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL'])
    expect(warningLines(run.stderr, 'CHAT_ENV')).toEqual([legacyEnvWarning('CHAT_ENV')])
    for (const text of [run.stderr, run.stdout, ...filesUnder(run.home)]) {
      expect(text.includes(secret)).toBe(false)
      expect(text.includes(model)).toBe(false)
    }
  })

  // @covers: runtime-naming › Legacy environment names log a deprecation warning › Secrets are not logged
  test('malformed AGENTBOARD_CHAT_ENV entries are reported value-free and the valid entries still reach config', () => {
    const canaries = ['zq-bare-canary-61f', '1zq-badname-canary-0d4', 'zq-badvalue-canary-b77', 'zq-valid-canary-e95', 'zq-model-canary-2ac']
    const [bare, badName, badValue, valid, model] = canaries
    const run = runProbe({ AGENTBOARD_CHAT_ENV: `${bare};ANTHROPIC_API_KEY=${valid};${badName}=${badValue};ANTHROPIC_MODEL=${model}` })
    expect(run.result.chatEnvKeys).toEqual(['ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL'])
    // The names-only deprecation, once; the two skipped entries by position and defect.
    expect(run.stderr.split('\n').filter((line) => line.includes('AGENTBOARD_CHAT_ENV'))).toEqual([legacyEnvWarning('CHAT_ENV')])
    expect(run.stderr).toContain(malformedEntryWarning(1, 'no-delimiter'))
    expect(run.stderr).toContain(malformedEntryWarning(3, 'invalid-name'))
    for (const text of [run.stderr, run.stdout, ...filesUnder(run.home)]) {
      for (const canary of canaries) expect({ canary, present: text.includes(canary) }).toEqual({ canary, present: false })
    }
  })
})
