// Table B of rework-loop-metrics (task 2.1, A1): the four existing rules read
// the prepared input's active tasks. The fixture (`helpers/reworkLoopTableB.ts`)
// is written through the production stores and read live over 7 days. Each
// test first asserts the prepared figures the table states (each cause's
// accumulated hours equal its primary elapsed hours; never below them when
// one interval overlaps), then the entries the production read returns. B2
// is the control: the same records through the base rule over the stage
// metric, whose legacy query loads all 55 tasks.
import { afterAll, expect, test } from 'bun:test'
import type { BottleneckAssessment, ProcessMetrics } from '../../shared/processMetrics'
import { readMetrics } from '../metrics/computeMetrics'
import { loadMetricsInputs } from '../metrics/metricsQuery'
import { prepareBottlenecks, type PreparedBottlenecks } from '../metrics/stages/activeView'
import { assessBottlenecks, assessStageBottlenecks } from '../metrics/stages/bottlenecks'
import { TABLE_B_END as END, tableB, type TableB } from './helpers/reworkLoopTableB'
import { DAY, TEAM, removeWorlds } from './helpers/reworkLoopWorld'

afterAll(removeWorlds)

const EXISTING = ['queue-investigation', 'intentional-wait', 'execution', 'insufficient-coverage']
const existing = (entries: BottleneckAssessment[]) => entries.filter(e => EXISTING.includes(e.rule))

/** The production read of the live 7-day window, and the prepared input it assesses. */
function read(b: TableB): { metrics: ProcessMetrics; prepared: PreparedBottlenecks; entries: BottleneckAssessment[] } {
  const metrics = readMetrics(b.w.db.db, TEAM, '7d', null, END)
  const prepared = prepareBottlenecks(loadMetricsInputs(b.w.db.db, TEAM, END - 14 * DAY, END), END - 7 * DAY, END)
  expect(metrics.bottlenecks!).toEqual(assessBottlenecks(prepared))
  return { metrics, prepared, entries: metrics.bottlenecks! }
}

const round = (record: Record<string, number>) => Object.fromEntries(Object.entries(record).map(([k, v]) => [k, Math.round(v * 1e6) / 1e6]))

// @covers: process-observations › Bottleneck shares read tasks active in the window › Old blocked tasks no longer decide the assessment
// @covers: process-observations › Idle backlog is reported beside the bottlenecks › Idle backlog beside an execution bottleneck
test('B1: execution (560/800) over 12 of the four existing rules, and idle backlog of 43 tasks (7,224 h, 33-day median age)', () => {
  const b = tableB()
  const { prepared, entries } = read(b)
  // The table's figures first: 12 active, 43 idle at 7,224 h; each cause's accumulated hours equal its primary elapsed hours.
  expect([prepared.activeCount, prepared.idle.count, prepared.idle.hours]).toEqual([12, 43, 7224])
  expect(round(prepared.elapsed)).toEqual({ unknown: 200, execution: 400, fix: 80, 'review-running': 80, 'review-queued': 120, dependency: 120, hold: 0 })
  expect(round(prepared.agent)).toEqual({ fix: 80, execution: 400, 'review-running': 80 })
  for (const cause of ['fix', 'execution', 'review-running'] as const) expect(prepared.agent[cause]).toBeCloseTo(prepared.elapsed[cause], 9)
  expect([prepared.nF, prepared.nE, prepared.union]).toEqual([4, 12, 12])
  // Of the four existing rules, execution alone: 560/800 over 12 tasks, sufficient.
  expect(existing(entries).map(e => e.rule)).toEqual(['execution'])
  const execution = entries.find(e => e.rule === 'execution')!
  expect(execution).toMatchObject({ causes: ['execution', 'fix', 'review-running'], tasks: 12, insufficient: false, fasterModel: 'guarded' })
  expect([execution.share, execution.hours]).toEqual([560 / 800, 560])
  // The silent rules' shares, below their thresholds: queue and wait 120/800 each, coverage 200/1,000.
  const known = 800
  expect([prepared.elapsed['review-queued'] / known, (prepared.elapsed.hold + prepared.elapsed.dependency) / known, prepared.elapsed.unknown / 1000])
    .toEqual([120 / 800, 120 / 800, 200 / 1000])
  // Beside them, idle backlog: 43 tasks, 7,224 h of the population's 8,224, a median age of 33 days at the end.
  expect(entries.map(e => e.rule)).toEqual(['execution', 'idle-backlog'])
  expect(entries[1]).toEqual({ rule: 'idle-backlog', causes: [], share: 7224 / 8224, hours: 7224, tasks: 43, insufficient: false,
    fasterModel: 'none', ageP50Hours: 33 * 24, advice: expect.stringContaining('no faster-model advice') })
  b.w.close()
})

// @covers: process-observations › The stage metrics keep their cohort and values › The stage metric is unchanged
test('B2 (control): the same records through the base rule, whose legacy query loads all 55 tasks, name intentional waiting only', () => {
  const b = tableB()
  const inputs = loadMetricsInputs(b.w.db.db, TEAM, END - 14 * DAY, END)
  expect(inputs.tasks.size).toBe(55)
  expect([...inputs.tasks.keys()].sort()).toEqual([...b.idle, ...b.typeA, ...b.typeB].sort())
  const { metrics, entries } = read(b)
  const stage = metrics.metrics.find(m => m.id === 'stage_elapsed_hours')!
  expect(stage.drill.tasksTotal ?? stage.drill.tasks.length).toBe(55)
  const rows = Object.fromEntries((stage.breakdown ?? []).map(r => [r.key, Math.round((r.value ?? 0) * 1e6) / 1e6]))
  expect(rows).toEqual({ dependency: 7344, unknown: 200, execution: 400, fix: 80, 'review-running': 80, 'review-queued': 120 })
  const legacy = assessStageBottlenecks(stage)
  expect(legacy.map(e => e.rule)).toEqual(['intentional-wait'])
  expect(legacy[0]).toMatchObject({ share: 7344 / 8024, tasks: 55 })
  // The rules the base leaves silent, at the base's shares: execution 560/8,024, queue 120/8,024, coverage 200/8,224.
  expect([(rows.execution! + rows.fix! + rows['review-running']!) / 8024, rows['review-queued']! / 8024, rows.unknown! / 8224])
    .toEqual([560 / 8024, 120 / 8024, 200 / 8224])
  // The new assessment of the same read differs: execution, not intentional waiting.
  expect(existing(entries).map(e => e.rule)).toEqual(['execution'])
  b.w.close()
})

test('B3: with type A at 25 h of execution and 25 h blocked, execution (480/800) and intentional waiting (200/800) both fire over 12', () => {
  const b = tableB('B3')
  const { prepared, entries } = read(b)
  expect(round(prepared.elapsed)).toEqual({ unknown: 200, execution: 320, fix: 80, 'review-running': 80, 'review-queued': 120, dependency: 200, hold: 0 })
  expect(existing(entries).map(e => [e.rule, e.share, e.tasks, e.insufficient]))
    .toEqual([['intentional-wait', 200 / 800, 12, false], ['execution', 480 / 800, 12, false]])
  b.w.close()
})

test('one overlapping interval: accumulated hours are never below primary elapsed hours, and the overlap counts in both', () => {
  const b = tableB('overlap')
  const { prepared } = read(b)
  for (const cause of ['fix', 'execution', 'review-running'] as const) expect(prepared.agent[cause]).toBeGreaterThanOrEqual(prepared.elapsed[cause] - 1e-9)
  // The fix delivered 5 h before its review's findings: 5 more accumulated hours than any partition of the same time.
  expect(round(prepared.agent)).toEqual({ fix: 85, execution: 400, 'review-running': 80 })
  const running = prepared.elapsed.fix + prepared.elapsed.execution + prepared.elapsed['review-running']
  expect(Math.round(prepared.agent.fix + prepared.agent.execution + prepared.agent['review-running'] - running)).toBe(5)
  b.w.close()
})

// @covers: process-observations › Idle backlog is reported beside the bottlenecks › Only idle tasks
test('B4: only idle tasks: the idle-backlog entry alone, its share the whole population\'s time', () => {
  const b = tableB('B1', { typeA: 0, typeB: 0 })
  const { prepared, entries } = read(b)
  expect([prepared.activeCount, prepared.idle.count]).toEqual([0, 43])
  expect(entries.map(e => [e.rule, e.tasks, e.hours, e.share, e.insufficient])).toEqual([['idle-backlog', 43, 7224, 1, false]])
  b.w.close()
})

// @covers: process-observations › Idle backlog is reported beside the bottlenecks › No idle tasks
test('B5: no idle task: no idle-backlog entry; the active view alone gives B1\'s existing entries', () => {
  const b = tableB('B1', { idle: 0 })
  const { prepared, entries } = read(b)
  expect([prepared.activeCount, prepared.idle.count]).toEqual([12, 0])
  expect(entries.map(e => [e.rule, e.share, e.tasks])).toEqual([['execution', 560 / 800, 12]])
  b.w.close()
})

test('idle backlog below the floor is never insufficient; its age is the nearest-rank median (three idle tasks of 10, 20 and 60 days)', () => {
  const b = tableB('B1', { idle: 0 })
  for (const days of [60, 10, 20]) {
    const task = b.w.task(END - days * DAY, `idle-${days}`)
    b.w.status(task.id, 'blocked', END - (days - 1) * DAY)
  }
  const { entries } = read(b)
  expect(entries.find(e => e.rule === 'idle-backlog')).toMatchObject({ tasks: 3, hours: 504, share: 504 / 1504, insufficient: false, ageP50Hours: 20 * 24 })
  b.w.close()
})
