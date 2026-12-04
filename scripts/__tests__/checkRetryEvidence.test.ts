// Table EV and RTU of test-runner-main-batch-retry D5 through runCheck.
// A passing test-step double leaves its manifest and JUnit reports in the
// directory allocated by the real check. The check decides what to record.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readRecord, recordsDir, type RecordRetry } from '../../src/server/checks/checkRecords'
import { computeContentKey } from '../../src/server/checks/checkKey'
import { readTestList } from '../../src/server/checks/testLists'
import { cleanGitEnv, runGit } from '../../src/server/git/gitCommand'
import { runCheck } from '../lib/checkRun'
import { PLANNED_REPORTS_NAME, writePlannedReports, type PlannedRerun } from '../lib/junitReports'

const A = 'src/a.test.ts'
const B = 'src/b.test.ts'
const T = 'src/t.integration.test.ts'
const MAIN = '0-parallel-x.junit.xml'
const TMUX = '8-real-tmux-x.junit.xml'
const MAIN_RERUN = '9-main-rerun-x.junit.xml'
const TMUX_RERUN = '10-real-tmux-rerun-x.junit.xml'
const a: PlannedRerun = { tier: 'main', file: A, report: MAIN_RERUN, replaces: MAIN }
const t: PlannedRerun = { tier: 'real-tmux', file: T, report: TMUX_RERUN, replaces: TMUX }

function report(...cases: Array<[file: string, title: string, status?: 'failed' | 'skipped']>): string {
  const failures = cases.filter((entry) => entry[2] === 'failed').length
  const skipped = cases.filter((entry) => entry[2] === 'skipped').length
  const suites = cases.map(([file, title, status]) => {
    const outcome = status === 'failed' ? '<failure/>' : status === 'skipped' ? '<skipped/>' : ''
    return `<testsuite file="./${file}"><testcase file="./${file}" name="${title}">${outcome}</testcase></testsuite>`
  })
  return `<testsuites tests="${cases.length}" failures="${failures}" skipped="${skipped}">${suites.join('')}</testsuites>`
}

const first = report([A, 'A1', 'failed'], [A, 'A2', 'skipped'], [B, 'B1'])
const rerun = report([A, 'A2', 'skipped'], [A, 'A1'])
const tmuxFirst = report([T, 'T1', 'failed'])
const tmuxRerun = report([T, 'T1'])
const retriedA: RecordRetry = { tier: 'main', file: A, failures: ['A1'] }
const retriedT: RecordRetry = { tier: 'real-tmux', file: T, failures: ['T1'] }
const unknownT: RecordRetry = { tier: 'real-tmux', file: T, failures: [] }

interface EvidenceRow {
  reports: Record<string, string | null>
  reruns?: PlannedRerun[]
  alter?: (dir: string) => void
  retries?: RecordRetry[]
  hasList?: boolean
  error?: string
}

const paired = { [MAIN]: first, [MAIN_RERUN]: rerun, [TMUX]: tmuxFirst, [TMUX_RERUN]: tmuxRerun }
const orphan = '11-main-rerun-x.junit.xml'
const EV = {
  EV1: { reports: { [MAIN]: report([A, 'A1']) }, hasList: true },
  EV2: { reports: paired, reruns: [a, t], retries: [retriedA, retriedT], hasList: true },
  EV3: { reports: {}, alter: (dir) => fs.unlinkSync(path.join(dir, PLANNED_REPORTS_NAME)), error: 'manifest missing' },
  EV5: {
    reports: { [MAIN]: report([A, 'A1']) },
    alter: (dir) => fs.writeFileSync(path.join(dir, orphan), rerun), error: `unplanned JUnit report ${orphan}`,
  },
  EV6: {
    reports: { [MAIN]: first, [MAIN_RERUN]: null }, reruns: [a],
    error: `planned JUnit report missing or unreadable: ${MAIN_RERUN}`,
  },
  EV7: { reports: { [MAIN]: report([A, 'A1']), [MAIN_RERUN]: report([A, 'A1']) }, reruns: [a], error: 'no first-attempt failure' },
  EV8: { reports: { [MAIN]: null }, error: MAIN },
  EV9: { reports: {}, hasList: false },
  EV13: { reports: paired, reruns: [a, t], retries: [retriedA, retriedT], hasList: true },
  EV14: {
    reports: { [MAIN]: report([A, 'A1', 'failed'], [A, 'A2', 'skipped'], [B, 'B1', 'failed']), [MAIN_RERUN]: rerun },
    reruns: [a], error: `failed main file ${B} has no rerun entry`,
  },
  RTU1: { reports: { [TMUX]: null, [TMUX_RERUN]: report() }, reruns: [t], retries: [unknownT], hasList: false },
  RTU2: { reports: { ...paired, [TMUX]: null, [TMUX_RERUN]: report() }, reruns: [a, t], retries: [retriedA, unknownT], hasList: false },
} satisfies Record<string, EvidenceRow>

let repo: string

beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-retry-evidence-'))
  const result = runGit(['init', '-q'], { cwd: repo, env: cleanGitEnv() })
  if (!result.ok) throw new Error(result.stderr)
  fs.writeFileSync(path.join(repo, 'README.md'), 'fixture\n')
})

afterEach(() => fs.rmSync(repo, { recursive: true, force: true }))

async function checkRow(row: EvidenceRow) {
  const command = ['stub', 'test']
  const outcome = await runCheck({
    cwd: repo,
    force: true, // Each subcase must exercise its own artifacts.
    steps: [{ name: 'test', command }],
    env: { PATH: process.env.PATH },
    spawn: async (request) => {
      expect(request.command).toEqual(command)
      expect(request.cwd).toBe(repo)
      const dir = request.env.KAWAI_TEST_JUNIT_DIR!
      writePlannedReports(dir, Object.keys(row.reports), row.reruns)
      for (const [name, xml] of Object.entries(row.reports)) {
        if (xml !== null) fs.writeFileSync(path.join(dir, name), xml)
      }
      row.alter?.(dir)
      return 0
    },
  })
  const dir = recordsDir(repo)
  const record = readRecord(dir, computeContentKey({ cwd: repo }).key)
  if (row.error !== undefined) {
    expect(outcome).toMatchObject({ kind: 'failed', step: 'test', exitCode: 1 })
    expect(outcome.kind === 'failed' && outcome.detail).toContain(row.error)
    expect(record).toBeNull()
    expect(fs.existsSync(dir)).toBe(false)
    return null
  }
  expect(outcome).toMatchObject({ kind: 'passed', recorded: true })
  expect(record).not.toBeNull()
  expect(record?.retries).toEqual(row.retries)
  expect(record?.tests !== undefined).toBe(row.hasList)
  return record ? readTestList(dir, record) : null
}

test('EV1: valid manifest and every report present records without retries', async () => {
  await checkRow(EV.EV1)
})

// @covers: dev-checks › A check takes a pass's retries from the planned-report manifest › A pass with retries
test('EV2: a main rerun followed by a real-tmux rerun records both tiers and first failures', async () => {
  const list = await checkRow(EV.EV2)
  expect(list).toEqual([
    { file: A, path: '', name: 'A1', status: 'passed' },
    { file: A, path: '', name: 'A2', status: 'skipped' },
    { file: B, path: '', name: 'B1', status: 'passed' },
    { file: T, path: '', name: 'T1', status: 'passed' },
  ])
})

// @covers: dev-checks › A check takes a pass's retries from the planned-report manifest › A manifest that vanished
test('EV3: a manifest missing after a passing step fails the check and names the cause', async () => {
  await checkRow(EV.EV3)
})

test('EV4: an unreadable or malformed manifest leaves no record', async () => {
  await checkRow({
    reports: {}, error: 'manifest unreadable', alter: (dir) => {
      const manifest = path.join(dir, PLANNED_REPORTS_NAME)
      fs.unlinkSync(manifest)
      fs.mkdirSync(manifest)
    },
  })
  if (process.getuid && process.getuid() !== 0) {
    await checkRow({ reports: {}, error: 'manifest unreadable', alter: (dir) => {
      fs.chmodSync(path.join(dir, PLANNED_REPORTS_NAME), 0o000)
    } })
  }
  const reports = [MAIN, MAIN_RERUN, TMUX_RERUN]
  for (const reruns of [
    [{ file: A, report: MAIN_RERUN, replaces: MAIN }],
    [{ ...a, tier: 'other' }],
    [{ tier: 'main', report: MAIN_RERUN, replaces: MAIN }],
    [a, { ...a, report: TMUX_RERUN }],
    [a, { ...a, file: B }],
  ]) {
    await checkRow({ reports: {}, error: 'manifest malformed', alter: (dir) => {
      fs.writeFileSync(path.join(dir, PLANNED_REPORTS_NAME), JSON.stringify({ reports, reruns }))
    } })
  }
})

// @covers: dev-checks › A check takes a pass's retries from the planned-report manifest › An unplanned rerun report
test('EV5: a rerun stripped from the manifest is named as unplanned', async () => {
  await checkRow(EV.EV5)
})

test('EV6: a planned rerun needs its own readable report and a main retry needs its first report', async () => {
  await checkRow(EV.EV6)
  await checkRow({ ...EV.EV6, reports: { [MAIN]: first, [MAIN_RERUN]: '<testsuites>' } })
  await checkRow({
    reports: { [MAIN]: null, [MAIN_RERUN]: rerun }, reruns: [a],
    error: `planned JUnit report missing or unreadable: ${MAIN}`,
  })
})

// @covers: dev-checks › A check takes a pass's retries from the planned-report manifest › A main retry with no first-attempt failure
test('EV7: a main rerun needs a failed case in its file in the replaced report', async () => {
  await checkRow(EV.EV7)
})

test('EV8: a missing main-batch report fails the check', async () => {
  await checkRow(EV.EV8)
})

// @covers: dev-checks › A check takes a pass's retries from the planned-report manifest › A test step with an empty manifest
test('EV9: a stub test step with an empty manifest records without a list or retries', async () => {
  await checkRow(EV.EV9)
})

test('EV11: without a report directory the failed test step gets retries off', async () => {
  const command = ['stub', 'test']
  const seen: string[][] = []
  const outcome = await runCheck({
    cwd: repo, steps: [{ name: 'test', command }], junit: null,
    env: { PATH: process.env.PATH, KAWAI_TEST_JUNIT_DIR: '/foreign' },
    spawn: async ({ command, env }) => {
      expect(env.KAWAI_TEST_NO_RETRY).toBe('1')
      expect(env.KAWAI_TEST_JUNIT_DIR).toBeUndefined()
      seen.push(command)
      return 1
    },
  })
  expect(seen).toEqual([command])
  expect(outcome).toEqual({ kind: 'failed', step: 'test', exitCode: 1 })
  expect(fs.existsSync(recordsDir(repo))).toBe(false)
})

test('EV12: a failed or different main per-file rerun cannot certify the pass', async () => {
  for (const xml of [
    report([A, 'A1', 'failed'], [A, 'A2', 'skipped']),
    report([A, 'A2', 'skipped']),
    report([A, 'A1'], [A, 'A2']),
    report([A, 'A1'], [A, 'A2', 'skipped'], [B, 'B1']),
  ]) {
    await checkRow({ reports: { [MAIN]: first, [MAIN_RERUN]: xml }, reruns: [a], error: 'C-h' })
  }
})

test('EV13: main report index 9 then real-tmux index 10 stay in manifest order', async () => {
  await checkRow(EV.EV13)
})

// @covers: dev-checks › A check takes a pass's retries from the planned-report manifest › A failed main file with no rerun entry
test('EV14: a passing rerun for A cannot certify the failed main file B', async () => {
  await checkRow(EV.EV14)
  await checkRow({ reports: { [MAIN]: first }, error: `failed main file ${A} has no rerun entry` })
})

// @covers: dev-checks › A recorded pass names its retries and case profile › A real-tmux retry with no first report
test('RTU1: a reportless real-tmux retry takes its file from the entry even with zero cases', async () => {
  await checkRow(EV.RTU1)
  await checkRow({ ...EV.RTU1, reports: { [TMUX]: '<testsuites>', [TMUX_RERUN]: report() } })
})

// @covers: dev-checks › A check takes a pass's retries from the planned-report manifest › A main retry beside a reportless real-tmux retry
test('RTU2: an exact main rerun beside a reportless real-tmux retry records both without a list', async () => {
  await checkRow(EV.RTU2)
})
