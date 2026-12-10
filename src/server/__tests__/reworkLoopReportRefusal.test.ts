// rework-loop-metrics task 3.7 (D7, A6): a process proposal whose expected
// effect names one of the four loop metrics is refused at the server write,
// before any row is written, naming the metric; every metric id accepted
// before stays accepted; and the base build (6f9a7aca) reads a report this
// build writes — a version-3 snapshot with the loop metrics and new entries,
// and an accepted, linked proposal on an existing id — without error. The
// base read is recorded in fixtures/reworkLoopLaterReport.json (how:
// helpers/reworkLoopLaterReport.ts); this test proves the rows it read are
// exactly the rows this build writes now.
import { expect, test } from 'bun:test'
import { LOOP_METRIC_IDS, METRIC_IDS } from '../../shared/processMetrics'
import type { GroupDefinition } from '../team/groupFile'
import { MetricsReader } from '../metrics/computeMetrics'
import { ProcessReportService, type ReportCaller } from '../metrics/reportService'
import later from './fixtures/reworkLoopLaterReport.json'
import { laterReport, normalized, storedRows } from './helpers/reworkLoopLaterReport'
import { END, Seed, TEAM } from './metricsSeed'

const lead: ReportCaller = {
  teamId: TEAM, sessionId: 'chat-lead', group: { id: 'lead', canReportProcess: true } as GroupDefinition, groupIds: new Set(['reviewers']),
}
const proposal = (metric: string, direction: 'up' | 'down') => ({
  kind: 'change', target_kind: 'group', target: 'reviewers', edit: 'E.', rationale: 'R.', expected: [{ metric, direction }],
})
const counts = (s: Seed) => ['process_reports', 'process_proposals', 'process_report_references']
  .map(table => (s.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n)

function service() {
  const s = new Seed()
  return { s, reports: new ProcessReportService(s.db, new MetricsReader(s.db, () => END), { now: () => END }) }
}

// @covers: team-process-metrics › Loop metrics are not proposal effects yet › A proposal expecting fewer repeats
test('a proposal expecting any loop metric to move is refused naming it, and no report, proposal, or effect is stored', () => {
  const { s, reports } = service()
  const before = counts(s)
  for (const metric of LOOP_METRIC_IDS) {
    for (const direction of ['down', 'up'] as const) {
      // Beside an accepted effect, and as the only one.
      for (const expected of [[{ metric: 'first_pass_yield', direction: 'up' }, { metric, direction }], [{ metric, direction }]]) {
        expect(() => reports.submit(lead, { window: '7d', summary: 'S.', proposals: [{ ...proposal(metric, direction), expected }] }))
          .toThrow(`${metric} is a loop metric and cannot be a proposal's expected effect yet`)
        expect(counts(s)).toEqual(before)
      }
    }
  }
  // A second, valid proposal before the refused one writes nothing either.
  expect(() => reports.submit(lead, { window: '7d', summary: 'S.', proposals: [proposal('first_pass_yield', 'up'), proposal('repeat_finding_share', 'down')] }))
    .toThrow('Proposal 2: repeat_finding_share')
  expect(counts(s)).toEqual(before)
  s.db.close()
})

// @covers: team-process-metrics › Loop metrics are not proposal effects yet › An existing effect still works
test('every metric id accepted before the change is still accepted as an expected effect', () => {
  const { s, reports } = service()
  const report = reports.submit(lead, { window: '7d', summary: 'S.', proposals: [proposal('first_pass_yield', 'up')] })
  expect(report.proposals.map(p => p.expected)).toEqual([[{ metric: 'first_pass_yield', direction: 'up' }]])
  expect(counts(s)).toEqual([1, 1, 0])
  const earlier = METRIC_IDS.filter(id => !LOOP_METRIC_IDS.includes(id))
  expect(earlier).toHaveLength(METRIC_IDS.length - 4)
  const all = reports.submit(lead, { window: '7d', summary: 'All.', proposals: [{ ...proposal('first_pass_yield', 'up'),
    expected: earlier.map(metric => ({ metric, direction: 'up' })) }] })
  expect(all.proposals[0]!.expected.map(e => e.metric)).toEqual(earlier)
  // The loop metrics stay readable.
  expect(all.snapshot.metrics.filter(m => LOOP_METRIC_IDS.includes(m.id)).map(m => m.id)).toEqual([...LOOP_METRIC_IDS])
  s.db.close()
})

// @covers: team-process-metrics › Loop metrics are not proposal effects yet › The earlier build reads a later report
test('the base build reads the report this build writes — loop metrics, new entries, an accepted linked proposal — without error', () => {
  const { s, reports, reportId } = laterReport()
  const rows = normalized({ base: later.base, rows: storedRows(s.db) }) as { rows: unknown }
  // The rows the base read are the rows this build writes.
  expect(rows.rows).toEqual(later.rows)
  const base = later.baseRead as unknown as { report: any; list: { reports: Array<{ id: string }> } }
  const reportToken = (later.rows as any).process_reports[0].id
  expect(base.report.id).toBe(reportToken)
  expect(base.list.reports.map(r => r.id)).toContain(reportToken)
  expect(base.report.snapshot.definitionVersion).toBe(3)
  expect(base.report.snapshot.metrics.filter((m: { id: string }) => LOOP_METRIC_IDS.includes(m.id as never)).map((m: { id: string; n: number }) => [m.id, m.n]))
    .toEqual([['repeat_finding_share', 1], ['writer_sessions_per_reviewed_task', 1], ['reviewer_sessions_per_reviewed_task', 1], ['unreviewed_result_share', 2]])
  expect(base.report.snapshot.bottlenecks.map((b: { rule: string }) => b.rule)).toContain('idle-backlog')
  const [read] = base.report.proposals
  expect([read.decision.decision, read.link.changeStartId, read.outcome.map((o: { metric: string }) => o.metric)]).toEqual(['accepted', 'rev-b', ['first_pass_yield']])
  // This build reads the same report too.
  expect(reports.report(TEAM, reportId)!.proposals[0]!.outcome!.map(o => o.metric)).toEqual(['first_pass_yield'])
  s.db.close()
})
