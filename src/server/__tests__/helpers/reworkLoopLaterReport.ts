// A report written by this build for rework-loop-metrics task 3.7 ("The
// earlier build reads a later report"): a 7d report whose version-3 snapshot
// carries the loop metrics (a task with a counted structured review that
// repeats a clause, a result replaced unreviewed) and the new bottleneck
// entries (idle tasks), with one proposal expecting first-pass review yield
// up, accepted by the human and linked to a later reviewers version change.
// Every write runs at a fixed clock (the system clock pinned for the command
// ledger) on the `Seed` schema, so the stored rows,
// with their random UUIDs replaced by tokens in order of appearance
// (`normalized`), are the same on every run.
//
// fixtures/reworkLoopLaterReport.json holds those rows and what the base
// build (6f9a7aca) read from them. To regenerate it: write the report with a
// throwaway test at this head that calls `laterReport()` and runs
// `VACUUM INTO '<db>'`; then, in a `git archive
// 6f9a7aca4cd7eecdd4f465a511c8e763693f86b9 | tar -x` tree with
// node_modules, open `<db>` and read the report through that tree's
// `ProcessReportService` (`report` and `list`, over a `MetricsReader` at
// `LATER_REPORT_READ_AT`); store `{ base, rows: normalized(rows), baseRead:
// normalized(read) }`, the rows dumped by `storedRows`.
import { setSystemTime } from 'bun:test'
import type { Database } from 'bun:sqlite'
import type { GroupDefinition } from '../../team/groupFile'
import { MetricsReader } from '../../metrics/computeMetrics'
import { ProcessReportService, type ReportCaller } from '../../metrics/reportService'
import { FindingStore } from '../../team/findingStore'
import { END, HOUR, Seed, TEAM, ago } from '../metricsSeed'

/** The base reader reads at this instant. */
export const LATER_REPORT_READ_AT = END
const SUBMITTED_AT = END - 100 * HOUR

const lead: ReportCaller = {
  teamId: TEAM, sessionId: 'chat-lead', group: { id: 'lead', canReportProcess: true } as GroupDefinition, groupIds: new Set(['reviewers']),
}

export function laterReport(): { s: Seed; reports: ProcessReportService; reportId: string; proposalId: string } {
  const s = new Seed()
  const at = (hoursBeforeSubmit: number) => ago(100 + hoursBeforeSubmit)
  const findings = new FindingStore(s.db)
  s.start('chat-r1', 200, { group: 'reviewers', groupFileHash: 'h-a' })
  s.start('chat-dev', 200, { group: 'devs' })
  // A repeat: Y's review fails on A3, X's review keeps F1 open on A3.
  s.task('loop-task', 100 + 60)
  const y = s.result('loop-task', 'chat-dev', 100 + 50, { id: 'result-y' })
  findings.insertSubmission({ teamId: TEAM, taskId: 'loop-task', resultId: y, handoffId: null, kind: 'review', verdict: 'fail', notes: 'n',
    author: { kind: 'agent', sessionId: 'chat-r1' }, counted: true, contractIdentity: 'r1#000000000000', ledgerSeq: 1,
    items: [{ findingId: 'F1', itemKind: 'finding', level: 'P1', clause: 'r1#000000000000 › A3', clauseId: 'A3', evidence: 'src/a.ts:1', impact: 'i',
      reproduction: null, locus: 'src/a.ts', class: 'accepted', reason: 'r', disposition: null, regressed: false }] }, at(49))
  const x = s.result('loop-task', 'chat-dev', 100 + 40, { id: 'result-x' })
  s.db.prepare('UPDATE team_task_results SET supersedes_result_id = ? WHERE id = ?').run(y, x)
  findings.insertSubmission({ teamId: TEAM, taskId: 'loop-task', resultId: x, handoffId: null, kind: 'review', verdict: 'fail', notes: 'n',
    author: { kind: 'agent', sessionId: 'chat-r1' }, counted: true, contractIdentity: 'r1#000000000000', ledgerSeq: 2,
    items: [{ findingId: 'F1', itemKind: 'disposition', level: 'P1', clause: 'r1#000000000000 › A3', clauseId: 'A3', evidence: 'still', impact: null,
      reproduction: null, locus: 'src/a.ts', class: null, reason: null, disposition: 'still-open', regressed: false }] }, at(39))
  // X replaced unreviewed by Z.
  const z = s.result('loop-task', 'chat-dev', 100 + 30, { id: 'result-z' })
  s.db.prepare('UPDATE team_task_results SET supersedes_result_id = ? WHERE id = ?').run(x, z)
  // Idle tasks: blocked before the window and open at the read.
  for (let i = 0; i < 3; i++) {
    s.task(`idle-${i}`, 100 + 400, 'blocked')
    s.status(`idle-${i}`, 'open', 'blocked', 100 + 390)
  }
  let now = SUBMITTED_AT
  const reports = new ProcessReportService(s.db, new MetricsReader(s.db, () => now), { now: () => now })
  const report = reports.submit(lead, { window: '7d', summary: 'Loop metrics, later build.', proposals: [
    { kind: 'change', target_kind: 'group', target: 'reviewers', edit: 'E.', rationale: 'R.', expected: [{ metric: 'first_pass_yield', direction: 'up' }] },
  ] })
  const proposalId = report.proposals[0]!.id
  // The command ledger stamps the wall clock: pin it to the service's.
  try {
    setSystemTime(new Date(now))
    reports.decide(TEAM, { proposalId, decision: 'accepted', commandId: 'd' })
    s.start('chat-r2', 48, { id: 'rev-b', group: 'reviewers', groupFileHash: 'h-b' })
    now = LATER_REPORT_READ_AT
    setSystemTime(new Date(now))
    reports.linkByHuman(TEAM, { proposalId, changeStartId: 'rev-b', commandId: 'l' })
  } finally { setSystemTime() }
  return { s, reports, reportId: report.id, proposalId }
}

/** Every process_* row and agent start, in rowid order, JSON columns parsed. */
export function storedRows(db: Database): Record<string, unknown[]> {
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'process\\_%' ESCAPE '\\' ORDER BY name").all() as Array<{ name: string }>)
    .map(row => row.name).filter(name => !['process_observations'].includes(name))
  const parse = (value: unknown) => {
    if (typeof value !== 'string' || !/^[[{]/.test(value)) return value
    try { return JSON.parse(value) } catch { return value }
  }
  return Object.fromEntries([...tables, 'agent_starts'].map(table => [table,
    (db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all() as Record<string, unknown>[])
      .map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, parse(value)])))]))
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g

/** `value` as JSON with each distinct UUID replaced by `uuid-<n>` in order of first appearance. */
export function normalized(value: unknown): unknown {
  const tokens = new Map<string, string>()
  return JSON.parse(JSON.stringify(value).replace(UUID, uuid => {
    if (!tokens.has(uuid)) tokens.set(uuid, `uuid-${tokens.size + 1}`)
    return tokens.get(uuid)!
  }))
}
