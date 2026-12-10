// PM4 of rework-loop-metrics (tasks 3.3 and 3.5, A5): the loop metrics as of
// the window's end, over seeded histories written through the real result
// service and the manual structured findings path — results by three writers
// (equal-time successors with forced ids included), counted reviews and their
// replacements by three reviewers with random items and dispositions, text
// reviews, task revisions, and tasks without a contract. For each history:
// the repeat share's numerator never exceeds its denominator; a task none of
// whose reviewed results has a proven-earlier reviewed result contributes
// nothing to it; the session counts equal an independent SQL reading of the
// ledger (effective = counted, recorded before the end, and its `replaced_by`
// row not recorded before it), with review clocks that sometimes recede
// between writes; the repeat-citation order never contradicts a stored link;
// both shares are attributed to `taskOwner`; and appending results, counted
// submissions and replacements, revisions, and settled checks dated at or
// after the end leaves all four loop metrics of the window unchanged, whole
// and by slice. Seed 0x524c4d34, 200 cases.
import { afterAll, expect, test } from 'bun:test'
import { isBlocking } from '../../shared/reviewFindings'
import type { MetricSlice, MetricValue, MetricWindow } from '../../shared/processMetrics'
import { loopObservations, provenEarlier } from '../metrics/loopMetrics'
import { metricsContext, taskOwner } from '../metrics/metricsContext'
import { mulberry32 } from './helpers/digestHarness'
import { propertyCases } from './helpers/propertyCases'
import { DAY, END, HOUR, LedgerWorld, removeLedgerWorlds, uuidStarting, type Disposition, type Item } from './helpers/reworkLoopLedger'

afterAll(removeLedgerWorlds)

const SEED = 0x524c4d34
const CASES = 200
const LOOP = ['repeat_finding_share', 'writer_sessions_per_reviewed_task', 'reviewer_sessions_per_reviewed_task', 'unreviewed_result_share']
const WRITERS = ['dev-a', 'dev-b', 'dev-c']
const REVIEWERS = ['rev-1', 'rev-2', 'qa-1']
const CLAUSES = ['A1', 'A3', 'I2', null]
const FILES = ['src/a.ts', 'src/b.ts', 'src/c.ts']
const SLICE: MetricSlice = { kind: 'profile' }
let forced = 0

type Rng = () => number
const pick = <T>(rng: Rng, list: readonly T[]): T => list[Math.floor(rng() * list.length)]!

/** One counted structured submission with random items and a disposition for every blocking finding; a refusal writes nothing. */
async function randomReview(w: LedgerWorld, rng: Rng, taskId: string, resultId: string, time: number) {
  const items: Item[] = Array.from({ length: Math.floor(rng() * 3) }, (_, n) => ({
    level: rng() < 0.7 ? 'P1' : 'P2', clause: pick(rng, CLAUSES), file: FILES[n]!,
  }))
  const dispositions: Disposition[] = w.store.ledger(taskId).filter(row => isBlocking(row.level, row.state))
    .map(row => ({ id: row.id, disposition: pick(rng, ['resolved', 'still-open', 'regressed'] as const) }))
  try {
    await w.review(taskId, resultId, time, items, { session: pick(rng, REVIEWERS), dispositions, kind: rng() < 0.2 ? 'qa' : 'review' })
  } catch {
    // Refused (finality, a duplicate, a disputed finding): nothing was written.
  }
}

/** A seeded history of up to three tasks, every write before `END`; returns the case's rng for the appended writes. */
async function history(w: LedgerWorld, seed: number): Promise<Rng> {
  const rng = mulberry32(seed)
  for (const writer of WRITERS) w.start(writer, END - 5 * DAY)
  let t = END - 3 * DAY
  const step = () => { if (rng() >= 0.15) t += Math.floor(1 + rng() * 5) * HOUR }
  for (let k = 0, tasks = 1 + Math.floor(rng() * 3); k < tasks; k++) {
    const task = w.task(t - HOUR, { bare: rng() < 0.2 })
    for (let round = 0, rounds = 1 + Math.floor(rng() * 4); round < rounds && t < END - 2 * HOUR; round++) {
      if (rng() < 0.15) w.revise(task.id, t)
      const result = await w.result(task.id, t, pick(rng, WRITERS), rng() < 0.3 ? uuidStarting(pick(rng, ['1', '5', '9']), ++forced) : undefined)
      step()
      const resultAt = t
      for (let r = 0, reviews = rng() < 0.2 ? 0 : 1 + Math.floor(rng() * 3); r < reviews && t < END - HOUR; r++) {
        // Some reviews are dated earlier than the one written before them (a receding clock), never before their result.
        const when = r > 0 && rng() < 0.25 ? Math.max(resultAt, t - Math.floor(1 + rng() * 3) * HOUR) : t
        if (rng() < 0.1) await w.textReview(task.id, result.id, when, rng() < 0.5 ? 'pass' : 'fail')
        else await randomReview(w, rng, task.id, result.id, when)
        step()
      }
    }
  }
  return rng
}

/** Results, counted submissions and replacements, revisions, and settled checks, all at or after `END`. */
async function appendAfter(w: LedgerWorld, rng: Rng) {
  const tasks = w.store.list(w.team.teamId).map(task => task.id)
  let t = END
  for (let i = 0; i < 6; i++) {
    const taskId = pick(rng, tasks)
    const roll = rng()
    if (roll < 0.3) await w.result(taskId, t, pick(rng, WRITERS))
    else if (roll < 0.4) w.revise(taskId, t)
    else {
      const results = w.store.results.listByTask(taskId)
      if (results.length > 0) await randomReview(w, rng, taskId, pick(rng, results).id, t)
    }
    if (rng() < 0.5) t += HOUR
  }
  for (const taskId of tasks) {
    for (const result of w.store.results.listByTask(taskId)) {
      const pending = w.store.checks.pendingForResult(result.id)
      if (pending) w.store.checks.settle(pending.id, 'unavailable', null, 'appended', new Date(t + HOUR).toISOString())
    }
  }
}

/** The ledger's effective counted submissions on a result at `cutoff`, read by SQL alone (D5). */
const effectiveRows = (w: LedgerWorld, resultId: string, cutoff: string) => w.db.db.prepare(`SELECT f.author_kind, f.author_session
  FROM team_task_findings f LEFT JOIN team_task_findings r ON r.id = f.replaced_by
  WHERE f.result_id = ? AND f.structured = 1 AND f.counted = 1 AND f.created_at < ? AND (f.replaced_by IS NULL OR r.created_at >= ?)`)
  .all(resultId, cutoff, cutoff) as Array<{ author_kind: string; author_session: string }>

const loopOf = (w: LedgerWorld, window: MetricWindow): MetricValue[] =>
  w.read(window, END, SLICE).metrics.metrics.filter(metric => LOOP.includes(metric.id))

test('PM4: the loop metrics as of the end — bounded repeats, earlier results only, link order, owner attribution, and appends at or after the end change nothing (seed 0x524c4d34, 200 cases)', async () => {
  let repeats = 0
  let decided = 0
  let sessions = 0
  let several = 0
  for (let i = 0; i < propertyCases(CASES); i++) {
    const w = await LedgerWorld.create()
    const rng = await history(w, SEED + i)
    for (const window of ['1d', '3d'] as MetricWindow[]) {
      const { inputs } = w.read(window, END)
      const span = window === '1d' ? DAY : 3 * DAY
      const ctx = metricsContext(inputs, END - span, END)
      const { observations } = loopObservations(ctx)
      const byId = new Map(inputs.results.map(result => [result.id, result]))
      for (const o of observations) {
        const label = `case ${i} ${window} ${o.metric} ${o.task}`
        const reviewed = (ctx.resultsByTask.get(o.task!) ?? []).filter(r => effectiveRows(w, r.id, ctx.to).length > 0)
        if (o.metric === 'repeat_finding_share') {
          repeats++
          expect(o.num!, label).toBeLessThanOrEqual(o.den!)
          // Some reviewed result of the task has a proven-earlier reviewed result.
          expect(reviewed.some(y => reviewed.some(x => provenEarlier(x, y, byId))), label).toBe(true)
        }
        if (o.metric === 'reviewer_sessions_per_reviewed_task') {
          sessions++
          const authors = new Set(reviewed.flatMap(r => effectiveRows(w, r.id, ctx.to)).map(row => row.author_kind === 'human' ? 'human' : row.author_session))
          expect(o.value, label).toBe(authors.size)
          if (authors.size > 1) several++
        }
        if (o.metric === 'repeat_finding_share' || o.metric === 'unreviewed_result_share') {
          if (o.metric === 'unreviewed_result_share') decided++
          const owner = taskOwner(ctx, o.task!)
          expect([o.attribution, o.later], label).toEqual([owner.attribution, owner.later])
        }
      }
      // The order never contradicts a stored link, through any chain.
      for (const s of inputs.results) {
        for (let link = s.supersedesResultId ?? null; link !== null; link = byId.get(link)?.supersedesResultId ?? null) {
          const x = byId.get(link)!
          expect([provenEarlier(x, s, byId), provenEarlier(s, x, byId)], `case ${i} ${x.id} -> ${s.id}`).toEqual([true, false])
        }
      }
    }
    const before = { day: loopOf(w, '1d'), three: loopOf(w, '3d') }
    await appendAfter(w, rng)
    expect({ day: loopOf(w, '1d'), three: loopOf(w, '3d') }, `case ${i}`).toEqual(before)
    w.close()
  }
  // The seeded histories reach both shares.
  expect(repeats).toBeGreaterThan(0)
  expect(decided).toBeGreaterThan(0)
  expect(sessions).toBeGreaterThan(0)
  expect(several).toBeGreaterThan(0)
}, 1_800_000)
