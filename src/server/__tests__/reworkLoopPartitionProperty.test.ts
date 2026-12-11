// PM2 of rework-loop-metrics (the partition, as of the end): for seeded
// histories written by the production stores before a cutoff C, the prepared
// input of the window ending at C
// - splits P into disjoint active and idle tasks whose union is P;
// - is unchanged by appending records dated at or after C (status changes,
//   re-acceptances, mailbox transitions including requeue, release and
//   retry, results, submissions, turns): P, the active set, the attempts,
//   their segments, both unplaced counts;
// - never counts more accumulated hours of a cause than its proved running
//   segments hold, and never places an assignment segment after a terminal
//   event and before a later `retried` (or a break, after which D1 lets a
//   valid waiting event prove again);
// - never gains any assignment hour when interior event rows are removed.
// The bottleneck entries of the window ending at C, as the production read
// returns them, join the unchanged-after-C comparison (since task 2.1 they
// are the assessment of this prepared input).
import { afterAll, expect, test } from 'bun:test'
import { prepareBottlenecks, type PreparedBottlenecks } from '../metrics/stages/activeView'
import { PROVES } from '../metrics/stages/attempts'
import type { TaskStatus } from '../../shared/teamTasks'
import { migrateTaskStatusEvents } from '../team/taskStatusEventsSchema'
import { mulberry32 } from './helpers/digestHarness'
import { propertyCases } from './helpers/propertyCases'
import { DAY, MIN, ReworkWorld, ms, removeWorlds } from './helpers/reworkLoopWorld'

afterAll(removeWorlds)

const SEED = 0x524c4d32
const CASES = 200
const C = ms('12:00')
const human = { kind: 'human' as const, sessionId: null }
const TERMINAL = new Set(['dead-lettered', 'cancelled', 'forwarded', 'discarded'])
const STATUSES: TaskStatus[] = ['open', 'active', 'blocked', 'done', 'cancelled']

interface Ids { tasks: string[]; messages: string[]; assignments: string[]; results: Array<{ id: string; taskId: string }>; reviews: Array<{ id: string; taskId: string; resultId: string }> }

/** One mailbox transition the store accepts from the message's current state, if any. */
function step(w: ReworkWorld, rand: () => number, messageId: string, at: number) {
  const state = w.mail.get(messageId)!.state
  const pick = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)]!
  const ops: Record<string, Array<() => void>> = {
    queued: [() => w.claim(messageId, at), () => w.claim(messageId, at), () => w.cancel(messageId, at), () => w.deadLetter(messageId, at)],
    claimed: [() => w.deliver(messageId, at), () => w.deliver(messageId, at), () => w.push(messageId, at), () => w.requeue(messageId, at),
      () => w.holdUncertain(messageId, at), () => w.deadLetter(messageId, at)],
    uncertain: [() => w.deliver(messageId, at), () => w.retry(messageId, at), () => w.deadLetter(messageId, at)],
    delivered: [() => w.park(messageId, at), () => w.release(messageId, at), () => w.forward(messageId, at), () => w.deadLetter(messageId, at)],
    parked: [() => w.unpark(messageId, at), () => w.release(messageId, at), () => w.cancel(messageId, at)],
    dead: [() => w.retry(messageId, at)],
  }
  const choices = ops[state]
  if (choices) pick(choices)()
}

/** Records in [start, end), one every few minutes, chosen by `rand`. */
function write(w: ReworkWorld, rand: () => number, ids: Ids, start: number, end: number, after: boolean) {
  const pick = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)]!
  for (let at = start; at < end; at += Math.floor(1 + rand() * 20) * MIN) {
    const r = rand()
    if (!after && (ids.tasks.length === 0 || r < 0.08)) { ids.tasks.push(w.task(at - Math.floor(rand() * 3) * DAY).id); continue }
    const taskId = pick(ids.tasks)
    if (r < 0.1) w.status(taskId, pick(STATUSES), at)
    else if (r < 0.3 && !after) {
      const review = ids.results.filter(x => x.taskId === taskId)
      const kind = review.length > 0 && rand() < 0.4 ? 'review' : rand() < 0.5 ? 'fix' : null
      const resultId = kind === 'review' ? pick(review).id : null
      const a = w.dispatch(taskId, at, kind, resultId, { overLimit: rand() < 0.05, noMessage: rand() < 0.05 })
      ids.messages.push(a.messageId)
      ids.assignments.push(a.id)
      if (kind === 'review') ids.reviews.push({ id: a.id, taskId, resultId: resultId! })
    } else if (r < 0.7 && ids.messages.length > 0) step(w, rand, pick(ids.messages), at)
    else if (r < 0.78) ids.results.push({ id: w.result(taskId, at).id, taskId })
    else if (r < 0.84 && ids.reviews.length > 0) {
      const review = pick(ids.reviews)
      w.textFindings(review.taskId, review.resultId, review.id, at)
    } else if (r < 0.9 && ids.results.length > 0) {
      const result = pick(ids.results)
      w.at(at, () => w.tasks.results.markAccepted(result.id, human, new Date(at).toISOString()))
    } else w.turn(taskId, at)
  }
}

/** What PM2 holds fixed after C. */
const asOf = (p: PreparedBottlenecks) => ({ tasks: p.tasks, unplaced: p.unplaced, assignments: p.assignments, elapsed: p.elapsed, agent: p.agent, idle: p.idle })
const hoursOf = (p: PreparedBottlenecks) => new Map(p.assignments.map(a => [a.id,
  Object.fromEntries((['waiting', 'running', 'paused'] as const).map(state => [state, a.segments.filter(s => s.state === state).reduce((n, s) => n + s.end - s.start, 0)]))]))

// @covers: process-observations › The assessment's population is read as of the window's end › A task closed after the window is read as it stood
test(`PM2: the partition as of the end (seed 0x524c4d32, ${CASES} cases)`, () => {
  const rand = mulberry32(SEED)
  for (let i = 0; i < propertyCases(CASES); i++) {
    const w = new ReworkWorld()
    const ids: Ids = { tasks: [], messages: [], assignments: [], results: [], reviews: [] }
    // Some cases hold a task closed before status changes were recorded (the real migration's synthetic close).
    if (rand() < 0.25) {
      const old = w.task(C - 3 * DAY)
      w.status(old.id, 'done', C - Math.floor(rand() * 2 * DAY))
      w.db.db.exec('DROP TABLE team_task_status_events')
      migrateTaskStatusEvents(w.db.db)
    }
    write(w, rand, ids, ms('06:00'), C, false)
    // Some cases lose an interior event row before C (a partial history).
    const gapped = ids.messages.filter(m => w.mail.eventsFor(m).length >= 3)
    if (gapped.length > 0 && rand() < 0.4) {
      const messageId = gapped[Math.floor(rand() * gapped.length)]!
      const seqs = w.mail.eventsFor(messageId).map(e => e.seq).slice(1, -1)
      w.removeEvents(messageId, [seqs[Math.floor(rand() * seqs.length)]!])
    }
    const before = prepareBottlenecks(w.read('1d', C).inputs, C - DAY, C)
    const label = `case ${i}`

    // Active and idle partition P.
    expect(before.activeCount + before.idle.count, label).toBe(before.tasks.length)
    expect(before.tasks.filter(t => t.active).length, label).toBe(before.activeCount)
    expect(new Set(before.tasks.map(t => t.id)).size, label).toBe(before.tasks.length)

    // Accumulated hours never exceed the proved running segments of active tasks inside the window.
    const active = new Set(before.tasks.filter(t => t.active).map(t => t.id))
    const running = before.assignments.filter(a => active.has(a.taskId)).flatMap(a => a.segments.filter(s => s.state === 'running'))
      .reduce((n, s) => n + Math.max(0, Math.min(s.end, C) - Math.max(s.start, C - DAY)), 0) / 3_600_000
    const agent = before.agent.fix + before.agent.execution + before.agent['review-running']
    expect(agent, label).toBeLessThanOrEqual(running + 1e-9)

    // No segment between a terminal event and the next retry.
    for (const a of before.assignments) {
      const messageId = w.db.db.prepare('SELECT message_id FROM team_task_assignments WHERE id = ?').get(a.id) as { message_id: string | null }
      if (!messageId.message_id) continue
      const events = w.mail.eventsFor(messageId.message_id).filter(e => Date.parse(e.createdAt) < C)
      events.forEach((e, k) => {
        if (!TERMINAL.has(e.kind)) return
        const dead = Date.parse(e.createdAt)
        // A later retry ends the exclusion, and so does a break: after a gap D1 lets a valid waiting event prove again.
        const retry = events.slice(k + 1).find((x, j) => x.kind === 'retried'
          || x.seq !== events[k + j]!.seq + 1 || x.prevState !== PROVES[events[k + j]!.kind])
        const until = retry ? Date.parse(retry.createdAt) : C
        for (const s of a.segments) expect(s.end <= dead || s.start >= until, `${label} ${a.id}`).toBe(true)
      })
    }

    // Records at or after C change nothing as of C, the entries included.
    const entries = w.read('1d', C).metrics.bottlenecks
    write(w, rand, ids, rand() < 0.5 ? C : C + MIN, ms('18:00'), true)
    const later = w.read('1d', C)
    expect(later.metrics.bottlenecks, label).toEqual(entries)
    expect(asOf(prepareBottlenecks(later.inputs, C - DAY, C)), label).toEqual(asOf(before))
    expect(asOf(prepareBottlenecks(w.read('1d', ms('18:00')).inputs, C - DAY, C)), label).toEqual(asOf(before))

    // Removing interior event rows never raises an assignment hour.
    const withMessages = ids.messages.filter(m => w.mail.eventsFor(m).length >= 3)
    if (withMessages.length > 0) {
      const messageId = withMessages[Math.floor(rand() * withMessages.length)]!
      const seqs = w.mail.eventsFor(messageId).map(e => e.seq).slice(1, -1)
      const removed = seqs.filter(() => rand() < 0.5)
      const full = hoursOf(prepareBottlenecks(w.read('1d', ms('18:00')).inputs, ms('18:00') - DAY, ms('18:00')))
      w.removeEvents(messageId, removed.length > 0 ? removed : [seqs[0]!])
      const cut = hoursOf(prepareBottlenecks(w.read('1d', ms('18:00')).inputs, ms('18:00') - DAY, ms('18:00')))
      for (const [id, hours] of cut) {
        for (const state of ['waiting', 'running', 'paused'] as const) expect(hours[state]!, `${label} ${id} ${state}`).toBeLessThanOrEqual(full.get(id)![state]!)
      }
    }
    w.close()
  }
}, 600_000)
