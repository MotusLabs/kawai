// @reads: packages/agent-runtime/__tests__/fixtures/**
// refuse-proto-env-name: an inherited __proto__ variable, on both launch
// branches, in a real process. A test process cannot put __proto__ into its
// own process.env (probed on Bun 1.4.5: the assignment is a silent no-op), so
// this file is also its helpers: `bun <this file> proto-name-helper <root>`
// runs each branch's production launch composition over the real process.env
// and reports what a real child received, and `bun <this file>
// proto-name-adapter <root>` starts the production Codex adapter itself. The
// tests spawn a helper through Bun.spawn, which does pass an own __proto__
// entry, and read the report, the exit code, and the names-only lines. The
// compositions, as the two runtimes call them:
//   Claude: claudeSpawnLaunch (claudeRuntime.ts) -> resolveLaunch -> spawnOwned
//   Codex:  codexSpawnEnv (codexRuntime.ts ensure) -> resolveLaunch -> spawnOwned
// The adapter helper runs the Codex line whole — createChatDriver ->
// codexRuntime.ts -> the public codex factory -> the package's fake
// app-server as a real child — with `serverEnv` unset as in production, so
// the child's environment derives from the helper's own process.env. The
// first helper calls codexSpawnEnv itself, so it cannot tell whether the
// adapter still does (review F3 of task-33b4c2c5).
import { afterEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { LaunchConfiguration } from '@motuslabs/agent-runtime'
import { AgentRuntimeError } from '../../../packages/agent-runtime/src/errors'
import { resolveLaunch } from '../../../packages/agent-runtime/src/process/launch'
import { spawnOwned } from '../../../packages/agent-runtime/src/process/ownedProcess'
import { codexRoot, sent } from '../../../packages/agent-runtime/__tests__/helpers/codexDriverHarness'
import { credentialManagerOptions, createServerCredentials } from '../chat/credentialComposition'
import { withheldCredentialNamesAt } from '../chat/ClaudeProfiles'
import { codexSpawnEnv } from '../chat/codexProfiles'
import { createChatDriver } from '../chat/provider/createChatDriver'
import { claudeSpawnLaunch } from '../chat/provider/claudeRuntimeLaunch'
import type { ChatAgentDriver } from '../chat/provider/driver'
import { freshTestDatabase } from './helpers/testDatabase'

const HELPER = 'proto-name-helper'
const ADAPTER = 'proto-name-adapter'
const PROTO = '__proto__'
const PROTO_VALUE = 'zq-inherited-proto-value'
/** The inherited entries beside it: own entries a launch must keep delivering. */
const BESIDE: Array<[string, string]> = [['constructor', 'zq-inherited-constructor'], ['prototype', 'zq-inherited-prototype'], ['Mixed_Legacy_Name', 'zq-inherited-mixed']]
const CLAUDE_LINE = '[agentboard] Leaving __proto__ out of the launch environment: it is not a valid variable name.'
const CODEX_LINE = '[agentboard] Leaving __proto__ out of the Codex launch environment: it is not a valid variable name.'
const PRINT_ENV = 'process.stdout.write(JSON.stringify({ env: process.env }) + "\\n")'
const REPORT = 'report.json'

type Row = Record<string, unknown>
type Run = { report: Row; code: number; lines: string[]; output: string }
const own = (object: object, name: string): unknown =>
  Object.hasOwn(object, name) ? Object.getOwnPropertyDescriptor(object, name)!.value : null
const received = (child: object): Row => Object.fromEntries([[PROTO, own(child, PROTO)], ...BESIDE.map(([name]) => [name, own(child, name)])])
/** The app-servers the fake recorded, oldest first: each its own process.env, as it launched with it. */
const appServers = (home: string): Array<{ env: object }> =>
  fs.existsSync(path.join(home, 'envs.jsonl'))
    ? fs.readFileSync(path.join(home, 'envs.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as { env: object })
    : []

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

/**
 * The production Codex adapter, start to stop: createChatDriver ->
 * codexRuntime.ts ensure() -> the public codex factory -> the package's fake
 * app-server as a real child. `serverEnv` stays unset, as it is in
 * production, so the child's environment derives from this process's real
 * process.env. The report holds what the adapter published before the stop
 * and what the fake recorded of itself.
 */
async function adapterHelper(root: string): Promise<void> {
  const fake = codexRoot()
  // An empty catalog: the adapter's command state turns ready once the
  // thread is up and has answered its skills/list.
  fs.writeFileSync(path.join(fake.home, 'skills.json'), JSON.stringify({ skills: [] }))
  const errors: string[] = []
  const sessions: string[] = []
  const driver = createChatDriver({
    runtime: 'codex',
    options: {
      sessionId: 'chat-proto-inherited', projectPath: path.join(fake.root, 'work'), executable: fake.wrapper, codexHome: fake.home, network: true,
      withheldCredentials: () => new Set(),
      wire: { record: () => {} },
      onEvent: (event) => void (event.type === 'error' ? errors.push(event.message) : undefined),
      onStatus: () => {},
      onSdkSessionId: (id) => void sessions.push(id),
    },
  }) as ChatAgentDriver & { settled(): Promise<void> }
  let report: Row = {}
  try {
    driver.start()
    // Until ready, or over: a start the runtime refused leaves the driver dead.
    const deadline = Date.now() + 20_000
    while (driver.getCommandState().status !== 'ready' && !driver.isDead && Date.now() < deadline) await Bun.sleep(10)
    report = {
      inherited: Object.hasOwn(process.env, PROTO),
      status: driver.getCommandState().status, dead: driver.isDead, errors,
      thread: sessions[0] ?? null, threadStarts: sent(fake, 'thread/start').length,
      received: appServers(fake.home).map((server) => received(server.env)),
    }
  } finally {
    driver.kill()
    await driver.settled().catch(() => {})
    fs.rmSync(fake.root, { recursive: true, force: true })
  }
  fs.writeFileSync(path.join(root, REPORT), JSON.stringify(report))
}

if (process.argv[2] === HELPER) {
  await helper(process.argv[3]!)
  process.exit(0)
} else if (process.argv[2] === ADAPTER) {
  await adapterHelper(process.argv[3]!)
  process.exit(0)
} else {
  const roots: string[] = []
  afterEach(() => {
    for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
  })

  /** One helper process, with or without an inherited __proto__ variable. */
  async function launch(inherited: boolean, mode: string = HELPER): Promise<Run> {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-proto-inherited-')))
    roots.push(root)
    const entries = Object.entries(process.env).filter((pair): pair is [string, string] => typeof pair[1] === 'string')
    const proc = Bun.spawn([process.execPath, import.meta.path, mode, root], {
      // Own entries by computed key: a plain `{ __proto__: … }` sets the prototype.
      env: Object.fromEntries([...entries, ...BESIDE, ...(inherited ? [[PROTO, PROTO_VALUE] as [string, string]] : [])]),
      stdout: 'pipe', stderr: 'pipe',
    })
    const killer = setTimeout(() => proc.kill(), 30_000)
    try {
      const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
      const output = `${stdout}\n${stderr}`
      // A helper that failed says why in its own output; that, not the missing file, is the failure.
      const reportFile = path.join(root, REPORT)
      if (!fs.existsSync(reportFile)) throw new Error(`the ${mode} helper wrote no report (exit ${code}):\n${output}`)
      return { report: JSON.parse(fs.readFileSync(reportFile, 'utf8')) as Row, code, lines: output.split('\n').filter(line => line.includes(PROTO)), output }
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

  describe('refuse-proto-env-name: the production Codex adapter under an inherited __proto__ variable', () => {
    // The report without its one differing fact; `inherited` is asserted on its own.
    const started = (run: Run): Row => {
      const { inherited: _inherited, ...rest } = run.report
      return rest
    }
    /** What one app-server observes: the refused name never, the entries beside it with their values. */
    const CHILD: Row = Object.fromEntries([[PROTO, null], ...BESIDE])
    /** A started thread: ready and alive, no error, one thread/start, one app-server without the name. */
    const STARTED = (): Row => ({
      status: 'ready', dead: false, errors: [], thread: expect.stringMatching(/^thr-[0-9a-f-]{36}$/), threadStarts: 1, received: [CHILD],
    })

    // Mutants this kills, each applied by hand, run, and restored:
    //   (a) codexRuntime.ts ensure() no longer passing the server environment
    //       through codexSpawnEnv (a spread copy keeps the own __proto__
    //       entry): the runtime refuses the launch and the start fails — dead,
    //       an error naming the refusal, no app-server, no names-only line;
    //   (b) codexSpawnEnv leaving the name out without its line: the start
    //       succeeds and the names-only warning is gone.
    // @covers: provider-credentials › `__proto__` is not a credential or launch-env name › Environment sources leave `__proto__` out
    test('a process that inherited __proto__ starts its Codex thread through the production adapter: one names-only line, the app-server without the name and with the others', async () => {
      const run = await launch(true, ADAPTER)
      // The witness is real: the adapter's own process.env held the entry.
      expect(run.report.inherited).toBe(true)
      expect(run.code).toBe(0)
      expect(started(run)).toEqual(STARTED())
      // One names-only line, and the value nowhere.
      expect(run.lines).toEqual([CODEX_LINE])
      expect(run.output).not.toContain(PROTO_VALUE)
      expect(JSON.stringify(run.report)).not.toContain(PROTO_VALUE)
    }, 60_000)

    // @covers: provider-credentials › `__proto__` is not a credential or launch-env name › Environment sources leave `__proto__` out
    test('a process without an inherited __proto__ starts the same way through the production adapter and logs nothing about the name', async () => {
      const run = await launch(false, ADAPTER)
      expect(run.report.inherited).toBe(false)
      expect(run.code).toBe(0)
      expect(started(run)).toEqual(STARTED())
      expect(run.lines).toEqual([])
    }, 60_000)
  })
}
