// Review queue and gaps of rework-loop-metrics D1 (task 1.2c, A7, Table B
// rows B26–B30): a review queues only while its history proves it waiting,
// never after a terminal event, and a real retry starts waiting again at its
// own time; at a break every proved segment ends at the last coherent event,
// nothing is given across it, and afterwards only a valid waiting event or a
// delivery proves anything — an unpark never does. Histories are written by
// the real stores at fixed instants; the gap fixtures then delete only the
// named event rows, each compared with its intact history.
import { afterAll, expect, test } from 'bun:test'
import { prepareBottlenecks } from '../metrics/stages/activeView'
import { DAY, ReworkWorld, iso, ms, removeWorlds } from './helpers/reworkLoopWorld'

afterAll(removeWorlds)

function read(w: ReworkWorld, to: string | number) {
  return prepareBottlenecks(w.read('1d', to).inputs, ms(to) - DAY, ms(to))
}
type Prepared = ReturnType<typeof read>
const segments = (p: Prepared, id: string, state: 'running' | 'paused' | 'waiting') =>
  p.assignments.find(a => a.id === id)!.segments.filter(s => s.state === state).map(s => [iso(s.start), iso(s.end)])
const hours = (p: Prepared) => ({ queued: p.elapsed['review-queued'], running: p.elapsed['review-running'], unknown: p.elapsed.unknown })

/** B26: review sent 08:00, delivered 09:00, dead-lettered 10:00 by the store, claimant kept; task created 07:00. */
function deadReview() {
  const w = new ReworkWorld()
  const t = w.task('07:00')
  const r0 = w.result(t.id, '07:30')
  const a = w.dispatch(t.id, '08:00', 'review', r0.id)
  w.claimDeliver(a.messageId, '09:00')
  w.deadLetter(a.messageId, '10:00')
  expect(w.mail.get(a.messageId)).toMatchObject({ state: 'dead', claimedBy: 'dev' })
  return { w, t, r0, a }
}

// @covers: process-observations › Review queue time is proved waiting before delivery › A dead-lettered review does not queue
test('B26: a dead-lettered review queues one hour, runs one hour, and has no review cause from 10:00 to 17:00', () => {
  const { w, a } = deadReview()
  const p = read(w, '17:00')
  expect(segments(p, a.id, 'waiting')).toEqual([[iso('08:00'), iso('09:00')]])
  expect(segments(p, a.id, 'running')).toEqual([[iso('09:00'), iso('10:00')]])
  // Control: the complement of running from the dispatch would give 1 + 7 queued hours.
  expect(hours(p)).toEqual({ queued: 1, running: 1, unknown: 1 + 7 })
  w.close()
})

// @covers: process-observations › Review queue time is proved waiting before delivery › A dead review retried
test('B27: the dead review retried at 13:00 and delivered at 14:00 queues and runs again; 10:00–13:00 is never queued', () => {
  const { w, a } = deadReview()
  w.retry(a.messageId, '13:00')
  w.claimDeliver(a.messageId, '14:00')
  expect(w.events(a.messageId)).toEqual(['1:sent', '2:claimed', '3:delivered', '4:dead-lettered', '5:retried', '6:claimed', '7:delivered'])
  const p = read(w, '17:00')
  expect(segments(p, a.id, 'waiting')).toEqual([[iso('08:00'), iso('09:00')], [iso('13:00'), iso('14:00')]])
  expect(segments(p, a.id, 'running')).toEqual([[iso('09:00'), iso('10:00')], [iso('14:00'), iso('17:00')]])
  expect(hours(p)).toEqual({ queued: 2, running: 4, unknown: 1 + 3 })
  w.close()
})

// @covers: process-observations › Review queue time is proved waiting before delivery › A cutoff before the retry
test('B27: read with a window ending 12:00, before and after the retry is written, the review equals B26\'s', () => {
  const { w, a } = deadReview()
  const before = read(w, '12:00')
  expect(hours(before)).toEqual({ queued: 1, running: 1, unknown: 1 + 2 })
  w.retry(a.messageId, '13:00')
  w.claimDeliver(a.messageId, '14:00')
  expect(read(w, '12:00')).toEqual(before)
  w.close()
})

/** B22's fix: delivered 09:00, parked 10:00, unparked 13:00, result 14:00. */
function parkedFix(extra?: (w: ReworkWorld, messageId: string) => void) {
  const w = new ReworkWorld()
  const t = w.task('07:00')
  const r0 = w.result(t.id, '07:30')
  const a = w.dispatch(t.id, '08:00', 'fix', r0.id)
  w.claimDeliver(a.messageId, '09:00')
  w.park(a.messageId, '10:00')
  w.unpark(a.messageId, '13:00')
  extra?.(w, a.messageId)
  return { w, t, a }
}

// @covers: process-observations › A gap in an instruction's history ends what was proved › A missing park row
test('B28: B22 with only its park row removed is unplaced, with no elapsed fix and no agent time; intact it gives 5 and 2', () => {
  const intact = parkedFix()
  intact.w.result(intact.t.id, '14:00')
  const whole = read(intact.w, '23:00')
  expect([whole.elapsed.fix, whole.agent.fix, whole.unplaced.assignments]).toEqual([5, 2, 0])
  const gap = parkedFix()
  gap.w.result(gap.t.id, '14:00')
  gap.w.removeEvents(gap.a.messageId, gap.w.seqs(gap.a.messageId, 'parked'))
  const p = read(gap.w, '23:00')
  expect([p.elapsed.fix, p.agent.fix, p.unplaced.assignments]).toEqual([0, 0, 1])
  // The supported prefix is kept: waiting from the send to the claim; the delivery, the last coherent event, proves no time.
  expect(segments(p, gap.a.id, 'waiting')).toEqual([[iso('08:00'), iso('09:00')]])
  expect([segments(p, gap.a.id, 'running'), segments(p, gap.a.id, 'paused')]).toEqual([[], []])
  intact.w.close()
  gap.w.close()
})

// @covers: process-observations › A gap in an instruction's history ends what was proved › A gap whose next row matches
test('B29: with the first park and unpark rows removed the second park\'s prev_state matches the delivery; the missing seq alone breaks', () => {
  const build = () => parkedFix((w, id) => { w.park(id, '14:00'); w.unpark(id, '15:00') })
  const intact = build()
  intact.w.result(intact.t.id, '16:00')
  const whole = read(intact.w, '23:00')
  expect([whole.elapsed.fix, whole.agent.fix]).toEqual([7, 3])
  const gap = build()
  gap.w.result(gap.t.id, '16:00')
  const [firstPark] = gap.w.seqs(gap.a.messageId, 'parked')
  const [firstUnpark] = gap.w.seqs(gap.a.messageId, 'unparked')
  gap.w.removeEvents(gap.a.messageId, [firstPark!, firstUnpark!])
  const rows = gap.w.mail.eventsFor(gap.a.messageId)
  expect(rows.map(e => [e.seq, e.kind, e.prevState])).toEqual([[1, 'sent', null], [2, 'claimed', 'queued'], [3, 'delivered', 'claimed'],
    [6, 'parked', 'delivered'], [7, 'unparked', 'parked']])
  const p = read(gap.w, '23:00')
  expect([p.elapsed.fix, p.agent.fix, p.unplaced.assignments]).toEqual([0, 0, 1])
  intact.w.close()
  gap.w.close()
})

// @covers: process-observations › A gap in an instruction's history ends what was proved › A later release proves only what follows it
test('B30: a review with its park row removed queues 08–09 and 12–13, runs 13–14, has no review cause 09–12, and is unplaced', () => {
  const w = new ReworkWorld()
  const t = w.task('07:00')
  const r0 = w.result(t.id, '07:30')
  const a = w.dispatch(t.id, '08:00', 'review', r0.id)
  w.claimDeliver(a.messageId, '09:00')
  w.park(a.messageId, '10:00')
  w.release(a.messageId, '12:00')
  w.claim(a.messageId, '12:30')
  w.deliver(a.messageId, '13:00')
  w.textFindings(t.id, r0.id, a.id, '14:00')
  w.removeEvents(a.messageId, w.seqs(a.messageId, 'parked'))
  const p = read(w, '23:00')
  expect(segments(p, a.id, 'waiting')).toEqual([[iso('08:00'), iso('09:00')], [iso('12:00'), iso('13:00')]])
  expect(segments(p, a.id, 'running')).toEqual([[iso('13:00'), iso('14:00')]])
  expect(hours(p)).toEqual({ queued: 2, running: 1, unknown: 1 + 3 + 9 })
  expect(p.unplaced.assignments).toBe(1)
  w.close()
})
