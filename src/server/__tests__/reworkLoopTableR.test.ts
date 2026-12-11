// Table R of rework-loop-metrics (task 2.3, A4, D4): the rework entry over
// accumulated agent hours of the active tasks, F fix, E execution, R
// review-running, with nF, nE and their union. Rows R1–R11 are pure, each
// with all six figures; R1, R2 and R8 are also written through the production
// stores and read live, so the prepared figures come from recorded deliveries
// and results.
import { afterAll, expect, test } from 'bun:test'
import type { BottleneckAssessment } from '../../shared/processMetrics'
import { readMetrics } from '../metrics/computeMetrics'
import { loadMetricsInputs } from '../metrics/metricsQuery'
import { prepareBottlenecks, type PreparedBottlenecks } from '../metrics/stages/activeView'
import { REWORK_SHARE, assessBottlenecks } from '../metrics/stages/bottlenecks'
import { emptyCauseTotals } from '../metrics/stages/partition'
import { DAY, HOUR, ReworkWorld, TEAM, removeWorlds } from './helpers/reworkLoopWorld'

afterAll(removeWorlds)

/** The entries of a prepared input holding only the row's agent figures (no elapsed time, no idle task). */
function row(F: number, E: number, R: number, nF: number, nE: number, union: number): BottleneckAssessment[] {
  const prepared: PreparedBottlenecks = {
    from: 0, to: 1, tasks: [], activeCount: union, elapsed: emptyCauseTotals(), idle: { count: 0, hours: 0, ageHours: [] },
    unplaced: { tasks: 0, assignments: 0 }, agent: { fix: F, execution: E, 'review-running': R }, nF, nE, union, assignments: [],
  }
  return assessBottlenecks(prepared)
}
const rework = (entries: BottleneckAssessment[]) => entries.filter(e => e.rule === 'rework')
const entry = (share: number, tasks: number, form: 'execution' | 'all-agent-time', hours: number, insufficient = false): BottleneckAssessment => ({
  rule: 'rework', causes: ['fix'], share, hours, tasks, insufficient, fasterModel: 'none', form,
  advice: expect.stringMatching(/first-pass review yield and fix iterations/) as unknown as string,
})

test('the threshold is one half', () => {
  expect(REWORK_SHARE).toBe(0.5)
})

// @covers: process-observations › A rework assessment reads accumulated agent time › Fix time exceeds execution
test('R1: F 474, E 89, R 0, nF 20, nE 14, union 20: the execution form, 474/563 over 20', () => {
  expect(row(474, 89, 0, 20, 14, 20)).toEqual([entry(474 / 563, 20, 'execution', 474)])
})

// @covers: process-observations › A rework assessment reads accumulated agent time › Reviewer time does not hide rework
test('R2: R1 with 400 reviewer hours: still the execution form, 474/563 (control: R in the denominator gives 474/963 and no entry)', () => {
  expect(row(474, 89, 400, 20, 14, 20)).toEqual([entry(474 / 563, 20, 'execution', 474)])
  expect(474 / 963).toBeLessThan(REWORK_SHARE)
})

// @covers: process-observations › A rework assessment reads accumulated agent time › Execution exceeds fix time
test('R3: F 40, E 90, R 0, nF 12, nE 12, union 12: no entry', () => {
  expect(rework(row(40, 90, 0, 12, 12, 12))).toEqual([])
})

// @covers: process-observations › A rework assessment reads accumulated agent time › Equal time fires the rule
test('R4: F 30, E 30, R 0, nF 12, nE 12, union 12: the execution form at exactly one half', () => {
  expect(row(30, 30, 0, 12, 12, 12)).toEqual([entry(1 / 2, 12, 'execution', 30)])
})

// @covers: process-observations › A rework assessment reads accumulated agent time › A thin sample is marked
test('R5: F 30, E 10, R 0, nF 4, nE 4, union 4: the execution form, insufficient', () => {
  expect(row(30, 10, 0, 4, 4, 4)).toEqual([entry(30 / 40, 4, 'execution', 30, true)])
})

// @covers: process-observations › The rework assessment falls back when execution is thin › Execution exactly at the floor
test('R6: F 100, E 20, R 300, nF 15, nE 10, union 15: the execution form, 100/120', () => {
  expect(row(100, 20, 300, 15, 10, 15)).toEqual([entry(100 / 120, 15, 'execution', 100)])
})

// @covers: process-observations › The rework assessment falls back when execution is thin › Execution one below the floor
test('R7: F 100, E 20, R 300, nF 15, nE 9, union 15: the all-agent-time form applies, 100/420, no entry', () => {
  expect(100 / 420).toBeLessThan(REWORK_SHARE)
  expect(rework(row(100, 20, 300, 15, 9, 15))).toEqual([])
})

// @covers: process-observations › The rework assessment falls back when execution is thin › Fix-only window
test('R8: F 100, E 5, R 60, nF 15, nE 2, union 15: the all-agent-time form, 100/165 over 15', () => {
  expect(row(100, 5, 60, 15, 2, 15)).toEqual([entry(100 / 165, 15, 'all-agent-time', 100)])
})

// @covers: process-observations › The rework assessment falls back when execution is thin › Fallback at exactly one half
test('R9: F 80, E 0, R 80, nF 15, nE 0, union 15: the all-agent-time form at exactly one half', () => {
  expect(row(80, 0, 80, 15, 0, 15)).toEqual([entry(1 / 2, 15, 'all-agent-time', 80)])
})

// @covers: process-observations › The rework assessment falls back when execution is thin › Fallback below one half
test('R10: F 40, E 0, R 100, nF 15, nE 0, union 15: no entry', () => {
  expect(rework(row(40, 0, 100, 15, 0, 15))).toEqual([])
})

// @covers: process-observations › A rework assessment reads accumulated agent time › No agent time
test('R11: no agent time at all: no entry', () => {
  expect(row(0, 0, 0, 0, 0, 0)).toEqual([])
})

const END = Date.parse('2026-11-30T00:00:00.000Z')

/**
 * Tasks written through the production stores, each sequential from 100 h before END: an execution delivered at
 * its claim for `e` hours to a result (none when `e` is 0: the result is recorded at creation), a review delivered
 * for `r` hours to its findings, then a fix delivered for `f` hours to a second result.
 */
function world(rows: Array<{ e: number; r: number; f: number }>) {
  const w = new ReworkWorld()
  rows.forEach((spec, i) => {
    const task = w.task(END - 100 * HOUR, `w-${i}`)
    let at = END - 100 * HOUR
    if (spec.e > 0) {
      const execution = w.dispatch(task.id, at)
      w.claimDeliver(execution.messageId, at)
      at += spec.e * HOUR
    }
    const result = w.result(task.id, at)
    if (spec.r > 0) {
      const review = w.dispatch(task.id, at, 'review', result.id)
      w.claimDeliver(review.messageId, at, 'rev')
      at += spec.r * HOUR
      w.textFindings(task.id, result.id, review.id, at)
    }
    const fix = w.dispatch(task.id, at, 'fix', result.id)
    w.claimDeliver(fix.messageId, at)
    w.result(task.id, at + spec.f * HOUR)
  })
  const prepared = prepareBottlenecks(loadMetricsInputs(w.db.db, TEAM, END - 14 * DAY, END), END - 7 * DAY, END)
  const entries = readMetrics(w.db.db, TEAM, '7d', null, END).bottlenecks!
  expect(entries).toEqual(assessBottlenecks(prepared))
  w.close()
  return { figures: [prepared.agent.fix, prepared.agent.execution, prepared.agent['review-running'], prepared.nF, prepared.nE, prepared.union].map(v => Math.round(v * 1e6) / 1e6), rework: rework(entries) }
}

/** 20 tasks: 14 with execution (5 of 7 h, 9 of 6 h: 89 h), fix 24 h on those 14 and 23 h on 6 more (474 h); `r` review hours each. */
const r1Rows = (r: number) => Array.from({ length: 20 }, (_, i) => ({ e: i < 5 ? 7 : i < 14 ? 6 : 0, r, f: i < 14 ? 24 : 23 }))

test('R1 through the production stores: recorded deliveries give F 474, E 89 over 20 and 14 tasks; the execution form, 474/563', () => {
  const { figures, rework: entries } = world(r1Rows(0))
  expect(figures).toEqual([474, 89, 0, 20, 14, 20])
  expect(entries).toEqual([entry(474 / 563, 20, 'execution', 474)])
})

test('R2 through the production stores: 20 h of review running on each of R1\'s tasks leaves the execution form at 474/563', () => {
  const { figures, rework: entries } = world(r1Rows(20))
  expect(figures).toEqual([474, 89, 400, 20, 14, 20])
  expect(entries).toEqual([entry(474 / 563, 20, 'execution', 474)])
})

test('R8 through the production stores: 15 fixing tasks, 2 executing, reviewers 60 h: the all-agent-time form, 100/165 over 15', () => {
  const { figures, rework: entries } = world(Array.from({ length: 15 }, (_, i) => ({ e: i < 2 ? 2.5 : 0, r: 4, f: i < 10 ? 7 : 6 })))
  expect(figures).toEqual([100, 5, 60, 15, 2, 15])
  expect(entries).toEqual([entry(100 / 165, 15, 'all-agent-time', 100)])
})
