// @reads: src/**/*.ts, src/**/*.tsx, playwright.config.ts, scripts/test-preload.ts, scripts/e2e-fixture-specs.ts, .github/workflows/ci.yml
// envReadGuard.test.ts - Acceptance A2 of rename-agentboard-to-kawai: no
// non-test `src/` file reads or names an `AGENTBOARD_*` variable in code
// except `src/server/env.ts` (strippers and fingerprints spell both names
// through `envNames`), and the test/CI harnesses set only `KAWAI_*` names.
import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dir, '../../..')
const ALLOWED = new Set(['src/server/env.ts'])

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue
      walk(full, out)
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      out.push(path.relative(ROOT, full))
    }
  }
  return out
}

/** A code use of a legacy name: an env property read or a quoted name. */
const LEGACY_CODE_USE = /env(\.|\[\s*['"`])AGENTBOARD_[A-Z]|['"`]AGENTBOARD_[A-Z]/

function legacyEnvUses(file: string, content: string): string[] {
  return content
    .split('\n')
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => LEGACY_CODE_USE.test(line))
    .map(({ index }) => `${file}:${index + 1}`)
}

/** An assignment of a legacy name: `AGENTBOARD_X=`, `AGENTBOARD_X:` (object key), or `env.AGENTBOARD_X =`. */
const LEGACY_ASSIGNMENT = /\bAGENTBOARD_[A-Z_]+\s*(=|:)(?!=)/

describe('A2: legacy env names are read only through env.ts', () => {
  test('no non-test src file reads an AGENTBOARD_ name outside env.ts', () => {
    const hits = walk(path.join(ROOT, 'src'))
      .filter((file) => !ALLOWED.has(file))
      .flatMap((file) => legacyEnvUses(file, fs.readFileSync(path.join(ROOT, file), 'utf8')))
    expect(hits).toEqual([])
  })

  test('the harnesses set only KAWAI_ names', () => {
    const harnesses = ['playwright.config.ts', 'scripts/test-preload.ts', 'scripts/e2e-fixture-specs.ts', '.github/workflows/ci.yml']
    const hits = harnesses.flatMap((file) =>
      fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n')
        .map((line, index) => ({ line, index }))
        .filter(({ line }) => LEGACY_ASSIGNMENT.test(line) || /process\.env\.AGENTBOARD_/.test(line))
        .map(({ index }) => `${file}:${index + 1}`))
    expect(hits).toEqual([])
  })

  test('negative control: the scanner flags each read spelling', () => {
    expect(legacyEnvUses('x.ts', "const a = process.env.AGENTBOARD_X")).toEqual(['x.ts:1'])
    expect(legacyEnvUses('x.ts', "const a = env['AGENTBOARD_X']")).toEqual(['x.ts:1'])
    expect(legacyEnvUses('x.ts', "if (name === 'AGENTBOARD_STATIC_DIR')")).toEqual(['x.ts:1'])
    expect(legacyEnvUses('x.ts', '// AGENTBOARD_X is deprecated')).toEqual([])
    expect(LEGACY_ASSIGNMENT.test('NODE_ENV=development AGENTBOARD_CHAT_FIXTURE=1')).toBe(true)
    expect(LEGACY_ASSIGNMENT.test("  AGENTBOARD_DB_PATH: join(root, 'x')")).toBe(true)
  })
})
