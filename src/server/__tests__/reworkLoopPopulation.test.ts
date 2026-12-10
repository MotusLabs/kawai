// Population P of rework-loop-metrics D1 (task 1.2, A2, A7, B8, B9, B14–B16):
// a task's open spans come from its creation and the status events recorded
// before the window's end; P is the tasks whose spans overlap the window by
// more than zero; `accepted_at` is never read; the migration's synthetic close
// row bounds an unplaced prefix, counted in `unplaced.tasks` for every window
// it overlaps. Every fixture is written by the production stores (status
// changes through `TaskStore.setStatus`, acceptance through the result
// store's `markAccepted`, the synthetic row by the real migration) and read
// through `loadMetricsInputs` and `prepareBottlenecks`; each past window is
// read before and after its later writes.
import { afterAll, expect, test } from 'bun:test'
import { prepareBottlenecks } from '../metrics/stages/activeView'
import { migrateTaskStatusEvents } from '../team/taskStatusEventsSchema'
import { DAY, HOUR, ReworkWorld, iso, ms, removeWorlds } from './helpers/reworkLoopWorld'

afterAll(removeWorlds)
const human = { kind: 'human' as const, sessionId: null }

/** P of the window `[to − span, to)`, as ids with their spans in ISO, plus the unplaced count and entries. */
function population(w: ReworkWorld, window: '1d' | '7d', to: string | number) {
  const { inputs, metrics } = w.read(window, to)
  const span = window === '1d' ? DAY : 7 * DAY
  const prepared = prepareBottlenecks(inputs, ms(to) - span, ms(to))
  return {
    tasks: prepared.tasks.map(t => ({ id: t.id, active: t.active, spans: t.spans.map(([a, b]) => [iso(a), iso(b)]) })),
    unplaced: prepared.unplaced, entries: metrics.bottlenecks,
  }
}

// @covers: process-observations › The assessment's population is read as of the window's end › A span that closes at the window's start
test('B8: a task whose only span closes exactly at the window\'s start is outside P', () => {
  const w = new ReworkWorld()
  const t = w.task(ms('12:00') - 3 * DAY)
  w.status(t.id, 'done', ms('12:00') - DAY)
  const edge = w.task(ms('12:00') - 3 * DAY)
  w.status(edge.id, 'done', ms('12:00') - DAY + 1)
  const read = population(w, '1d', '12:00')
  expect(read.tasks.map(x => x.id)).toEqual([edge.id])
  expect(read.tasks[0]!.spans).toEqual([[iso(ms('12:00') - 3 * DAY), iso(ms('12:00') - DAY + 1)]])
  w.close()
})

// @covers: process-observations › The assessment's population is read as of the window's end › A task closed after the window is read as it stood
test('B9: a task blocked throughout a past window and closed after it is in P, idle, the same before and after the close', () => {
  const w = new ReworkWorld()
  const end = ms('12:00')
  const t = w.task(end - 10 * DAY)
  w.status(t.id, 'blocked', end - 9 * DAY)
  const before = population(w, '7d', end)
  expect(before.tasks).toEqual([{ id: t.id, active: false, spans: [[iso(end - 10 * DAY), iso(end)]] }])
  w.status(t.id, 'done', end + DAY)
  expect(population(w, '7d', end)).toEqual(before)
  w.close()
})

// @covers: process-observations › The assessment's population is read as of the window's end › A reopened task has a second span
test('B14: accepted and reopened before the end, re-accepted after it: the reopened span runs to the end on every read', () => {
  const w = new ReworkWorld()
  const t = w.task('01:00')
  const r = w.result(t.id, '02:00')
  w.at('03:00', () => { w.tasks.results.markAccepted(r.id, human, iso('03:00')); w.tasks.setStatus(t.id, 'done', undefined, undefined, iso('03:00')) })
  w.status(t.id, 'open', '05:00')
  const before = population(w, '1d', '12:00')
  expect(before.tasks).toEqual([{ id: t.id, active: true, spans: [[iso('01:00'), iso('03:00')], [iso('05:00'), iso('12:00')]] }])
  w.at('14:00', () => { w.tasks.results.markAccepted(r.id, human, iso('14:00')); w.tasks.setStatus(t.id, 'done', undefined, undefined, iso('14:00')) })
  expect(w.tasks.results.get(r.id)!.acceptedAt).toBe(iso('14:00'))
  // P, spans and unplaced counts; the entries join this comparison when the rules read the active view (task 2.1).
  const { entries: _entries, ...after } = population(w, '1d', '12:00')
  expect(after).toEqual({ tasks: before.tasks, unplaced: before.unplaced })
  w.close()
})

test('an acceptance that changes no status ends no span: the task stays in P with its span to the end', () => {
  const w = new ReworkWorld()
  const t = w.task('01:00')
  const r = w.result(t.id, '02:00')
  w.at('03:00', () => w.tasks.results.markAccepted(r.id, human, iso('03:00')))
  expect(w.tasks.results.get(r.id)!.acceptedAt).toBe(iso('03:00'))
  expect(w.tasks.statusEvents(t.id)).toEqual([])
  expect(population(w, '1d', '12:00').tasks).toEqual([{ id: t.id, active: true, spans: [[iso('01:00'), iso('12:00')]] }])
  w.close()
})

/** A task created at `created` and closed at `closed` before status events existed: the real migration writes its synthetic row. */
function backfilled(w: ReworkWorld, created: number, closed: number) {
  const t = w.task(created)
  w.status(t.id, 'done', closed)
  w.db.db.exec('DROP TABLE team_task_status_events')
  migrateTaskStatusEvents(w.db.db)
  expect(w.tasks.statusEvents(t.id).map(e => [e.fromStatus, e.toStatus, e.at])).toEqual([[null, 'done', iso(closed)]])
  return t.id
}

// @covers: process-observations › History that cannot be proved is counted, never filled in › A task closed before status changes were recorded
// @covers: process-observations › History that cannot be proved is counted, never filled in › A window after the backfilled close
test('B15: a backfilled task is outside P in every window and unplaced in those its prefix overlaps', () => {
  const w = new ReworkWorld()
  const T = ms('12:00')
  backfilled(w, T - 5 * DAY, T)
  const read = (to: number) => population(w, '1d', to)
  for (const [to, unplaced] of [[T - DAY, 1], [T + 12 * HOUR, 1], [T + 2 * DAY, 0]] as const) {
    expect(read(to)).toMatchObject({ tasks: [], unplaced: { tasks: unplaced } })
  }
  // The window ending exactly at T: [T − 1 d, T) overlaps the prefix; the one starting at T does not.
  expect(read(T).unplaced.tasks).toBe(1)
  expect(read(T + DAY).unplaced.tasks).toBe(0)
  w.close()
})

// @covers: process-observations › History that cannot be proved is counted, never filled in › A backfilled task reopened later
test('B16: a backfilled task reopened by a recorded change has a span from the reopening and stays unplaced where the prefix overlaps', () => {
  const w = new ReworkWorld()
  const T = ms('12:00')
  const id = backfilled(w, T - 5 * DAY, T)
  w.status(id, 'open', T + 6 * HOUR)
  const across = population(w, '1d', T + 12 * HOUR)
  expect(across.tasks).toEqual([{ id, active: true, spans: [[iso(T + 6 * HOUR), iso(T + 12 * HOUR)]] }])
  expect(across.unplaced.tasks).toBe(1)
  const after = population(w, '1d', T + 2 * DAY)
  expect(after.tasks.map(x => [x.id, x.active])).toEqual([[id, false]])
  expect(after.unplaced.tasks).toBe(0)
  w.close()
})

test('a task created after the end, or of another team, is not in P; a task with no status event is open from creation', () => {
  const w = new ReworkWorld()
  const open = w.task('01:00')
  w.task('13:00')
  w.tasks.create({ teamId: '/other/.git', title: 'x', direction: 'd', creator: human }, iso('01:00'))
  expect(population(w, '1d', '12:00').tasks).toEqual([{ id: open.id, active: false, spans: [[iso('01:00'), iso('12:00')]] }])
  w.close()
})
