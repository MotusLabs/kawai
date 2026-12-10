// PM3 of rework-loop-metrics (task 1.4, I2, D2): one assessment for both
// readers. The digest's reader takes the Metrics read's own assessment —
// `readAt(team, '1d', null, end).bottlenecks` — and never builds its own
// input; for seeded histories the scheduled digest (the real ProcessWorkflow
// and DigestScheduler over a real MetricsReader) stores the same entries the
// Metrics read returns at the digest's end, from one prepared input that a
// later load at the same end reproduces.
import { afterAll, expect, test } from 'bun:test'
import type { BottleneckAssessment, MetricValue, ProcessMetrics } from '../../shared/processMetrics'
import type { TaskStatus } from '../../shared/teamTasks'
import { MetricsReader, readMetrics } from '../metrics/computeMetrics'
import { loadMetricsInputs } from '../metrics/metricsQuery'
import { prepareBottlenecks } from '../metrics/stages/activeView'
import { assessBottlenecks, assessStageBottlenecks } from '../metrics/stages/bottlenecks'
import { ProcessWorkflow } from '../metrics/workflow/processWorkflow'
import { mulberry32 } from './helpers/digestHarness'
import { propertyCases } from './helpers/propertyCases'
import { DAY, MIN, ReworkWorld, TEAM, ms, removeWorlds } from './helpers/reworkLoopWorld'

afterAll(removeWorlds)

const SEED = 0x524c4d33
const CASES = 100
const STATUSES: TaskStatus[] = ['open', 'active', 'blocked', 'done', 'cancelled']
/** The scheduler starts at 08:00 the next day and composes the day's digest on its 09:00 tick. */
const START = ms('08:00') + DAY
const TICK = ms('09:00') + DAY + 30_000

function digestOf(workflow: ProcessWorkflow, setNow: (t: number) => void) {
  setNow(START)
  workflow.digests.startup()
  setNow(TICK)
  workflow.digests.tick()
  return workflow.digests.store.digests(TEAM, 1)[0]!
}

test('wiring: the digest stores the entries the Metrics read returns, not an assessment rebuilt from its stage metric', () => {
  const w = new ReworkWorld()
  // The read's stage metric would assess to `intentional-wait`; its own assessment says something else.
  const stage = { id: 'stage_elapsed_hours', breakdown: [{ key: 'dependency', value: 10 }], drill: { tasks: [], messages: [] } } as unknown as MetricValue
  const own: BottleneckAssessment[] = [{ rule: 'execution', causes: ['execution'], share: 0.9, hours: 9, tasks: 12, insufficient: false, advice: 'a', fasterModel: 'guarded' }]
  expect(assessStageBottlenecks(stage).map(b => b.rule)).toEqual(['intentional-wait'])
  const calls: Array<[string, string, unknown, number]> = []
  let now = 0
  const workflow = new ProcessWorkflow({ db: w.db.db, advice: () => null, teams: () => [TEAM], now: () => now,
    metrics: { readAt: (team, window, slice, end) => {
      calls.push([team, window, slice, end])
      return { metrics: [stage], bottlenecks: own, periodEnd: new Date(end).toISOString() } as unknown as ProcessMetrics
    } } as MetricsReader })
  const digest = digestOf(workflow, t => { now = t })
  expect(digest.content.bottlenecks).toEqual(own)
  expect(calls.map(([team, window, slice]) => [team, window, slice])).toEqual([[TEAM, '1d', null]])
  w.close()
})

/** Seeded records over the day before the digest. */
function history(w: ReworkWorld, rand: () => number) {
  const pick = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)]!
  const tasks: string[] = []
  const messages: string[] = []
  const results: Array<{ id: string; taskId: string }> = []
  for (let at = ms('00:00') - 2 * DAY; at < ms('23:00'); at += Math.floor(10 + rand() * 90) * MIN) {
    const r = rand()
    if (tasks.length === 0 || r < 0.1) { tasks.push(w.task(at).id); continue }
    const taskId = pick(tasks)
    if (r < 0.22) w.status(taskId, pick(STATUSES), at)
    else if (r < 0.35) {
      const own = results.filter(x => x.taskId === taskId)
      const kind = own.length > 0 && rand() < 0.4 ? 'review' : rand() < 0.5 ? 'fix' : null
      messages.push(w.dispatch(taskId, at, kind, kind === 'review' ? pick(own).id : null).messageId)
    } else if (r < 0.7 && messages.length > 0) {
      const id = pick(messages)
      const state = w.mail.get(id)!.state
      if (state === 'queued') w.claimDeliver(id, at)
      else if (state === 'delivered') {
        if (rand() < 0.5) w.release(id, at)
        else w.park(id, at)
      } else if (state === 'parked') w.unpark(id, at)
    } else if (r < 0.85) results.push({ id: w.result(taskId, at).id, taskId })
    else w.turn(taskId, at)
  }
}

test(`PM3: the scheduled digest and the Metrics read return one assessment from one prepared input (seed 0x524c4d33, ${CASES} cases)`, () => {
  const rand = mulberry32(SEED)
  for (let i = 0; i < propertyCases(CASES); i++) {
    const w = new ReworkWorld()
    history(w, rand)
    let now = 0
    const reader = new MetricsReader(w.db.db, () => now)
    const ends: number[] = []
    const workflow = new ProcessWorkflow({ db: w.db.db, advice: () => null, teams: () => [TEAM], now: () => now,
      metrics: { readAt: (team, window, slice, end) => { ends.push(end); return reader.readAt(team, window, slice, end) } } as MetricsReader })
    const digest = digestOf(workflow, t => { now = t })
    expect(ends.length, `case ${i}`).toBe(1)
    const end = ends[0]!
    // The Metrics reader at the digest's end, read fresh, returns the entries the digest stored.
    expect(digest.content.bottlenecks, `case ${i}`).toEqual(readMetrics(w.db.db, TEAM, '1d', null, end).bottlenecks!)
    // One prepared input: the read's load at that end, reproduced by a second load after later writes.
    const prepared = prepareBottlenecks(loadMetricsInputs(w.db.db, TEAM, end - 2 * DAY, end), end - DAY, end)
    // Since task 2.1 the entries are the assessment of that prepared input.
    expect(digest.content.bottlenecks, `case ${i}`).toEqual(assessBottlenecks(prepared))
    w.turn(null, end + MIN)
    w.result(w.task(end + MIN).id, end + 2 * MIN)
    expect(prepareBottlenecks(loadMetricsInputs(w.db.db, TEAM, end - 2 * DAY, end), end - DAY, end), `case ${i}`).toEqual(prepared)
    w.close()
  }
}, 600_000)
