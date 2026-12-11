// rework-loop-metrics task 3.2 (D5, A5): the effective-submission reader and
// the repeat-citation order, through the real result service and the manual
// structured findings path. A submission is effective at a cutoff when it is
// the last counted one on its result, in ledger order, recorded before the
// cutoff; text reviews never enter; a QA submission the ledger counts reads
// like a review. A result is later than another of its task by the recorded
// successor link, else by a strictly earlier time; ids never decide, and an
// unlinked equal-time pair is unordered.
import { afterAll, expect, test } from 'bun:test'
import { DAY, END, HOUR, LedgerWorld, removeLedgerWorlds, uuidStarting } from './helpers/reworkLoopLedger'

afterAll(removeLedgerWorlds)

const REPEAT = 'repeat_finding_share'
const REVIEWERS = 'reviewer_sessions_per_reviewed_task'
const UNREVIEWED = 'unreviewed_result_share'

/** A task with a reviewed first result Y whose counted review raised F1 on A3, and its successor X; returns X. */
async function firstRound(w: LedgerWorld, created = END - 10 * DAY) {
  const task = w.task(created)
  const y = await w.result(task.id, created + HOUR)
  await w.review(task.id, y.id, created + 2 * HOUR, [{ level: 'P1', clause: 'A3' }])
  const x = await w.result(task.id, created + 3 * HOUR)
  return { task, y, x }
}

// @covers: team-process-metrics › Loop metrics read counted reviews as of the window's end › A review replaced after the window still counts in it
test('a review replaced after its window still counts in that window, with its author; the next window counts the replacement', async () => {
  const w = await LedgerWorld.create()
  const { task, x } = await firstRound(w)
  const end1 = END - DAY
  // Q1 (rev-2) in the window ending at end1: F1 still open on A3 (a repeat) and a new finding on I2.
  const q1 = await w.review(task.id, x.id, end1 - 2 * HOUR, [{ level: 'P1', clause: 'I2' }], { session: 'rev-2', dispositions: [{ id: 'F1', disposition: 'still-open' }] })
  // Its author replaces it after that window's end, resolving F1: a pass.
  const q2 = await w.review(task.id, x.id, END - 12 * HOUR, [], { session: 'rev-2', dispositions: [{ id: 'F1', disposition: 'resolved' }] })
  expect(q2.gate?.replaced).toBe(q1.id)
  // Both windows are read after the replacement.
  const repeat1 = w.metric(REPEAT, '1d', end1)
  expect([repeat1.value, repeat1.n]).toEqual([0.5, 1])
  const reviewers1 = w.metric(REVIEWERS, '1d', end1)
  expect([reviewers1.value, reviewers1.n]).toEqual([2, 1])
  const repeat2 = w.metric(REPEAT, '1d', END)
  expect([repeat2.value, repeat2.n]).toEqual([null, 0])
  const reviewers2 = w.metric(REVIEWERS, '1d', END)
  expect([reviewers2.value, reviewers2.n, reviewers2.drill.tasks.map(t => t.id)]).toEqual([2, 1, [task.id]])
  w.close()
})

// @covers: team-process-metrics › Loop metrics read counted reviews as of the window's end › A text review
test('a result whose only review is a text verdict is not a reviewed result', async () => {
  const w = await LedgerWorld.create()
  const text = w.task(END - 2 * DAY, { title: 'text' })
  const x = await w.result(text.id, END - 10 * HOUR)
  await w.textReview(text.id, x.id, END - 9 * HOUR, 'fail')
  await w.result(text.id, END - 8 * HOUR)
  // Replaced after a text review only: unreviewed; and no reviewed-task cohort.
  const unreviewed = w.metric(UNREVIEWED, '1d', END)
  expect([unreviewed.value, unreviewed.n]).toEqual([1, 1])
  expect(w.metric(REVIEWERS, '1d', END).n).toBe(0)
  // Control: the same history with a counted structured review reads as reviewed.
  const counted = w.task(END - 2 * DAY, { title: 'counted' })
  const cx = await w.result(counted.id, END - 10 * HOUR)
  await w.review(counted.id, cx.id, END - 9 * HOUR, [])
  await w.result(counted.id, END - 8 * HOUR)
  const both = w.metric(UNREVIEWED, '1d', END)
  expect([both.value, both.n]).toEqual([0.5, 2])
  expect(w.metric(REVIEWERS, '1d', END).drill.tasks.map(t => t.id)).toEqual([counted.id])
  w.close()
})

// @covers: team-process-metrics › Loop metrics read counted reviews as of the window's end › A counted QA submission
test('a counted structured submission answering a QA handoff is read like a counted review', async () => {
  const w = await LedgerWorld.create()
  const task = w.task(END - 2 * DAY)
  const x = await w.result(task.id, END - 10 * HOUR)
  const handoff = w.qaHandoff(task.id, x.id, END - 9 * HOUR)
  const qa = await w.review(task.id, x.id, END - 8 * HOUR, [], { session: 'qa-1', kind: 'qa' })
  expect(w.db.db.prepare('SELECT kind, handoff_id, structured, counted FROM team_task_findings WHERE id = ?').get(qa.id))
    .toEqual({ kind: 'qa', handoff_id: handoff, structured: 1, counted: 1 })
  const unreviewed = w.metric(UNREVIEWED, '1d', END)
  expect([unreviewed.value, unreviewed.n]).toEqual([0, 1])
  const reviewers = w.metric(REVIEWERS, '1d', END)
  expect([reviewers.value, reviewers.n]).toEqual([1, 1])
  w.close()
})

// @covers: team-process-metrics › Loop metrics read counted reviews as of the window's end › Two submissions at the same instant
test('of two counted submissions at one instant, the lower ledger sequence is the earlier, whatever their ids', async () => {
  for (const [first, second] of [['9', '1'], ['1', '9']] as const) {
    const w = await LedgerWorld.create()
    const { task, x } = await firstRound(w)
    const instant = END - 6 * HOUR
    const q1 = await w.review(task.id, x.id, instant, [{ level: 'P1', clause: 'I2' }], { dispositions: [{ id: 'F1', disposition: 'still-open' }], uuid: uuidStarting(first) })
    const q2 = await w.review(task.id, x.id, instant, [], { dispositions: [{ id: 'F1', disposition: 'resolved' }], uuid: uuidStarting(second) })
    expect([q1.id, q2.id]).toEqual([`findings-${uuidStarting(first)}`, `findings-${uuidStarting(second)}`])
    expect([q1.createdAt, q2.createdAt]).toEqual([new Date(instant).toISOString(), new Date(instant).toISOString()])
    expect(w.db.db.prepare('SELECT ledger_seq FROM team_task_findings WHERE id IN (?, ?) ORDER BY ledger_seq').all(q1.id, q2.id).length).toBe(2)
    // Q2 (the higher sequence) is the effective one: a pass with no eligible item, so no repeat observation.
    const repeat = w.metric(REPEAT, '1d', END)
    expect([repeat.value, repeat.n]).toEqual([null, 0])
    w.close()
  }
})

// @covers: team-process-metrics › Repeat citations follow the recorded successor link › A successor at the same instant whose id sorts first
test('a recorded successor at the same instant is the later result even when its id sorts first', async () => {
  const w = await LedgerWorld.create()
  const task = w.task(END - 2 * DAY)
  const instant = END - 10 * HOUR
  const x = await w.result(task.id, instant, 'dev-a', uuidStarting('8'))
  const s = await w.result(task.id, instant, 'dev-b', uuidStarting('1'))
  expect(s.supersedesResultId).toBe(x.id)
  expect(s.id < x.id).toBe(true)
  await w.review(task.id, x.id, END - 9 * HOUR, [{ level: 'P1', clause: 'A3' }])
  await w.review(task.id, s.id, END - 8 * HOUR, [{ level: 'P1', clause: 'I2' }], { dispositions: [{ id: 'F1', disposition: 'still-open' }] })
  // S's two eligible items form the cohort; its A3 item repeats X's.
  const repeat = w.metric(REPEAT, '1d', END)
  expect([repeat.value, repeat.n]).toEqual([0.5, 1])
  w.close()
})

// @covers: team-process-metrics › Repeat citations follow the recorded successor link › Unlinked results at the same instant
test('two unlinked results at one instant are unordered: no repeat is counted between them', async () => {
  const w = await LedgerWorld.create()
  const task = w.task(END - 2 * DAY)
  const instant = END - 10 * HOUR
  const x = await w.result(task.id, instant, 'dev-a', uuidStarting('8'))
  const s = await w.result(task.id, instant, 'dev-b', uuidStarting('1'))
  await w.review(task.id, x.id, END - 9 * HOUR, [{ level: 'P1', clause: 'A3' }])
  await w.review(task.id, s.id, END - 8 * HOUR, [{ level: 'P1', clause: 'I2' }], { dispositions: [{ id: 'F1', disposition: 'still-open' }] })
  w.unlink(task.id)
  const repeat = w.metric(REPEAT, '1d', END)
  expect([repeat.value, repeat.n, repeat.drill.tasks]).toEqual([null, 0, []])
  w.close()
})

// @covers: team-process-metrics › Repeat citations follow the recorded successor link › Unlinked results at different times
test('of two unlinked results at different times, the one submitted first is the earlier', async () => {
  const w = await LedgerWorld.create()
  const task = w.task(END - 2 * DAY)
  const x = await w.result(task.id, END - 10 * HOUR, 'dev-a', uuidStarting('1'))
  await w.review(task.id, x.id, END - 9 * HOUR, [{ level: 'P1', clause: 'A3' }])
  const s = await w.result(task.id, END - 8 * HOUR, 'dev-b', uuidStarting('8'))
  await w.review(task.id, s.id, END - 7 * HOUR, [{ level: 'P1', clause: 'I2' }], { dispositions: [{ id: 'F1', disposition: 'still-open' }] })
  w.unlink(task.id)
  expect(w.db.db.prepare('SELECT COUNT(*) AS n FROM team_task_results WHERE supersedes_result_id IS NOT NULL').get()).toEqual({ n: 0 })
  const repeat = w.metric(REPEAT, '1d', END)
  expect([repeat.value, repeat.n]).toEqual([0.5, 1])
  w.close()
})
