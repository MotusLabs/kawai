// plan-completes-on-promotion task 1.2 (V1, A1): table T1–T8 with T3u of the
// design's acceptance oracles, verbatim, through `planDelivery` and
// `planDisplayState`, plus the completeness enumeration over L × A × E × M × U.
// `U` is computed by `unpromoted` over integration views, so a predicate that
// ignores branches above `promotedThroughSeq` (M1) turns T4 delivered; a
// derivation that drops the revision check (M2) turns T8 awaiting promotion.
import { describe, expect, test } from 'bun:test'
import { planDelivery, type DeliveryExecution, type PlanDelivery } from '../planDelivery'
import { unpromoted, type IntegrationCandidate, type PlanIntegrationView } from '../planIntegration'
import { PLAN_STATE_LABELS, planDisplayState, type PlanLifecycle } from '../plans'

type L = 'closed' | 'open'
type A = 'no' | 'yes'
type E = 'none' | 'running' | 'stopped' | 'done=' | 'done≠'
type M = 'direct' | 'integration'
type U = 'no' | 'yes'
type Cell<T> = T | '*'

interface Row { id: string; L: Cell<L>; A: Cell<A>; E: Cell<E> | E[]; M: Cell<M>; U: Cell<U>; delivery: PlanDelivery; displayed: string }

// The design's delivery table, one row per line, cells as written.
const TABLE: Row[] = [
  { id: 'T1', L: 'closed', A: '*', E: '*', M: '*', U: '*', delivery: 'none', displayed: 'Completed / Cancelled' },
  { id: 'T2', L: 'open', A: 'no', E: '*', M: '*', U: '*', delivery: 'none', displayed: 'Draft' },
  { id: 'T3', L: 'open', A: 'yes', E: 'done=', M: 'direct', U: 'no', delivery: 'delivered', displayed: 'In progress' },
  { id: 'T3u', L: 'open', A: 'yes', E: 'done=', M: 'direct', U: 'yes', delivery: 'delivered', displayed: 'In progress' },
  { id: 'T4', L: 'open', A: 'yes', E: 'done=', M: 'integration', U: 'yes', delivery: 'awaiting-promotion', displayed: 'Awaiting promotion' },
  { id: 'T5', L: 'open', A: 'yes', E: 'done=', M: 'integration', U: 'no', delivery: 'delivered', displayed: 'In progress' },
  { id: 'T6', L: 'open', A: 'yes', E: 'none', M: '*', U: '*', delivery: 'none', displayed: 'Ready or In progress by links' },
  { id: 'T7', L: 'open', A: 'yes', E: ['running', 'stopped'], M: '*', U: '*', delivery: 'none', displayed: 'Ready or In progress by links' },
  { id: 'T8', L: 'open', A: 'yes', E: 'done≠', M: '*', U: '*', delivery: 'none', displayed: 'Ready or In progress by links' },
]

/** Unreachable: an open plan with no approved revision and a last execution (Start needs an approved revision; approval is never undone). */
const unreachable = (l: L, a: A, e: E) => l === 'open' && a === 'no' && e !== 'none'

const AXES = { L: ['closed', 'open'] as L[], A: ['no', 'yes'] as A[], E: ['none', 'running', 'stopped', 'done=', 'done≠'] as E[], M: ['direct', 'integration'] as M[], U: ['no', 'yes'] as U[] }

function candidate(seq: number): IntegrationCandidate {
  return {
    id: `cand-${seq}`, teamId: 'team', branch: 'wave/int', seq, kind: 'increment', executionId: 'exec-1', change: `c${seq}`,
    resultId: null, roundId: null, promotionId: null, baselineSha: `b${seq}`, commitSha: `c${seq}`, treeSha: `t${seq}`,
    outside: null, state: 'landed', createdAt: '2026-12-16T00:00:00.000Z', decidedAt: '2026-12-16T00:00:01.000Z',
  }
}

/** U as views: yes is a landed seq 2 above a branch promoted through seq 1; no is promoted through its last landing. */
function views(u: U): PlanIntegrationView[] {
  return [{
    branch: 'wave/int', targetBranch: 'master', head: null, createdSha: 'created', promotions: [],
    candidates: [candidate(2), candidate(1)], promotedThroughSeq: u === 'yes' ? 1 : 2,
  }]
}

const CURRENT = 3

function input(lifecycle: PlanLifecycle, a: A, e: E, m: M, u: U) {
  const last: DeliveryExecution | null = e === 'none' ? null : {
    state: e === 'running' ? 'running' : e === 'stopped' ? 'stopped' : 'done',
    revision: e === 'done≠' ? CURRENT - 1 : CURRENT,
    landingMode: m === 'direct' ? 'direct' : 'integration-branch',
  }
  return { lifecycle, currentApprovedRevision: a === 'yes' ? CURRENT : null, last, unpromoted: unpromoted(views(u)) }
}

const matches = <T extends string>(cell: Cell<T> | T[], value: T) => cell === '*' || (Array.isArray(cell) ? cell.includes(value) : cell === value)
const rowsFor = (l: L, a: A, e: E, m: M, u: U) => TABLE.filter(row => matches(row.L, l) && matches(row.A, a) && matches(row.E, e) && matches(row.M, m) && matches(row.U, u))

/** The displayed-state cell's labels for a closed lifecycle or a link count. */
function expectedLabels(row: Row, lifecycle: PlanLifecycle, links: number): string {
  if (row.displayed === 'Completed / Cancelled') return PLAN_STATE_LABELS[lifecycle as 'completed' | 'cancelled']
  if (row.displayed === 'Ready or In progress by links') return links > 0 ? 'In progress' : 'Ready'
  return row.displayed
}

/** One row of table T: every combination it matches reads its delivery and shows its displayed state. */
function checkRow(id: string): void {
  const row = TABLE.find(entry => entry.id === id)!
  let checked = 0
  for (const l of AXES.L) for (const a of AXES.A) for (const e of AXES.E) for (const m of AXES.M) for (const u of AXES.U) {
    if (rowsFor(l, a, e, m, u)[0]?.id !== row.id) continue
    for (const lifecycle of (l === 'closed' ? ['completed', 'cancelled'] : ['open']) as PlanLifecycle[]) {
      const delivery = planDelivery(input(lifecycle, a, e, m, u))
      expect([row.id, l, a, e, m, u, delivery]).toEqual([row.id, l, a, e, m, u, row.delivery])
      // A delivered row (T3, T3u, T5) shows In progress: its execution linked every change's task. Other rows are checked at 0 and 1 links.
      for (const links of row.delivery === 'delivered' ? [1] : [0, 1]) {
        const state = planDisplayState({ lifecycle, currentApprovedRevision: a === 'yes' ? CURRENT : null }, links, delivery)
        expect([row.id, links, PLAN_STATE_LABELS[state]]).toEqual([row.id, links, expectedLabels(row, lifecycle, links)])
      }
      checked += 1
    }
  }
  expect(checked).toBeGreaterThan(0)
}

describe('planDelivery: table T1–T8 with T3u (V1, A1)', () => {
  // Literal titles, one per row, so a coverage citation finds each in the source.
  test('T1: every combination the row matches reads none and shows Completed / Cancelled', () => checkRow('T1'))
  test('T2: every combination the row matches reads none and shows Draft', () => checkRow('T2'))
  test('T3: every combination the row matches reads delivered and shows In progress', () => checkRow('T3'))
  test('T3u: every combination the row matches reads delivered and shows In progress', () => checkRow('T3u'))
  test('T4: every combination the row matches reads awaiting-promotion and shows Awaiting promotion', () => checkRow('T4'))
  test('T5: every combination the row matches reads delivered and shows In progress', () => checkRow('T5'))
  test('T6: every combination the row matches reads none and shows Ready or In progress by links', () => checkRow('T6'))
  test('T7: every combination the row matches reads none and shows Ready or In progress by links', () => checkRow('T7'))
  test('T8: every combination the row matches reads none and shows Ready or In progress by links', () => checkRow('T8'))

  test('M1 witness: T4 reads awaiting-promotion only because the landed seq is above promotedThroughSeq', () => {
    expect(unpromoted(views('yes'))).toBe(true)
    expect(planDelivery(input('open', 'yes', 'done=', 'integration', 'yes'))).toBe('awaiting-promotion')
  })

  test('M2 witness: T8, a completed execution of an older revision, reads none even with integration work unpromoted', () => {
    expect(planDelivery(input('open', 'yes', 'done≠', 'integration', 'yes'))).toBe('none')
    expect(planDisplayState({ lifecycle: 'open', currentApprovedRevision: CURRENT }, 1, 'none')).toBe('in-progress')
  })
})

describe('planDelivery: completeness over L × A × E × M × U (A1)', () => {
  test('every combination matches exactly one row; the unreachable ones fall into T2 and are named', () => {
    const counts = new Map<string, number>()
    let combinations = 0
    let unreachableCount = 0
    for (const l of AXES.L) for (const a of AXES.A) for (const e of AXES.E) for (const m of AXES.M) for (const u of AXES.U) {
      combinations += 1
      const rows = rowsFor(l, a, e, m, u)
      expect([l, a, e, m, u, rows.map(row => row.id).length]).toEqual([l, a, e, m, u, 1])
      if (unreachable(l, a, e)) {
        unreachableCount += 1
        expect(rows[0]!.id).toBe('T2')
      }
      counts.set(rows[0]!.id, (counts.get(rows[0]!.id) ?? 0) + 1)
    }
    expect(combinations).toBe(2 * 2 * 5 * 2 * 2)
    expect(unreachableCount).toBe(4 * 2 * 2)
    // No row is dead: each is the only match of at least one combination.
    expect([...counts.keys()].sort()).toEqual(TABLE.map(row => row.id).sort())
  })
})
