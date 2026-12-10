// PM1 of rework-loop-metrics (the stage metrics are untouched): seeded
// histories written by the production stores, read through
// `loadMetricsInputs` and `computeMetrics` in live and past windows, the past
// ones before and after later writes, and projected to the two stage metrics'
// values, breakdowns, and drill lists, with ids replaced by creation-order
// labels. The same module runs on the base and on this branch: the goldens in
// `../fixtures/reworkLoopPm1Base.json` were produced from the base commit's
// sources (6f9a7aca) with this file and `reworkLoopWorld.ts` copied in:
//   git archive 6f9a7aca4cd7eecdd4f465a511c8e763693f86b9 | tar -x -C <dir>
//   cp src/server/__tests__/helpers/{reworkLoopWorld,reworkLoopPm1}.ts <dir>/src/server/__tests__/helpers/
//   in <dir> (a throwaway git repository with node_modules), a test file run by `bun run test` writes
//   `JSON.stringify(pm1Goldens())`; the fixture keeps each case as the SHA-256 of `JSON.stringify(case)` and B9 whole
// so the head test reads them without git (CI checks out at depth 2).
import { migrateTaskStatusEvents } from '../../team/taskStatusEventsSchema'
import type { MetricWindow, ProcessMetrics } from '../../../shared/processMetrics'
import type { TaskStatus } from '../../../shared/teamTasks'
import { DAY, MIN, ReworkWorld, ms } from './reworkLoopWorld'

export const PM1_SEED = 0x524c4d31
export const PM1_CASES = 200
export const PM1_METRICS = ['stage_elapsed_hours', 'agent_execution_hours'] as const
const human = { kind: 'human' as const, sessionId: null }
const STATUSES: TaskStatus[] = ['open', 'active', 'blocked', 'done', 'cancelled']

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** One read of the two stage metrics, ids replaced by labels. */
export interface Pm1Read { label: string; metrics: unknown[] }

class Labels {
  private readonly names = new Map<string, string>()
  constructor(private readonly prefix: string) {}
  add(id: string) { if (!this.names.has(id)) this.names.set(id, `${this.prefix}${this.names.size}`) }
  of(id: string) { return this.names.get(id) ?? `${this.prefix}?` }
}

function project(metrics: ProcessMetrics, tasks: Labels, messages: Labels): unknown[] {
  return PM1_METRICS.map(id => {
    const m = metrics.metrics.find(x => x.id === id)!
    return {
      id, value: m.value, n: m.n, insufficient: m.insufficient, baseline: m.baseline, approximate: m.approximate, partial: m.partial,
      breakdown: m.breakdown ?? null, tasksTotal: m.drill.tasksTotal ?? null, messagesTotal: m.drill.messagesTotal ?? null,
      // Drill lists come in id order, and the stores' ids are random UUIDs: their membership is compared, sorted by label.
      tasks: m.drill.tasks.map(t => tasks.of(t.id)).sort(), messages: m.drill.messages.map(x => messages.of(x.id)).sort(),
    }
  })
}

/** Seeded records in [start, end), one every few minutes. */
function write(w: ReworkWorld, rand: () => number, s: { tasks: string[]; messages: string[]; results: Array<{ id: string; taskId: string }>;
  reviews: Array<{ id: string; taskId: string; resultId: string }> }, tasks: Labels, messages: Labels, start: number, end: number) {
  const pick = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)]!
  for (let at = start; at < end; at += Math.floor(5 + rand() * 120) * MIN) {
    const r = rand()
    if (s.tasks.length === 0 || r < 0.08) { const id = w.task(at).id; tasks.add(id); s.tasks.push(id); continue }
    const taskId = pick(s.tasks)
    if (r < 0.2) { w.status(taskId, pick(STATUSES), at); continue }
    if (r < 0.32) {
      const own = s.results.filter(x => x.taskId === taskId)
      const kind = own.length > 0 && rand() < 0.4 ? 'review' : rand() < 0.5 ? 'fix' : null
      const resultId = kind === 'review' ? pick(own).id : null
      const a = w.dispatch(taskId, at, kind, resultId)
      messages.add(a.messageId)
      s.messages.push(a.messageId)
      if (kind === 'review') s.reviews.push({ id: a.id, taskId, resultId: resultId! })
      continue
    }
    if (r < 0.62 && s.messages.length > 0) {
      const id = pick(s.messages)
      const state = w.mail.get(id)!.state
      if (state === 'queued') w.claimDeliver(id, at)
      else if (state === 'delivered') {
        const release = rand() < 0.5
        const park = !release && rand() < 0.5
        if (release) w.release(id, at)
        else if (park) w.park(id, at)
        else w.deadLetter(id, at)
      } else if (state === 'parked') {
        if (rand() < 0.6) w.unpark(id, at)
        else w.release(id, at)
      }
      else if (state === 'dead') w.retry(id, at)
      continue
    }
    if (r < 0.75) { s.results.push({ id: w.result(taskId, at).id, taskId }); continue }
    if (r < 0.83 && s.reviews.length > 0) { const v = pick(s.reviews); w.textFindings(v.taskId, v.resultId, v.id, at, rand() < 0.5 ? 'pass' : 'fail'); continue }
    if (r < 0.9 && s.results.length > 0) {
      const result = pick(s.results)
      w.at(at, () => w.tasks.results.markAccepted(result.id, human, new Date(at).toISOString()))
      continue
    }
    w.turn(taskId, at)
  }
}

const READS: Array<{ window: MetricWindow; end: number }> = [
  { window: '1d', end: ms('12:00') - 3 * DAY }, { window: '7d', end: ms('12:00') - 2 * DAY }, { window: '1d', end: ms('12:00') - DAY },
]

/** Case `index`: the reads of the past windows before and after the later writes, and of the live windows at the end. */
export function pm1Case(index: number): Pm1Read[] {
  const rand = mulberry32((PM1_SEED + index * 0x9e3779b9) >>> 0)
  const w = new ReworkWorld()
  const tasks = new Labels('t')
  const messages = new Labels('m')
  if (rand() < 0.2) {
    // A task closed before status changes were recorded (the real migration's synthetic close).
    const old = w.task(ms('12:00') - 12 * DAY)
    tasks.add(old.id)
    w.status(old.id, 'done', ms('12:00') - 10 * DAY)
    w.db.db.exec('DROP TABLE team_task_status_events')
    migrateTaskStatusEvents(w.db.db)
  }
  const s = { tasks: [] as string[], messages: [] as string[], results: [] as Array<{ id: string; taskId: string }>, reviews: [] as Array<{ id: string; taskId: string; resultId: string }> }
  const mid = ms('12:00') - DAY
  write(w, rand, s, tasks, messages, ms('12:00') - 9 * DAY, mid)
  const out: Pm1Read[] = []
  const read = (label: string, window: MetricWindow, end: number) => out.push({ label, metrics: project(w.read(window, end).metrics, tasks, messages) })
  for (const r of READS) read(`before ${r.window} ${new Date(r.end).toISOString()}`, r.window, r.end)
  write(w, rand, s, tasks, messages, mid, ms('23:00'))
  for (const r of READS) read(`after ${r.window} ${new Date(r.end).toISOString()}`, r.window, r.end)
  read('live 1d', '1d', ms('23:00'))
  read('live 7d', '7d', ms('23:00'))
  w.close()
  return out
}

/**
 * B9 and "A task only the assessment counts": a task blocked before a past window, idle and blocked throughout it,
 * beside an active one; the window is read before and after the blocked task closes.
 */
export function pm1B9(observe?: (w: ReworkWorld, end: number, phase: 'before' | 'after') => void): Pm1Read[] {
  const w = new ReworkWorld()
  const tasks = new Labels('t')
  const messages = new Labels('m')
  const blocked = w.task(ms('12:00') - 5 * DAY, 'blocked')
  tasks.add(blocked.id)
  w.status(blocked.id, 'blocked', ms('12:00') - 4 * DAY)
  const busy = w.task(ms('12:00') - 3 * DAY, 'busy')
  tasks.add(busy.id)
  const a = w.dispatch(busy.id, ms('12:00') - 2 * DAY + 60 * MIN)
  messages.add(a.messageId)
  w.claimDeliver(a.messageId, ms('12:00') - 2 * DAY + 90 * MIN)
  w.result(busy.id, ms('12:00') - 2 * DAY + 300 * MIN)
  const end = ms('12:00') - DAY
  const out: Pm1Read[] = [{ label: 'before the close', metrics: project(w.read('1d', end).metrics, tasks, messages) }]
  observe?.(w, end, 'before')
  w.status(blocked.id, 'done', ms('12:00'))
  out.push({ label: 'after the close', metrics: project(w.read('1d', end).metrics, tasks, messages) })
  observe?.(w, end, 'after')
  w.close()
  return out
}

export function pm1Goldens(cases = PM1_CASES) {
  return { base: '6f9a7aca4cd7eecdd4f465a511c8e763693f86b9', seed: PM1_SEED, cases: Array.from({ length: cases }, (_, i) => pm1Case(i)), b9: pm1B9() }
}
