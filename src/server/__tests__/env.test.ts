// env.test.ts - Table E (E1–E8) verbatim and property PE for readEnv
// (rename-agentboard-to-kawai Decision 1). E9/E10 run beside their code
// (tmuxEnv, SessionManager fingerprint, paste child env).
import { describe, expect, test } from 'bun:test'
import { createEnvReader, envNames, legacyEnvWarning, readEnv } from '../env'
import { propertyCases } from './helpers/propertyCases'

type Cell = 'unset' | 'empty' | 'a' | 'b'
interface Row {
  id: string
  kawai: Cell
  legacy: Cell
  reads: number
  value: 'KAWAI' | 'AGENTBOARD' | undefined
  warnings: number
}

// design.md "Acceptance oracles" › E, verbatim. `a`/`b` are two different
// non-empty values; E3 uses `a` for both (equal), E4 `a`/`b` (different).
// E7 is listed twice (legacy unset, legacy empty); E8 repeats E2 and E6 with
// N≥2 reads.
const TABLE_E: Row[] = [
  { id: 'E1', kawai: 'a', legacy: 'unset', reads: 1, value: 'KAWAI', warnings: 0 },
  { id: 'E2', kawai: 'unset', legacy: 'a', reads: 1, value: 'AGENTBOARD', warnings: 1 },
  { id: 'E3', kawai: 'a', legacy: 'a', reads: 1, value: 'KAWAI', warnings: 0 },
  { id: 'E4', kawai: 'a', legacy: 'b', reads: 1, value: 'KAWAI', warnings: 0 },
  { id: 'E5', kawai: 'unset', legacy: 'unset', reads: 1, value: undefined, warnings: 0 },
  { id: 'E6', kawai: 'empty', legacy: 'a', reads: 1, value: 'AGENTBOARD', warnings: 1 },
  { id: 'E7 (legacy unset)', kawai: 'empty', legacy: 'unset', reads: 1, value: undefined, warnings: 0 },
  { id: 'E7 (legacy empty)', kawai: 'empty', legacy: 'empty', reads: 1, value: undefined, warnings: 0 },
  { id: 'E8 (as E2)', kawai: 'unset', legacy: 'a', reads: 3, value: 'AGENTBOARD', warnings: 1 },
  { id: 'E8 (as E6)', kawai: 'empty', legacy: 'b', reads: 5, value: 'AGENTBOARD', warnings: 1 },
]

const CELL_VALUE: Record<Cell, string | undefined> = { unset: undefined, empty: '', a: 'value-a', b: 'value-b' }

function envFor(row: Row): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {}
  const kawai = CELL_VALUE[row.kawai]
  const legacy = CELL_VALUE[row.legacy]
  if (kawai !== undefined) env.KAWAI_X = kawai
  if (legacy !== undefined) env.AGENTBOARD_X = legacy
  return env
}

describe('readEnv — table E', () => {
  // @covers: runtime-naming › Operator environment variables use the KAWAI_ prefix › New name configures the server
  // @covers: runtime-naming › Operator environment variables use the KAWAI_ prefix › New name wins over legacy name
  // @covers: runtime-naming › Legacy environment names log a deprecation warning › One warning per legacy variable
  test('table E rows E1-E8 hold verbatim', () => {
    for (const row of TABLE_E) {
      const env = envFor(row)
      const warnings: string[] = []
      const reader = createEnvReader({ env: () => env, warn: (m) => warnings.push(m) })
      for (let i = 0; i < row.reads; i++) {
        const got = reader.read('X')
        const want = row.value === 'KAWAI' ? env.KAWAI_X : row.value === 'AGENTBOARD' ? env.AGENTBOARD_X : undefined
        expect({ row: row.id, got }).toEqual({ row: row.id, got: want })
      }
      expect({ row: row.id, warnings: warnings.length }).toEqual({ row: row.id, warnings: row.warnings })
      for (const warning of warnings) {
        expect(warning).toBe('[kawai] AGENTBOARD_X is deprecated; use KAWAI_X')
        expect(warning).not.toContain('value-')
      }
    }
  })

  // @covers: runtime-naming › Operator environment variables use the KAWAI_ prefix › Legacy name still configures the server
  test('E2 through the process reader: the legacy value is used and warned once', () => {
    const name = `TEST_ONLY_${Date.now()}`
    const warnings: string[] = []
    const original = console.warn
    console.warn = (m: string) => { warnings.push(m) }
    try {
      const env = { [`AGENTBOARD_${name}`]: 'legacy-value' }
      expect(readEnv(name, env)).toBe('legacy-value')
      expect(readEnv(name, env)).toBe('legacy-value')
    } finally {
      console.warn = original
    }
    expect(warnings).toEqual([legacyEnvWarning(name)])
  })

  test('isSet sees an empty definition of either name without reading a value', () => {
    const reader = createEnvReader({ env: () => ({ AGENTBOARD_Y: '' }), warn: () => { throw new Error('no warning') } })
    expect(reader.isSet('Y')).toBe(true)
    expect(reader.isSet('Z')).toBe(false)
    expect(envNames('STATIC_DIR')).toEqual(['KAWAI_STATIC_DIR', 'AGENTBOARD_STATIC_DIR'])
  })
})

// The 37 suffixes of design.md "Current inventory at f52963d0".
const SUFFIXES = [
  'CHAT_ENV', 'PROJECT_DIR', 'STATIC_DIR', 'PREFER_WINDOW_NAME', 'TMUX_SET_CLIPBOARD', 'TMUX_SYNC',
  'PASTE_IMAGE_MAX_BYTES', 'CLAUDE_NO_FLICKER', 'CHAT_FIXTURE_HOLD_MS', 'CHAT_FIXTURE', 'WS_DEFLATE',
  'DB_PATH', 'REMOTE_HOSTS', 'REMOTE_POLL_MS', 'REMOTE_TIMEOUT_MS', 'REMOTE_STALE_MS', 'REMOTE_SSH_OPTS',
  'REMOTE_ALLOW_CONTROL', 'REMOTE_ALLOW_ATTACH', 'LOG_POLL_MS', 'LOG_POLL_MAX', 'RG_THREADS',
  'LOG_MATCH_WORKER', 'LOG_MATCH_PROFILE', 'LOG_WATCH_MODE', 'ENTER_REFRESH_MS', 'WORKING_GRACE_MS',
  'INACTIVE_MAX_AGE_HOURS', 'EXCLUDE_PROJECTS', 'SKIP_MATCHING_PATTERNS', 'TMUX_PID_FILE', 'HOST',
  'LOG_MATCH_YIELD_MS', 'TMUX_TIMEOUT_MS', 'TMUX_MUTATION_TIMEOUT_MS', 'SYSTEMD_UNIT', 'LAUNCHD_LABEL',
]

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function randomValue(rand: () => number, tag: string): string | undefined {
  const pick = rand()
  if (pick < 0.3) return undefined
  if (pick < 0.45) return ''
  const token = Math.floor(rand() * 1e9).toString(36)
  // Secret-shaped and unshaped sentinels.
  return rand() < 0.5 ? `sk-ant-${tag}-${token}` : `v${tag}${token}`
}

describe('readEnv — property PE', () => {
  const SEED = 0x4b415731
  const CASES = 200
  // @covers: runtime-naming › Legacy environment names log a deprecation warning › Secrets are not logged
  test('PE: first non-empty wins, one warning per legacy-sourced suffix, no value byte in any warning', () => {
    const rand = mulberry32(SEED)
    const runs = propertyCases(CASES)
    for (let c = 0; c < runs; c++) {
      const env: Record<string, string | undefined> = {}
      for (const suffix of SUFFIXES) {
        const next = randomValue(rand, `k${c}`)
        const legacy = randomValue(rand, `l${c}`)
        if (next !== undefined) env[`KAWAI_${suffix}`] = next
        if (legacy !== undefined) env[`AGENTBOARD_${suffix}`] = legacy
      }
      const warnings: string[] = []
      const reader = createEnvReader({ env: () => env, warn: (m) => warnings.push(m) })
      const legacySourced = new Set<string>()
      const reads = 1 + Math.floor(rand() * 80)
      for (let r = 0; r < reads; r++) {
        const suffix = SUFFIXES[Math.floor(rand() * SUFFIXES.length)]!
        const next = env[`KAWAI_${suffix}`]
        const legacy = env[`AGENTBOARD_${suffix}`]
        const want = next ? next : legacy ? legacy : undefined
        if (!next && legacy) legacySourced.add(suffix)
        expect({ c, suffix, got: reader.read(suffix) }).toEqual({ c, suffix, got: want })
      }
      expect({ c, warnings: warnings.length }).toEqual({ c, warnings: legacySourced.size })
      const values = Object.values(env).filter((v): v is string => !!v)
      for (const warning of warnings) {
        for (const value of values) expect(warning.includes(value)).toBe(false)
      }
    }
  })
})
