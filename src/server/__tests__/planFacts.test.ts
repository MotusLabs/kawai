// Plan fact adapters (process-workflow-observability D8, 10.1), through the
// production read (`readMetrics` over `loadMetricsInputs`): a hold or a pause
// awaiting the owner is a named wait in Table P, while a stall alert is not a
// wait and changes no cause; each stall episode counts once however often
// supervision re-detects it, and stop and P0 alerts never count; a withdrawn
// pause target never waited and a decided one stops at the owner's decision;
// an integration-branch landing is acceptance at the result's acceptance,
// before any promotion; applied revisions count after the execution's start
// row; and capabilities the schema lacks read `absent`, never zero.
import { expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import type { MetricId, ProcessMetrics } from '../../shared/processMetrics'
import { readMetrics } from '../metrics/computeMetrics'
import { planCapabilities } from '../metrics/stages/planFacts'
import { StallAlertStore } from '../plans/supervision/stallAlertStore'
import { END, HOUR, Seed, TEAM, ago } from './metricsSeed'

const week = (s: Seed) => readMetrics(s.db, TEAM, '7d', null, END)
const metric = (m: ProcessMetrics, id: MetricId) => m.metrics.find(v => v.id === id)!
const causes = (m: ProcessMetrics) => Object.fromEntries((metric(m, 'stage_elapsed_hours').breakdown ?? []).map(r => [r.key, r.value]))

function planTask(s: Seed) {
  s.task('t', 10)
  s.db.prepare(`UPDATE team_tasks SET plan_id = 'p', plan_change = 'c' WHERE id = 't'`).run()
  const message = s.message({ createdHoursAgo: 10, deliveredHoursAgo: 10, taskId: 't' })
  s.db.prepare(`INSERT INTO team_task_assignments (id, team_id, task_id, request_key, target_kind, target_id, role, instruction,
    created_by_kind, message_id, handoff_kind, superseded_by, created_at, updated_at)
    VALUES ('asg', ?, 't', 'asg', 'group', 'devs', NULL, 'i', 'human', ?, NULL, NULL, ?, ?)`).run(TEAM, message, ago(10), ago(10))
}

function execution(s: Seed) {
  s.db.prepare(`INSERT INTO plan_executions (id, team_id, plan_id, revision, content_hash, report_id, input_hash, landing_mode, base_branch, base_commit,
    floor_json, max_parallel, merge_method, state, started_at) VALUES ('e', ?, 'p', 1, 'h', 'rep', 'i', 'direct', 'master', 'b', '{}', 1, 'merge', 'running', ?)`)
    .run(TEAM, ago(10))
}

function pause(s: Seed, id: string, target: { createdHoursAgo: number; closedHoursAgo?: number; decidedHoursAgo?: number; withdrawn?: boolean }) {
  s.db.prepare(`INSERT INTO plan_pauses (id, team_id, plan_id, execution_id, hold_id, deadline, created_at, command_id, closed_at)
    VALUES (?, ?, 'p', 'e', 'h', ?, ?, ?, ?)`).run(id, TEAM, ago(-24), ago(target.createdHoursAgo), `cmd-${id}`,
    target.closedHoursAgo === undefined ? null : ago(target.closedHoursAgo))
  s.db.prepare(`INSERT INTO plan_pause_targets (pause_id, change, stage, assignment_id, withdrawn, decided_at) VALUES (?, 'c', 'implementing', 'asg', ?, ?)`)
    .run(id, target.withdrawn ? 1 : 0, target.decidedHoursAgo === undefined ? null : ago(target.decidedHoursAgo))
}

test('a pause awaiting the owner is a named wait; a stall alert during it is counted once and changes no cause', () => {
  const s = new Seed()
  planTask(s)
  execution(s)
  const without = causes(week(s))
  pause(s, 'pz', { createdHoursAgo: 6, closedHoursAgo: 2, decidedHoursAgo: 3 })
  const stalls = new StallAlertStore(s.db, () => new Date(END - 5 * HOUR))
  const episode = { teamId: TEAM, planId: 'p', executionId: 'e', change: 'c', kind: 'no-progress', episodeKey: 'ep-1', detail: {}, messageId: null } as const
  expect(stalls.insert(episode).inserted).toBe(true)
  // Supervision re-detects the same episode after a restart: no second alert, no second count.
  expect(stalls.insert(episode).inserted).toBe(false)
  stalls.insert({ ...episode, kind: 'stopped', episodeKey: 'stop-1' })
  stalls.insert({ ...episode, kind: 'review-p0', episodeKey: 'p0-1' })
  const m = week(s)
  // The pause waits from its creation to the owner's decision on the target (3 h), not to its close.
  expect(causes(m).hold).toBe(3)
  expect(causes(m).execution).toBe(without.execution! - 3)
  expect(metric(m, 'plan_stall_episodes').value).toBe(1)
  // The stall changed no cause: removing every alert leaves the partition as it was.
  s.db.prepare('DELETE FROM plan_stall_alerts').run()
  expect(causes(week(s))).toEqual(causes(m))
  expect(metric(week(s), 'plan_stall_episodes').value).toBeNull()
  s.db.close()
})

test('a withdrawn pause target never waited; an undecided target waits until the pause closes', () => {
  const s = new Seed()
  planTask(s)
  execution(s)
  pause(s, 'gone', { createdHoursAgo: 8, closedHoursAgo: 1, withdrawn: true })
  expect(causes(week(s)).hold).toBeUndefined()
  pause(s, 'open', { createdHoursAgo: 4, closedHoursAgo: 3 })
  expect(causes(week(s)).hold).toBe(1)
  s.db.close()
})

test('an integration-branch landing is acceptance at the result’s acceptance, before any promotion', () => {
  const s = new Seed()
  s.task('t', 10)
  const r = s.result('t', 'dev', 8, { acceptedHoursAgo: 5 })
  s.db.prepare(`UPDATE team_task_results SET accepted_by_kind = 'system' WHERE id = ?`).run(r)
  s.db.prepare(`INSERT INTO plan_execution_changes (execution_id, change, team_id, position, state, task_id, updated_at)
    VALUES ('e', 'c', ?, 0, 'landed', 't', ?)`).run(TEAM, ago(5))
  s.db.prepare(`INSERT INTO plan_execution_rounds (id, execution_id, change, attempt_id, number, result_id, commit_sha, fix_round)
    VALUES ('round', 'e', 'c', 'a', 1, ?, 'sha', 0)`).run(r)
  s.db.prepare(`INSERT INTO plan_change_landings (plan_id, change, execution_id, team_id, mechanism, head_sha, base_sha, merge_sha, landed_at, tree_verified)
    VALUES ('p', 'c', 'e', ?, 'integration-branch', 'sha', 'b', 'm', ?, 1)`).run(TEAM, ago(5))
  s.db.prepare(`INSERT INTO plan_integration_candidates (id, team_id, branch, seq, kind, execution_id, change, result_id, round_id, promotion_id,
    baseline_sha, commit_sha, tree_sha, state, created_at) VALUES ('cand', ?, 'kawai/int', 1, 'change', 'e', 'c', ?, 'round', NULL, 'b', 'sha', 'tree', 'landed', ?)`)
    .run(TEAM, r, ago(5))
  const m = week(s)
  const acceptance = metric(m, 'acceptance_time_p50')
  expect(Object.fromEntries((acceptance.breakdown ?? []).map(row => [row.key, row.value]))).toEqual({ 'integration-landing': 5 })
  expect(m.planCapabilities?.integration).toBe('available')
  s.db.close()
})

test('applied revisions count after the execution’s start row', () => {
  const s = new Seed()
  execution(s)
  const row = s.db.prepare(`INSERT INTO plan_execution_revisions (execution_id, seq, revision, content_hash, report_id, input_hash, applied_at)
    VALUES ('e', ?, ?, 'h', 'rep', 'i', ?)`)
  row.run(1, 1, ago(10))
  expect(metric(week(s), 'plan_revisions_applied').value).toBeNull()
  row.run(2, 2, ago(3))
  row.run(3, 3, ago(2))
  expect(metric(week(s), 'plan_revisions_applied').value).toBe(2)
  // Another team's execution never counts here.
  s.db.prepare(`UPDATE plan_executions SET team_id = 'other'`).run()
  expect(metric(week(s), 'plan_revisions_applied').value).toBeNull()
  s.db.close()
})

test('plan capabilities read from the installed schema: absent tables are absent, never zero', () => {
  const s = new Seed()
  expect(week(s).planCapabilities).toEqual({ holds: 'available', pauses: 'available', checkpoints: 'available', stalls: 'available',
    landings: 'available', integration: 'available', revisionApply: 'available' })
  s.db.close()
  const bare = new Database(':memory:')
  expect(Object.values(planCapabilities(bare))).toEqual(Array(7).fill('absent'))
  bare.exec('CREATE TABLE plan_stall_alerts (id TEXT)')
  expect(planCapabilities(bare).stalls).toBe('available')
  expect(planCapabilities(bare).revisionApply).toBe('absent')
  bare.close()
})
