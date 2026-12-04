// The check's retry evidence (test-runner-main-batch-retry D5). The manifest
// supplies each retry's identity and order. Only a replaced real-tmux first
// report can be unreadable, in which case the pass has no test list.
import fs from 'node:fs'
import path from 'node:path'
import type { RecordRetry } from '../../src/server/checks/checkRecords'
import type { TestListEntry } from '../../src/server/checks/testLists'
import { caseTitle, matchesRerunCases } from './attemptOutcome'
import { REPORT_SUFFIX, inspectReportPlan, mergeReportCases, readJUnitReport, type ParsedReport } from './junitReports'

type RetryEvidence =
  | { ok: true; retries: RecordRetry[]; entries: TestListEntry[] | null }
  | { ok: false; reason: string }

export function readRetryEvidence(dir: string): RetryEvidence {
  const manifest = inspectReportPlan(dir)
  if (!manifest.ok) return { ok: false, reason: `planned-report manifest ${manifest.reason}` }
  const plan = manifest.plan
  const planned = new Set(plan.reports)
  let names: string[]
  try {
    names = fs.readdirSync(dir)
  } catch {
    return { ok: false, reason: 'planned-report directory unreadable' }
  }
  for (const name of names) {
    if (name.endsWith(REPORT_SUFFIX) && !planned.has(name)) {
      return { ok: false, reason: `unplanned JUnit report ${name}` }
    }
  }

  // The runner names its first main report <index>-parallel-… (planBatches).
  // That identifies it even when its rerun entries are absent from the plan.
  const mainReports = new Set(plan.reports.filter((name) => /^\d+-parallel-/.test(name)))
  const mainReruns = new Map<string, Set<string>>()
  const exactFiles = new Set<string>()
  const optionalFirstReports = new Set<string>()
  const rerunReports = new Set<string>()
  for (const entry of plan.reruns) {
    rerunReports.add(entry.report)
    if (entry.tier === 'real-tmux') {
      optionalFirstReports.add(entry.replaces)
    } else {
      mainReports.add(entry.replaces)
      exactFiles.add(entry.report)
      exactFiles.add(entry.replaces)
      mainReruns.set(entry.replaces, (mainReruns.get(entry.replaces) ?? new Set()).add(entry.file))
    }
  }
  for (const name of mainReports) {
    if (optionalFirstReports.has(name) || rerunReports.has(name)) {
      return { ok: false, reason: `planned-report manifest has conflicting roles for main report ${name}` }
    }
  }

  const reports = new Map<string, ParsedReport | null>()
  for (const name of plan.reports) {
    if (/^\d+-(?:main|real-tmux)-rerun-/.test(name) && !rerunReports.has(name)) {
      return { ok: false, reason: `planned-report manifest has no rerun entry for ${name}` }
    }
    const report = readJUnitReport(path.join(dir, name), !exactFiles.has(name))
    if (report === null && !optionalFirstReports.has(name)) {
      return { ok: false, reason: `planned JUnit report missing or unreadable: ${name}` }
    }
    reports.set(name, report)
  }

  const retries: RecordRetry[] = []
  for (const entry of plan.reruns) {
    const { tier, file, report, replaces } = entry
    const firstCases = reports.get(replaces)?.cases ?? []
    if (tier === 'real-tmux') {
      const failures = [...new Set(firstCases.filter((test) => test.status === 'failed').map(caseTitle))]
      retries.push({ tier, file, failures })
      continue
    }
    const first = firstCases.filter((test) => test.file === file)
    const failures = first.filter((test) => test.status === 'failed').map(caseTitle)
    if (failures.length === 0) {
      return { ok: false, reason: `main retry of ${file} has no first-attempt failure in ${replaces}` }
    }
    const rerun = reports.get(report)!.cases
    if (rerun.some((test) => test.file !== file) || !matchesRerunCases(first, rerun)) {
      return { ok: false, reason: `main retry of ${file} does not match its first-attempt cases (C-h)` }
    }
    retries.push({ tier, file, failures })
  }

  for (const report of mainReports) {
    const rerunFiles = mainReruns.get(report)
    for (const test of reports.get(report)!.cases) {
      if (test.status === 'failed' && (test.file === null || !rerunFiles?.has(test.file))) {
        return { ok: false, reason: `failed main file ${test.file ?? '(unattributed)'} has no rerun entry in ${report}` }
      }
    }
  }
  return { ok: true, retries, entries: mergeReportCases(plan, reports) }
}
