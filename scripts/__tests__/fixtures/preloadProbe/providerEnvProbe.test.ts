// providerEnvProbe.test.ts — preload probe fixture: a child `bun test`
// spawned by testPreloadProviderEnv.test.ts runs this file with the real
// scripts/test-preload.ts preloaded, and it records which candidate
// variables this process sees, which kept values are the ones the test
// passed in, and whether an assignment of its own survives. Names and
// booleans only: no variable's value is written or printed. The runner never
// collects it: the unit globs do not recurse into fixtures/.
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'bun:test'

// The snapshot the parent test reads back: names and booleans only, with
// the five runner-provided paths.
interface ProviderEnvSnapshot {
  /** Candidate names present in this process's environment. */
  seen: string[]
  /** Names in PRELOAD_PROBE_KEPT whose value is the one the test passed in. */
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

// The value the probe assigns itself, after the preload ran.
const SELF_SET_VALUE = 'https://self-set.example.invalid'

test('records the candidate variables the preload left in place', () => {
  const out = process.env.PRELOAD_PROBE_OUT
  expect(out).toBeTruthy()
  const candidates = JSON.parse(process.env.PRELOAD_PROBE_NAMES ?? '[]') as string[]
  const kept = JSON.parse(process.env.PRELOAD_PROBE_KEPT ?? '{}') as Record<string, string>
  const present = (names: readonly string[]): string[] => names.filter((name) => process.env[name] !== undefined)
  const snapshot: ProviderEnvSnapshot = {
    seen: present(candidates),
    keptIntact: present(Object.keys(kept)).filter((name) => process.env[name] === kept[name]),
    selfAssigned: false,
    home: process.env.HOME,
    claudeConfigDir: process.env.CLAUDE_CONFIG_DIR,
    codexHome: process.env.CODEX_HOME,
    logFile: process.env.LOG_FILE,
    dbPath: process.env.AGENTBOARD_DB_PATH,
    runRoot: process.env.KAWAI_TEST_RUN_ROOT ?? null,
  }
  // A test may set a removed variable itself and keeps its own value.
  process.env.ANTHROPIC_BASE_URL = SELF_SET_VALUE
  snapshot.selfAssigned = process.env.ANTHROPIC_BASE_URL === SELF_SET_VALUE
  fs.mkdirSync(path.dirname(out!), { recursive: true })
  fs.writeFileSync(out!, JSON.stringify(snapshot))
})
