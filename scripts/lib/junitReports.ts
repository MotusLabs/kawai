// junitReports.ts - JUnit report naming and the test-list merge
// (independent-verification D7). For a full check the runner writes one
// JUnit report per `bun test` invocation into a per-run directory; after
// the pass, the check pipeline merges them into the record's test list.
//
// The per-test reader here is new (C1 advisor point 7): per-result-suite's
// `parseJUnitExecutedFiles` extracts only the executed files from suite
// attributes, and neither hot file — affected-tests.ts, test-runner.ts —
// grows to host this one. The two readers share one convention by comment:
// an executed file is repo-relative with any leading `./` stripped.
//
// All-or-nothing (C1 advisor point 2, tightened by the C2 advisor review):
// the merge returns entries only when the directory holds exactly the run's
// planned reports and every one of them parses completely with at least one
// testcase. The plan is a manifest the runner writes at plan time, before
// the first batch; judging the reports against it closes the leak a plain
// directory scan cannot see — a batch report that never landed would
// silently shrink the list, and every test it dropped would read as a
// fabricated `not-in-run`. A missing manifest, a report off the plan, a
// missing planned report, a zero-entry planned report, or one carrying a
// failure — none of which a full pass produces — yields no list at all,
// never a partial one.

import fs from 'node:fs'
import path from 'node:path'
import {
  compareTestListEntries,
  isTestListEntry,
  type TestListEntry,
} from '../../src/server/checks/testLists'

export const REPORT_SUFFIX = '.junit.xml'

/** The unique report path of one `bun test` invocation (K3): unique within
 * the run by batch index, unique across runs by time and pid, so a stale
 * report can never supply a later list even when callers share a
 * directory. The parallel main batch names its own like every other. */
export function junitReportPath(dir: string, index: number, kind: string): string {
  const stamp = `${Date.now()}-${process.pid}`
  return path.join(dir, `${index}-${kind}-${stamp}${REPORT_SUFFIX}`)
}

/** The reporter arguments a batch needs to write its report. */
export function junitReporterArgs(reportPath: string): string[] {
  return ['--reporter=junit', `--reporter-outfile=${reportPath}`]
}

// --- the planned-report manifest (C2 advisor review) ---

/** The manifest of a run's planned reports, written beside them at plan
 * time. The merge reads it to require the reports on disk to be exactly the
 * planned set — the directory is the runner's alone for the run's life, so
 * the manifest is the plan, not a duplicate of it. */
export const PLANNED_REPORTS_NAME = 'planned.json'

/** The basenames of the reports a planned run will write, as the planner
 * recorded them on each batch — the caller's own reporter (a passthrough
 * `--reporter-outfile`) writes nowhere near this directory and is planned
 * nowhere. Pure: main() writes the manifest from this before the first
 * batch starts. */
export function plannedReportNames(batches: ReadonlyArray<{ report?: string | undefined }>): string[] {
  return batches.map((batch) => batch.report).filter((name): name is string => name !== undefined)
}

/** Write the plan before the first batch: the sorted report basenames,
 * and the reruns in append (execution) order, never sorted
 * (test-runner-main-batch-retry D5). The write is last-writer-wins: a nested run
 * that overwrote the directory owner's manifest would fail the owner's
 * exact-set comparison and merge null — fail-closed, never a partial list
 * — and the runner never plans reports into a directory it does not own,
 * so the overwrite needs a foreign writer to happen at all. */
export function writePlannedReports(dir: string, names: string[], reruns: PlannedRerun[] = []): void {
  fs.writeFileSync(
    path.join(dir, PLANNED_REPORTS_NAME),
    JSON.stringify({
      reports: [...names].sort(),
      ...(reruns.length > 0 ? { reruns } : {}),
    })
  )
}

/** One rerun (test-runner-main-batch-retry D5): its tier, the scheduled
 * test file it reran — the retry's identity, never read from a report's
 * test cases — its own report, and the first attempt's report it replaces
 * in the test list: wholly for a real-tmux rerun, only `file`'s cases of
 * the main report for a main rerun. */
export interface PlannedRerun {
  tier: 'main' | 'real-tmux'
  file: string
  report: string
  replaces: string
}

/** Add a rerun to the plan before the rerun starts: its report joins the
 * planned set, after every earlier rerun. A plan that cannot be read or
 * written throws, and the caller abandons the retry (D5). */
export function appendPlannedRerun(dir: string, rerun: PlannedRerun): void {
  const plan = readPlan(dir)
  if (plan === null) throw new Error(`the planned-report manifest in ${dir} is unreadable; no rerun`)
  const next = { reports: [...plan.reports, rerun.report], reruns: [...plan.reruns, rerun] }
  if (parsePlan(next) === null) throw new Error(`the rerun entry for ${rerun.file} makes the manifest invalid; no rerun`)
  writePlannedReports(dir, next.reports, next.reruns)
}

/** The plan, fail-closed: a missing, unreadable, or malformed manifest is
 * null (the merge then records no list), and so is any entry that is not a
 * unique, plain, suffix-bearing basename — the merge compares the plan
 * against directory entries, so a path-shaped entry could never match and
 * would read as a confusing empty plan instead of the malformed one it is.
 * Returned sorted, matching the merge's readdir order. */
export function readPlannedReports(dir: string): string[] | null {
  return readPlan(dir)?.reports ?? null
}

function isReportName(entry: unknown): entry is string {
  return typeof entry === 'string' && entry.endsWith(REPORT_SUFFIX) && !/[/\\\0]/.test(entry)
}

/** The plan with its reruns, in append order. Each rerun names a tier and
 * a file; its report and the report it replaces must both be planned and
 * distinct; no report is two reruns' own or a rerun's and replaced; one
 * tier and file is retried once; and a real-tmux first report is replaced
 * once (two main reruns may replace the one main report). Anything else is
 * a malformed plan (null). */
export function readPlan(dir: string): { reports: string[]; reruns: PlannedRerun[] } | null {
  let text: string
  try {
    text = fs.readFileSync(path.join(dir, PLANNED_REPORTS_NAME), 'utf8')
  } catch {
    return null
  }
  try {
    return parsePlan(JSON.parse(text))
  } catch {
    return null
  }
}

function parsePlan(parsed: unknown): { reports: string[]; reruns: PlannedRerun[] } | null {
  const reports = (parsed as { reports?: unknown } | null)?.reports
  if (!Array.isArray(reports)) return null
  const names: string[] = []
  for (const entry of reports) {
    if (!isReportName(entry)) return null
    names.push(entry)
  }
  if (new Set(names).size !== names.length) return null
  const rawReruns = (parsed as { reruns?: unknown }).reruns
  if (rawReruns === undefined) return { reports: names.sort(), reruns: [] }
  if (!Array.isArray(rawReruns)) return null
  const reruns: PlannedRerun[] = []
  const own = new Set<string>()
  const replaced = new Map<string, PlannedRerun['tier']>()
  const retried = new Set<string>()
  for (const entry of rawReruns) {
    const { tier, file, report, replaces } = (entry ?? {}) as Partial<PlannedRerun>
    if (tier !== 'main' && tier !== 'real-tmux') return null
    if (typeof file !== 'string' || file === '' || file.includes('\0')) return null
    if (!isReportName(report) || !isReportName(replaces) || report === replaces) return null
    if (!names.includes(report) || !names.includes(replaces)) return null
    if (own.has(report) || own.has(replaces) || retried.has(`${tier}\0${file}`)) return null
    const replacingTier = replaced.get(replaces)
    if (replacingTier !== undefined && (tier === 'real-tmux' || replacingTier === 'real-tmux')) return null
    own.add(report)
    retried.add(`${tier}\0${file}`)
    replaced.set(replaces, tier)
    reruns.push({ tier, file, report, replaces })
  }
  if (reruns.some((rerun) => own.has(rerun.replaces))) return null
  return { reports: names.sort(), reruns }
}

/** The failing tests a JUnit report names, as `describe > title` (the
 * title alone outside any describe), in report order; null when the
 * report cannot be read. A file that failed outside any test names none. */
export function readJUnitFailures(reportPath: string): string[] | null {
  let xml: string
  try {
    xml = fs.readFileSync(reportPath, 'utf8')
  } catch {
    return null
  }
  const failures: string[] = []
  const describe: string[][] = [[]]
  let current: string | null = null
  TAG.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = TAG.exec(xml)) !== null) {
    const [, closing, name, rawAttrs, selfClosing] = match as unknown as [string, string, string, string, string]
    if (closing) {
      if (name === 'testsuite' && describe.length > 1) describe.pop()
      if (name === 'testcase') current = null
      continue
    }
    const attrs = parseAttributes(rawAttrs)
    if (name === 'testsuite') {
      const parent = describe[describe.length - 1]!
      describe.push(attrs.line !== undefined && attrs.name !== undefined ? [...parent, attrs.name] : parent)
      if (selfClosing) describe.pop()
    } else if (name === 'testcase') {
      const title = [...describe[describe.length - 1]!, attrs.name ?? '(unnamed)'].join(' > ')
      current = selfClosing ? null : title
    } else if ((name === 'failure' || name === 'error') && current !== null) {
      if (!failures.includes(current)) failures.push(current)
    }
  }
  return failures
}

// --- XML scanning ---

// A tag: name, attributes, and whether it closes or self-closes. The
// pattern tolerates quoted '>' inside attribute values; Bun escapes them
// as &gt; anyway, so the tolerant form is defense, not dependency.
const TAG = /<(\/?)([A-Za-z_][\w.:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g
const ATTRIBUTE = /([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g

function unescapeXml(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => safeCodePoint(hex, 16))
    .replace(/&#(\d+);/g, (_, dec: string) => safeCodePoint(dec, 10))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

function safeCodePoint(digits: string, radix: number): string {
  const code = Number.parseInt(digits, radix)
  return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  let match: RegExpExecArray | null
  ATTRIBUTE.lastIndex = 0
  while ((match = ATTRIBUTE.exec(raw)) !== null) {
    attrs[match[1]!] = unescapeXml(match[2] ?? match[3] ?? '')
  }
  return attrs
}

interface SuiteFrame {
  /** The executed file this suite contributes to childless testcases —
   * Bun repeats the file at every level, so the nearest is the right one
   * (D7 Open Question answer). */
  file: string | null
  /** The enclosing describe chain in source order; the file-level suite
   * (no `line` attribute) does not contribute a name. */
  describe: string[]
}

/** A parsed testcase. Keep the describe names separate for exact matching:
 * a single name containing " > " is distinct from a nested describe. */
export interface ReportCase {
  file: string | null
  describe: readonly string[]
  name: string
  status: 'passed' | 'failed' | 'skipped' | 'todo'
}

/** A parsed report: its cases in document order and the root's totals
 * (null when the root omits one). */
export interface ParsedReport {
  tests: number | null
  failures: number | null
  skipped: number | null
  cases: ReportCase[]
}

function count(value: string | undefined): number | null {
  if (value === undefined || !/^\d+$/.test(value)) return null
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : null
}

const DOCUMENT_TOKEN = new RegExp(
  /<!--[\s\S]*?-->|<\?xml\s[^?]*\?>|<!\[CDATA\[[\s\S]*?\]\]>/.source + '|' + TAG.source,
  'y'
)
const DOCUMENT_ATTRIBUTE = new RegExp('\\s+' + ATTRIBUTE.source, 'y')

function documentAttributes(raw: string): Record<string, string> | null {
  const attrs: Record<string, string> = Object.create(null)
  DOCUMENT_ATTRIBUTE.lastIndex = 0
  let match: RegExpExecArray | null
  let end = 0
  while ((match = DOCUMENT_ATTRIBUTE.exec(raw)) !== null) {
    const name = match[1]!
    const value = match[2] ?? match[3] ?? ''
    if (attrs[name] !== undefined || /<|&(?!#x[0-9a-fA-F]+;|#\d+;|lt;|gt;|quot;|apos;|amp;)/.test(value)) return null
    attrs[name] = unescapeXml(value)
    end = DOCUMENT_ATTRIBUTE.lastIndex
  }
  return raw.slice(end).trim() === '' ? attrs : null
}

/** Parse a complete Bun JUnit document. Main retry proof requires the
 * testcase's own file attribute (D3 C-f). The legacy test list can also
 * use the file from its enclosing suite (independent-verification D7). */
export function parseJUnitReport(xml: string, inheritSuiteFile = false): ParsedReport | null {
  let root: Record<string, string> | null = null
  const suites: SuiteFrame[] = [{ file: null, describe: [] }]
  const elements: string[] = []
  const cases: ReportCase[] = []
  let testcase: ReportCase | null = null
  let cursor = 0
  for (;;) {
    const start = xml.indexOf('<', cursor)
    if (elements.length === 0 && xml.slice(cursor, start < 0 ? undefined : start).trim() !== '') return null
    if (start < 0) break
    DOCUMENT_TOKEN.lastIndex = start
    const token = DOCUMENT_TOKEN.exec(xml)
    if (token === null) return null
    cursor = DOCUMENT_TOKEN.lastIndex
    const [raw, closing, name, rawAttrs, selfClosing] = token
    if (name === undefined) {
      if (raw.startsWith('<?xml') && (root !== null || xml.slice(0, start).trim() !== '')) return null
      if (raw.startsWith('<![CDATA[') && elements.length === 0) return null
      continue
    }
    if (closing) {
      if (selfClosing || rawAttrs!.trim() !== '' || elements.pop() !== name) return null
      if (name === 'testsuite') suites.pop()
      if (name === 'testcase') {
        cases.push(testcase!)
        testcase = null
      }
      continue
    }
    const parent = elements.at(-1)
    const attrs = documentAttributes(rawAttrs!)
    if (attrs === null) return null
    if (parent === undefined) {
      if (root !== null || name !== 'testsuites') return null
      root = attrs
    } else if (name === 'testsuites') {
      return null
    } else if (name === 'testsuite') {
      if (parent !== 'testsuites' && parent !== 'testsuite') return null
      const enclosing = suites.at(-1)!
      if (!selfClosing) {
        suites.push({
          file: attrs.file?.replace(/^\.\//, '') ?? enclosing.file,
          describe: attrs.line !== undefined && attrs.name !== undefined ? [...enclosing.describe, attrs.name] : enclosing.describe,
        })
      }
    } else if (name === 'testcase') {
      if (parent !== 'testsuite' || attrs.name === undefined) return null
      const enclosing = suites.at(-1)!
      const entry: ReportCase = {
        file: attrs.file?.replace(/^\.\//, '') ?? (inheritSuiteFile ? enclosing.file : null),
        describe: enclosing.describe,
        name: attrs.name,
        status: 'passed',
      }
      if (selfClosing) cases.push(entry)
      else testcase = entry
    } else if (parent === 'testcase' && testcase !== null) {
      if (name === 'skipped' || name === 'failure' || name === 'error') {
        if (testcase.status !== 'passed') return null
        testcase.status = name !== 'skipped' ? 'failed' : attrs.message === 'TODO' ? 'todo' : 'skipped'
      }
    }
    if (!selfClosing) elements.push(name)
  }
  if (root === null || elements.length !== 0) return null
  return { tests: count(root.tests), failures: count(root.failures), skipped: count(root.skipped), cases }
}

/** Convert one JUnit document into list entries, fail-closed: anything
 * parseJUnitReport rejects, a failed case, or a case with no file source —
 * none of which a full pass produces — makes the whole report unusable
 * (null). */
export function parseJUnitTestEntries(xml: string): TestListEntry[] | null {
  const report = parseJUnitReport(xml, true)
  if (report === null) return null
  const entries: TestListEntry[] = []
  for (const { file, describe, name, status } of report.cases) {
    if (status === 'failed' || file === null) return null
    entries.push({ file, path: describe.join(' > '), name, status })
  }
  return entries
}

/** Merge the run's planned reports into the sorted entry list,
 * all-or-nothing: the directory must hold the manifest and exactly the
 * planned reports, every one of them must parse (see
 * parseJUnitTestEntries) and hold at least one testcase, and the union must
 * be non-empty. Anything less — no plan, a vanished planned report (a plain
 * directory scan would merge the rest and fabricate `not-in-run` for the
 * dropped batch, C2 advisor review), an unlisted report (a foreign
 * writer's), a truncated one, a zero-entry planned report, a report from a
 * failed child — is `null`, and the caller records the pass without a list
 * (K1: a partial or empty list would fabricate `not-in-run` for the tests
 * it drops; `null` reads as run unknown instead). */
export function mergeJUnitReports(dir: string): TestListEntry[] | null {
  const plan = readPlan(dir)
  if (plan === null) return null
  const planned = plan.reports
  // A retried real-tmux file's first report holds its failure; the rerun's
  // report stands for the file instead (check-time-optimization D2). A main
  // rerun replaces only its file's cases of the main report
  // (test-runner-main-batch-retry D5).
  const replaced = new Set(plan.reruns.filter((rerun) => rerun.tier === 'real-tmux').map((rerun) => rerun.replaces))
  const replacedFiles = new Map<string, Set<string>>()
  for (const rerun of plan.reruns) {
    if (rerun.tier !== 'main') continue
    replacedFiles.set(rerun.replaces, (replacedFiles.get(rerun.replaces) ?? new Set()).add(rerun.file))
  }
  let names: string[]
  try {
    names = fs.readdirSync(dir).filter((name) => name.endsWith(REPORT_SUFFIX)).sort()
  } catch {
    return null
  }
  if (names.length === 0) return null
  // Exactly the plan, no more and no less (both sides sorted).
  if (
    names.length !== planned.length ||
    planned.some((name, index) => name !== names[index])
  ) {
    return null
  }
  const entries: TestListEntry[] = []
  for (const name of names) {
    if (replaced.has(name)) continue
    let xml: string
    try {
      xml = fs.readFileSync(path.join(dir, name), 'utf8')
    } catch {
      return null
    }
    const report = parseJUnitReport(xml, true)
    if (report === null || report.cases.length === 0) return null
    const dropped = replacedFiles.get(name)
    for (const { file, describe, name: title, status } of report.cases) {
      if (dropped !== undefined && file !== null && dropped.has(file)) continue
      if (status === 'failed' || file === null) return null
      entries.push({ file, path: describe.join(' > '), name: title, status })
    }
  }
  if (entries.length === 0) return null
  return entries.sort(compareTestListEntries)
}

/** Guard the merged list against a walker regression: revalidate every
 * entry through the shared validator, so a parser bug can never write a
 * list the reader would reject — it would write none instead (the two
 * sides agree by construction, C1 advisor point 3). */
export function trustworthyEntries(entries: TestListEntry[] | null): TestListEntry[] | null {
  if (entries === null) return null
  for (const entry of entries) {
    if (!isTestListEntry(entry)) return null
  }
  return entries
}


