// Bottleneck rules (process-workflow-observability 5.4) over the Table P
// elapsed breakdown, through the production metrics read: review queueing
// yields a queue investigation, holds and dependencies yield intentional
// waiting — neither ever faster-model advice — and a model comparison is an
// improvement only on sooner acceptance with no worse guards ("Fast model
// causes rework"). Snapshots carry the definition version. Since
// rework-loop-metrics 2.1 the rules read the prepared active view: a review's
// queue is proved by its instruction's recorded send, so the queue fixture is
// written through the production stores (`ReworkWorld`).
import { afterAll, expect, test } from 'bun:test'
import { METRIC_DEFINITION_VERSION, definitionVersionOf } from '../../shared/processMetrics'
import { readMetrics } from '../metrics/computeMetrics'
import type { PreparedBottlenecks } from '../metrics/stages/activeView'
import { assessBottlenecks, compareModels } from '../metrics/stages/bottlenecks'
import { emptyCauseTotals } from '../metrics/stages/partition'
import { END, Seed, TEAM } from './metricsSeed'
import { HOUR, ReworkWorld, TEAM as WORLD_TEAM, removeWorlds } from './helpers/reworkLoopWorld'

afterAll(removeWorlds)

test('review queueing yields a queue investigation, never faster-model advice', () => {
  const w = new ReworkWorld()
  const end = Date.parse('2026-11-20T00:00:00.000Z')
  // Ten tasks, each with a result and a review handoff sent 9 h before the end and never claimed.
  for (let i = 0; i < 10; i++) {
    const task = w.task(end - 10 * HOUR, `t${i}`)
    const result = w.result(task.id, end - 10 * HOUR)
    w.dispatch(task.id, end - 9 * HOUR, 'review', result.id)
  }
  const metrics = readMetrics(w.db.db, WORLD_TEAM, '7d', null, end)
  const queue = metrics.bottlenecks!.find(b => b.rule === 'queue-investigation')!
  expect(queue).toMatchObject({ causes: ['review-queued'], fasterModel: 'none', insufficient: false, tasks: 10, hours: 90, share: 1 })
  expect(queue.advice).toContain('A faster model would not shorten this wait')
  expect(metrics.bottlenecks!.some(b => b.fasterModel !== 'none')).toBe(false)
  w.close()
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

test('mostly unknown time is insufficient coverage; no active task yields no assessment', () => {
  const prepared = (rows: Partial<PreparedBottlenecks['elapsed']>, activeCount = 12): PreparedBottlenecks => ({
    from: 0, to: 1, tasks: [], activeCount, elapsed: { ...emptyCauseTotals(), ...rows }, idle: { count: 0, hours: 0, ageHours: [] },
    unplaced: { tasks: 0, assignments: 0 }, agent: { fix: 0, execution: 0, 'review-running': 0 }, nF: 0, nE: 0, union: 0, assignments: [],
  })
  expect(assessBottlenecks(prepared({ unknown: 6, execution: 4 })).map(b => b.rule)).toEqual(['insufficient-coverage', 'execution'])
  expect(assessBottlenecks(prepared({ execution: 9, fix: 2 }))[0]).toMatchObject({ rule: 'execution', fasterModel: 'guarded' })
  expect(assessBottlenecks(prepared({}))).toEqual([])
  expect(assessBottlenecks(prepared({ execution: 9 }, 0))).toEqual([])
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
