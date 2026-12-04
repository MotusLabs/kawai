// attemptOutcome.test.ts - Tables OC and OR of test-runner-main-batch-retry
// design.md (D3), verbatim: the outcome function over a first attempt
// (scheduled files A and B unless a row says otherwise) and over a rerun of
// file A whose first attempt was A1 failed, A2 passed, A3 skipped, A4 todo.
// Each row asserts the first failing condition, or the failing set. Reports
// are built in Bun 1.4.5's encoding (skip `<skipped />`, todo
// `<skipped message="TODO" />`, a failure child); summaries in its format.
import { describe, expect, test } from 'bun:test'
import { judgeAttempt, type AttemptOutcome } from '../lib/attemptOutcome'
import type { ReportCase } from '../lib/junitReports'

const A = 'src/server/__tests__/a.test.ts'
const B = 'src/server/__tests__/b.test.ts'
const X = 'src/server/__tests__/x.test.ts'

type Status = ReportCase['status']
interface Case {
  file?: string | null
  path?: string
  name: string
  status: Status
}

function xml(cases: Case[], root?: { tests?: number; failures?: number; skipped?: number }): string {
  const count = (status: Status) => cases.filter((entry) => entry.status === status).length
  const tests = root?.tests ?? cases.length
  const failures = root?.failures ?? count('failed')
  const skipped = root?.skipped ?? count('skipped') + count('todo')
  const body = cases
    .map((entry) => {
      const file = entry.file === null ? '' : ` file="${entry.file ?? A}"`
      const open = entry.path ? `<testsuite name="${entry.path}" line="1">` : ''
      const close = entry.path ? '</testsuite>' : ''
      const child =
        entry.status === 'failed'
          ? '<failure type="AssertionError" message="boom" />'
          : entry.status === 'skipped'
            ? '<skipped />'
            : entry.status === 'todo'
              ? '<skipped message="TODO" />'
              : ''
      const testcase = child === '' ? `<testcase name="${entry.name}"${file} line="2" />` : `<testcase name="${entry.name}"${file} line="2">${child}</testcase>`
      return `${open}${testcase}${close}`
    })
    .join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="${tests}" assertions="0" failures="${failures}" skipped="${skipped}" time="0.1">
<testsuite name="suite" tests="${tests}">
${body}
</testsuite>
</testsuites>
`
}

function summary(counts: { pass?: number; skip?: number; todo?: number; fail?: number; error?: number }, tests: number, files: number): string {
  const lines = (['pass', 'skip', 'todo', 'fail', 'error'] as const)
    .filter((kind) => (counts[kind] ?? 0) > 0)
    .map((kind) => ` ${counts[kind]} ${kind}`)
  return `\n${lines.join('\n')}\nRan ${tests} test${tests === 1 ? '' : 's'} across ${files} file${files === 1 ? '' : 's'}. [1.00s]\n`
}

const OC1_CASES: Case[] = [
  { file: A, name: 'A1', status: 'failed' },
  { file: B, name: 'B1', status: 'passed' },
]
const OC1_SUMMARY = summary({ pass: 1, fail: 1 }, 2, 2)

interface FirstRow {
  id: string
  exitCode: number | null
  output: string
  reportXml: string | null
  scheduled?: string[]
  expected: { condition: string; detail?: string } | { failing: Record<string, string[]> }
}

const PROBE_1_OUTPUT = '\n 2 pass\n 3 fail\n 1 error\n 1 expect() calls\nRan 5 tests across 4 files. [3.63s]\n'
const PROBE_1_REPORT = xml(
  [
    { file: 'a.test.ts', name: 'a1 fails', status: 'failed' },
    { file: 'a.test.ts', name: 'a2 passes', status: 'passed' },
    { file: 'b.test.ts', name: 'b1 passes', status: 'passed' },
    { file: 'b.test.ts', name: 'b2 waits', status: 'failed' },
  ],
  { tests: 4, failures: 2, skipped: 0 }
)

const OC: FirstRow[] = [
  { id: 'OC1', exitCode: 1, output: OC1_SUMMARY, reportXml: xml(OC1_CASES), expected: { failing: { [A]: ['A1'] } } },
  {
    id: 'OC2', exitCode: 1, output: PROBE_1_OUTPUT, reportXml: PROBE_1_REPORT,
    scheduled: ['a.test.ts', 'b.test.ts', 'c.test.ts', 'd.test.ts'], expected: { condition: 'C-c' },
  },
  { id: 'OC3', exitCode: 1, output: summary({ pass: 1, fail: 1, error: 1 }, 2, 2), reportXml: xml(OC1_CASES), expected: { condition: 'C-c' } },
  {
    id: 'OC4', exitCode: 1, output: OC1_SUMMARY,
    reportXml: xml([{ file: A, name: 'A1', status: 'failed' }], { tests: 1, failures: 1 }),
    expected: { condition: 'C-e', detail: 'total, pass' },
  },
  {
    id: 'OC5', exitCode: 1, output: OC1_SUMMARY,
    reportXml: xml([{ file: A, name: 'A1', status: 'failed' }, { file: B, name: 'B1', status: 'skipped' }], { tests: 2, failures: 1, skipped: 1 }),
    expected: { condition: 'C-e', detail: 'pass, skip, skipped total' },
  },
  { id: 'OC6', exitCode: 1, output: OC1_SUMMARY, reportXml: xml(OC1_CASES, { failures: 2 }), expected: { condition: 'C-e' } },
  { id: 'OC7', exitCode: 1, output: summary({ pass: 1, fail: 1 }, 2, 1), reportXml: xml(OC1_CASES), expected: { condition: 'C-d' } },
  {
    id: 'OC8', exitCode: 1, output: OC1_SUMMARY,
    reportXml: xml([{ file: X, name: 'A1', status: 'failed' }, { file: B, name: 'B1', status: 'passed' }]), expected: { condition: 'C-f' },
  },
  {
    id: 'OC8', exitCode: 1, output: OC1_SUMMARY,
    reportXml: xml([{ file: null, name: 'A1', status: 'failed' }, { file: B, name: 'B1', status: 'passed' }]), expected: { condition: 'C-f' },
  },
  {
    id: 'OC8', exitCode: 1, output: OC1_SUMMARY,
    reportXml: xml([{ file: null, name: 'A1', status: 'failed' }, { file: B, name: 'B1', status: 'passed' }])
      .replace('<testsuite name="suite"', `<testsuite file="${A}" name="suite"`), expected: { condition: 'C-f' },
  },
  {
    id: 'OC9', exitCode: 1, output: summary({ pass: 3, fail: 1 }, 4, 2),
    reportXml: xml([
      { file: A, name: 'A1', status: 'failed' },
      { file: A, path: 'd', name: 'a4', status: 'passed' },
      { file: A, path: 'd', name: 'a4', status: 'passed' },
      { file: B, name: 'B1', status: 'passed' },
    ]),
    expected: { condition: 'C-g' },
  },
  { id: 'OC10', exitCode: null, output: OC1_SUMMARY, reportXml: xml(OC1_CASES), expected: { condition: 'C-a' } },
  { id: 'OC10', exitCode: 2, output: OC1_SUMMARY, reportXml: xml(OC1_CASES), expected: { condition: 'C-a' } },
  { id: 'OC11', exitCode: 1, output: ' 1 pass\n 1 fail\n', reportXml: xml(OC1_CASES), expected: { condition: 'C-b' } },
  { id: 'OC12', exitCode: 1, output: OC1_SUMMARY, reportXml: null, expected: { condition: 'C-e' } },
  { id: 'OC12', exitCode: 1, output: OC1_SUMMARY, reportXml: '', expected: { condition: 'C-e' } },
  { id: 'OC12', exitCode: 1, output: OC1_SUMMARY, reportXml: xml(OC1_CASES).slice(0, 200), expected: { condition: 'C-e' } },
  { id: 'OC12', exitCode: 1, output: OC1_SUMMARY, reportXml: xml(OC1_CASES).replace('</testsuites>', ''), expected: { condition: 'C-e' } },
  { id: 'OC12', exitCode: 1, output: OC1_SUMMARY, reportXml: xml(OC1_CASES).replace('<failure ', '<failure duplicated=1 '), expected: { condition: 'C-e' } },
  {
    id: 'OC13', exitCode: 1, output: summary({ pass: 2 }, 2, 2),
    reportXml: xml([{ file: A, name: 'A1', status: 'passed' }, { file: B, name: 'B1', status: 'passed' }]), expected: { condition: 'C-h' },
  },
  {
    id: 'OC14', exitCode: 1, output: summary({ pass: 1, skip: 1, todo: 1, fail: 1 }, 4, 2),
    reportXml: xml([
      { file: A, name: 'A1', status: 'failed' },
      { file: A, name: 'A2', status: 'skipped' },
      { file: A, name: 'A3', status: 'todo' },
      { file: B, name: 'B1', status: 'passed' },
    ]),
    expected: { failing: { [A]: ['A1'] } },
  },
]

function expectOutcome(outcome: AttemptOutcome, expected: FirstRow['expected']) {
  if ('condition' in expected) {
    expect(outcome.ok).toBe(false)
    expect(outcome.ok ? null : outcome.condition).toBe(expected.condition)
    if (expected.detail !== undefined) {
      expect(outcome.ok ? null : outcome.detail).toBe(`the report does not reconcile with the summary: ${expected.detail}`)
    }
  } else {
    expect(outcome.ok).toBe(true)
    const failing = outcome.ok ? Object.fromEntries([...outcome.failing].map(([file, cases]) => [file, cases.map((entry) => entry.name)])) : null
    expect(failing).toEqual(expected.failing)
  }
}

const judgeFirst = (row: FirstRow) =>
  judgeAttempt({ role: 'first', exitCode: row.exitCode, output: row.output, reportXml: row.reportXml, scheduled: row.scheduled ?? [A, `./${B}`] })

const FIRST_OF_A: ReportCase[] = [
  { file: A, describe: [], name: 'A1', status: 'failed' },
  { file: A, describe: [], name: 'A2', status: 'passed' },
  { file: A, describe: [], name: 'A3', status: 'skipped' },
  { file: A, describe: [], name: 'A4', status: 'todo' },
]

interface RerunRow {
  id: string
  exitCode: number | null
  cases: Case[] | null
  /** Override the summary (default: consistent with the cases, one file). */
  output?: string
  expected: { condition: string } | 'passed'
}

const OR1_CASES: Case[] = [
  { name: 'A1', status: 'passed' },
  { name: 'A2', status: 'passed' },
  { name: 'A3', status: 'skipped' },
  { name: 'A4', status: 'todo' },
]

const OR: RerunRow[] = [
  { id: 'OR1', exitCode: 0, cases: OR1_CASES, expected: 'passed' },
  { id: 'OR2', exitCode: 0, cases: OR1_CASES.slice(1), expected: { condition: 'C-h' } },
  { id: 'OR3', exitCode: 0, cases: null, output: summary({ pass: 2, skip: 1, todo: 1 }, 4, 1), expected: { condition: 'C-e' } },
  { id: 'OR4', exitCode: 0, cases: [...OR1_CASES, { name: 'A5', status: 'passed' }], expected: { condition: 'C-h' } },
  { id: 'OR5', exitCode: 0, cases: [{ name: 'A1', status: 'skipped' }, ...OR1_CASES.slice(1)], expected: { condition: 'C-h' } },
  {
    id: 'OR6', exitCode: 0,
    cases: [{ name: 'A1', status: 'passed' }, { name: 'A2', status: 'passed' }, { name: 'A3', status: 'passed' }, { name: 'A4', status: 'todo' }],
    expected: { condition: 'C-h' },
  },
  { id: 'OR7', exitCode: 1, cases: OR1_CASES, expected: { condition: 'C-a' } },
  { id: 'OR8', exitCode: 0, cases: [{ name: 'A1', status: 'failed' }, ...OR1_CASES.slice(1)], expected: { condition: 'C-h' } },
  { id: 'OR9', exitCode: 0, cases: OR1_CASES, output: summary({ pass: 2, skip: 1, todo: 1, error: 1 }, 4, 1), expected: { condition: 'C-c' } },
  { id: 'OR10', exitCode: 0, cases: [{ name: 'A1', status: 'passed' }, ...OR1_CASES], expected: { condition: 'C-h' } },
  { id: 'OR11', exitCode: 0, cases: OR1_CASES, output: summary({ pass: 2, skip: 1, todo: 1 }, 4, 2), expected: { condition: 'C-d' } },
]

function judgeRerun(row: RerunRow): AttemptOutcome {
  const cases = row.cases ?? []
  const count = (status: Status) => cases.filter((entry) => entry.status === status).length
  const output =
    row.output ?? summary({ pass: count('passed'), skip: count('skipped'), todo: count('todo'), fail: count('failed') }, cases.length, 1)
  return judgeAttempt({
    role: 'rerun',
    exitCode: row.exitCode,
    output,
    reportXml: row.cases === null ? null : xml(cases.map((entry) => ({ ...entry, file: A }))),
    scheduled: [A],
    first: FIRST_OF_A,
  })
}

describe('Table OC: the first attempt (D3, role = first)', () => {
  const row = (id: string, index = 0) => OC.filter((entry) => entry.id === id)[index]!
  // @covers: dev-checks › A main-batch failure is complete only when fully accounted › A complete failure
  test('OC1: exit 1, 1 pass 1 fail T=2 F=2, A1 failed B1 passed → complete, failing {A: A1}', () => {
    expectOutcome(judgeFirst(row('OC1')), row('OC1').expected)
  })
  // @covers: dev-checks › A main-batch failure is complete only when fully accounted › A file that failed to load
  test('OC2: Probe 1 (2 pass, 3 fail, 1 error, T=5, F=4; report tests=4 failures=2) → incomplete (C-c)', () => {
    expectOutcome(judgeFirst(row('OC2')), row('OC2').expected)
  })
  // @covers: dev-checks › A main-batch failure is complete only when fully accounted › An error between tests
  test('OC3: 1 pass, 1 fail, 1 error, T=2, F=2, report as OC1 → incomplete (C-c, the only failing condition)', () => {
    expectOutcome(judgeFirst(row('OC3')), row('OC3').expected)
    // Every other condition holds: without the error the same row is OC1.
    expectOutcome(judgeFirst({ ...row('OC3'), output: OC1_SUMMARY }), row('OC1').expected)
  })
  // @covers: dev-checks › A main-batch failure is complete only when fully accounted › A file missing from the report
  test('OC4: 1 pass, 1 fail, T=2, F=2; only A1 failed, root tests=1 failures=1 → incomplete (C-e: total)', () => {
    expectOutcome(judgeFirst(row('OC4')), row('OC4').expected)
  })
  // @covers: dev-checks › A main-batch failure is complete only when fully accounted › A passing test reported as skipped
  test('OC5: 1 pass, 1 fail, T=2, F=2; A1 failed, B1 skipped, root skipped=1 → incomplete (C-e: pass/skip)', () => {
    expectOutcome(judgeFirst(row('OC5')), row('OC5').expected)
  })
  test('OC6: as OC1, root failures=2 with one failed case listed → incomplete (C-e)', () => {
    expectOutcome(judgeFirst(row('OC6')), row('OC6').expected)
  })
  test('OC7: Ran 2 tests across 1 file with 2 scheduled → incomplete (C-d)', () => {
    expectOutcome(judgeFirst(row('OC7')), row('OC7').expected)
  })
  test('OC8: a failed case naming an unscheduled file, or with no file → incomplete (C-f)', () => {
    for (let index = 0; index < 3; index++) expectOutcome(judgeFirst(row('OC8', index)), row('OC8', index).expected)
  })
  // @covers: dev-checks › A main-batch failure is complete only when fully accounted › Duplicate test names in a failed file
  test('OC9: 3 pass, 1 fail, T=4, F=2; A1 failed and two passed a4 in one describe path → incomplete (C-g)', () => {
    expectOutcome(judgeFirst(row('OC9')), row('OC9').expected)
  })
  // @covers: dev-checks › A main-batch failure is complete only when fully accounted › A killed or abnormal batch
  test('OC10: ended by a signal, or exit 2 → incomplete (C-a)', () => {
    expectOutcome(judgeFirst(row('OC10', 0)), row('OC10', 0).expected)
    expectOutcome(judgeFirst(row('OC10', 1)), row('OC10', 1).expected)
  })
  test('OC11: no Ran … across … line → incomplete (C-b)', () => {
    expectOutcome(judgeFirst(row('OC11')), row('OC11').expected)
  })
  test('OC12: report missing, empty, or cut mid-element → incomplete (C-e)', () => {
    for (let index = 0; index < 5; index++) expectOutcome(judgeFirst(row('OC12', index)), row('OC12', index).expected)
  })
  test('OC13: exit 1 with 2 pass and A1, B1 passed → incomplete (C-h: no failed case)', () => {
    expectOutcome(judgeFirst(row('OC13')), row('OC13').expected)
  })
  test('OC14: 1 pass, 1 skip, 1 todo, 1 fail, T=4, F=2 with skip and todo encodings → complete, failing {A: A1}', () => {
    expectOutcome(judgeFirst(row('OC14')), row('OC14').expected)
  })
})

describe('Table OR: a rerun of file A (D3, role = rerun)', () => {
  const row = (id: string) => OR.find((entry) => entry.id === id)!
  const check = (id: string) => {
    const outcome = judgeRerun(row(id))
    const expected = row(id).expected
    if (expected === 'passed') expect(outcome.ok).toBe(true)
    else expect(outcome.ok ? null : outcome.condition).toBe(expected.condition)
  }
  test('OR1: A1 pass, A2 pass, A3 skip, A4 todo → passed', () => check('OR1'))
  // @covers: dev-checks › A rerun passes only when it reruns the first attempt's tests › A rerun that omits a failed test
  test('OR2: A2 pass, A3 skip, A4 todo with A1 missing → failed (C-h)', () => check('OR2'))
  // @covers: dev-checks › A rerun passes only when it reruns the first attempt's tests › A rerun with no report
  test('OR3: report missing or unreadable → failed (C-e)', () => check('OR3'))
  // @covers: dev-checks › A rerun passes only when it reruns the first attempt's tests › A rerun that runs other tests
  test('OR4: OR1 plus A5 pass → failed (C-h)', () => check('OR4'))
  // @covers: dev-checks › A rerun passes only when it reruns the first attempt's tests › A failed test skipped on the rerun
  test('OR5: A1 skip, A2 pass, A3 skip, A4 todo → failed (C-h)', () => check('OR5'))
  // @covers: dev-checks › A rerun passes only when it reruns the first attempt's tests › A skipped test that passes on the rerun
  test('OR6: A1 pass, A2 pass, A3 pass, A4 todo → failed (C-h)', () => check('OR6'))
  test('OR7: exit 1 → failed (C-a)', () => check('OR7'))
  test('OR8: A1 fail with exit 0 → failed (C-h: a failed case)', () => check('OR8'))
  test('OR9: OR1 with the summary reporting 1 error → failed (C-c)', () => check('OR9'))
  // @covers: dev-checks › A rerun passes only when it reruns the first attempt's tests › A rerun that runs other tests
  test('OR10: OR1 with A1 twice, both passed, summary T=5 → failed (C-h, the only failing condition)', () => check('OR10'))
  test('OR11: OR1 with the summary saying across 2 files → failed (C-d)', () => check('OR11'))

  test('a single describe name containing the separator cannot stand in for a nested describe', () => {
    const report = xml([{ file: A, path: 'outer > inner', name: 'A1', status: 'passed' }])
    const result = judgeAttempt({
      role: 'rerun', exitCode: 0, output: summary({ pass: 1 }, 1, 1), reportXml: report, scheduled: [A],
      first: [{ file: A, describe: ['outer', 'inner'], name: 'A1', status: 'failed' }],
    })
    expect(result).toMatchObject({ ok: false, condition: 'C-h' })
  })
})
