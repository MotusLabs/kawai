// The running clock, pauses, and message-history coverage of
// rework-loop-metrics D1 (task 1.2c, A7, Table B rows B17–B25): running starts
// at a recorded delivery and ends at the earliest of the attempt's close, the
// semantic stop the stage metrics use, the span's close, and the window's
// end; a parked segment keeps the assignment's cause in elapsed time and adds
// no accumulated agent time; a complete history with no claim is fully
// covered; a history that does not begin at its send, or no history, is
// counted in `unplaced.assignments`. Each fixture is one task created at
// 07:00 on DAY0, written by the real stores, read over the 1-day window
// ending 23:00 through `loadMetricsInputs` and `prepareBottlenecks`.
import { afterAll, expect, test } from 'bun:test'
import { prepareBottlenecks } from '../metrics/stages/activeView'
import { DAY, ReworkWorld, iso, ms, removeWorlds } from './helpers/reworkLoopWorld'

afterAll(removeWorlds)

function read(w: ReworkWorld, to: string | number = '23:00') {
  return prepareBottlenecks(w.read('1d', to).inputs, ms(to) - DAY, ms(to))
}
type Prepared = ReturnType<typeof read>
const segments = (p: Prepared, id: string, state: 'running' | 'paused' | 'waiting') =>
  p.assignments.find(a => a.id === id)!.segments.filter(s => s.state === state).map(s => [iso(s.start), iso(s.end)])

/** A task with a result at 07:30 and a `kind` assignment dispatched at 08:00 for it. */
function setup(kind: 'fix' | 'review' | null) {
  const w = new ReworkWorld()
  const t = w.task('07:00')
  const r0 = w.result(t.id, '07:30')
  const a = w.dispatch(t.id, '08:00', kind, kind ? r0.id : null)
  return { w, t, r0, a }
}

// @covers: process-observations › Running time starts at a recorded delivery and ends at the earliest stop › A result before the release
test('B17: fix delivered 09:00, result 10:00, released 14:00: one hour (the semantic stop first)', () => {
  const { w, t, a } = setup('fix')
  w.claimDeliver(a.messageId, '09:00')
  w.result(t.id, '10:00')
  w.release(a.messageId, '14:00')
  const p = read(w)
  expect(segments(p, a.id, 'running')).toEqual([[iso('09:00'), iso('10:00')]])
  expect(p.agent.fix).toBe(1)
  w.close()
})

// @covers: process-observations › Running time starts at a recorded delivery and ends at the earliest stop › A release before the result
test('B18: fix delivered 09:00, released 10:00, result 14:00: one hour (the mail stop first)', () => {
  const { w, t, a } = setup('fix')
  w.claimDeliver(a.messageId, '09:00')
  w.release(a.messageId, '10:00')
  w.result(t.id, '14:00')
  const p = read(w)
  expect(segments(p, a.id, 'running')).toEqual([[iso('09:00'), iso('10:00')]])
  expect(p.agent.fix).toBe(1)
  w.close()
})

// @covers: process-observations › Running time starts at a recorded delivery and ends at the earliest stop › A review whose result is replaced
test('B19: review delivered 09:00, reviewed result replaced 09:20, findings 09:30, forwarded 12:00: twenty minutes', () => {
  const { w, t, r0, a } = setup('review')
  w.claimDeliver(a.messageId, '09:00')
  w.result(t.id, '09:20')
  w.textFindings(t.id, r0.id, a.id, '09:30')
  w.forward(a.messageId, '12:00')
  const p = read(w)
  expect(segments(p, a.id, 'running')).toEqual([[iso('09:00'), iso('09:20')]])
  expect(p.agent['review-running']).toBeCloseTo(1 / 3, 9)
  w.close()
})

// @covers: process-observations › Running time starts at a recorded delivery and ends at the earliest stop › The task closes first
test('B20: execution delivered 09:00, task cancelled 11:00, dead-lettered 12:00: two hours (the span\'s close first)', () => {
  const { w, t, a } = setup(null)
  w.claimDeliver(a.messageId, '09:00')
  w.status(t.id, 'cancelled', '11:00')
  w.deadLetter(a.messageId, '12:00')
  const p = read(w)
  expect(segments(p, a.id, 'running')).toEqual([[iso('09:00'), iso('11:00')]])
  expect(p.agent.execution).toBe(2)
  w.close()
})

// @covers: process-observations › A parked attempt keeps its cause and adds no agent time › A fix parked for three hours
test('B22: fix delivered 09:00, parked 10:00, unparked 13:00, result 14:00: one attempt, five elapsed fix hours, two accumulated', () => {
  const { w, t, a } = setup('fix')
  w.claimDeliver(a.messageId, '09:00')
  w.park(a.messageId, '10:00')
  w.unpark(a.messageId, '13:00')
  w.result(t.id, '14:00')
  const p = read(w)
  expect(p.assignments.find(x => x.id === a.id)!.attempts).toBe(1)
  expect(segments(p, a.id, 'running')).toEqual([[iso('09:00'), iso('10:00')], [iso('13:00'), iso('14:00')]])
  expect(segments(p, a.id, 'paused')).toEqual([[iso('10:00'), iso('13:00')]])
  expect([p.elapsed.fix, p.agent.fix]).toEqual([5, 2])
  w.close()
})

// @covers: process-observations › A parked attempt keeps its cause and adds no agent time › A parked instruction cancelled
test('B22b: fix delivered 09:00, parked 10:00, cancelled 12:00, no result: three elapsed fix hours, one accumulated', () => {
  const { w, a } = setup('fix')
  w.claimDeliver(a.messageId, '09:00')
  w.park(a.messageId, '10:00')
  w.cancel(a.messageId, '12:00')
  const p = read(w)
  expect([p.elapsed.fix, p.agent.fix]).toEqual([3, 1])
  w.close()
})

// @covers: process-observations › History that cannot be proved is counted, never filled in › A queued instruction is fully covered
test('B23: a complete history of the send alone has no attempt, no running time, and is not unplaced; a review waits from the send', () => {
  const fix = setup('fix')
  const review = setup('review')
  for (const { w, a } of [fix, review]) {
    const p = read(w)
    expect(p.assignments.find(x => x.id === a.id)).toMatchObject({ attempts: 0, coverage: 'complete' })
    expect(segments(p, a.id, 'running')).toEqual([])
    expect(p.unplaced.assignments).toBe(0)
  }
  expect(segments(read(review.w), review.a.id, 'waiting')).toEqual([[iso('08:00'), iso('23:00')]])
  expect(read(review.w).elapsed['review-queued']).toBe(15)
  fix.w.close()
  review.w.close()
})

// @covers: process-observations › Review queue time is proved waiting before delivery › An instruction dead-lettered at its send
test('B23: a review dead-lettered at its send has a complete history, no queued or running time, and is not unplaced', () => {
  const w = new ReworkWorld()
  const t = w.task('07:00')
  const r0 = w.result(t.id, '07:30')
  const a = w.dispatch(t.id, '08:00', 'review', r0.id, { overLimit: true })
  expect(w.events(a.messageId)).toEqual(['1:dead-lettered'])
  const p = read(w)
  expect(p.assignments.find(x => x.id === a.id)).toMatchObject({ attempts: 0, coverage: 'complete', segments: [] })
  expect([p.elapsed['review-queued'], p.unplaced.assignments]).toEqual([0, 0])
  w.close()
})

// @covers: process-observations › History that cannot be proved is counted, never filled in › A history that begins at a delivery
test('B24: a production history with its first two rows removed begins at a delivery (seq 3): two running hours, unplaced', () => {
  const { w, t, a } = setup('fix')
  w.claimDeliver(a.messageId, '09:00')
  w.result(t.id, '11:00')
  // The only hand edit: the send and the claim rows are removed.
  w.removeEvents(a.messageId, [1, 2])
  expect(w.events(a.messageId)).toEqual(['3:delivered'])
  const p = read(w)
  expect(segments(p, a.id, 'running')).toEqual([[iso('09:00'), iso('11:00')]])
  expect(p.assignments.find(x => x.id === a.id)!.coverage).toBe('partial')
  expect(p.unplaced.assignments).toBe(1)
  w.close()
})

// @covers: process-observations › History that cannot be proved is counted, never filled in › An assignment with no instruction history
test('B25: an assignment naming no instruction message has no running time and is unplaced', () => {
  const w = new ReworkWorld()
  const t = w.task('07:00')
  const a = w.dispatch(t.id, '08:00', null, null, { noMessage: true })
  const p = read(w)
  expect(p.assignments.find(x => x.id === a.id)).toMatchObject({ coverage: 'none', segments: [], attempts: 0 })
  expect(p.unplaced.assignments).toBe(1)
  w.close()
})
