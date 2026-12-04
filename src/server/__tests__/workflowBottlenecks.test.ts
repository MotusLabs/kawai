// Bottleneck rules (process-workflow-observability 5.4) over the Table P
// elapsed breakdown, through the production metrics read: review queueing
// yields a queue investigation, holds and dependencies yield intentional
// waiting — neither ever faster-model advice — and a model comparison is an
// improvement only on sooner acceptance with no worse guards ("Fast model
// causes rework"). Snapshots carry the definition version.
import { expect, test } from 'bun:test'
import { METRIC_DEFINITION_VERSION, definitionVersionOf } from '../../shared/processMetrics'
import { readMetrics } from '../metrics/computeMetrics'
import { assessBottlenecks, compareModels } from '../metrics/stages/bottlenecks'
import { END, Seed, TEAM, ago } from './metricsSeed'

function reviewQueued(s: Seed, id: string) {
  s.task(id, 10)
  s.db.prepare(`INSERT INTO team_task_assignments (id, team_id, task_id, request_key, target_kind, target_id, instruction, created_by_kind, handoff_kind, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'group', 'reviewers', 'i', 'system', 'review', ?, ?)`).run(`asg-${id}`, TEAM, id, `asg-${id}`, ago(9), ago(9))
}

test('review queueing yields a queue investigation, never faster-model advice', () => {
  const s = new Seed()
  for (let i = 0; i < 10; i++) reviewQueued(s, `t${i}`)
  const metrics = readMetrics(s.db, TEAM, '7d', null, END)
  const queue = metrics.bottlenecks!.find(b => b.rule === 'queue-investigation')!
  expect(queue).toMatchObject({ causes: ['review-queued'], fasterModel: 'none', insufficient: false, tasks: 10 })
  expect(queue.advice).toContain('A faster model would not shorten this wait')
  expect(metrics.bottlenecks!.some(b => b.fasterModel !== 'none')).toBe(false)
  s.db.close()
})

// @covers: process-observations › Stage and execution state are independent › Intentional hold
test('holds and dependencies are intentional waits with no faster-model advice; small samples are insufficient', () => {
  const s = new Seed()
  s.task('t', 10)
  s.status('t', 'open', 'blocked', 9)
  const [wait] = readMetrics(s.db, TEAM, '7d', null, END).bottlenecks!
  expect(wait).toMatchObject({ rule: 'intentional-wait', fasterModel: 'none', insufficient: true, tasks: 1 })
  s.db.close()
})

test('mostly unknown time is insufficient coverage; no breakdown yields no assessment', () => {
  const elapsed = (rows: Record<string, number>, tasks = 12) => ({
    id: 'stage_elapsed_hours' as const, value: 0, n: 0, insufficient: false, baseline: { value: null, n: 0, insufficient: true },
    approximate: false, partial: false, drill: { tasks: Array.from({ length: tasks }, (_, i) => ({ id: `t${i}`, title: '' })), messages: [] },
    breakdown: Object.entries(rows).map(([key, value]) => ({ key, value, n: 1, insufficient: true, baseline: { value: null, n: 0, insufficient: true } })),
  })
  expect(assessBottlenecks(elapsed({ unknown: 6, execution: 4 })).map(b => b.rule)).toEqual(['insufficient-coverage', 'execution'])
  expect(assessBottlenecks(elapsed({ execution: 9, fix: 2 }))[0]).toMatchObject({ rule: 'execution', fasterModel: 'guarded' })
  expect(assessBottlenecks(elapsed({}))).toEqual([])
  expect(assessBottlenecks(undefined)).toEqual([])
})

// @covers: process-recommendations › Recommendations optimize acceptance time with guardrails › Fast model causes rework
test('shorter turns with more fix iterations and slower acceptance are not an improvement', () => {
  const current = { profile: 'opus', turnMinutes: 12, acceptanceHours: 20, fixIterations: 0.5, firstPassYield: 0.8, n: 12 }
  const fast = { profile: 'flash', turnMinutes: 3, acceptanceHours: 30, fixIterations: 2, firstPassYield: 0.4, n: 12 }
  const verdict = compareModels(current, fast)
  expect(verdict.verdict).toBe('not-an-improvement')
  expect(verdict.reason).toBe('Shorter turns, but acceptance is not sooner, more fix iterations, lower first-pass yield.')
  expect(compareModels(current, { ...fast, acceptanceHours: 10 }).verdict).toBe('not-an-improvement')
  expect(compareModels(current, { ...fast, acceptanceHours: 10, fixIterations: 0.5, firstPassYield: 0.9 }).verdict).toBe('improvement')
  expect(compareModels(current, { ...fast, n: 3 }).verdict).toBe('undetermined')
})

test('a live read carries the current definition version; a stored snapshot without one reads as version 1', () => {
  const s = new Seed()
  expect(readMetrics(s.db, TEAM, '1d', null, END).definitionVersion).toBe(METRIC_DEFINITION_VERSION)
  expect(definitionVersionOf({})).toBe(1)
  s.db.close()
})
