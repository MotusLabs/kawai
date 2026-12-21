// The Plans list filter's oracles (plans-list-filter design, "Acceptance
// oracles"): table T (T1–T5), copied verbatim and checked at the function
// level — the plan ids listed, in order, and `closedCount` — and the seeded
// property P1 (200 cases; a local run executes the first 50 of the same
// stream). The table's message column is the view's (teamPlansList.test.tsx).
import { test } from 'bun:test'
import type { PlanDisplayState, PlanSummary } from '@shared/plans'
import { filterPlanList } from '../components/team/planListFilter'
import { propertyCases } from '../../server/__tests__/helpers/propertyCases'
import { planInState } from './planViewFixtures'

// Table T — list outcome (`*` = don't care). Plans in the snapshot are
// described by how many are open (O) and closed (C); "match" counts plans the
// query matches among those the toggle admits.
//
// | id | O+C | showClosed | query | match | listed | message |
// |----|-----|-----------|-------|-------|--------|---------|
// | T1 | 0 | * | * | * | none | existing `plans-empty` "No plans yet…"; no controls |
// | T2 | >0 | false | empty | * | the O open plans | none if O>0; if O=0: "No open plans. Show closed plans to see N." |
// | T3 | >0 | true | empty | * | all plans, input order | none |
// | T4 | >0 | * | non-empty | ≥1 | matching admitted plans, input order | none |
// | T5 | >0 | * | non-empty | 0 | none | "No plans match “<trimmed query>”." |
//
// Unreachable: T3 with an empty list (O+C>0 and every plan admitted).
//
// Each row runs over the concrete cases that expand its `*`. The oracle is
// written from the table's columns, not from the filter's code.

interface Case {
  plans: PlanSummary[]
  showClosed: boolean
  query: string
  /** The plan ids the row says are listed. */
  listed: string[]
  /** N: the closed plans of the snapshot. */
  closedCount: number
}

// One snapshot for T2–T5: open (o) and closed (c) plans interleaved, so a kept order shows.
const SNAPSHOT = [
  planInState('o1', 'draft', 'Wave A'),
  planInState('c1', 'completed', 'Wave B'),
  planInState('o2', 'ready', 'Billing'),
  planInState('c2', 'cancelled', 'Legacy'),
  planInState('o3', 'in-progress', 'Cleanup'),
]
const c1 = SNAPSHOT[1]!
const c2 = SNAPSHOT[3]!
const o1 = SNAPSHOT[0]!
const o3 = SNAPSHOT[4]!
const OPEN = ['o1', 'o2', 'o3']
const EVERY = ['o1', 'c1', 'o2', 'c2', 'o3']

// | T1 | 0 | * | * | * | none | existing `plans-empty` "No plans yet…"; no controls |
const T1_CASES: Case[] = [
  { plans: [], showClosed: false, query: '', listed: [], closedCount: 0 },
  { plans: [], showClosed: true, query: '', listed: [], closedCount: 0 },
  { plans: [], showClosed: false, query: '  wave ', listed: [], closedCount: 0 },
  { plans: [], showClosed: true, query: 'wave', listed: [], closedCount: 0 },
]

// | T2 | >0 | false | empty | * | the O open plans | none if O>0; if O=0: "No open plans. Show closed plans to see N." |
const T2_CASES: Case[] = [
  { plans: SNAPSHOT, showClosed: false, query: '', listed: OPEN, closedCount: 2 },
  // A whitespace-only query is an empty one.
  { plans: SNAPSHOT, showClosed: false, query: '   ', listed: OPEN, closedCount: 2 },
  { plans: SNAPSHOT, showClosed: false, query: '\t\n', listed: OPEN, closedCount: 2 },
  { plans: [c1, c2], showClosed: false, query: '', listed: [], closedCount: 2 },
  { plans: [o1, o3], showClosed: false, query: '', listed: ['o1', 'o3'], closedCount: 0 },
  // Awaiting promotion is an open state (plan-completes-on-promotion A6): listed, and not counted as closed.
  { plans: [planInState('w1', 'awaiting-promotion', 'Wave D'), c1], showClosed: false, query: '', listed: ['w1'], closedCount: 1 },
]

// | T3 | >0 | true | empty | * | all plans, input order | none |
const T3_CASES: Case[] = [
  { plans: SNAPSHOT, showClosed: true, query: '', listed: EVERY, closedCount: 2 },
  { plans: SNAPSHOT, showClosed: true, query: '   ', listed: EVERY, closedCount: 2 },
  { plans: [c1, c2], showClosed: true, query: '', listed: ['c1', 'c2'], closedCount: 2 },
  { plans: [o1, o3], showClosed: true, query: '', listed: ['o1', 'o3'], closedCount: 0 },
]

// | T4 | >0 | * | non-empty | ≥1 | matching admitted plans, input order | none |
const T4_CASES: Case[] = [
  // Wave B matches too, but is closed and hidden.
  { plans: SNAPSHOT, showClosed: false, query: 'wave', listed: ['o1'], closedCount: 2 },
  { plans: SNAPSHOT, showClosed: true, query: 'wave', listed: ['o1', 'c1'], closedCount: 2 },
  { plans: SNAPSHOT, showClosed: false, query: '  WAVE ', listed: ['o1'], closedCount: 2 },
  { plans: SNAPSHOT, showClosed: true, query: '  wave b ', listed: ['c1'], closedCount: 2 },
  // By id alone: no title holds "o2" or "c1".
  { plans: SNAPSHOT, showClosed: false, query: 'o2', listed: ['o2'], closedCount: 2 },
  { plans: SNAPSHOT, showClosed: true, query: 'C1', listed: ['c1'], closedCount: 2 },
  // Several matches, not neighbours, keep the input order (Wave A, Cleanup).
  { plans: SNAPSHOT, showClosed: false, query: 'e', listed: ['o1', 'o3'], closedCount: 2 },
  { plans: SNAPSHOT, showClosed: true, query: 'e', listed: ['o1', 'c1', 'c2', 'o3'], closedCount: 2 },
  { plans: [c1, c2], showClosed: true, query: 'legacy', listed: ['c2'], closedCount: 2 },
]

// | T5 | >0 | * | non-empty | 0 | none | "No plans match “<trimmed query>”." |
const T5_CASES: Case[] = [
  { plans: SNAPSHOT, showClosed: false, query: 'zzz', listed: [], closedCount: 2 },
  { plans: SNAPSHOT, showClosed: true, query: 'zzz', listed: [], closedCount: 2 },
  // The only plan matching is closed and hidden.
  { plans: SNAPSHOT, showClosed: false, query: 'legacy', listed: [], closedCount: 2 },
  { plans: SNAPSHOT, showClosed: false, query: '  wave b ', listed: [], closedCount: 2 },
  // The trimmed query is matched whole: each word alone is not the query.
  { plans: SNAPSHOT, showClosed: true, query: '  wave a billing ', listed: [], closedCount: 2 },
]

/** Fail naming the case, so a reduced local run reproduces in CI. */
const that = (index: number, okay: boolean, detail: string) => { if (!okay) throw new Error(`case ${index}: ${detail}`) }

/** Run one table row over its cases: the listed plan ids, in order, and `closedCount`. */
const row = (cases: Case[]) => () => {
  cases.forEach(({ plans, ...expected }, index) => {
    const { listed, closedCount } = filterPlanList(plans, expected)
    that(index, listed.map(plan => plan.id).join(' ') === expected.listed.join(' ') && closedCount === expected.closedCount,
      `showClosed ${expected.showClosed}, query ${JSON.stringify(expected.query)}: listed [${listed.map(plan => plan.id)}], closedCount ${closedCount}; expected [${expected.listed}], ${expected.closedCount}`)
  })
}

test('T1: with no plans the filter lists none, whatever the toggle and the query', row(T1_CASES))
test('T2: with the toggle off and an empty query, the open plans are listed and the closed ones only counted', row(T2_CASES))
test('T3: with the toggle on and an empty query, every plan is listed in input order', row(T3_CASES))
test('T4: a query lists the matching admitted plans in input order', row(T4_CASES))
test('T5: a query matching no admitted plan lists none and still counts the closed plans', row(T5_CASES))

// Property P1 (filter algebra), over 200 generated snapshots: seed 1210,
// 0–12 plans, states drawn uniformly from the six (Awaiting promotion among the open ones), titles and ids from a
// small alphabet with mixed case and spaces, queries from substrings of
// titles/ids with random case and space padding, plus random strings. The
// cases are drawn in order from one seeded stream, so a reduced local run
// executes the first cases of the full run. The oracle is written from P1's
// bullets with its own primitives: the stripped query as a pattern that
// accepts either case of each letter, never `includes` or `toLowerCase`.
const P1_CASES = 200

/** mulberry32, as in src/server/__tests__/helpers/digestHarness.ts. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6D2B79F5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}

type Rng = () => number
const STATES: readonly PlanDisplayState[] = ['draft', 'ready', 'in-progress', 'awaiting-promotion', 'completed', 'cancelled']
// A space weighs double, so titles and ids have word boundaries.
const ALPHABET = ['a', 'A', 'b', 'B', ' ', ' '] as const
// A random string shares the alphabet's letters; z never appears in a plan.
const RANDOM = ['a', 'A', 'b', 'B', 'z', 'Z', ' '] as const
const draw = <T>(next: Rng, items: readonly T[]): T => items[next() * items.length | 0]!
const text = (next: Rng, alphabet: readonly string[], length: number): string => Array.from({ length }, () => draw(next, alphabet)).join('')

/** A substring of a random plan's title or id, each letter in a random case and padded with spaces; or a random string. */
const ask = (next: Rng, plans: PlanSummary[]): string => {
  if (plans.length === 0 || next() < 0.25) return text(next, RANDOM, 1 + (next() * 4 | 0))
  const part = next() < 0.5 ? draw(next, plans).title : draw(next, plans).id
  const cased = Array.from(part.slice(next() * part.length | 0)).map(letter => letter === ' ' ? ' ' : next() < 0.5 ? letter.toLowerCase() : letter.toUpperCase()).join('')
  return ' '.repeat(next() * 3 | 0) + cased + ' '.repeat(next() * 3 | 0)
}

const isClosed = (plan: PlanSummary) => plan.state === 'completed' || plan.state === 'cancelled'
/** The stripped query as a pattern that accepts either case of every letter. */
const pattern = (query: string) => new RegExp([...query.replace(/^\s+|\s+$/g, '')]
  .map(letter => letter === ' ' ? ' ' : `[${letter.toLowerCase()}${letter.toUpperCase()}]`).join(''))
/** The plans P1 says are listed, by index: the admitted ones whose title or id contains the stripped query. */
const expected = (plans: PlanSummary[], showClosed: boolean, query: string): number[] => {
  const contains = pattern(query)
  return plans.flatMap((plan, index) => (showClosed || !isClosed(plan)) && (contains.test(plan.title) || contains.test(plan.id)) ? [index] : [])
}
/** Where each listed plan sits in the snapshot: -1 for a plan that is not the same object. */
const positions = (plans: PlanSummary[], listed: PlanSummary[]) => listed.map(plan => plans.indexOf(plan))

interface Sample { plans: PlanSummary[]; query: string; off: PlanSummary[]; on: PlanSummary[] }
const SAMPLES: Sample[] = (() => {
  const next = mulberry32(1210)
  return Array.from({ length: propertyCases(P1_CASES) }, () => {
    const plans = Array.from({ length: next() * 13 | 0 }, () =>
      planInState(text(next, ALPHABET, 1 + (next() * 5 | 0)), draw(next, STATES), text(next, ALPHABET, 1 + (next() * 8 | 0))))
    const query = ask(next, plans)
    return { plans, query, off: filterPlanList(plans, { showClosed: false, query }).listed, on: filterPlanList(plans, { showClosed: true, query }).listed }
  })
})()

test('P1: listed is a subsequence of the input', () => {
  SAMPLES.forEach(({ plans, off, on }, index) => {
    // The same plan objects, each once, in input order.
    for (const listed of [off, on]) {
      const at = positions(plans, listed)
      that(index, at.every((spot, i) => spot > (i === 0 ? -1 : at[i - 1]!)), `positions ${at.join()} among ${plans.length} plans`)
    }
  })
})

test('P1: with the toggle off no listed plan is closed', () => {
  SAMPLES.forEach(({ off }, index) => that(index, off.every(plan => !isClosed(plan)), `listed ${off.map(plan => plan.state).join(', ')}`))
})

test('P1: the toggle off lists a subset of the toggle on for the same query', () => {
  SAMPLES.forEach(({ off, on }, index) => that(index, off.every(plan => on.includes(plan)), `off ${off.length}, on ${on.length}`))
})

test('P1: the listed plans are the admitted ones whose title or id contains the normalized query; an empty query lists every admitted plan', () => {
  SAMPLES.forEach(({ plans, query, off, on }, index) => {
    that(index, positions(plans, off).join() === expected(plans, false, query).join(), `toggle off, query ${JSON.stringify(query)}: listed ${positions(plans, off)}; expected ${expected(plans, false, query)}`)
    that(index, positions(plans, on).join() === expected(plans, true, query).join(), `toggle on, query ${JSON.stringify(query)}: listed ${positions(plans, on)}; expected ${expected(plans, true, query)}`)
    for (const empty of ['', ' \t ']) {
      const open = plans.flatMap((plan, at) => isClosed(plan) ? [] : [at]).join()
      that(index, positions(plans, filterPlanList(plans, { showClosed: false, query: empty }).listed).join() === open, `toggle off, empty query ${JSON.stringify(empty)}`)
      that(index, positions(plans, filterPlanList(plans, { showClosed: true, query: empty }).listed).join() === plans.map((_, at) => at).join(), `toggle on, empty query ${JSON.stringify(empty)}`)
    }
  })
})

test('P1: closedCount is the number of closed plans, whatever the query and the toggle', () => {
  SAMPLES.forEach(({ plans, query }, index) => {
    const closed = plans.filter(isClosed).length
    for (const showClosed of [false, true]) for (const asked of [query, '', 'zZ ']) {
      const { closedCount } = filterPlanList(plans, { showClosed, query: asked })
      that(index, closedCount === closed, `showClosed ${showClosed}, query ${JSON.stringify(asked)}: closedCount ${closedCount}, closed plans ${closed}`)
    }
  })
})
