// rework-loop-metrics task 3.3 (D5, A5): the repeat finding share, written
// through the real result service and the manual structured findings path.
// Eligible kind: an accepted finding, or a disposition keeping its finding
// open, in an effective failing submission, citing a contract clause. Cohort:
// eligible items recorded in the window on a result with a proven-earlier
// reviewed result; repeat: a cohort item whose clause an eligible item on a
// proven-earlier reviewed result cited. Uncited items are counted apart. The
// value is repeats over items; the sample, slices included, counts tasks;
// the owner is `taskOwner` (the installed first-result rule), beside
// first-pass review yield.
import { afterAll, expect, test } from 'bun:test'
import type { MetricSlice } from '../../shared/processMetrics'
import { DAY, END, HOUR, LedgerWorld, removeLedgerWorlds, uuidStarting, type Disposition, type Item } from './helpers/reworkLoopLedger'

afterAll(removeLedgerWorlds)

const REPEAT = 'repeat_finding_share'
const PROFILE: MetricSlice = { kind: 'profile' }
const open = (id: string): Disposition => ({ id, disposition: 'still-open' })
const resolved = (id: string): Disposition => ({ id, disposition: 'resolved' })

/** A task whose first result Y gets `first` at `firstAt` and whose second result X is reviewed with `second` in the window. */
async function twoRounds(w: LedgerWorld, first: Item[], second: Item[], dispositions: Disposition[], options: { firstAt?: number; bare?: boolean } = {}) {
  const firstAt = options.firstAt ?? END - 10 * HOUR
  const task = w.task(firstAt - 2 * HOUR, { bare: options.bare })
  const y = await w.result(task.id, firstAt - HOUR)
  await w.review(task.id, y.id, firstAt, first)
  const x = await w.result(task.id, END - 6 * HOUR)
  await w.review(task.id, x.id, END - 5 * HOUR, second, { dispositions })
  return { task, y, x }
}

const valueOf = (w: LedgerWorld) => {
  const metric = w.metric(REPEAT, '1d', END)
  return { value: metric.value, n: metric.n, uncited: metric.uncited, tasks: metric.drill.tasks.map(t => t.id) }
}

// @covers: team-process-metrics › Repeat findings are measured by contract clause › The same clause fails twice
test('the same clause failing on the second result is one repeat of two eligible items', async () => {
  const w = await LedgerWorld.create()
  const { task } = await twoRounds(w, [{ level: 'P1', clause: 'A3' }], [{ level: 'P1', clause: 'I2' }], [open('F1')])
  expect(valueOf(w)).toEqual({ value: 0.5, n: 1, uncited: 0, tasks: [task.id] })
  w.close()
})

// @covers: team-process-metrics › Repeat findings are measured by contract clause › A new finding id on an old clause is a repeat
test('a new finding id on a clause the first result cited is a repeat', async () => {
  const w = await LedgerWorld.create()
  const { task } = await twoRounds(w, [{ level: 'P1', clause: 'A3' }], [], [resolved('F1')], { firstAt: END - 3 * DAY })
  const z = await w.result(task.id, END - 4 * HOUR)
  const review = await w.review(task.id, z.id, END - 3 * HOUR, [{ level: 'P1', clause: 'A3', file: 'src/b.ts' }])
  expect(review.gate?.items.map(item => [item.id, item.class])).toEqual([['F2', 'accepted']])
  expect(valueOf(w)).toEqual({ value: 1, n: 1, uncited: 0, tasks: [task.id] })
  w.close()
})

// @covers: team-process-metrics › Repeat findings are measured by contract clause › The first reviewed result cannot repeat
test('the first reviewed result\'s items never enter the share', async () => {
  const w = await LedgerWorld.create()
  const task = w.task(END - 12 * HOUR)
  const y = await w.result(task.id, END - 10 * HOUR)
  await w.review(task.id, y.id, END - 9 * HOUR, [{ level: 'P1', clause: 'A1' }, { level: 'P1', clause: 'A2' }, { level: 'P0', clause: 'A3' }])
  expect(valueOf(w)).toEqual({ value: null, n: 0, uncited: 0, tasks: [] })
  w.close()
})

// @covers: team-process-metrics › Repeat findings are measured by contract clause › The first reviewed result supplies citations
test('the first reviewed result\'s item before the window supplies the citation of its successor\'s repeat', async () => {
  const w = await LedgerWorld.create()
  const { task } = await twoRounds(w, [{ level: 'P1', clause: 'A3' }], [], [open('F1')], { firstAt: END - 3 * DAY })
  expect(valueOf(w)).toEqual({ value: 1, n: 1, uncited: 0, tasks: [task.id] })
  w.close()
})

// @covers: team-process-metrics › Repeat findings are measured by contract clause › An advisory item beside a blocking one
test('an advisory item beside a blocking one is not eligible, so its old clause is no repeat', async () => {
  const w = await LedgerWorld.create()
  const { task } = await twoRounds(w, [{ level: 'P1', clause: 'A3' }], [{ level: 'P1', clause: 'I2' }, { level: 'P2', clause: 'A3', file: 'src/c.ts' }], [resolved('F1')])
  expect(valueOf(w)).toEqual({ value: 0, n: 1, uncited: 0, tasks: [task.id] })
  w.close()
})

// @covers: team-process-metrics › Repeat findings are measured by contract clause › An item without a contract clause
test('an accepted blocking item naming only the task revision is left out and counted as uncited', async () => {
  const w = await LedgerWorld.create()
  const { x } = await twoRounds(w, [{ level: 'P1', clause: null }], [{ level: 'P1', clause: null, file: 'src/b.ts' }], [resolved('F1')], { bare: true })
  const items = w.db.db.prepare(`SELECT class, clause_id FROM team_task_finding_items i JOIN team_task_findings f ON f.id = i.submission_id
    WHERE f.result_id = ? AND i.item_kind = 'finding'`).all(x.id)
  expect(items).toEqual([{ class: 'accepted', clause_id: null }])
  expect(valueOf(w)).toEqual({ value: null, n: 0, uncited: 1, tasks: [] })
  w.close()
})

// @covers: team-process-metrics › Repeat findings are measured by contract clause › A resolved disposition
test('a disposition resolving the first result\'s finding is not eligible', async () => {
  const w = await LedgerWorld.create()
  const { task } = await twoRounds(w, [{ level: 'P1', clause: 'A3' }], [{ level: 'P1', clause: 'I1' }], [resolved('F1')])
  expect(valueOf(w)).toEqual({ value: 0, n: 1, uncited: 0, tasks: [task.id] })
  w.close()
})

// @covers: team-process-metrics › The repeat share's sample counts tasks › Twelve items on four tasks
test('twelve eligible items on four tasks, five repeats: five twelfths over a sample of four, insufficient', async () => {
  const w = await LedgerWorld.create()
  const first: Item[] = [{ level: 'P1', clause: 'A3' }, { level: 'P1', clause: 'A4', file: 'src/b.ts' }]
  const rounds: Array<[Item[], Disposition[]]> = [
    [[{ level: 'P1', clause: 'I2' }], [open('F1'), open('F2')]],
    [[{ level: 'P1', clause: 'I2' }], [open('F1'), open('F2')]],
    [[{ level: 'P1', clause: 'I1' }, { level: 'P1', clause: 'I2', file: 'src/b.ts' }], [open('F1'), resolved('F2')]],
    [[{ level: 'P1', clause: 'I1' }, { level: 'P1', clause: 'I2', file: 'src/b.ts' }, { level: 'P1', clause: 'A1', file: 'src/c.ts' }], [resolved('F1'), resolved('F2')]],
  ]
  const ids: string[] = []
  for (const [second, dispositions] of rounds) ids.push((await twoRounds(w, first, second, dispositions)).task.id)
  const metric = w.metric(REPEAT, '1d', END)
  expect([metric.value, metric.n, metric.insufficient]).toEqual([5 / 12, 4, true])
  expect(metric.drill.tasks.map(t => t.id).sort()).toEqual([...ids].sort())
  w.close()
})

// @covers: team-process-metrics › The repeat share's sample counts tasks › A later writer's task stays with its owner
test('a repeat on writer B\'s result is counted in the slice of the task\'s first writer A, beside A\'s first-pass yield', async () => {
  const w = await LedgerWorld.create()
  w.start('dev-a', END - 2 * DAY)
  w.start('dev-b', END - 2 * DAY)
  const task = w.task(END - 12 * HOUR)
  const y = await w.result(task.id, END - 10 * HOUR, 'dev-a')
  await w.review(task.id, y.id, END - 9 * HOUR, [{ level: 'P1', clause: 'A3' }])
  const x = await w.result(task.id, END - 6 * HOUR, 'dev-b')
  await w.review(task.id, x.id, END - 5 * HOUR, [], { dispositions: [open('F1')] })
  const repeat = w.metric(REPEAT, '1d', END, PROFILE)
  expect(repeat.slices!.map(row => [row.key, row.value, row.n])).toEqual([['profile-dev-a', 1, 1]])
  const guard = w.metric('first_pass_yield', '1d', END, PROFILE)
  expect(guard.slices!.map(row => [row.key, row.value, row.n])).toEqual([['profile-dev-a', 0, 1]])
  w.close()
})

// @covers: team-process-metrics › The repeat share's sample counts tasks › An equal-time successor whose id sorts first owns the task
test('an equal-time successor whose id sorts first repeats by lineage and owns the task under the installed order', async () => {
  const w = await LedgerWorld.create()
  w.start('dev-a', END - 2 * DAY)
  w.start('dev-b', END - 2 * DAY)
  const task = w.task(END - 12 * HOUR)
  const instant = END - 10 * HOUR
  const x = await w.result(task.id, instant, 'dev-a', uuidStarting('8'))
  const s = await w.result(task.id, instant, 'dev-b', uuidStarting('1'))
  expect([s.supersedesResultId, s.id < x.id]).toEqual([x.id, true])
  await w.review(task.id, x.id, END - 9 * HOUR, [{ level: 'P1', clause: 'A3' }])
  await w.review(task.id, s.id, END - 8 * HOUR, [], { dispositions: [open('F1')] })
  const repeat = w.metric(REPEAT, '1d', END, PROFILE)
  expect([repeat.value, repeat.n]).toEqual([1, 1])
  expect(repeat.slices!.map(row => [row.key, row.value, row.n])).toEqual([['profile-dev-b', 1, 1]])
  // The installed rule reads S as the task's first result: its first finding (a fail) is B's first-pass yield.
  const guard = w.metric('first_pass_yield', '1d', END, PROFILE)
  expect(guard.slices!.map(row => [row.key, row.value, row.n])).toEqual([['profile-dev-b', 0, 1]])
  w.close()
})
