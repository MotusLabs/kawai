// Exercise retry visibility and reuse through the real check CLI, with the
// same stub steps the hook tests use. NR6 runs the real runner in PC2 (d).
import { afterEach, beforeEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { computeContentKey } from '../../src/server/checks/checkKey'
import { readRecord, recordsDir, writeRecord, type CaseProfile, type RecordRetry } from '../../src/server/checks/checkRecords'
import { createHookRepo, type HookRepo } from './helpers/hookRepo'

const A = 'src/a.test.ts'
const T = 'src/t.integration.test.ts'
const mainRetry: RecordRetry = { tier: 'main', file: A, failures: ['A1'] }
const mainLine = `check: retried main ${A} — first attempt: A1`
const tmuxLine = `check: retried real-tmux ${T} — first attempt: unknown`
const ALL_STEPS = ['step:lint', 'step:typecheck', 'step:test']
let fixture: HookRepo

beforeEach(() => { fixture = createHookRepo() })
afterEach(() => fixture.remove())

function seed(profile: CaseProfile, retries: RecordRetry[]): string {
  const { key, treeId, bunVersion, platform, arch } = computeContentKey({ cwd: fixture.repo })
  writeRecord(recordsDir(fixture.repo), {
    key, treeId, bun: bunVersion, platform, arch, steps: [],
    at: new Date().toISOString(), worktree: fixture.repo, caseProfile: profile, retries,
  })
  return key
}

interface ReuseRow {
  request: string[]
  profile: CaseProfile
  retries: RecordRetry[]
  outcome: 'run' | 'reuse'
}

const NR = {
  NR1: { request: ['--no-retry'], profile: 'reduced', retries: [mainRetry], outcome: 'run' },
  NR2: { request: ['--no-retry'], profile: 'reduced', retries: [], outcome: 'reuse' },
  NR3: { request: ['--no-retry', '--full-properties'], profile: 'full', retries: [], outcome: 'reuse' },
  NR4: { request: ['--no-retry', '--full-properties'], profile: 'full', retries: [mainRetry], outcome: 'run' },
  NR5: { request: [], profile: 'reduced', retries: [mainRetry], outcome: 'reuse' },
} satisfies Record<string, ReuseRow>

function checkReuse(row: ReuseRow): void {
  const key = seed(row.profile, row.retries)
  const { code, output } = fixture.check(row.request)
  expect(code, output).toBe(0)
  if (row.outcome === 'run') {
    expect(fixture.takeLog()).toEqual(ALL_STEPS)
    expect(output).toContain('pass recorded')
    expect(output).not.toContain('check: retried')
    expect(readRecord(recordsDir(fixture.repo), key)?.retries).toBeUndefined()
  } else {
    expect(fixture.takeLog()).toEqual([])
    expect(output).toContain('recorded pass')
    if (row.retries.length) expect(output).toContain(mainLine)
    else expect(output).not.toContain('check: retried')
  }
}

// @covers: dev-checks › `--no-retry` asks for a pass without retries › A retried pass does not answer `--no-retry`
test('NR1: no-retry replaces a retried pass with a fresh retry-free pass', () => checkReuse(NR.NR1))

// @covers: dev-checks › `--no-retry` asks for a pass without retries › A retry-free pass answers `--no-retry`
test('NR2: no-retry reuses a retry-free pass', () => checkReuse(NR.NR2))

test('NR3: no-retry with full-properties reuses a full retry-free pass', () => checkReuse(NR.NR3))
test('NR4: no-retry with full-properties runs again for a full pass with retries', () => checkReuse(NR.NR4))
test('NR5: the default request reuses a retried pass and prints its retry', () => checkReuse(NR.NR5))

// @covers: dev-checks › Checks and result facts show a pass's retries › A stored record with malformed retries
test('RC3: the check prints the unreadable-retries warning and runs every step', () => {
  const key = seed('reduced', [])
  const dir = recordsDir(fixture.repo)
  const recordPath = path.join(dir, `${key}.json`)
  const record = JSON.parse(fs.readFileSync(recordPath, 'utf8')) as Record<string, unknown>
  const retries = [{ tier: 'other', file: A, failures: ['A1'] }]
  fs.writeFileSync(recordPath, JSON.stringify({ ...record, retries }))
  const { code, output } = fixture.check()
  expect(code, output).toBe(0)
  expect(output).toContain("check: the record's retries are unreadable")
  expect(fixture.takeLog()).toEqual(ALL_STEPS)
  expect(readRecord(dir, key)).not.toBeNull()
  expect(readRecord(dir, key)?.retries).toBeUndefined()
}, 30_000)

test('RC4: a fresh and a reused pass print each tier in manifest order with unknown for empty failures', () => {
  const main = '0-parallel-x.junit.xml'
  const tmux = '1-real-tmux-x.junit.xml'
  const mainRerun = '2-main-rerun-x.junit.xml'
  const tmuxRerun = '3-real-tmux-rerun-x.junit.xml'
  const plan = {
    reports: [main, tmux, mainRerun, tmuxRerun],
    reruns: [
      { tier: 'main', file: A, report: mainRerun, replaces: main },
      { tier: 'real-tmux', file: T, report: tmuxRerun, replaces: tmux },
    ],
  }
  const junit = (outcome: string) => `<testsuites><testsuite><testcase name="A1" file="${A}">${outcome}</testcase></testsuite></testsuites>`
  fixture.write('stub.ts', `import fs from 'node:fs'
import path from 'node:path'
const name = process.argv[2]
fs.appendFileSync(path.join(process.env.HOOK_STUB_DIR, 'log'), 'step:' + name + '\\n')
if (name === 'test') {
  const dir = process.env.KAWAI_TEST_JUNIT_DIR
  fs.writeFileSync(path.join(dir, 'planned.json'), ${JSON.stringify(JSON.stringify(plan))})
  fs.writeFileSync(path.join(dir, '${main}'), ${JSON.stringify(junit('<failure/>'))})
  fs.writeFileSync(path.join(dir, '${mainRerun}'), ${JSON.stringify(junit(''))})
  fs.writeFileSync(path.join(dir, '${tmuxRerun}'), '<testsuites tests="0"/>')
}
`)
  const first = fixture.check()
  expect(first.code, first.output).toBe(0)
  expect(first.output.split('\n').filter((line) => line.startsWith('check: retried '))).toEqual([mainLine, tmuxLine])
  expect(fixture.takeLog()).toEqual(ALL_STEPS)
  const second = fixture.check()
  expect(second.code, second.output).toBe(0)
  expect(second.output).toContain('recorded pass')
  expect(second.output.split('\n').filter((line) => line.startsWith('check: retried '))).toEqual([mainLine, tmuxLine])
  expect(fixture.takeLog()).toEqual([])
}, 30_000)

test('EV3 through the CLI: a successful test step without a manifest exits 1 and records nothing', () => {
  fixture.write('stub.ts', 'process.exit(0)\n')
  const { code, output } = fixture.check()
  expect(code, output).toBe(1)
  expect(output).toContain('check: planned-report manifest missing')
  expect(fixture.records()).toEqual([])
}, 30_000)
