// Checkpoint 1 fixture (process-workflow-observability D2, Table P; advisory
// note-3a3693e2 risk 3): two staggered reviewers on one result. Reviewer A
// runs [10,20); B's handoff is queued [10,12) and runs [12,30); a plan hold
// covers [15,18); the result is accepted at 30. Each review ends at its own
// finding (matched by handoff id, so B does not end at A's finding). Over the
// task's 20 hours: 2 queued, 15 running, 3 hold, and 28 raw reviewer hours.
// The `team_metrics` tool and the Metrics tab's snapshot carry the same
// values. A second variant leaves B unfinished and caps it at the result's
// supersession.
import { expect, test } from 'bun:test'
import type { ServerMessage } from '../../shared/types'
import type { MetricValue, ProcessMetrics } from '../../shared/processMetrics'
import { MetricsReader } from '../metrics/computeMetrics'
import { MetricsConnections } from '../metrics/metricsConnections'
import { metricsHandlers } from '../metrics/metricsTools'
import { ProcessReportService } from '../metrics/reportService'
import { END, Seed, TEAM, ago } from './metricsSeed'

/** Hour `x` of the scenario, as hours before END (the scenario ends at hour 30, 2 h before END). */
const H = (x: number) => 32 - x

function assignment(s: Seed, id: string, created: number, delivered: number, kind: 'review' | 'fix' | null, resultId: string) {
  const message = s.message({ createdHoursAgo: H(created), deliveredHoursAgo: H(delivered), taskId: 't' })
  s.db.prepare(`INSERT INTO team_task_assignments (id, team_id, task_id, request_key, target_kind, target_id, role, instruction,
    created_by_kind, message_id, handoff_kind, result_id, superseded_by, created_at, updated_at)
    VALUES (?, ?, 't', ?, 'group', 'reviewers', NULL, 'i', 'human', ?, ?, ?, NULL, ?, ?)`)
    .run(id, TEAM, id, message, kind, resultId, ago(H(created)), ago(H(created)))
}

function finding(s: Seed, resultId: string, handoff: string, at: number) {
  const id = s.finding('t', resultId, 'rev', 'pass', H(at))
  s.db.prepare('UPDATE team_task_findings SET handoff_id = ? WHERE id = ?').run(handoff, id)
}

function scenario(variant: 'finished' | 'superseded') {
  const s = new Seed()
  s.task('t', H(10))
  s.db.prepare(`UPDATE team_tasks SET plan_id = 'p', plan_change = 'c' WHERE id = 't'`).run()
  const r1 = s.result('t', 'dev', H(10), variant === 'finished' ? { acceptedHoursAgo: H(30) } : {})
  assignment(s, 'rev-a', 10, 10, 'review', r1)
  assignment(s, 'rev-b', 10, 12, 'review', r1)
  s.db.prepare(`INSERT INTO plan_holds (id, team_id, plan_id, scope, rationale, deadline, created_at, command_id, released_at)
    VALUES ('h', ?, 'p', 'changes', 'r', ?, ?, 'cmd', ?)`).run(TEAM, ago(-24), ago(H(15)), ago(H(18)))
  s.db.prepare(`INSERT INTO plan_hold_changes (hold_id, change, released_at) VALUES ('h', 'c', ?)`).run(ago(H(18)))
  finding(s, r1, 'rev-a', 20)
  if (variant === 'finished') finding(s, r1, 'rev-b', 30)
  else {
    // B never files; a new result at 25 supersedes the one it reviewed and is accepted at 30.
    s.result('t', 'dev', H(25), { acceptedHoursAgo: H(30) })
  }
  return s
}

const rowsOf = (m: Pick<MetricValue, 'breakdown'> | undefined) => Object.fromEntries((m?.breakdown ?? []).map(r => [r.key, r.value]))
const stageView = (metrics: ProcessMetrics['metrics']) => ({
  elapsed: rowsOf(metrics.find(m => m.id === 'stage_elapsed_hours')),
  accumulated: rowsOf(metrics.find(m => m.id === 'agent_execution_hours')),
})

async function readBoth(s: Seed) {
  const reader = new MetricsReader(s.db, () => END)
  const tool = await metricsHandlers({ teamOf: () => TEAM, reader }, 'chat-lead').team_metrics({ window: '7d', detail: 'full' }) as ProcessMetrics
  const messages: ServerMessage[] = []
  const connections = new MetricsConnections({
    teamScopes: { resolve: async (path: string) => (path === '/repo' ? { teamId: TEAM } : null) },
    metrics: reader, reports: new ProcessReportService(s.db, reader, { now: () => END }),
  } as never)
  await connections.handle({ send: (m: ServerMessage) => messages.push(m) } as never, { type: 'process-metrics-open', teamPath: '/repo', window: '7d', slice: null })
  const snapshot = messages.find((m): m is Extract<ServerMessage, { type: 'process-metrics-snapshot' }> => m.type === 'process-metrics-snapshot')!
  return { tool: stageView(tool.metrics), tab: stageView(snapshot.metrics!.metrics) }
}

test('CP1: staggered reviewers with a hold and a queued second handoff partition 2 queued, 15 running, 3 hold; 28 raw reviewer hours; tool equals tab', async () => {
  const s = scenario('finished')
  const { tool, tab } = await readBoth(s)
  expect(tool.elapsed).toEqual({ 'review-queued': 2, 'review-running': 15, hold: 3 })
  expect(tool.accumulated['review-running']).toBe(28)
  expect(tab).toEqual(tool)
  s.db.close()
})

test('CP1: an unfinished reviewer is capped at the supersession of the result it reviewed', async () => {
  const s = scenario('superseded')
  const { tool, tab } = await readBoth(s)
  // A runs [10,20), B [12,25) then stops at supersession; [25,30) has no known cause.
  expect(tool.accumulated['review-running']).toBe(10 + 13)
  expect(tool.elapsed).toEqual({ 'review-queued': 2, 'review-running': 10, hold: 3, unknown: 5 })
  expect(tab).toEqual(tool)
  s.db.close()
})
