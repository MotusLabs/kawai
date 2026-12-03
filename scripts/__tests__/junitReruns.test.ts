// junitReruns.test.ts - A retried real-tmux file in the test list
// (check-time-optimization D2/D3, task 3.3): the rerun's report joins the
// planned-report manifest before the rerun starts and stands for the file
// in the merge, replacing the first attempt's failing report; the failing
// tests a report names, for the retry message and the record.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  PLANNED_REPORTS_NAME,
  appendPlannedRerun,
  mergeJUnitReports,
  readJUnitFailures,
  readPlan,
  writePlannedReports,
} from '../lib/junitReports'
import { planBatches, rerunBatch } from '../planBatches'

let dir: string

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-junit-reruns-')))
})
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

const MAIN = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1">
  <testsuite name="src/main.test.ts" file="./src/main.test.ts">
    <testcase name="main passes" time="0.001"/>
  </testsuite>
</testsuites>`

const FIRST_ATTEMPT = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="2">
  <testsuite name="src/tmux.integration.test.ts" file="./src/tmux.integration.test.ts">
    <testsuite name="attach" line="3">
      <testcase name="orders output" time="10.0"><failure type="AssertionError" message="timed out"/></testcase>
      <testcase name="reconnects" time="1.0"/>
    </testsuite>
  </testsuite>
</testsuites>`

const RERUN = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="2">
  <testsuite name="src/tmux.integration.test.ts" file="./src/tmux.integration.test.ts">
    <testsuite name="attach" line="3">
      <testcase name="orders output" time="2.0"/>
      <testcase name="reconnects" time="1.0"/>
    </testsuite>
  </testsuite>
</testsuites>`

function report(name: string, xml: string): void {
  fs.writeFileSync(path.join(dir, name), xml)
}

describe('a retried file in the merge', () => {
  test('the rerun report replaces the failed first report: the pass, once, no duplicate entries', () => {
    writePlannedReports(dir, ['0-parallel-a.junit.xml', '1-real-tmux-a.junit.xml'])
    report('0-parallel-a.junit.xml', MAIN)
    report('1-real-tmux-a.junit.xml', FIRST_ATTEMPT)
    appendPlannedRerun(dir, { tier: 'real-tmux', file: 'src/tmux.integration.test.ts', report: '2-real-tmux-rerun-a.junit.xml', replaces: '1-real-tmux-a.junit.xml' })
    report('2-real-tmux-rerun-a.junit.xml', RERUN)
    const entries = mergeJUnitReports(dir)
    expect(entries?.map((entry) => [entry.file, entry.path, entry.name, entry.status])).toEqual([
      ['src/main.test.ts', '', 'main passes', 'passed'],
      ['src/tmux.integration.test.ts', 'attach', 'orders output', 'passed'],
      ['src/tmux.integration.test.ts', 'attach', 'reconnects', 'passed'],
    ])
  })

  test('without the rerun in the plan, the failing first report leaves no list', () => {
    writePlannedReports(dir, ['0-parallel-a.junit.xml', '1-real-tmux-a.junit.xml'])
    report('0-parallel-a.junit.xml', MAIN)
    report('1-real-tmux-a.junit.xml', FIRST_ATTEMPT)
    expect(mergeJUnitReports(dir)).toBeNull()
  })

  test('a planned rerun whose report never landed leaves no list', () => {
    writePlannedReports(dir, ['0-parallel-a.junit.xml', '1-real-tmux-a.junit.xml'])
    report('0-parallel-a.junit.xml', MAIN)
    report('1-real-tmux-a.junit.xml', FIRST_ATTEMPT)
    appendPlannedRerun(dir, { tier: 'real-tmux', file: 'src/tmux.integration.test.ts', report: '2-real-tmux-rerun-a.junit.xml', replaces: '1-real-tmux-a.junit.xml' })
    expect(mergeJUnitReports(dir)).toBeNull()
  })

  test('the plan fails closed on a rerun that replaces an unplanned, a reused, or its own report, or names no tier or file', () => {
    const write = (reruns: unknown) =>
      fs.writeFileSync(
        path.join(dir, PLANNED_REPORTS_NAME),
        JSON.stringify({ reports: ['1-a.junit.xml', '2-b.junit.xml', '3-c.junit.xml'], reruns })
      )
    const tmux = (report: string, replaces: string, file = 'src/t.test.ts') => ({ tier: 'real-tmux', file, report, replaces })
    write([tmux('2-b.junit.xml', '9-x.junit.xml')])
    expect(readPlan(dir)).toBeNull()
    write([tmux('2-b.junit.xml', '2-b.junit.xml')])
    expect(readPlan(dir)).toBeNull()
    write([tmux('2-b.junit.xml', '1-a.junit.xml'), tmux('3-c.junit.xml', '1-a.junit.xml', 'src/u.test.ts')])
    expect(readPlan(dir)).toBeNull()
    write('not a list')
    expect(readPlan(dir)).toBeNull()
    // EV4: no tier, an unknown tier, no file; one tier and file twice.
    write([{ file: 'src/t.test.ts', report: '2-b.junit.xml', replaces: '1-a.junit.xml' }])
    expect(readPlan(dir)).toBeNull()
    write([{ ...tmux('2-b.junit.xml', '1-a.junit.xml'), tier: 'other' }])
    expect(readPlan(dir)).toBeNull()
    write([{ tier: 'main', report: '2-b.junit.xml', replaces: '1-a.junit.xml' }])
    expect(readPlan(dir)).toBeNull()
    write([
      { tier: 'main', file: 'src/a.test.ts', report: '2-b.junit.xml', replaces: '1-a.junit.xml' },
      { tier: 'main', file: 'src/a.test.ts', report: '3-c.junit.xml', replaces: '1-a.junit.xml' },
    ])
    expect(readPlan(dir)).toBeNull()
    write([tmux('2-b.junit.xml', '1-a.junit.xml')])
    expect(readPlan(dir)).toEqual({
      reports: ['1-a.junit.xml', '2-b.junit.xml', '3-c.junit.xml'],
      reruns: [tmux('2-b.junit.xml', '1-a.junit.xml')],
    })
    // RC8: two main reruns of different files may replace the one main report.
    const twoMain = [
      { tier: 'main', file: 'src/a.test.ts', report: '2-b.junit.xml', replaces: '1-a.junit.xml' },
      { tier: 'main', file: 'src/b.test.ts', report: '3-c.junit.xml', replaces: '1-a.junit.xml' },
    ]
    write(twoMain)
    expect(readPlan(dir)?.reruns).toEqual(twoMain as never)
  })

  test('appending to an unreadable plan throws and writes nothing', () => {
    expect(() => appendPlannedRerun(dir, { tier: 'real-tmux', file: 'src/t.test.ts', report: '2-b.junit.xml', replaces: '1-a.junit.xml' })).toThrow(
      'unreadable'
    )
    expect(fs.existsSync(path.join(dir, PLANNED_REPORTS_NAME))).toBe(false)
  })

  test('EV13: reruns stay in append order, never sorted (index 9 before index 10)', () => {
    writePlannedReports(dir, ['0-parallel-x.junit.xml', '8-real-tmux-x.junit.xml'])
    appendPlannedRerun(dir, { tier: 'main', file: 'src/a.test.ts', report: '9-main-rerun-x.junit.xml', replaces: '0-parallel-x.junit.xml' })
    appendPlannedRerun(dir, { tier: 'real-tmux', file: 'src/t.test.ts', report: '10-real-tmux-rerun-x.junit.xml', replaces: '8-real-tmux-x.junit.xml' })
    expect(readPlan(dir)?.reruns.map((rerun) => rerun.report)).toEqual(['9-main-rerun-x.junit.xml', '10-real-tmux-rerun-x.junit.xml'])
  })
})

describe('readJUnitFailures', () => {
  test('names each failing test with its describe chain; a passing report names none', () => {
    report('first.junit.xml', FIRST_ATTEMPT)
    report('rerun.junit.xml', RERUN)
    expect(readJUnitFailures(path.join(dir, 'first.junit.xml'))).toEqual(['attach > orders output'])
    expect(readJUnitFailures(path.join(dir, 'rerun.junit.xml'))).toEqual([])
  })

  test('an error child counts, a missing report is null', () => {
    report(
      'error.junit.xml',
      '<testsuites><testsuite name="f" file="f.test.ts"><testcase name="boom"><error message="x"/></testcase></testsuite></testsuites>'
    )
    expect(readJUnitFailures(path.join(dir, 'error.junit.xml'))).toEqual(['boom'])
    expect(readJUnitFailures(path.join(dir, 'absent.junit.xml'))).toBeNull()
  })
})

describe('rerunBatch', () => {
  test('keeps the command, swaps the first report for its own, and plans it only when asked', () => {
    const [main, tmux] = planBatches({
      workers: 2,
      mainFiles: ['src/a.test.ts'],
      serialFiles: ['src/server/__tests__/integration.test.ts'],
      passthrough: [],
      skipRealTmux: false,
      junitReportDir: dir,
    })
    expect(main!.kind).toBe('parallel')
    const rerun = rerunBatch(tmux!, path.join(dir, '5-real-tmux-rerun-x.junit.xml'), true)
    expect(rerun.label).toBe('real-tmux rerun: src/server/__tests__/integration.test.ts')
    expect(rerun.cmd.filter((arg) => arg.startsWith('--reporter-outfile='))).toEqual([
      `--reporter-outfile=${path.join(dir, '5-real-tmux-rerun-x.junit.xml')}`,
    ])
    expect(rerun.cmd.filter((arg) => !arg.startsWith('--reporter'))).toEqual(
      tmux!.cmd.filter((arg) => !arg.startsWith('--reporter'))
    )
    expect(rerun.report).toBe('5-real-tmux-rerun-x.junit.xml')
    expect(rerunBatch(tmux!, path.join(dir, 'p.junit.xml'), false).report).toBeUndefined()
  })

  test('outside a check, real-tmux batches report privately and stay off the manifest', () => {
    const batches = planBatches({
      workers: 2,
      mainFiles: ['src/a.test.ts'],
      serialFiles: ['src/server/__tests__/integration.test.ts'],
      passthrough: [],
      skipRealTmux: false,
      privateReportDir: dir,
    })
    // test-runner-main-batch-retry 1.4: the main batch reports privately too.
    expect(path.dirname(batches[0]!.reportPath!)).toBe(dir)
    expect(batches[0]!.report).toBeUndefined()
    expect(batches[1]!.report).toBeUndefined()
    expect(path.dirname(batches[1]!.reportPath!)).toBe(dir)
    // A caller's own reporter wins: no private report either.
    const own = planBatches({
      workers: 2,
      mainFiles: [],
      serialFiles: ['src/server/__tests__/integration.test.ts'],
      passthrough: ['--reporter=junit', '--reporter-outfile=/elsewhere.xml'],
      skipRealTmux: false,
      privateReportDir: dir,
    })
    expect(own[0]!.reportPath).toBeUndefined()
  })
})

const MAIN_WITH_FAILURE = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="4" failures="2">
  <testsuite name="src/a.test.ts" file="./src/a.test.ts">
    <testcase name="a1" file="./src/a.test.ts"><failure type="Error" message="x"/></testcase>
    <testcase name="a2" file="./src/a.test.ts"/>
  </testsuite>
  <testsuite name="src/b.test.ts" file="./src/b.test.ts">
    <testcase name="b1" file="./src/b.test.ts"><failure type="Error" message="x"/></testcase>
  </testsuite>
  <testsuite name="src/c.test.ts" file="./src/c.test.ts">
    <testcase name="c1" file="./src/c.test.ts"/>
  </testsuite>
</testsuites>`

const rerunOf = (file: string, names: string[]) => `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="${names.length}" failures="0">
  <testsuite name="${file}" file="./${file}">
${names.map((name) => `    <testcase name="${name}" file="./${file}"/>`).join('\n')}
  </testsuite>
</testsuites>`

describe('a main rerun in the merge (test-runner-main-batch-retry D5)', () => {
  const mainEntry = (file: string, report: string) => ({ tier: 'main' as const, file, report, replaces: '0-parallel-x.junit.xml' })

  test('RC8: two main reruns replace only their own files\' cases of the one main report', () => {
    writePlannedReports(dir, ['0-parallel-x.junit.xml'])
    report('0-parallel-x.junit.xml', MAIN_WITH_FAILURE)
    appendPlannedRerun(dir, mainEntry('src/a.test.ts', '1-main-rerun-x.junit.xml'))
    report('1-main-rerun-x.junit.xml', rerunOf('src/a.test.ts', ['a1', 'a2']))
    appendPlannedRerun(dir, mainEntry('src/b.test.ts', '2-main-rerun-x.junit.xml'))
    report('2-main-rerun-x.junit.xml', rerunOf('src/b.test.ts', ['b1']))
    expect(mergeJUnitReports(dir)?.map((entry) => [entry.file, entry.name, entry.status])).toEqual([
      ['src/a.test.ts', 'a1', 'passed'],
      ['src/a.test.ts', 'a2', 'passed'],
      ['src/b.test.ts', 'b1', 'passed'],
      ['src/c.test.ts', 'c1', 'passed'],
    ])
  })

  test('RC9: a main replacement while another file\'s failure remains leaves no list', () => {
    writePlannedReports(dir, ['0-parallel-x.junit.xml'])
    report('0-parallel-x.junit.xml', MAIN_WITH_FAILURE)
    appendPlannedRerun(dir, mainEntry('src/a.test.ts', '1-main-rerun-x.junit.xml'))
    report('1-main-rerun-x.junit.xml', rerunOf('src/a.test.ts', ['a1', 'a2']))
    expect(mergeJUnitReports(dir)).toBeNull()
  })
})
