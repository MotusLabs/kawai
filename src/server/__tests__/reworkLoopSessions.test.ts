// rework-loop-metrics task 3.4 (D6, A5): writer and reviewer sessions per
// reviewed task, through the real result service. The cohort is the tasks
// with an effective counted submission recorded in the window, each once; the
// values are the distinct submitters of the task's results and the distinct
// authors of its effective counted submissions, over records before the
// window's end. Both are team-side context metrics.
import { afterAll, expect, test } from 'bun:test'
import { DAY, END, HOUR, LedgerWorld, removeLedgerWorlds } from './helpers/reworkLoopLedger'

afterAll(removeLedgerWorlds)

const WRITERS = 'writer_sessions_per_reviewed_task'
const REVIEWERS = 'reviewer_sessions_per_reviewed_task'

const both = (w: LedgerWorld, end = END) => {
  const writers = w.metric(WRITERS, '1d', end)
  const reviewers = w.metric(REVIEWERS, '1d', end)
  return { writers: [writers.value, writers.n], reviewers: [reviewers.value, reviewers.n], tasks: writers.drill.tasks.map(t => t.id) }
}

// @covers: team-process-metrics › Sessions per reviewed task are counted on both sides › Three writers and two reviewers
test('five results by three writers and four effective reviews by two reviewers contribute three and two', async () => {
  const w = await LedgerWorld.create()
  const task = w.task(END - 20 * HOUR)
  const writers = ['dev-a', 'dev-b', 'dev-c', 'dev-a', 'dev-b']
  const reviewers = ['rev-1', 'rev-2', 'rev-1', 'rev-2']
  for (let i = 0; i < writers.length; i++) {
    const result = await w.result(task.id, END - (18 - 3 * i) * HOUR, writers[i])
    if (i < reviewers.length) await w.review(task.id, result.id, END - (17 - 3 * i) * HOUR, [], { session: reviewers[i] })
  }
  expect(both(w)).toEqual({ writers: [3, 1], reviewers: [2, 1], tasks: [task.id] })
  w.close()
})

// @covers: team-process-metrics › Sessions per reviewed task are counted on both sides › One task, several reviews in the window
test('a task with three counted reviews in the window enters the cohort once', async () => {
  const w = await LedgerWorld.create()
  const task = w.task(END - 20 * HOUR)
  for (let i = 0; i < 3; i++) {
    const result = await w.result(task.id, END - (18 - 3 * i) * HOUR, 'dev-a')
    await w.review(task.id, result.id, END - (17 - 3 * i) * HOUR, [], { session: 'rev-1' })
  }
  expect(both(w)).toEqual({ writers: [1, 1], reviewers: [1, 1], tasks: [task.id] })
  w.close()
})

// @covers: team-process-metrics › Sessions per reviewed task are counted on both sides › Earlier sessions count
test('a session that submitted the task\'s first two results before the window is counted among its writers', async () => {
  const w = await LedgerWorld.create()
  const task = w.task(END - 5 * DAY)
  await w.result(task.id, END - 4 * DAY, 'dev-b')
  await w.result(task.id, END - 3 * DAY, 'dev-b')
  const x = await w.result(task.id, END - 10 * HOUR, 'dev-a')
  await w.review(task.id, x.id, END - 9 * HOUR, [], { session: 'rev-1' })
  expect(both(w)).toEqual({ writers: [2, 1], reviewers: [1, 1], tasks: [task.id] })
  w.close()
})

// @covers: team-process-metrics › Sessions per reviewed task are counted on both sides › A later session does not count
test('a session that submitted after a past window ended is not counted in that window', async () => {
  const w = await LedgerWorld.create()
  const end = END - DAY
  const task = w.task(end - 20 * HOUR)
  const x = await w.result(task.id, end - 10 * HOUR, 'dev-a')
  await w.review(task.id, x.id, end - 9 * HOUR, [], { session: 'rev-1' })
  const before = both(w, end)
  expect(before).toEqual({ writers: [1, 1], reviewers: [1, 1], tasks: [task.id] })
  // After the window: a new writer and a new reviewer on the task.
  const s = await w.result(task.id, end + 2 * HOUR, 'dev-c')
  await w.review(task.id, s.id, end + 3 * HOUR, [], { session: 'rev-2' })
  expect(both(w, end)).toEqual(before)
  expect(both(w, END)).toEqual({ writers: [2, 1], reviewers: [2, 1], tasks: [task.id] })
  w.close()
})
