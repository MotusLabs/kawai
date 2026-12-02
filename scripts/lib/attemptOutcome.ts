// attemptOutcome.ts - The one outcome function that judges a main-batch
// attempt (test-runner-main-batch-retry D3): the first attempt, whose
// failure may be retried only when it is complete, and each file's rerun,
// which passes only when it reran exactly that file's first-attempt tests
// and passed them. The conditions are checked in order, and the first that
// fails names the verdict:
//
//   C-a  the exit code: 1 for the first attempt, 0 for a rerun
//   C-b  Bun's final summary is found (`Ran T tests across F files.`)
//   C-c  the summary reports no error (one between tests, or a load error)
//   C-d  F equals the scheduled files
//   C-e  the report parses and its cases reconcile with the summary and the
//        root totals: total, fail, pass, skip and todo
//   C-f  every case names a scheduled file
//   C-g  first attempt only: no failed file holds two cases with the same
//        describe path and title
//   C-h  first attempt: a case failed; rerun: no case failed, and the cases
//        equal the first attempt's one-to-one by describe path and title,
//        each failed or passed one now passed and each skip or todo kept
//
// A scheduled file absent from the report contributed no case, which C-e's
// total proves (a zero-test file).

import { parseBunSummary } from './bunSummary'
import { parseJUnitReport, type ReportCase } from './junitReports'

export type Condition = 'C-a' | 'C-b' | 'C-c' | 'C-d' | 'C-e' | 'C-f' | 'C-g' | 'C-h'

export interface AttemptInput {
  role: 'first' | 'rerun'
  /** The child's exit code; null when a signal ended it. */
  exitCode: number | null
  /** The child's kept output, stdout then stderr (the summary is last). */
  output: string
  /** The attempt's JUnit report; null when missing or unreadable. */
  reportXml: string | null
  /** The files the attempt scheduled, as planned (a leading `./` is
   * ignored): the batch's files, or the one rerun file. */
  scheduled: readonly string[]
  /** A rerun only: the first attempt's cases of the rerun file. */
  first?: readonly ReportCase[]
}

export type AttemptOutcome =
  | { ok: true; cases: ReportCase[]; failing: Map<string, ReportCase[]> }
  | { ok: false; condition: Condition; detail: string }

const fail = (condition: Condition, detail: string): AttemptOutcome => ({ ok: false, condition, detail })

export function normalizeFile(file: string): string {
  return file.replace(/^\.\//, '')
}

/** A case's title as the record names it: `describe > title`, the title
 * alone outside any describe (readJUnitFailures' convention). */
export function caseTitle(entry: Pick<ReportCase, 'describe' | 'name'>): string {
  return [...entry.describe, entry.name].join(' > ')
}

const identity = (entry: ReportCase) => JSON.stringify([entry.describe, entry.name])

/** The one-to-one test identity and status rule from C-h. */
export function matchesRerunCases(first: readonly ReportCase[], rerun: readonly ReportCase[]): boolean {
  if (first.length !== rerun.length) return false
  const expected = new Map(first.map((entry) => [
    identity(entry),
    entry.status === 'failed' ? 'passed' : entry.status,
  ]))
  for (const entry of rerun) {
    const key = identity(entry)
    if (expected.get(key) !== entry.status) return false
    expected.delete(key)
  }
  return expected.size === 0
}

export function judgeAttempt(input: AttemptInput): AttemptOutcome {
  const expectedExit = input.role === 'first' ? 1 : 0
  if (input.exitCode !== expectedExit) {
    return fail('C-a', `exit ${input.exitCode ?? 'by signal'}, expected ${expectedExit}`)
  }
  const summary = parseBunSummary(input.output)
  if (summary === null) return fail('C-b', 'no `Ran … across …` summary line')
  if (summary.error !== 0) return fail('C-c', `the summary reports ${summary.error} error(s) outside a test`)
  const scheduled = new Set(input.scheduled.map(normalizeFile))
  if (summary.files !== input.scheduled.length) {
    return fail('C-d', `the summary ran ${summary.files} file(s), ${input.scheduled.length} scheduled`)
  }
  const report = input.reportXml === null ? null : parseJUnitReport(input.reportXml)
  if (report === null) return fail('C-e', 'the report is missing or does not parse')
  const by = (status: ReportCase['status']) => report.cases.filter((entry) => entry.status === status).length
  const mismatches: string[] = []
  if (report.cases.length !== summary.tests || report.tests !== summary.tests) mismatches.push('total')
  if (by('failed') !== summary.fail || report.failures !== summary.fail) mismatches.push('fail')
  if (by('passed') !== summary.pass) mismatches.push('pass')
  if (by('skipped') !== summary.skip) mismatches.push('skip')
  if (by('todo') !== summary.todo) mismatches.push('todo')
  if (report.skipped !== summary.skip + summary.todo) mismatches.push('skipped total')
  if (mismatches.length > 0) {
    return fail('C-e', `the report does not reconcile with the summary: ${mismatches.join(', ')}`)
  }
  const cases = report.cases.map((entry) => ({ ...entry, file: entry.file === null ? null : normalizeFile(entry.file) }))
  const stray = cases.find((entry) => entry.file === null || !scheduled.has(entry.file))
  if (stray !== undefined) return fail('C-f', `a case names ${stray.file ?? 'no file'}, which was not scheduled`)
  const failing = new Map<string, ReportCase[]>()
  for (const entry of cases) {
    if (entry.status === 'failed') failing.set(entry.file!, [...(failing.get(entry.file!) ?? []), entry])
  }
  if (input.role === 'first') {
    for (const file of failing.keys()) {
      const keys = cases.filter((entry) => entry.file === file).map(identity)
      if (new Set(keys).size !== keys.length) return fail('C-g', `${file} holds two cases with the same describe path and title`)
    }
    if (failing.size === 0) return fail('C-h', 'no case failed')
    return { ok: true, cases, failing }
  }
  if (failing.size > 0) return fail('C-h', 'a case failed on the rerun')
  if (!matchesRerunCases(input.first ?? [], cases)) {
    return fail('C-h', 'the rerun did not run exactly the first attempt\'s tests with the expected outcomes')
  }
  return { ok: true, cases, failing }
}
