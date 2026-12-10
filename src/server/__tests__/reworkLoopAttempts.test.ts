// Activity and attempts of rework-loop-metrics D1 (task 1.2b, A2, B6, B7,
// B10–B13, B21): an assignment's claims and deliveries are read from its
// instruction's message events in `seq` order up to the window's end, never
// from the assignment's or message's current columns; a claim opens an
// attempt and is activity with no running time; a requeue, release, retry,
// or terminal event closes it whatever claimant the row keeps; mail that is
// not an instruction, and a running assignment alone, are not activity.
// Written by the real stores at fixed instants, read through
// `loadMetricsInputs` and `prepareBottlenecks`, past windows before and after
// their later transitions.
import { afterAll, expect, test } from 'bun:test'
import { prepareBottlenecks } from '../metrics/stages/activeView'
import { DAY, HOUR, MIN, ReworkWorld, iso, ms, removeWorlds } from './helpers/reworkLoopWorld'

afterAll(removeWorlds)

function prepared(w: ReworkWorld, to: string | number, window: '1d' | '7d' = '1d') {
  const span = window === '1d' ? DAY : 7 * DAY
  return prepareBottlenecks(w.read(window, to).inputs, ms(to) - span, ms(to))
}
const activeOf = (p: ReturnType<typeof prepared>, id: string) => p.tasks.find(t => t.id === id)?.active
const segments = (p: ReturnType<typeof prepared>, id: string, state: 'running' | 'paused' | 'waiting') =>
  p.assignments.find(a => a.id === id)!.segments.filter(s => s.state === state).map(s => [iso(s.start), iso(s.end)])
const claimOf = (w: ReworkWorld, assignmentId: string) =>
  w.db.db.prepare('SELECT claimed_by, claimed_at FROM team_task_assignments WHERE id = ?').get(assignmentId)

// @covers: process-observations › Bottleneck shares read tasks active in the window › A task with only mail is idle
test('B6: a task whose only event in the window is a reminder delivered to its owner is idle', () => {
  const w = new ReworkWorld()
  const t = w.task(ms('12:00') - 3 * DAY)
  w.reminder(t.id, '10:00')
  const p = prepared(w, '12:00')
  expect(activeOf(p, t.id)).toBe(false)
  expect(p.idle.count).toBe(1)
  // Left out of the shares, counted as idle backlog (task 2.2).
  expect(w.read('1d', '12:00').metrics.bottlenecks!.map(e => [e.rule, e.tasks, e.hours])).toEqual([['idle-backlog', 1, 24]])
  w.close()
})

// @covers: process-observations › Bottleneck shares read tasks active in the window › A stale running assignment is not activity
test('B6: a blocked task holding an assignment delivered before the window, with nothing else in it, is idle though the assignment runs', () => {
  const w = new ReworkWorld()
  const start = ms('12:00') - 3 * DAY
  const t = w.task(start)
  const a = w.dispatch(t.id, start + HOUR)
  w.claimDeliver(a.messageId, start + 2 * HOUR)
  w.status(t.id, 'blocked', start + 3 * HOUR)
  const p = prepared(w, '12:00')
  expect(activeOf(p, t.id)).toBe(false)
  expect(segments(p, a.id, 'running')).toEqual([[iso(start + 2 * HOUR), iso('12:00')]])
  w.close()
})

// @covers: process-observations › Bottleneck shares read tasks active in the window › A long turn keeps its task active
test('B7: a turn recorded for the task that completes in a 1-day window keeps it active, with its execution time in the shares', () => {
  const w = new ReworkWorld()
  const start = ms('12:00') - 3 * DAY
  const t = w.task(start)
  const a = w.dispatch(t.id, start + HOUR)
  w.claimDeliver(a.messageId, start + 2 * HOUR)
  w.turn(t.id, '11:00')
  const p = prepared(w, '12:00')
  expect(activeOf(p, t.id)).toBe(true)
  expect(p.elapsed.execution).toBe(24)
  // Control: without the turn the same task is idle.
  const v = new ReworkWorld()
  const u = v.task(start)
  const b = v.dispatch(u.id, start + HOUR)
  v.claimDeliver(b.messageId, start + 2 * HOUR)
  v.turn(u.id, ms('12:00') - DAY - MIN)
  expect(activeOf(prepared(v, '12:00'), u.id)).toBe(false)
  w.close()
  v.close()
})

// @covers: process-observations › Bottleneck shares read tasks active in the window › An active blocked task still counts as waiting
test('a task blocked inside the window and to its end is active, its dependency time in the shares', () => {
  const w = new ReworkWorld()
  const t = w.task(ms('12:00') - 3 * DAY)
  w.status(t.id, 'blocked', '06:00')
  const p = prepared(w, '12:00')
  expect(activeOf(p, t.id)).toBe(true)
  expect(p.elapsed.dependency).toBe(6)
  expect(p.elapsed.unknown).toBe(18)
  w.close()
})

// @covers: process-observations › Assignment activity is read from the instruction's recorded history › A delivery after the window is not read
test('B10: claimed a minute before a past window\'s end and delivered a minute after: active by the claim, no running time', () => {
  const w = new ReworkWorld()
  const t = w.task(ms('12:00') - 3 * DAY)
  const a = w.dispatch(t.id, ms('12:00') - 2 * DAY)
  w.claim(a.messageId, ms('12:00') - MIN)
  const before = prepared(w, '12:00')
  w.deliver(a.messageId, ms('12:00') + MIN)
  const after = prepared(w, '12:00')
  for (const p of [before, after]) {
    expect(activeOf(p, t.id)).toBe(true)
    expect(segments(p, a.id, 'running')).toEqual([])
    expect(p.assignments.find(x => x.id === a.id)!.attempts).toBe(1)
  }
  expect(after).toEqual(before)
  w.close()
})

// @covers: process-observations › Assignment activity is read from the instruction's recorded history › A claim requeued after the window
test('B11: claimed inside a past window and requeued after it (clearing the assignment\'s claim): active with no running time on every read', () => {
  const w = new ReworkWorld()
  const t = w.task(ms('12:00') - 3 * DAY)
  const a = w.dispatch(t.id, ms('12:00') - 2 * DAY)
  w.claim(a.messageId, '08:00')
  const before = prepared(w, '12:00')
  w.requeue(a.messageId, '13:00')
  expect(claimOf(w, a.id)).toEqual({ claimed_by: null, claimed_at: null })
  const after = prepared(w, '12:00')
  expect(activeOf(after, t.id)).toBe(true)
  expect(segments(after, a.id, 'running')).toEqual([])
  expect(after).toEqual(before)
  w.close()
})

// @covers: process-observations › Assignment activity is read from the instruction's recorded history › A delivered instruction released after the window
test('B12: delivered inside a past window and released after it: active, running from the delivery to the end on every read', () => {
  const w = new ReworkWorld()
  const t = w.task(ms('12:00') - 3 * DAY)
  const a = w.dispatch(t.id, ms('12:00') - 2 * DAY)
  w.claimDeliver(a.messageId, '09:00')
  const before = prepared(w, '12:00')
  w.release(a.messageId, '14:00')
  expect(claimOf(w, a.id)).toEqual({ claimed_by: null, claimed_at: null })
  expect(w.mail.get(a.messageId)!.deliveredAt).toBeNull()
  const after = prepared(w, '12:00')
  expect(activeOf(after, t.id)).toBe(true)
  expect(segments(after, a.id, 'running')).toEqual([[iso('09:00'), iso('12:00')]])
  expect(after.agent.execution).toBe(3)
  expect(after).toEqual(before)
  w.close()
})

// @covers: process-observations › Assignment activity is read from the instruction's recorded history › An uncertain claim retried and claimed again
test('B13: claimed, held uncertain, retried, claimed again, delivered: two attempts, running only from the second delivery', () => {
  const w = new ReworkWorld()
  const t = w.task(ms('12:00') - 3 * DAY)
  const a = w.dispatch(t.id, '08:00')
  w.claim(a.messageId, '09:00')
  w.holdUncertain(a.messageId, '09:30')
  w.retry(a.messageId, '10:00')
  w.claim(a.messageId, '10:30')
  w.deliver(a.messageId, '11:00')
  expect(w.events(a.messageId)).toEqual(['1:sent', '2:claimed', '3:held-uncertain', '4:retried', '5:claimed', '6:delivered'])
  const p = prepared(w, '12:00')
  expect(p.assignments.find(x => x.id === a.id)!.attempts).toBe(2)
  expect(segments(p, a.id, 'running')).toEqual([[iso('11:00'), iso('12:00')]])
  w.close()
})

// @covers: process-observations › Assignment activity is read from the instruction's recorded history › A dead-lettered instruction that keeps its claimant
test('B21: a fix delivered at 09:00 and dead-lettered at 10:00, still naming its claimant, with no result, runs one hour', () => {
  const w = new ReworkWorld()
  const t = w.task(ms('12:00') - 3 * DAY)
  const r = w.result(t.id, '07:00')
  const a = w.dispatch(t.id, '08:00', 'fix', r.id)
  w.claimDeliver(a.messageId, '09:00')
  w.deadLetter(a.messageId, '10:00')
  expect(w.mail.get(a.messageId)).toMatchObject({ state: 'dead', claimedBy: 'dev' })
  const p = prepared(w, '12:00')
  expect(segments(p, a.id, 'running')).toEqual([[iso('09:00'), iso('10:00')]])
  expect(p.agent.fix).toBe(1)
  w.close()
})

test('an assignment created in the window is activity; a claim and a delivery are activity only inside the window', () => {
  const w = new ReworkWorld()
  const created = w.task(ms('12:00') - 3 * DAY)
  w.dispatch(created.id, '06:00')
  const early = w.task(ms('12:00') - 3 * DAY)
  const e = w.dispatch(early.id, ms('12:00') - 2 * DAY)
  w.claimDeliver(e.messageId, ms('12:00') - DAY - HOUR)
  const p = prepared(w, '12:00')
  expect([activeOf(p, created.id), activeOf(p, early.id)]).toEqual([true, false])
  w.close()
})
