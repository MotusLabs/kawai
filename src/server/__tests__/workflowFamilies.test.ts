// Acceptance cohorts, stage partition over canonical rows, and unfinished
// work (process-workflow-observability D1/D2, tasks 5.1–5.3), through the
// production load (`loadMetricsInputs`) and the family module over a seeded
// database: first acceptance in the window only, mechanism breakdown, done
// without acceptance, reacceptance as rework, queued and parallel review,
// supersession, holds and dependencies, unknown spans, agent time above
// elapsed, completion bias, and mixed authors.
import { expect, test } from 'bun:test'
import { METRIC_DEF_BY_ID, type MetricId } from '../../shared/processMetrics'
import { metricsContext } from '../metrics/metricsContext'
import { loadMetricsInputs } from '../metrics/metricsQuery'
import { readMetrics } from '../metrics/computeMetrics'
import { aggregate, rows, type Observation } from '../metrics/slices'
import { acceptanceObservations, stageObservations } from '../metrics/stages/workflowFamilies'
import { flowObservations } from '../metrics/flow'
import { DAY, END, HOUR, Seed, TEAM, ago } from './metricsSeed'

const week = (s: Seed) => metricsContext(loadMetricsInputs(s.db, TEAM, END - 14 * DAY, END), END - 7 * DAY, END)
const all = (s: Seed) => { const ctx = week(s); return [...acceptanceObservations(ctx), ...stageObservations(ctx)] }
const value = (obs: Observation[], id: MetricId) => aggregate(METRIC_DEF_BY_ID.get(id)!, obs.filter(o => o.metric === id))
const breakdown = (obs: Observation[], id: MetricId) =>
  Object.fromEntries(rows(METRIC_DEF_BY_ID.get(id)!, obs.filter(o => o.metric === id), [], o => o.key).map(r => [r.key, r.value]))

function accept(s: Seed, resultId: string, kind: 'human' | 'agent' | 'system') {
  s.db.prepare('UPDATE team_task_results SET accepted_by_kind = ? WHERE id = ?').run(kind, resultId)
}

let seq = 0
function assignment(s: Seed, taskId: string, opts: { createdHoursAgo: number; deliveredHoursAgo?: number; kind?: 'review' | 'qa' | 'fix' | null; supersededBy?: string; id?: string }) {
  const id = opts.id ?? `asg-${++seq}`
  const message = opts.deliveredHoursAgo === undefined ? null
    : s.message({ createdHoursAgo: opts.createdHoursAgo, deliveredHoursAgo: opts.deliveredHoursAgo, taskId })
  s.db.prepare(`INSERT INTO team_task_assignments (id, team_id, task_id, request_key, target_kind, target_id, role, instruction,
    created_by_kind, message_id, handoff_kind, superseded_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'group', 'devs', NULL, 'i', 'human', ?, ?, ?, ?, ?)`)
    .run(id, TEAM, taskId, id, message, opts.kind ?? null, opts.supersededBy ?? null, ago(opts.createdHoursAgo), ago(opts.createdHoursAgo))
  return id
}

function findingOn(s: Seed, taskId: string, resultId: string, handoffId: string, hoursAgo: number, verdict: 'pass' | 'fail' = 'pass') {
  const id = s.finding(taskId, resultId, 'rev', verdict, hoursAgo)
  s.db.prepare('UPDATE team_task_findings SET handoff_id = ? WHERE id = ?').run(handoffId, id)
}

// @covers: team-process-metrics › Acceptance time is the primary optimization metric › Done without acceptance
test('done without acceptance counts toward first-done lead time, not the acceptance cohort, and is a coverage gap', () => {
  const s = new Seed()
  s.task('t', 30)
  s.result('t', 'dev', 20)
  s.status('t', 'active', 'done', 10)
  const ctx = week(s)
  expect(value(flowObservations(ctx), 'lead_time_p50').n).toBe(1)
  const obs = all(s)
  expect(value(obs, 'acceptance_time_p50').n).toBe(0)
  expect(value(obs, 'closed_without_acceptance').value).toBe(1)
  expect(breakdown(obs, 'closed_without_acceptance')).toEqual({ done: 1 })
  s.db.close()
})

// @covers: team-process-metrics › Acceptance time is the primary optimization metric › Reaccepted task
test('a task first accepted before the window and reaccepted inside it is rework, never re-entering the cohort', () => {
  const s = new Seed()
  s.task('t', 12 * 24)
  s.result('t', 'dev', 11 * 24, { acceptedHoursAgo: 10 * 24 })
  s.status('t', 'active', 'done', 10 * 24)
  s.status('t', 'done', 'active', 3 * 24)
  s.result('t', 'dev', 2 * 24, { acceptedHoursAgo: 24 })
  const obs = all(s)
  expect(value(obs, 'acceptance_time_p50').n).toBe(0)
  expect(value(obs, 'post_acceptance_rework').value).toBe(1)
  s.db.close()
})

test('acceptance time runs creation to the first acceptance, not the first done, keyed by mechanism', () => {
  const s = new Seed()
  s.task('creator', 50)
  const a = s.result('creator', 'dev', 40, { acceptedHoursAgo: 30 })
  accept(s, a, 'agent')
  s.status('creator', 'active', 'done', 10)
  s.task('manual', 20)
  const b = s.result('manual', 'dev', 15, { acceptedHoursAgo: 10 })
  accept(s, b, 'human')
  // First acceptance before the window: outside the cohort even though its done is inside.
  s.task('early', 20 * 24)
  s.result('early', 'dev', 15 * 24, { acceptedHoursAgo: 9 * 24 })
  s.status('early', 'active', 'done', 2 * 24)
  const obs = all(s)
  const p90 = value(obs, 'acceptance_time_p90')
  expect(p90.n).toBe(2)
  expect(p90.value).toBe(20) // creator: 50 → 30 h ago; not 40 h (creation to done)
  expect(breakdown(obs, 'acceptance_time_p50')).toEqual({ creator: 20, manual: 10 })
  s.db.close()
})

test('system acceptance through a landing is keyed by its landing mechanism', () => {
  const s = new Seed()
  s.task('t', 10)
  const r = s.result('t', 'dev', 8, { acceptedHoursAgo: 5 })
  accept(s, r, 'system')
  s.db.prepare(`INSERT INTO plan_execution_changes (execution_id, change, team_id, position, state, task_id, updated_at)
    VALUES ('e', 'c', ?, 0, 'landed', 't', ?)`).run(TEAM, ago(5))
  s.db.prepare(`INSERT INTO plan_execution_rounds (id, execution_id, change, attempt_id, number, result_id, commit_sha, fix_round)
    VALUES ('round', 'e', 'c', 'a', 1, ?, 'sha', 0)`).run(r)
  s.db.prepare(`INSERT INTO plan_change_landings (plan_id, change, execution_id, team_id, mechanism, head_sha, base_sha, merge_sha, landed_at, tree_verified)
    VALUES ('p', 'c', 'e', ?, 'direct', 'sha', 'b', 'm', ?, 1)`).run(TEAM, ago(5))
  expect(breakdown(all(s), 'acceptance_time_p50')).toEqual({ 'direct-landing': 5 })
  s.db.close()
})

test('first-pass yield, fix iterations, and tokens of the accepted cohort stop at the first acceptance', () => {
  const s = new Seed()
  s.task('t', 40)
  const first = s.result('t', 'dev', 30)
  s.finding('t', first, 'rev', 'fail', 28)
  s.usage('dev', 29, 1000, { taskId: 't' })
  s.result('t', 'dev', 20, { acceptedHoursAgo: 15 })
  s.usage('dev', 5, 7000, { taskId: 't' }) // after acceptance: not part of the accepted cost
  s.result('t', 'dev', 4) // post-acceptance rework
  const obs = all(s)
  expect(value(obs, 'accepted_first_pass_yield').value).toBe(0)
  expect(value(obs, 'accepted_fix_iterations').value).toBe(1)
  expect(value(obs, 'tokens_per_accepted_task').value).toBe(1000)
  expect(value(obs, 'post_acceptance_rework').value).toBe(1)
  s.db.close()
})

// @covers: team-process-metrics › Stage measurements distinguish turnaround and execution › Review handoff still queued
test('an undelivered review handoff is queueing, never reviewer execution', () => {
  const s = new Seed()
  s.task('t', 10)
  assignment(s, 't', { createdHoursAgo: 6, kind: 'review' })
  const obs = all(s)
  const elapsed = breakdown(obs, 'stage_elapsed_hours')
  expect(elapsed['review-queued']).toBe(6)
  expect(elapsed['review-running']).toBeUndefined()
  expect(value(obs, 'agent_execution_hours').n).toBe(0)
  s.db.close()
})

test('parallel reviewers count once in elapsed time and twice in accumulated agent time', () => {
  const s = new Seed()
  s.task('t', 10)
  const r = s.result('t', 'dev', 9)
  const a = assignment(s, 't', { createdHoursAgo: 8, deliveredHoursAgo: 6, kind: 'review' })
  const b = assignment(s, 't', { createdHoursAgo: 8, deliveredHoursAgo: 6, kind: 'qa' })
  findingOn(s, 't', r, a, 4)
  findingOn(s, 't', r, b, 4)
  const obs = all(s)
  const elapsed = breakdown(obs, 'stage_elapsed_hours')
  expect(elapsed['review-queued']).toBe(2)
  expect(elapsed['review-running']).toBe(2)
  expect(breakdown(obs, 'agent_execution_hours')['review-running']).toBe(4)
  // Agent time may exceed elapsed review time.
  expect(breakdown(obs, 'agent_execution_hours')['review-running']!).toBeGreaterThan(elapsed['review-running']!)
  s.db.close()
})

test('a superseded execution ends at its successor, a fix runs to the next result, and gaps stay unknown', () => {
  const s = new Seed()
  s.task('t', 12)
  const second = assignment(s, 't', { createdHoursAgo: 8, deliveredHoursAgo: 7, id: 'asg-second' })
  assignment(s, 't', { createdHoursAgo: 11, deliveredHoursAgo: 10, supersededBy: second })
  s.result('t', 'dev', 5)
  assignment(s, 't', { createdHoursAgo: 4, deliveredHoursAgo: 3, kind: 'fix' })
  s.result('t', 'dev', 1, { acceptedHoursAgo: 0.5 })
  const elapsed = breakdown(all(s), 'stage_elapsed_hours')
  // created 12h ago → accepted 0.5h ago: execution 10→8 and 7→5, fix 3→1; the rest unknown.
  expect(elapsed.execution).toBe(4)
  expect(elapsed.fix).toBe(2)
  expect(elapsed.unknown).toBeCloseTo(5.5, 6)
  s.db.close()
})

// @covers: process-observations › Stage and execution state are independent › Intentional hold
test('a plan hold and a blocked span outrank running work and are intentional waits', () => {
  const s = new Seed()
  s.task('t', 10)
  s.db.prepare(`UPDATE team_tasks SET plan_id = 'p', plan_change = 'c' WHERE id = 't'`).run()
  assignment(s, 't', { createdHoursAgo: 9, deliveredHoursAgo: 9 })
  s.db.prepare(`INSERT INTO plan_holds (id, team_id, plan_id, scope, rationale, deadline, created_at, command_id, released_at)
    VALUES ('h', ?, 'p', 'changes', 'r', ?, ?, 'cmd', NULL)`).run(TEAM, ago(-24), ago(6))
  s.db.prepare(`INSERT INTO plan_hold_changes (hold_id, change, released_at) VALUES ('h', 'c', ?)`).run(ago(4))
  s.status('t', 'active', 'blocked', 3)
  s.status('t', 'blocked', 'active', 2)
  const elapsed = breakdown(all(s), 'stage_elapsed_hours')
  expect(elapsed.hold).toBe(2)
  expect(elapsed.dependency).toBe(1)
  expect(elapsed.execution).toBe(6)
  expect(elapsed.unknown).toBe(1)
  s.db.close()
})

// @covers: team-process-metrics › Unfinished work is visible beside completion metrics › Completion bias
test('short tasks finishing beside long blocked ones still show the unfinished tasks and their ages', () => {
  const s = new Seed()
  for (const id of ['a', 'b']) {
    s.task(id, 3)
    s.result(id, 'dev', 2, { acceptedHoursAgo: 1 })
    s.status(id, 'active', 'done', 1)
  }
  s.task('long1', 5 * 24, 'blocked')
  s.status('long1', 'open', 'blocked', 4 * 24)
  s.task('long2', 9 * 24, 'active')
  const metrics = readMetrics(s.db, TEAM, '7d', null, END)
  const byId = new Map(metrics.metrics.map(m => [m.id, m]))
  expect(byId.get('acceptance_time_p50')!.n).toBe(2)
  expect(byId.get('unfinished_tasks')!.value).toBe(2)
  expect(Object.fromEntries(byId.get('unfinished_tasks')!.breakdown!.map(r => [r.key, r.value]))).toEqual({ dependency: 1, unknown: 1 })
  expect(byId.get('unfinished_age_p90')!.value).toBe(9 * 24)
  s.db.close()
})

// @covers: process-observations › Parallel execution does not inflate task elapsed time › Long-running incomplete task
test('a task with no accepted result after two days stays visible with its age, never a zero-duration completion', () => {
  const s = new Seed()
  s.task('t', 2 * 24 + 1, 'active')
  const obs = all(s)
  expect(value(obs, 'unfinished_tasks').value).toBe(1)
  expect(value(obs, 'unfinished_age_p50').value).toBe(49)
  expect(value(obs, 'acceptance_time_p50').n).toBe(0)
  s.db.close()
})

test('a task accepted after two workers is not credited wholly to the last one', () => {
  const s = new Seed()
  s.start('first', 30, { id: 'start-first', profile: 'glm' })
  s.start('second', 30, { id: 'start-second', profile: 'opus' })
  s.task('t', 20)
  s.result('t', 'first', 15)
  s.result('t', 'second', 5, { acceptedHoursAgo: 4 })
  const metrics = readMetrics(s.db, TEAM, '7d', { kind: 'profile' }, END)
  const fixes = metrics.metrics.find(m => m.id === 'accepted_fix_iterations')!
  const rowsByKey = Object.fromEntries(fixes.slices!.map(r => [r.key, r]))
  expect(Object.keys(rowsByKey)).toEqual(['glm'])
  expect(rowsByKey.glm!.mixed).toBe(1)
  s.db.close()
})

test('existing metric ids keep their order and definitions ahead of the appended ones', () => {
  const s = new Seed()
  const ids = readMetrics(s.db, TEAM, '7d', null, END).metrics.map(m => m.id)
  expect(ids.slice(0, 24)).toEqual([
    'lead_time_p50', 'lead_time_p90',
    'mail_wait_normal_p50', 'mail_wait_normal_p90', 'mail_wait_urgent_p50', 'mail_wait_urgent_p90',
    'first_pass_yield', 'finding_fail_rate', 'fix_iterations', 'reopen_rate',
    'coverage_result', 'coverage_findings', 'accepted_result_share',
    'mail_share', 'task_mail_per_task', 'friction_total', 'friction_per_task',
    'limit_tax_hours', 'tokens_total', 'tokens_per_task',
    'tool_failure_rate', 'tool_first_attempt_success', 'tool_abandoned_streaks', 'tool_mean_failures_before_recovery',
  ])
  expect(HOUR).toBe(3_600_000)
  s.db.close()
})
