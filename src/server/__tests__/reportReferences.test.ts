// Report references and definition versions (process-workflow-observability
// 6.3): an assessment reference stays frozen at its version while the
// recommendation moves on; a proposal reference revises an accepted
// proposal's prediction without touching its decision or link history; an
// unknown or other-team reference refuses the submission with nothing
// written; and a stored snapshot keeps the definition version and values it
// was written with, older reports (no version) reading as version 1.
import { expect, test } from 'bun:test'
import { METRIC_DEFINITION_VERSION, definitionVersionOf, type ProcessMetrics } from '../../shared/processMetrics'
import type { ProcessReport } from '../../shared/processReports'
import { MetricsReader } from '../metrics/computeMetrics'
import { ProcessReportService, type ReportCaller } from '../metrics/reportService'
import { ReportStore } from '../metrics/reportStore'
import type { GroupDefinition } from '../team/groupFile'
import { advice, appendAssessment, seedRecommendation } from './helpers/workflowFixtures'
import { END, Seed, TEAM } from './metricsSeed'

const OTHER = '/other/.git'
const lead: ReportCaller = { teamId: TEAM, sessionId: 'chat-lead', group: { id: 'lead', canReportProcess: true } as GroupDefinition, groupIds: new Set(['lead', 'reviewers']) }
const change = { kind: 'change', target_kind: 'group', target: 'reviewers', edit: 'Ask for tests first.', rationale: 'Fail rate rose.',
  expected: [{ metric: 'finding_fail_rate', direction: 'down' }] }

function setup() {
  const s = new Seed()
  s.start('chat-rev', 100, { group: 'reviewers', groupFileHash: 'h-a' })
  s.start('chat-rev', 50, { group: 'reviewers', groupFileHash: 'h-b' })
  s.task('t1', 3 * 24)
  const service = new ProcessReportService(s.db, new MetricsReader(s.db, () => END), { now: () => END })
  const counts = () => ['process_reports', 'process_proposals', 'process_report_references']
    .map(table => (s.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n)
  return { s, service, counts }
}

// @covers: process-reports › Reports reference immutable recommendation assessments › Recommendation later changes
test('a report keeps assessment 2 and its frozen evidence after assessment 3 withdraws the advice, and links to the newer one', () => {
  const { s, service } = setup()
  const rec = seedRecommendation(s.db, TEAM)
  appendAssessment(s.db, rec, advice('wait'))
  appendAssessment(s.db, rec, advice('switch', ['codex']))
  const report = service.submit(lead, { window: '1d', summary: 'S.', references: [{ recommendation_id: rec }] })
  const frozen = report.references![0]!
  if (frozen.kind !== 'assessment') throw new Error('kind')
  expect(frozen).toMatchObject({ kind: 'assessment', recommendationId: rec, version: 2, currentVersion: 2 })
  appendAssessment(s.db, rec, advice('resolved'), { state: 'withdrawn' })
  const later = service.report(TEAM, report.id)!.references![0]!
  expect(later).toEqual({ ...frozen, currentVersion: 3, currentState: 'withdrawn' })
  if (later.kind !== 'assessment') throw new Error('kind')
  expect(later.assessment.advice.choice).toBe('switch')
  // An earlier version may be cited explicitly.
  const older = service.submit(lead, { window: '1d', summary: 'S.', references: [{ recommendation_id: rec, version: 1 }] })
  expect(older.references![0]).toMatchObject({ version: 1, currentVersion: 3 })
  s.db.close()
})

test('an unknown, other-team, or malformed reference refuses the submission and writes nothing', () => {
  const { s, service, counts } = setup()
  const mine = seedRecommendation(s.db, TEAM)
  appendAssessment(s.db, mine, advice('wait'))
  const theirs = seedRecommendation(s.db, OTHER)
  appendAssessment(s.db, theirs, advice('wait'))
  s.db.prepare(`INSERT INTO process_digests (id, team_id, local_date, kind, scheduled_at, generated_at, time_zone, local_time, evidence_hash, no_change, content_json)
    VALUES ('dg-other', ?, '2026-01-01', 'scheduled', 'x', 'x', 'UTC', '09:00', 'h', 0, '{}')`).run(OTHER)
  const otherReport = service.submit({ ...lead, teamId: OTHER }, { window: '7d', summary: 'S.', proposals: [change as never] })
  const before = counts()
  for (const [refs, message] of [
    [[{ recommendation_id: 'rec-none' }], 'Reference 1: unknown recommendation of this team: rec-none.'],
    [[{ recommendation_id: theirs }], `Reference 1: unknown recommendation of this team: ${theirs}.`],
    [[{ recommendation_id: mine, version: 2 }], `recommendation ${mine} has no assessment version 2; the current version is 1.`],
    [[{ recommendation_id: mine }, { digest_id: 'dg-other' }], 'Reference 2: unknown digest of this team: dg-other.'],
    [[{ proposal_id: otherReport.proposals[0]!.id }], 'Reference 1: unknown proposal of this team'],
    [[{ recommendation_id: mine, digest_id: 'dg-other' }], 'name exactly one of recommendation_id, digest_id, or proposal_id'],
    [[{}], 'name exactly one of'],
    [[{ digest_id: 'dg-other', version: 1 }], 'version applies only to a recommendation'],
    [Array.from({ length: 21 }, () => ({ recommendation_id: mine })), 'at most 20 references'],
  ] as const) {
    expect(() => service.submit(lead, { window: '7d', summary: 'S.', proposals: [change as never], references: refs as never }), message).toThrow(message)
    expect(counts()).toEqual(before)
  }
  s.db.close()
})

// @covers: process-reports › Recommendation updates preserve proposal decisions › Already approved prompt edit
test('a later report revising an accepted prompt edit cites it; its decision and link history stay intact', () => {
  const { s, service } = setup()
  const first = service.submit(lead, { window: '7d', summary: 'Tighten reviewers.', proposals: [change as never] })
  const proposalId = first.proposals[0]!.id
  service.decide(TEAM, { proposalId, decision: 'accepted', reason: 'ok', commandId: 'decide-1' })
  new ReportStore(s.db).appendLink(TEAM, proposalId, 'link', { startId: 'start-x', hash: 'h-c', at: new Date(END).toISOString() },
    { kind: 'human', sessionId: null }, new Date(END).toISOString())
  const accepted = service.report(TEAM, first.id)!.proposals[0]!
  const history = () => s.db.prepare('SELECT * FROM process_proposal_decisions UNION ALL SELECT proposal_id, team_id, action, change_start_id, change_hash, at FROM process_proposal_link_events').all()
  const rows = JSON.stringify(history())
  const revised = service.submit(lead, { window: '1d', summary: 'Predicted benefit now smaller: fail rate already fell.', references: [{ proposal_id: proposalId }] })
  expect(revised.proposals).toEqual([])
  expect(revised.references).toEqual([{ kind: 'proposal', proposalId, proposal: accepted }])
  expect(accepted.decision).toMatchObject({ decision: 'accepted', reason: 'ok' })
  expect(accepted.linkHistory.map(e => [e.action, e.changeStartId])).toEqual([['link', 'start-x']])
  expect(JSON.stringify(history())).toBe(rows)
  expect(service.report(TEAM, first.id)!.proposals[0]).toEqual(accepted)
  s.db.close()
})

// @covers: team-process-metrics › Report snapshots keep their definition version › Definition changes after a report
test('a report written under an earlier definition version keeps its values and version; new reports carry the current one', () => {
  const { s, service } = setup()
  const current = service.submit(lead, { window: '7d', summary: 'Now.' })
  expect(definitionVersionOf(current.snapshot)).toBe(METRIC_DEFINITION_VERSION)
  // A report stored before definition versions existed: no version field, its own values.
  const old: ProcessMetrics = { ...current.snapshot, metrics: current.snapshot.metrics.slice(0, 2).map(m => ({ ...m, value: 42 })) }
  delete (old as { definitionVersion?: number }).definitionVersion
  delete (old as { bottlenecks?: unknown }).bottlenecks
  const stored = new ReportStore(s.db).insertReport({ teamId: TEAM, authorSession: 'chat-lead', window: '7d', periodStart: old.periodStart,
    periodEnd: old.periodEnd, summary: 'Old.', snapshot: old, proposals: [] }, '2026-01-01T00:00:00.000Z')
  const read = service.report(TEAM, stored.id) as ProcessReport
  expect(definitionVersionOf(read.snapshot)).toBe(1)
  expect(read.snapshot.metrics.map(m => [m.id, m.value])).toEqual(old.metrics.map(m => [m.id, 42]))
  expect(read.references).toEqual([])
  expect(service.list(TEAM).reports.map(r => [r.summary, definitionVersionOf(r.snapshot)])).toEqual([['Now.', METRIC_DEFINITION_VERSION], ['Old.', 1]])
  s.db.close()
})
