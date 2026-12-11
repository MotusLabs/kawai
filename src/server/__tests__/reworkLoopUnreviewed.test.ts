// rework-loop-metrics task 3.5 (D6, A5): the unreviewed result share over
// results submitted in the window, through the real result service and the
// manual structured findings path. With a recorded successor submitted
// before the window's end, a result is reviewed when a counted submission on
// it was effective at the successor's submission, else unreviewed; with
// none, it is reviewed when one is effective at the end, else pending and
// left out. The cause is `task-revision` when the successor was submitted
// under a higher task revision, else `unknown`; result checks are never read.
// The owner is `taskOwner`, beside first-pass review yield.
import { afterAll, expect, test } from 'bun:test'
import type { MetricSlice } from '../../shared/processMetrics'
import type { ResultCheckFacts } from '../../shared/teamTasks'
import { DAY, END, HOUR, LedgerWorld, at, removeLedgerWorlds, uuidStarting } from './helpers/reworkLoopLedger'

afterAll(removeLedgerWorlds)

const UNREVIEWED = 'unreviewed_result_share'
const PROFILE: MetricSlice = { kind: 'profile' }

const share = (w: LedgerWorld, end = END) => {
  const metric = w.metric(UNREVIEWED, '1d', end)
  return { value: metric.value, n: metric.n, causes: (metric.breakdown ?? []).map(row => [row.key, row.value, row.n]) }
}

// @covers: team-process-metrics › Results replaced before review are measured › A reviewed result
test('a result reviewed and then replaced counts as reviewed', async () => {
  const w = await LedgerWorld.create()
  const task = w.task(END - 20 * HOUR)
  const x = await w.result(task.id, END - 10 * HOUR)
  await w.review(task.id, x.id, END - 9 * HOUR, [{ level: 'P1', clause: 'A3' }])
  await w.result(task.id, END - 8 * HOUR, 'dev-b')
  // X is reviewed; its successor, unreviewed with no successor, is pending.
  expect(share(w)).toEqual({ value: 0, n: 1, causes: [] })
  w.close()
})

// @covers: team-process-metrics › Results replaced before review are measured › A review after the replacement
test('a counted review recorded after the replacement leaves the result unreviewed', async () => {
  const w = await LedgerWorld.create()
  const task = w.task(END - 20 * HOUR)
  const x = await w.result(task.id, END - 10 * HOUR)
  await w.result(task.id, END - 9 * HOUR, 'dev-b')
  await w.review(task.id, x.id, END - 8 * HOUR, [{ level: 'P1', clause: 'A3' }])
  expect(share(w)).toEqual({ value: 1, n: 1, causes: [['unknown', 1, 1]] })
  w.close()
})

// @covers: team-process-metrics › Results replaced before review are measured › A review replaced after the successor
test('a review replaced after the successor keeps the result reviewed, read before and after the replacement', async () => {
  const w = await LedgerWorld.create()
  const task = w.task(END - 20 * HOUR)
  const x = await w.result(task.id, END - 10 * HOUR)
  const q1 = await w.review(task.id, x.id, END - 9 * HOUR, [{ level: 'P1', clause: 'A3' }])
  await w.result(task.id, END - 8 * HOUR, 'dev-b')
  expect(share(w)).toEqual({ value: 0, n: 1, causes: [] })
  // Q2 replaces Q1 through the manual path: no counted review of the successor, no later ledger event on F1, no plan round.
  const q2 = await w.review(task.id, x.id, END - 7 * HOUR, [])
  expect(q2.gate?.replaced).toBe(q1.id)
  expect(w.db.db.prepare('SELECT COUNT(*) AS n FROM team_task_finding_events WHERE task_id = ?').get(task.id)).toEqual({ n: 0 })
  expect(w.store.get(task.id)!.planId).toBeNull()
  expect(share(w)).toEqual({ value: 0, n: 1, causes: [] })
  w.close()
})

// @covers: team-process-metrics › Results replaced before review are measured › A review at the successor's instant
test('a first counted review at the successor\'s instant leaves the result unreviewed', async () => {
  const w = await LedgerWorld.create()
  const task = w.task(END - 20 * HOUR)
  const x = await w.result(task.id, END - 10 * HOUR)
  const instant = END - 8 * HOUR
  const s = await w.result(task.id, instant, 'dev-b')
  const q = await w.review(task.id, x.id, instant, [{ level: 'P1', clause: 'A3' }])
  expect([q.createdAt, s.createdAt]).toEqual([at(instant), at(instant)])
  expect(share(w)).toEqual({ value: 1, n: 1, causes: [['unknown', 1, 1]] })
  w.close()
})

// @covers: team-process-metrics › Results replaced before review are measured › A pending result
test('a result with no counted review and no successor is left out', async () => {
  const w = await LedgerWorld.create()
  const task = w.task(END - 20 * HOUR)
  await w.result(task.id, END - 10 * HOUR)
  expect(share(w)).toEqual({ value: null, n: 0, causes: [] })
  w.close()
})

// @covers: team-process-metrics › Results replaced before review are measured › A successor after the window
test('a result whose successor came after its window stays pending in that window, read before and after the successor', async () => {
  const w = await LedgerWorld.create()
  const end = END - DAY
  const task = w.task(end - 20 * HOUR)
  await w.result(task.id, end - 10 * HOUR)
  expect(share(w, end)).toEqual({ value: null, n: 0, causes: [] })
  await w.result(task.id, end + 2 * HOUR, 'dev-b')
  expect(share(w, end)).toEqual({ value: null, n: 0, causes: [] })
  w.close()
})

// @covers: team-process-metrics › Results replaced before review are measured › A late review cannot change a past window
test('a counted review recorded after the window cannot make a result replaced unreviewed in it reviewed', async () => {
  const w = await LedgerWorld.create()
  const end = END - DAY
  const task = w.task(end - 20 * HOUR)
  const x = await w.result(task.id, end - 10 * HOUR)
  await w.result(task.id, end - 9 * HOUR, 'dev-b')
  expect(share(w, end)).toEqual({ value: 1, n: 1, causes: [['unknown', 1, 1]] })
  await w.review(task.id, x.id, end + 2 * HOUR, [{ level: 'P1', clause: 'A3' }])
  expect(share(w, end)).toEqual({ value: 1, n: 1, causes: [['unknown', 1, 1]] })
  w.close()
})

// @covers: team-process-metrics › An unreviewed result's cause comes from task revisions only › Replaced after a task revision
test('an unreviewed result replaced under a newer task revision counts with the cause task revision', async () => {
  const w = await LedgerWorld.create()
  const task = w.task(END - 20 * HOUR)
  await w.result(task.id, END - 10 * HOUR)
  w.revise(task.id, END - 9 * HOUR)
  const s = await w.result(task.id, END - 8 * HOUR, 'dev-b')
  expect(s.taskRevision).toBe(2)
  expect(share(w)).toEqual({ value: 1, n: 1, causes: [['task-revision', 1, 1]] })
  w.close()
})

// @covers: team-process-metrics › An unreviewed result's cause comes from task revisions only › Replaced with no recorded cause
test('an unreviewed result replaced under the same revision counts with the cause unknown, beside reviewed ones', async () => {
  const w = await LedgerWorld.create()
  const task = w.task(END - 20 * HOUR)
  const x = await w.result(task.id, END - 12 * HOUR)
  await w.review(task.id, x.id, END - 11 * HOUR, [])
  await w.result(task.id, END - 10 * HOUR, 'dev-b')
  await w.result(task.id, END - 9 * HOUR, 'dev-c')
  // X reviewed; the second result replaced unreviewed; the third pending.
  expect(share(w)).toEqual({ value: 0.5, n: 2, causes: [['unknown', 0.5, 2]] })
  w.close()
})

/** Version-1 facts with a recorded pass and a conflict with a peer task's branch. */
const peerConflict = (peer: string): ResultCheckFacts => ({
  version: 1,
  commit: { given: 'c', sha: 'a'.repeat(40), resolvedAtCheckTime: true, status: 'pass', note: null },
  head: null, clean: null,
  recorded: { status: 'pass', recordBun: '1.4.5', recordAt: at(END - 2 * DAY), commitBun: '1.4.5', note: null },
  base: { ref: 'origin/master', sha: 'b'.repeat(40), behind: 0, mergeClean: true, conflicts: [], moreConflicts: 0, status: 'pass', note: null },
  branches: { compared: [{ taskId: peer, head: 'c'.repeat(40), conflicts: ['src/a.ts'], moreConflicts: 0, overlap: ['src/a.ts'], moreOverlap: 0, status: 'warn' }],
    comparedCount: 1, skipped: 0, status: 'warn' },
})

// @covers: team-process-metrics › An unreviewed result's cause comes from task revisions only › A check does not name the cause
test('a recorded pass with a peer conflict, and a check settled after the replacement, leave the cause unknown', async () => {
  const w = await LedgerWorld.create()
  const peer = w.task(END - 30 * HOUR, { title: 'peer' })
  const task = w.task(END - 20 * HOUR)
  const x = await w.result(task.id, END - 10 * HOUR)
  const submitted = w.store.checks.pendingForResult(x.id)!
  expect(w.store.checks.settle(submitted.id, 'done', JSON.stringify(peerConflict(peer.id)), null, at(END - 9.5 * HOUR))).toBe(true)
  const recheck = w.store.checks.insertPending({ teamId: w.team.teamId, taskId: task.id, resultId: x.id, trigger: 'recheck',
    requestedBy: { kind: 'human', sessionId: null } }, at(END - 9.2 * HOUR))
  await w.result(task.id, END - 9 * HOUR, 'dev-b')
  expect(w.store.checks.settle(recheck.check.id, 'done', JSON.stringify(peerConflict(peer.id)), null, at(END - 8 * HOUR))).toBe(true)
  expect(w.store.checks.allForResult(x.id).map(check => [check.status, check.finishedAt]).sort()).toEqual([
    ['done', at(END - 9.5 * HOUR)], ['done', at(END - 8 * HOUR)]])
  expect(share(w)).toEqual({ value: 1, n: 1, causes: [['unknown', 1, 1]] })
  w.close()
})

// @covers: team-process-metrics › An unreviewed result's cause comes from task revisions only › A later writer's result stays with the task's owner
test('writer B\'s result replaced unreviewed is counted in the slice of the task\'s first writer A, beside A\'s first-pass yield', async () => {
  const w = await LedgerWorld.create()
  w.start('dev-a', END - 2 * DAY)
  w.start('dev-b', END - 2 * DAY)
  const task = w.task(END - 20 * HOUR)
  const x = await w.result(task.id, END - 12 * HOUR, 'dev-a')
  await w.review(task.id, x.id, END - 11 * HOUR, [{ level: 'P1', clause: 'A3' }])
  await w.result(task.id, END - 10 * HOUR, 'dev-b')
  await w.result(task.id, END - 9 * HOUR, 'dev-a')
  const metric = w.metric(UNREVIEWED, '1d', END, PROFILE)
  expect([metric.value, metric.n]).toEqual([0.5, 2])
  expect(metric.slices!.map(row => [row.key, row.value, row.n])).toEqual([['profile-dev-a', 0.5, 2]])
  const guard = w.metric('first_pass_yield', '1d', END, PROFILE)
  expect(guard.slices!.map(row => [row.key, row.value, row.n])).toEqual([['profile-dev-a', 0, 1]])
  w.close()
})

// @covers: team-process-metrics › An unreviewed result's cause comes from task revisions only › An equal-time successor's predecessor replaced unreviewed
test('an equal-time successor\'s unreviewed predecessor counts in the successor writer\'s slice under the installed order', async () => {
  const w = await LedgerWorld.create()
  w.start('dev-a', END - 2 * DAY)
  w.start('dev-b', END - 2 * DAY)
  const task = w.task(END - 20 * HOUR)
  const instant = END - 10 * HOUR
  const x = await w.result(task.id, instant, 'dev-a', uuidStarting('8'))
  const s = await w.result(task.id, instant, 'dev-b', uuidStarting('1'))
  expect([s.supersedesResultId, s.id < x.id]).toEqual([x.id, true])
  await w.review(task.id, s.id, END - 9 * HOUR, [{ level: 'P1', clause: 'A3' }])
  const metric = w.metric(UNREVIEWED, '1d', END, PROFILE)
  // X unreviewed (its successor came first); S reviewed with no successor.
  expect([metric.value, metric.n]).toEqual([0.5, 2])
  expect(metric.slices!.map(row => [row.key, row.value, row.n])).toEqual([['profile-dev-b', 0.5, 2]])
  const guard = w.metric('first_pass_yield', '1d', END, PROFILE)
  expect(guard.slices!.map(row => [row.key, row.value, row.n])).toEqual([['profile-dev-b', 0, 1]])
  w.close()
})
