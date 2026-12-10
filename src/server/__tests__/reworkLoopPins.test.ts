// Production-path pins of rework-loop-metrics D1 (Lead disposition
// note-d7a42b75): the real claim-row gap (a sent → claimed → pushed →
// delivered history with only its claim row removed), a shared read
// projected to an earlier cutoff against an independent read ending there,
// and a review stopped at its reviewed result's visible linked replacement
// at equal time while the stage metrics keep their strict-later stop. Every
// history is written by the production stores with a fixed clock and read
// through `loadMetricsInputs` and `prepareBottlenecks`; the only hand edits
// are the named event-row deletion, and the link removal that stands for a
// result written before the link existed.
import { afterAll, expect, test } from 'bun:test'
import { prepareBottlenecks } from '../metrics/stages/activeView'
import { stageIntervals } from '../metrics/stages/stageFacts'
import { migrateTaskStatusEvents } from '../team/taskStatusEventsSchema'
import { DAY, ReworkWorld, iso, ms, removeWorlds } from './helpers/reworkLoopWorld'

afterAll(removeWorlds)

type Prepared = ReturnType<typeof prepareBottlenecks>
const read = (w: ReworkWorld, to: string | number) => prepareBottlenecks(w.read('1d', to).inputs, ms(to) - DAY, ms(to))
const segments = (p: Prepared, id: string, state: 'running' | 'paused' | 'waiting') =>
  p.assignments.find(a => a.id === id)!.segments.filter(s => s.state === state).map(s => [iso(s.start), iso(s.end)])

/** A fix sent 08:00, claimed 08:30, pushed 08:45, delivered 09:00, its result at 11:00; the task created 07:00. */
function pushedFix() {
  const w = new ReworkWorld()
  const t = w.task('07:00')
  const a = w.dispatch(t.id, '08:00', 'fix')
  w.claim(a.messageId, '08:30')
  w.push(a.messageId, '08:45')
  w.deliver(a.messageId, '09:00')
  w.result(t.id, '11:00')
  expect(w.events(a.messageId)).toEqual(['1:sent', '2:claimed', '3:pushed', '4:delivered'])
  return { w, t, a }
}

test('pin: a real pushed history with only its claim row removed waits from the push, runs from the later delivery, and leaves the gap unplaced', () => {
  const intact = pushedFix()
  const whole = read(intact.w, '23:00')
  expect(whole.assignments.find(x => x.id === intact.a.id)).toMatchObject({ attempts: 1, coverage: 'complete' })
  expect(segments(whole, intact.a.id, 'waiting')).toEqual([[iso('08:00'), iso('09:00')]])
  expect(segments(whole, intact.a.id, 'running')).toEqual([[iso('09:00'), iso('11:00')]])
  expect([whole.agent.fix, whole.unplaced.assignments]).toEqual([2, 0])

  const gap = pushedFix()
  gap.w.removeEvents(gap.a.messageId, gap.w.seqs(gap.a.messageId, 'claimed'))
  // The only hand edit: the claim row. The push's own row still records the state it left.
  expect(gap.w.mail.eventsFor(gap.a.messageId).map(e => [e.seq, e.kind, e.prevState]))
    .toEqual([[1, 'sent', null], [3, 'pushed', 'claimed'], [4, 'delivered', 'claimed']])
  const p = read(gap.w, '23:00')
  expect(p.assignments.find(x => x.id === gap.a.id)).toMatchObject({ attempts: 1, coverage: 'partial' })
  // The send is the last coherent event before the break: its queue is proved for no time; [08:00, 08:45) stays unplaced.
  expect(segments(p, gap.a.id, 'waiting')).toEqual([[iso('08:45'), iso('09:00')]])
  expect(segments(p, gap.a.id, 'running')).toEqual([[iso('09:00'), iso('11:00')]])
  expect([p.agent.fix, p.elapsed.fix, p.unplaced.assignments]).toEqual([2, 2, 1])
  // The assignment row still names its claim: the mutable copy is not what placed anything.
  expect(gap.w.db.db.prepare('SELECT claimed_at FROM team_task_assignments WHERE id = ?').get(gap.a.id)).toEqual({ claimed_at: iso('08:30') })
  intact.w.close()
  gap.w.close()
})

/** Records before a cutoff C = 12:00 on DAY0, including a backfilled task whose synthetic close lies after C. */
function beforeCutoff(w: ReworkWorld) {
  // The backfill rebuilds the status-event table, so it comes first.
  const old = w.task(ms('12:00') - 3 * DAY, 'backfilled')
  w.status(old.id, 'done', '14:00')
  w.db.db.exec('DROP TABLE team_task_status_events')
  migrateTaskStatusEvents(w.db.db)
  const t = w.task('06:00', 'cut')
  const fix = w.dispatch(t.id, '07:00', 'fix')
  w.claimDeliver(fix.messageId, '08:00')
  w.park(fix.messageId, '10:00')
  const review = w.dispatch(t.id, '11:00', 'review', w.result(t.id, '10:30').id)
  w.claim(review.messageId, '11:30')
  const closing = w.task('06:00', 'closing')
  const late = w.dispatch(closing.id, '09:00')
  w.claimDeliver(late.messageId, '09:30')
  // An instruction no one has claimed before C; its first claim lands exactly at C.
  const fresh = w.dispatch(t.id, '11:45')
  return { t: t.id, fix: fix.messageId, review: review.messageId, closing: closing.id, late: late.messageId, fresh }
}

/** Records exactly at C (a delivery, an unpark, a close, a result, a turn end), then after it (a release, a claim, a result, a block). */
function atAndAfterCutoff(w: ReworkWorld, ids: ReturnType<typeof beforeCutoff>) {
  w.deliver(ids.review, '12:00')
  w.claim(ids.fresh.messageId, '12:00')
  w.unpark(ids.fix, '12:00')
  w.status(ids.closing, 'done', '12:00')
  w.result(ids.t, '12:00')
  w.turn(ids.t, '12:00')
  w.release(ids.late, '13:00')
  w.claim(ids.late, '13:30')
  w.result(ids.t, '15:00')
  w.status(ids.t, 'blocked', '16:00')
  expect(w.events(ids.late)).toEqual(['1:sent', '2:claimed', '3:delivered', '4:released', '5:claimed'])
  expect(w.events(ids.fix)).toEqual(['1:sent', '2:claimed', '3:delivered', '4:parked', '5:unparked'])
}

test('pin: a shared read projected to an earlier cutoff equals an independent read ending there, with records at and after it', () => {
  const w = new ReworkWorld()
  const ids = beforeCutoff(w)
  const C = ms('12:00')
  const independent = prepareBottlenecks(w.read('1d', C).inputs, C - DAY, C)
  atAndAfterCutoff(w, ids)
  const shared = w.read('1d', '23:00').inputs
  expect(shared.loadFrom).toBeLessThanOrEqual(C - DAY)
  expect(prepareBottlenecks(shared, C - DAY, C)).toEqual(independent)
  // The independent read again, after the later records exist, still ending at C.
  expect(prepareBottlenecks(w.read('1d', C).inputs, C - DAY, C)).toEqual(independent)
  // The projection really is as of C: the backfilled task is unplaced, the park keeps its cause, nothing at C is read.
  expect(independent.unplaced.tasks).toBe(1)
  expect(independent.tasks.map(t => t.spans.map(([a, b]) => [iso(a), iso(b)])))
    .toEqual([[[iso('06:00'), iso('12:00')]], [[iso('06:00'), iso('12:00')]]])
  // Control: the shared read at its own end does see the records at C.
  expect(prepareBottlenecks(shared, ms('23:00') - DAY, ms('23:00'))).not.toEqual(independent)
  // The first claim exactly at C opens no attempt in either read ending at C, and one in a read ending a minute later.
  const fresh = (p: Prepared) => p.assignments.find(a => a.id === ids.fresh.id)!.attempts
  expect([fresh(independent), fresh(prepareBottlenecks(shared, C - DAY, C))]).toEqual([0, 0])
  expect(fresh(prepareBottlenecks(shared, C + 60_000 - DAY, C + 60_000))).toBe(1)
  w.close()
})

/**
 * A review of X with X's successor S at one recorded instant, written in causal order with a monotone clock: X, the
 * review's dispatch, its claim and delivery, then S — all at 08:00.
 */
function equalTimeReplacement(link: boolean) {
  const w = new ReworkWorld()
  const t = w.task('07:00')
  const x = w.result(t.id, '08:00')
  const review = w.dispatch(t.id, '08:00', 'review', x.id)
  w.claimDeliver(review.messageId, '08:00')
  const s = w.result(t.id, '08:00')
  expect(w.tasks.results.get(s.id)!.supersedesResultId).toBe(x.id)
  // A result written before the link existed: the same rows with the link column empty.
  if (!link) w.db.db.prepare('UPDATE team_task_results SET supersedes_result_id = NULL WHERE id = ?').run(s.id)
  return { w, t, x, review }
}

test('pin: a review stops at its result\'s visible linked replacement at equal time, while the stage metrics keep the strict-later stop', () => {
  const linked = equalTimeReplacement(true)
  const p = read(linked.w, '23:00')
  // The replacement at the review's own instant stops it there: no queued or running time at all.
  expect(segments(p, linked.review.id, 'waiting')).toEqual([])
  expect(segments(p, linked.review.id, 'running')).toEqual([])
  expect([p.elapsed['review-queued'], p.elapsed['review-running']]).toEqual([0, 0])
  // The stage metrics' calculation is unchanged: no strictly later result, so the review queues and runs to the end.
  const { inputs } = linked.w.read('1d', '23:00')
  const history = { statusEvents: inputs.statusEvents.filter(e => e.taskId === linked.t.id), results: inputs.results.filter(r => r.taskId === linked.t.id) }
  expect(stageIntervals(inputs.stageRows!, linked.t.id, history, ms('23:00')).map(i => [i.cause, iso(i.start), iso(i.end)]))
    .toEqual([['review-running', iso('08:00'), iso('23:00')]])

  // Unlinked results at equal time are unordered: no stop, the review runs to the end here too.
  const unlinked = equalTimeReplacement(false)
  const u = read(unlinked.w, '23:00')
  expect(segments(u, unlinked.review.id, 'running')).toEqual([[iso('08:00'), iso('23:00')]])
  // An unlinked strictly later result stops it, as in the stage metrics.
  unlinked.w.result(unlinked.t.id, '10:00')
  unlinked.w.db.db.prepare("UPDATE team_task_results SET supersedes_result_id = NULL WHERE created_at = ?").run(iso('10:00'))
  expect(segments(read(unlinked.w, '23:00'), unlinked.review.id, 'running')).toEqual([[iso('08:00'), iso('10:00')]])
  linked.w.close()
  unlinked.w.close()
})

test('pin: a linked replacement written after the end is not read; once visible it stops the review', () => {
  const w = new ReworkWorld()
  const t = w.task('07:00')
  const x = w.result(t.id, '07:30')
  const review = w.dispatch(t.id, '08:00', 'review', x.id)
  w.claimDeliver(review.messageId, '08:30')
  const early = read(w, '11:00')
  w.result(t.id, '12:00')
  expect(read(w, '11:00')).toEqual(early)
  expect(segments(early, review.id, 'running')).toEqual([[iso('08:30'), iso('11:00')]])
  expect(segments(read(w, '23:00'), review.id, 'running')).toEqual([[iso('08:30'), iso('12:00')]])
  w.close()
})

/** An ordinary instruction delivered 09:00 on a task created 07:00, closed 10:00 and reopened 11:00. */
function reopened(redeliver: boolean) {
  const w = new ReworkWorld()
  const t = w.task('07:00')
  const a = w.dispatch(t.id, '08:00')
  w.claimDeliver(a.messageId, '09:00')
  w.status(t.id, 'done', '10:00')
  w.status(t.id, 'open', '11:00')
  if (redeliver) {
    w.release(a.messageId, '11:15')
    w.claimDeliver(a.messageId, '12:00')
  }
  return { w, t, a }
}

test('pin: a close ends the proof it cuts; a real redelivery after the reopen runs in the new span, and a reopen alone revives nothing', () => {
  const fresh = reopened(true)
  expect(fresh.w.events(fresh.a.messageId)).toEqual(['1:sent', '2:claimed', '3:delivered', '4:released', '5:claimed', '6:delivered'])
  const p = read(fresh.w, '14:00')
  expect(p.assignments.find(x => x.id === fresh.a.id)!.attempts).toBe(2)
  expect(segments(p, fresh.a.id, 'running')).toEqual([[iso('09:00'), iso('10:00')], [iso('12:00'), iso('14:00')]])
  expect([p.elapsed.execution, p.agent.execution]).toEqual([3, 3])
  // Control: the same delivery left standing across the close and reopen gains nothing after 10:00.
  const stale = reopened(false)
  const q = read(stale.w, '14:00')
  expect(segments(q, stale.a.id, 'running')).toEqual([[iso('09:00'), iso('10:00')]])
  expect([q.elapsed.execution, q.agent.execution]).toEqual([1, 1])
  fresh.w.close()
  stale.w.close()
})

/** A fix delivered 09:00 and parked 10:00 on a task created 07:00, closed 11:00, reopened 12:00; the mail unparked 13:00 (review F1). */
function parkedAcrossReopen() {
  const w = new ReworkWorld()
  const t = w.task('07:00')
  const r0 = w.result(t.id, '07:30')
  const a = w.dispatch(t.id, '08:00', 'fix', r0.id)
  w.claimDeliver(a.messageId, '09:00')
  w.park(a.messageId, '10:00')
  w.status(t.id, 'done', '11:00')
  w.status(t.id, 'open', '12:00')
  return { w, t, a }
}

test('pin: an unpark after a close and reopen revives no delivery from before the close; a fresh delivery in the new span runs', () => {
  const stale = parkedAcrossReopen()
  stale.w.unpark(stale.a.messageId, '13:00')
  expect(stale.w.events(stale.a.messageId)).toEqual(['1:sent', '2:claimed', '3:delivered', '4:parked', '5:unparked'])
  const p = read(stale.w, '15:00')
  expect(p.assignments.find(x => x.id === stale.a.id)).toMatchObject({ attempts: 1, coverage: 'complete' })
  expect(segments(p, stale.a.id, 'running')).toEqual([[iso('09:00'), iso('10:00')]])
  expect(segments(p, stale.a.id, 'paused')).toEqual([[iso('10:00'), iso('11:00')]])
  const rework = stale.w.read('1d', '15:00').metrics.bottlenecks!.find(e => e.rule === 'rework')!
  expect([p.agent.fix, p.elapsed.fix, rework.hours]).toEqual([1, 2, 1])
  // Control: released after the unpark and delivered afresh at 14:00, the new delivery runs inside the reopened span.
  const fresh = parkedAcrossReopen()
  fresh.w.unpark(fresh.a.messageId, '13:00')
  fresh.w.release(fresh.a.messageId, '13:30')
  fresh.w.claimDeliver(fresh.a.messageId, '14:00')
  const q = read(fresh.w, '15:00')
  expect(q.assignments.find(x => x.id === fresh.a.id)!.attempts).toBe(2)
  expect(segments(q, fresh.a.id, 'running')).toEqual([[iso('09:00'), iso('10:00')], [iso('14:00'), iso('15:00')]])
  expect([q.agent.fix, q.elapsed.fix]).toEqual([2, 3])
  // Control: with no close the same park and unpark keep running from 13:00 (B22's rule).
  const intact = new ReworkWorld()
  const it = intact.task('07:00')
  const ir = intact.result(it.id, '07:30')
  const ia = intact.dispatch(it.id, '08:00', 'fix', ir.id)
  intact.claimDeliver(ia.messageId, '09:00')
  intact.park(ia.messageId, '10:00')
  intact.unpark(ia.messageId, '13:00')
  const i = read(intact, '15:00')
  expect(segments(i, ia.id, 'running')).toEqual([[iso('09:00'), iso('10:00')], [iso('13:00'), iso('15:00')]])
  expect([i.agent.fix, i.elapsed.fix]).toEqual([3, 6])
  for (const w of [stale.w, fresh.w, intact]) w.close()
})
