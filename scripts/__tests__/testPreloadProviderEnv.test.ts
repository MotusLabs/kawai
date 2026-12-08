// testPreloadProviderEnv.test.ts — the preload's provider-variable removal,
// exercised through a real `bun test --preload scripts/test-preload.ts`
// child like the runner spawns. The child's environment is exactly what this
// test passes — an inherited PATH, HOME and TMPDIR, synthetic values for
// everything else — so no credential of the launching shell reaches it. Under
// a run root the test file's process.env holds no provider variable, a test
// that sets one keeps its own value, and the transport and other unlisted
// variables pass through with their values unchanged; with no run root
// nothing is removed; and the child's own output holds no variable's value.
// The probe reports names and booleans only, and so does this file: its
// assertions compare names and booleans, and a failed probe child raises the
// exit status and the names of the variables whose values its output held,
// never the output or a path, so no value can reach a failure message.
// The removal is asserted on process.env, which
// every spawn that passes an env (the suite's pattern) and
// `node:child_process` read: a `Bun.spawn` with no `env` option hands its
// child the process's startup environment, which no preload can change, so
// that child is not what this file measures.
// @reads: config/providers.default.json
import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const REPO_ROOT = path.join(import.meta.dir, '..', '..')
const PRELOAD = path.join(REPO_ROOT, 'scripts', 'test-preload.ts')
const PROBE = path.join(import.meta.dir, 'fixtures', 'preloadProbe', 'providerEnvProbe.test.ts')

// Names the two families remove whether or not any list knows them.
const PREFIXED = [
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_CUSTOM_HEADERS',
  'ANTHROPIC_FUTURE_SETTING',
  'OPENROUTER_API_KEY',
  'OPENROUTER_MANAGEMENT_KEY',
  'OPENROUTER_FUTURE_SETTING',
]
// Names removed exactly.
const EXACT = ['OPENAI_API_KEY', 'OPENAI_BASE_URL', 'KAWAI_CHAT_ENV', 'AGENTBOARD_CHAT_ENV']
// Exported with an empty value: an empty variable goes too.
const EMPTY_VALUED = ['ANTHROPIC_EMPTY', 'OPENROUTER_EMPTY']
// The transport variables the removal must leave alone.
const TRANSPORT = [
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'NO_PROXY',
  'NODE_TLS_REJECT_UNAUTHORIZED',
  'NODE_EXTRA_CA_CERTS',
]
// A near miss of every rule: unlisted, so each one passes through.
const NEAR_MISS = [
  'ANTHROPICX_BASE_URL',
  'OPENROUTERX_API_KEY',
  'OPENAI_API_KEY_OLD',
  'KAWAI_CHAT_ENV_BACKUP',
  'AGENTBOARD_CHAT_ENV_BACKUP',
]
// Every unlisted name exported with a synthetic value: each must pass through.
const SYNTHETIC_KEPT = [...TRANSPORT, ...NEAR_MISS, 'KAWAI_PRELOAD_PROBE_UNLISTED']
// The one name the shipped catalog declares outside the two families: the
// preload lists it by hand, and a catalog that drops it must drop that entry.
// Asserting it keeps the catalog read below from passing on an empty result.
const DECLARED_OUTSIDE_FAMILIES = 'CLAUDE_CODE_AUTO_COMPACT_WINDOW'

/**
 * Every env or credential variable name the shipped provider catalog
 * declares, by catalogParse.ts's fields: the keys of each `env` map (a
 * provider's and each of its models') and the variables `authTokenEnv`,
 * `balanceKeyEnv` and `headers` name.
 */
function catalogDeclaredNames(catalog: unknown): string[] {
  const names = new Set<string>()
  const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value)
  const visit = (node: unknown): void => {
    if (!isRecord(node)) return
    for (const [field, value] of Object.entries(node)) {
      // An `env` map declares its keys, `headers` the variables it binds,
      // and a credential field the one name it carries.
      const variables: unknown[] =
        field === 'env' ? (isRecord(value) ? Object.keys(value) : [])
          : field === 'headers' ? (isRecord(value) ? Object.values(value) : [])
            : field === 'authTokenEnv' || field === 'balanceKeyEnv' ? [value]
              : []
      for (const variable of variables) {
        if (typeof variable === 'string') names.add(variable)
      }
      if (variables.length === 0) visit(value)
    }
  }
  visit(catalog)
  return [...names].sort()
}

const CATALOG_NAMES = catalogDeclaredNames(
  JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'config', 'providers.default.json'), 'utf8'))
)
// Everything the run-root preload must remove.
const REMOVED = [...new Set([...PREFIXED, ...EMPTY_VALUED, ...EXACT, ...CATALOG_NAMES])].sort()

// A synthetic value per name: nothing real can appear in a child.
function synthetic(name: string): string {
  return name.includes('PROXY') || name.endsWith('_URL')
    ? `https://${name.toLowerCase()}.example.invalid`
    : `synthetic-${name}`
}

interface ProbeSnapshot {
  /** Candidate names present in the probe's environment. */
  seen: string[]
  /** Kept names whose value is the one this test passed in. */
  keptIntact: string[]
  /** The probe's own ANTHROPIC_BASE_URL assignment survived. */
  selfAssigned: boolean
  home: string | undefined
  claudeConfigDir: string | undefined
  codexHome: string | undefined
  logFile: string | undefined
  dbPath: string | undefined
  runRoot: string | null
}

interface ProbeRun {
  env: Record<string, string>
  /** Unlisted names and the exact value each must keep. */
  kept: Record<string, string>
  /** Every name the probe reports on: the removed and the kept. */
  candidates: string[]
}

/** What the child wrote to its output and error streams, when kept. */
interface ProbeOutput {
  output: string | null
}

interface ProbeOptions {
  /** Keep what the child wrote to its output and error streams. */
  keepOutput?: boolean
  /** The snapshot's path, in a directory the caller removes. */
  out?: string
}

/** The names in `env` whose non-empty value occurs in `text`, sorted. */
function namesIn(text: string, env: Record<string, string>): string[] {
  return Object.keys(env)
    .filter((name) => env[name] !== undefined && env[name] !== '' && text.includes(env[name]))
    .sort()
}

// The child's whole environment: an ordinary inherited PATH and TMPDIR, every
// removed name with a synthetic (or empty) value, and the kept names.
function probeRun(runRoot: string | null, out: string): ProbeRun {
  const kept: Record<string, string> = {}
  const env: Record<string, string> = { HOME: process.env.HOME ?? '/nonexistent' }
  for (const name of ['PATH', 'TMPDIR']) {
    const value = process.env[name]
    if (value === undefined) continue
    env[name] = value
    kept[name] = value
  }
  for (const name of REMOVED) env[name] = EMPTY_VALUED.includes(name) ? '' : synthetic(name)
  for (const name of SYNTHETIC_KEPT) {
    kept[name] = synthetic(name)
    env[name] = kept[name]
  }
  if (runRoot !== null) env.KAWAI_TEST_RUN_ROOT = runRoot
  env.PRELOAD_PROBE_OUT = out
  const candidates = [...REMOVED, ...Object.keys(kept)].sort()
  env.PRELOAD_PROBE_NAMES = JSON.stringify(candidates)
  env.PRELOAD_PROBE_KEPT = JSON.stringify(kept)
  return { env, kept, candidates }
}

type ProbeOutcome = ProbeRun & ProbeSnapshot & ProbeOutput

// The child's snapshot. A file that is missing or not JSON fails under a
// fixed message: its path and its text are values this test gave the child.
function readSnapshot(out: string): ProbeSnapshot {
  let text: string
  try {
    text = fs.readFileSync(out, 'utf8')
  } catch {
    throw new Error('the probe wrote no snapshot')
  }
  try {
    return JSON.parse(text) as ProbeSnapshot
  } catch {
    throw new Error('the probe snapshot is not JSON')
  }
}

// Runs the probe in a real `bun test --preload` child, like the runner, and
// reads its snapshot back; with `keepOutput` also keeps what the child wrote
// to its output and error streams. A child that exits nonzero raises an error
// built from the exit status and names only: the child's streams may hold a
// value this test gave it (a failed write names its path), so they are never
// repeated.
async function runProbe(runRoot: string | null, options: ProbeOptions = {}): Promise<ProbeOutcome> {
  const outDir = options.out === undefined ? fs.mkdtempSync(path.join(os.tmpdir(), 'preload-provider-env-')) : null
  try {
    const out = outDir === null ? options.out! : path.join(outDir, 'env.json')
    const run = probeRun(runRoot, out)
    const proc = Bun.spawn([process.execPath, 'test', '--preload', PRELOAD, PROBE], {
      stdout: 'pipe',
      stderr: 'pipe',
      cwd: REPO_ROOT,
      env: run.env,
    })
    const [exitCode, stdout, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ])
    if (exitCode !== 0) {
      const held = namesIn(stdout + stderr, run.env)
      throw new Error(
        `probe child exited ${exitCode}` +
          (held.length > 0 ? `; its output holds a value of: ${held.join(', ')}` : '')
      )
    }
    return { ...run, ...readSnapshot(out), output: options.keepOutput ? stdout + stderr : null }
  } finally {
    if (outDir !== null) fs.rmSync(outDir, { recursive: true, force: true })
  }
}

/**
 * Runs the probe so that its child fails and reports what the error raised in
 * its place holds: names and booleans only, so this too prints no value.
 * `snapshot write` puts a directory where the probe writes its snapshot, so
 * that write fails; `preload` gives the preload a file for a run root, so it
 * cannot make the per-file directory. Either way the child exits nonzero with
 * a value this test gave it on its error stream: `printed` names that variable.
 */
async function failureFacts(
  failing: 'snapshot write' | 'preload',
  printed: string
): Promise<unknown> {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'preload-provider-env-'))
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'preload-provider-root-'))
  try {
    const out = path.join(outDir, 'env.json')
    const runRoot = failing === 'preload' ? path.join(rootDir, 'not-a-directory') : rootDir
    if (failing === 'snapshot write') fs.mkdirSync(out)
    else fs.writeFileSync(runRoot, '')
    const { env } = probeRun(runRoot, out)
    const thrown: unknown = await runProbe(runRoot, { out }).then(
      () => null,
      (error: unknown) => error
    )
    const message = thrown instanceof Error ? thrown.message : ''
    // The exit status the message carries, when it carries one.
    const status = /^probe child exited ([1-9][0-9]*)(;|$)/.exec(message)?.[1] ?? null
    return {
      thrown: thrown instanceof Error,
      status,
      namesPrinted: message.includes(printed),
      holdsValues: namesIn(message, env),
    }
  } finally {
    for (const dir of [outDir, rootDir]) fs.rmSync(dir, { recursive: true, force: true })
  }
}

describe("scripts/test-preload.ts: the launching shell's provider variables", () => {
  // r1#9f8ea555d0d8 › A1, I3
  test('under a run root no provider variable reaches the test file, and a test that sets one keeps its own value', async () => {
    const runRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'preload-provider-root-'))
    try {
      const snap = await runProbe(runRoot)
      // The catalog read yielded the name the two families cannot catch.
      expect(CATALOG_NAMES).toContain(DECLARED_OUTSIDE_FAMILIES)
      expect(snap.seen.filter((name) => REMOVED.includes(name))).toEqual([])
      expect(snap.selfAssigned).toBe(true)
    } finally {
      fs.rmSync(runRoot, { recursive: true, force: true })
    }
  }, 30_000)

  // r1#9f8ea555d0d8 › I1
  test('under a run root the transport and other unlisted variables pass through unchanged, beside the five per-file paths', async () => {
    const runRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'preload-provider-root-'))
    try {
      const snap = await runProbe(runRoot)
      const kept = Object.keys(snap.kept).sort()
      expect([...snap.seen].sort()).toEqual(kept)
      expect([...snap.keptIntact].sort()).toEqual(kept)
      // The removal left the per-file directory and its five paths alone. Each
      // check is a boolean under a name, so a failure prints no path.
      const fileRoot = path.dirname(snap.home ?? '')
      const paths: Record<string, boolean> = {
        'HOME directly under the run root': path.dirname(fileRoot) === runRoot,
        'HOME in a file- directory': path.basename(fileRoot).startsWith('file-'),
        CLAUDE_CONFIG_DIR: snap.claudeConfigDir === path.join(fileRoot, 'claude'),
        CODEX_HOME: snap.codexHome === path.join(fileRoot, 'codex'),
        LOG_FILE: snap.logFile === path.join(fileRoot, 'kawai.log'),
        KAWAI_DB_PATH: snap.dbPath === path.join(fileRoot, 'kawai.db'),
        KAWAI_TEST_RUN_ROOT: snap.runRoot === runRoot,
      }
      expect(Object.keys(paths).filter((name) => !paths[name])).toEqual([])
    } finally {
      fs.rmSync(runRoot, { recursive: true, force: true })
    }
  }, 30_000)

  // r1#9f8ea555d0d8 › I3
  test('the removal prints no variable value to the test child', async () => {
    const runRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'preload-provider-root-'))
    try {
      const snap = await runProbe(runRoot, { keepOutput: true })
      // Every one of these values is synthetic, so a value that reaches the
      // child's output names its variable. An empty value is in any text, so
      // the empty-valued names are not looked for.
      const given = [...REMOVED, ...SYNTHETIC_KEPT]
      const printed = given.filter((name) => snap.env[name] !== '' && snap.output!.includes(snap.env[name]))
      expect(printed).toEqual([])
    } finally {
      fs.rmSync(runRoot, { recursive: true, force: true })
    }
  }, 30_000)

  // r1#9f8ea555d0d8 › I3
  test('a probe child that cannot write its snapshot raises an error with the exit status and no value given to the child', async () => {
    // The failed write names the snapshot's path on the child's error stream.
    expect(await failureFacts('snapshot write', 'PRELOAD_PROBE_OUT')).toEqual({
      thrown: true,
      status: '1',
      namesPrinted: true,
      holdsValues: [],
    })
  }, 30_000)

  // r1#9f8ea555d0d8 › I3
  test('a probe child whose preload fails raises an error with the exit status and no value given to the child', async () => {
    // The preload's own error names the run root on the child's error stream.
    expect(await failureFacts('preload', 'KAWAI_TEST_RUN_ROOT')).toEqual({
      thrown: true,
      status: '1',
      namesPrinted: true,
      holdsValues: [],
    })
  }, 30_000)

  // r1#9f8ea555d0d8 › I3
  test('an unreadable probe snapshot raises an error with no value given to the child', () => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'preload-provider-env-'))
    try {
      const out = path.join(outDir, 'env.json')
      const { env } = probeRun(null, out)
      // What reading the snapshot raised, as names and booleans: its message
      // is never printed.
      const facts = (fixedMessage: string): unknown => {
        let thrown: unknown
        try {
          readSnapshot(out)
        } catch (error) {
          thrown = error
        }
        const message = thrown instanceof Error ? thrown.message : ''
        return {
          thrown: thrown instanceof Error,
          fixedMessage: message === fixedMessage,
          holdsValues: namesIn(message, env),
        }
      }
      // Nothing at the path, then text that is not JSON and holds a value.
      const missing = facts('the probe wrote no snapshot')
      fs.writeFileSync(out, `not a snapshot: ${synthetic('OPENAI_API_KEY')} ${out}`)
      const garbage = facts('the probe snapshot is not JSON')
      expect({ missing, garbage }).toEqual({
        missing: { thrown: true, fixedMessage: true, holdsValues: [] },
        garbage: { thrown: true, fixedMessage: true, holdsValues: [] },
      })
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true })
    }
  })

  // r1#9f8ea555d0d8 › I2
  test('a bare bun test without a run root removes nothing', async () => {
    const snap = await runProbe(null)
    expect(snap.runRoot).toBeNull()
    expect([...snap.seen].sort()).toEqual(snap.candidates)
    const kept = Object.keys(snap.kept).sort()
    expect([...snap.keptIntact].sort()).toEqual(kept)
    expect(snap.home === snap.env.HOME).toBe(true)
    expect(snap.selfAssigned).toBe(true)
  }, 30_000)
})
