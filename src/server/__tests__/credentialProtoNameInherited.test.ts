// refuse-proto-env-name: an inherited __proto__ variable, on both launch
// branches, in a real process. A test process cannot put __proto__ into its
// own process.env (probed on Bun 1.4.5: the assignment is a silent no-op), so
// this file is also its helper: `bun <this file> proto-name-helper <root>`
// runs each branch's production launch composition over the real process.env
// and reports what a real child received. The tests spawn it through
// Bun.spawn, which does pass an own __proto__ entry, and read the report, the
// exit code, and the names-only lines. The compositions, as the two runtimes
// call them:
//   Claude: claudeSpawnLaunch (claudeRuntime.ts) -> resolveLaunch -> spawnOwned
//   Codex:  codexSpawnEnv (codexRuntime.ts ensure) -> resolveLaunch -> spawnOwned
import { afterEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { LaunchConfiguration } from '@motuslabs/agent-runtime'
import { AgentRuntimeError } from '../../../packages/agent-runtime/src/errors'
import { resolveLaunch } from '../../../packages/agent-runtime/src/process/launch'
import { spawnOwned } from '../../../packages/agent-runtime/src/process/ownedProcess'
import { credentialManagerOptions, createServerCredentials } from '../chat/credentialComposition'
import { withheldCredentialNamesAt } from '../chat/ClaudeProfiles'
import { codexSpawnEnv } from '../chat/codexProfiles'
import { claudeSpawnLaunch } from '../chat/provider/claudeRuntimeLaunch'
import { freshTestDatabase } from './helpers/testDatabase'

const HELPER = 'proto-name-helper'
const PROTO = '__proto__'
const PROTO_VALUE = 'zq-inherited-proto-value'
/** The inherited entries beside it: own entries a launch must keep delivering. */
const BESIDE: Array<[string, string]> = [['constructor', 'zq-inherited-constructor'], ['prototype', 'zq-inherited-prototype'], ['Mixed_Legacy_Name', 'zq-inherited-mixed']]
const CLAUDE_LINE = '[agentboard] Leaving __proto__ out of the launch environment: it is not a valid variable name.'
const CODEX_LINE = '[agentboard] Leaving __proto__ out of the Codex launch environment: it is not a valid variable name.'
const PRINT_ENV = 'process.stdout.write(JSON.stringify({ env: process.env }) + "\\n")'
const REPORT = 'report.json'

type Row = Record<string, unknown>
const own = (object: object, name: string): unknown =>
  Object.hasOwn(object, name) ? Object.getOwnPropertyDescriptor(object, name)!.value : null
const received = (child: object): Row => Object.fromEntries([[PROTO, own(child, PROTO)], ...BESIDE.map(([name]) => [name, own(child, name)])])

function readAll(stream: import('node:stream').Readable): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = ''
    stream.on('data', (chunk: Buffer) => { text += chunk.toString() })
    stream.on('end', () => resolve(text))
    stream.on('error', reject)
  })
}

/** The helper: both branches over this process's real environment, the report
 * written to the root the test created (the logger also writes to stdout). */
async function helper(root: string): Promise<void> {
  const home = path.join(root, 'home')
  const project = path.join(root, 'project')
  const codexHome = path.join(root, 'codex-home')
  fs.mkdirSync(project, { recursive: true })
  const db = freshTestDatabase(path.join(root, 'helper.db'))
  const credentials = createServerCredentials({ db, seed: {}, homeDir: home })
  const launches: Record<string, LaunchConfiguration> = {
    claude: claudeSpawnLaunch({
      claudeProfileId: 'default', projectPath: project, profileCatalogHome: home, retainedNamesDb: db, injected: true,
      ...credentialManagerOptions(credentials.composition),
    }).launch,
    // The launch of codexRuntimeSupport.ts launchFields, over the env
    // codexRuntime.ts composes in ensure().
    codex: {
      cwd: project, childEnv: codexSpawnEnv(process.env, codexHome, withheldCredentialNamesAt({ homeDir: home }, db)),
      executablePath: process.execPath, homeDir: codexHome, cacheDir: os.tmpdir(), tempDir: os.tmpdir(),
    },
  }
  const report: Row = { inherited: Object.hasOwn(process.env, PROTO) }
  for (const [branch, launch] of Object.entries(launches)) {
    // What Kawai hands the runtime (A4), read before the runtime's own check.
    const handed = [PROTO, ...BESIDE.map(([name]) => name)].filter(name => Object.hasOwn(launch.childEnv, name))
    try {
      const resolved = resolveLaunch(launch)
      const owned = spawnOwned({ command: process.execPath, args: ['-e', PRINT_ENV], launch: resolved, generation: 1 })
      const text = readAll(owned.stdout)
      const exit = await owned.leaderExit
      report[branch] = {
        handed, refused: null, exit: exit.kind === 'exited' ? exit.code : exit.kind,
        received: exit.kind === 'exited' ? received((JSON.parse(await text) as { env: object }).env) : null,
      }
    } catch (error) {
      report[branch] = { handed, refused: error instanceof AgentRuntimeError ? `${error.category}: ${error.message}` : String(error), received: null }
    }
  }
  db.close()
  fs.writeFileSync(path.join(root, REPORT), JSON.stringify(report))
}

if (process.argv[2] === HELPER) {
  await helper(process.argv[3]!)
  process.exit(0)
} else {
  const roots: string[] = []
  afterEach(() => {
    for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
  })

  /** One helper process, with or without an inherited __proto__ variable. */
  async function launch(inherited: boolean): Promise<{ report: Row; code: number; lines: string[]; output: string }> {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-proto-inherited-')))
    roots.push(root)
    const entries = Object.entries(process.env).filter((pair): pair is [string, string] => typeof pair[1] === 'string')
    const proc = Bun.spawn([process.execPath, import.meta.path, HELPER, root], {
      // Own entries by computed key: a plain `{ __proto__: … }` sets the prototype.
      env: Object.fromEntries([...entries, ...BESIDE, ...(inherited ? [[PROTO, PROTO_VALUE] as [string, string]] : [])]),
      stdout: 'pipe', stderr: 'pipe',
    })
    const killer = setTimeout(() => proc.kill(), 30_000)
    try {
      const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
      const output = `${stdout}\n${stderr}`
      return { report: JSON.parse(fs.readFileSync(path.join(root, REPORT), 'utf8')) as Row, code, lines: output.split('\n').filter(line => line.includes(PROTO)), output }
    } finally {
      clearTimeout(killer)
    }
  }

  describe('refuse-proto-env-name: an inherited __proto__ variable, on both launch branches', () => {
    // @covers: provider-credentials › `__proto__` is not a credential or launch-env name › Environment sources leave `__proto__` out
    test('a process that inherited __proto__ launches Claude and Codex without it, logs its name once per branch, and keeps delivering the other names', async () => {
      const run = await launch(true)
      // The witness is real: the helper's own process.env held the entry.
      expect(run.report.inherited).toBe(true)
      expect(run.code).toBe(0)
      const beside = Object.fromEntries(BESIDE)
      const expected: Row = {
        // Never handed to the runtime, so neither launch could fail on it.
        handed: ['constructor', 'prototype', 'Mixed_Legacy_Name'], refused: null, exit: 0, received: { [PROTO]: null, ...beside },
      }
      for (const branch of ['claude', 'codex']) {
        expect(run.report[branch]).toEqual(expected)
      }
      // One names-only line per branch, and the value nowhere.
      expect(run.lines).toEqual([CLAUDE_LINE, CODEX_LINE])
      expect(run.output).not.toContain(PROTO_VALUE)
      expect(JSON.stringify(run.report)).not.toContain(PROTO_VALUE)
    }, 60_000)

    test('a process without an inherited __proto__ launches the same way and logs nothing about the name', async () => {
      const run = await launch(false)
      expect(run.report.inherited).toBe(false)
      expect(run.code).toBe(0)
      const beside = Object.fromEntries(BESIDE)
      const expected: Row = { handed: ['constructor', 'prototype', 'Mixed_Legacy_Name'], refused: null, exit: 0, received: { [PROTO]: null, ...beside } }
      for (const branch of ['claude', 'codex']) expect(run.report[branch]).toEqual(expected)
      expect(run.lines).toEqual([])
    }, 60_000)
  })
}
