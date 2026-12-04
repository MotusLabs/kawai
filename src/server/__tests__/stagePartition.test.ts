// Table P and property PP1 (process-workflow-observability D2): the primary
// cause of an instant, and the partition of a task's elapsed time. The rows
// are the design's table verbatim; PP1 draws random interval sets per task
// (overlaps, ties, gaps) and checks the partition is exact and matches Table P
// at every instant.
import { describe, expect, test } from 'bun:test'
import { partitionTask, primaryOf, PRIMARY_CAUSES, type CauseInterval, type KnownCause } from '../metrics/stages/partition'
import { propertyCases } from './helpers/propertyCases'

const MIN = 60_000

// | id | active facts at the instant | → primary cause |
const TABLE_P: Array<{ id: string; facts: string; active: KnownCause[]; expected: string }> = [
  { id: 'P-1', facts: 'hold or pause (any other)', active: ['hold', 'dependency', 'review-queued', 'review-running', 'fix', 'execution'], expected: 'hold' },
  { id: 'P-2', facts: 'dependency wait, review queued', active: ['dependency', 'review-queued'], expected: 'dependency' },
  { id: 'P-3', facts: 'review queued, no reviewer running', active: ['review-queued'], expected: 'review-queued' },
  { id: 'P-4', facts: 'two reviewers running', active: ['review-running', 'review-running'], expected: 'review-running (counted once)' },
  { id: 'P-5', facts: 'fix and execution both running', active: ['fix', 'execution'], expected: 'fix' },
  { id: 'P-6', facts: 'execution only', active: ['execution'], expected: 'execution' },
  { id: 'P-7', facts: 'none known', active: [], expected: 'unknown (not zero)' },
]

// Each test's title is the literal `id: facts → expected` of its TABLE_P row
// (a citable title, independent-verification D5); the body finds its row by
// that title, so a title drifting from the table fails.
function checkRow(title: string) {
  const row = TABLE_P.find(r => `${r.id}: ${r.facts} → ${r.expected}` === title)
  if (!row) throw new Error(`No Table P row is titled ${title}`)
  const cause = row.expected.split(' ')[0]
  expect(primaryOf(row.active)).toBe(cause as never)
  // The same facts as 10-minute intervals over one task: the whole span goes to that cause, once.
  const intervals: CauseInterval[] = row.active.map(c => ({ cause: c, start: 0, end: 10 * MIN }))
  const p = partitionTask(intervals, 0, 10 * MIN)
  expect(p.segments).toHaveLength(1)
  expect(p.segments[0]!.cause).toBe(cause as never)
  expect(p.elapsed[cause as 'unknown']).toBe(10 * MIN)
  expect(Object.values(p.elapsed).reduce((a, b) => a + b, 0)).toBe(10 * MIN)
  if (row.id === 'P-7') expect(p.elapsed.unknown).toBeGreaterThan(0)
}

describe('Table P — primary cause of an instant', () => {
  test('P-1: hold or pause (any other) → hold', () => checkRow('P-1: hold or pause (any other) → hold'))
  test('P-2: dependency wait, review queued → dependency', () => checkRow('P-2: dependency wait, review queued → dependency'))
  test('P-3: review queued, no reviewer running → review-queued', () => checkRow('P-3: review queued, no reviewer running → review-queued'))
  test('P-4: two reviewers running → review-running (counted once)', () => checkRow('P-4: two reviewers running → review-running (counted once)'))
  test('P-5: fix and execution both running → fix', () => checkRow('P-5: fix and execution both running → fix'))
  test('P-6: execution only → execution', () => checkRow('P-6: execution only → execution'))
  test('P-7: none known → unknown (not zero)', () => checkRow('P-7: none known → unknown (not zero)'))
  test('every table row has its literal test', () => {
    expect(TABLE_P.map(row => row.id)).toEqual(['P-1', 'P-2', 'P-3', 'P-4', 'P-5', 'P-6', 'P-7'])
  })
})

describe('partition boundaries', () => {
  // @covers: process-observations › Parallel execution does not inflate task elapsed time › Concurrent reviewers
  test('two reviewers for 20 minutes: elapsed review 20, accumulated reviewer time 40', () => {
    const p = partitionTask([
      { cause: 'review-running', start: 0, end: 20 * MIN },
      { cause: 'review-running', start: 0, end: 20 * MIN },
    ], 0, 20 * MIN)
    expect(p.elapsed['review-running']).toBe(20 * MIN)
    expect(p.accumulated['review-running']).toBe(40 * MIN)
  })

  // @covers: process-observations › Stage and execution state are independent › Review queue
  test('a 90-minute review queue before a 20-minute reviewer turn stays separate from execution', () => {
    const p = partitionTask([
      { cause: 'review-queued', start: 0, end: 90 * MIN },
      { cause: 'review-running', start: 90 * MIN, end: 110 * MIN },
    ], 0, 110 * MIN)
    expect(p.elapsed['review-queued']).toBe(90 * MIN)
    expect(p.elapsed['review-running']).toBe(20 * MIN)
    expect(p.segments.map(s => s.cause)).toEqual(['review-queued', 'review-running'])
  })

  test('competing blockers keep the lower-priority cause as detail', () => {
    const p = partitionTask([
      { cause: 'hold', start: 0, end: 10 * MIN },
      { cause: 'dependency', start: 5 * MIN, end: 15 * MIN },
    ], 0, 20 * MIN)
    expect(p.segments).toEqual([
      { cause: 'hold', start: 0, end: 5 * MIN, detail: [] },
      { cause: 'hold', start: 5 * MIN, end: 10 * MIN, detail: ['dependency'] },
      { cause: 'dependency', start: 10 * MIN, end: 15 * MIN, detail: [] },
      { cause: 'unknown', start: 15 * MIN, end: 20 * MIN, detail: [] },
    ])
  })

  test('intervals outside the span are clipped and empty spans have no segments', () => {
    const p = partitionTask([{ cause: 'execution', start: -5 * MIN, end: 50 * MIN }], 0, 10 * MIN)
    expect(p.elapsed.execution).toBe(10 * MIN)
    expect(p.accumulated.execution).toBe(10 * MIN)
    expect(partitionTask([{ cause: 'execution', start: 0, end: 1 }], 5, 5).segments).toEqual([])
  })
})

const SEED = 0x9A27
const CASES = 200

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

const KNOWN = PRIMARY_CAUSES.filter(c => c !== 'unknown') as KnownCause[]

test('PP1, partition is exact: durations sum to elapsed, no overlap, Table P at every instant (seed 0x9A27, 200 cases)', () => {
  for (let index = 0; index < propertyCases(CASES); index++) {
    const rng = mulberry32(SEED + index)
    const int = (n: number) => Math.floor(rng() * n)
    const from = int(50), to = from + 1 + int(200)
    const intervals: CauseInterval[] = []
    const count = int(12)
    for (let k = 0; k < count; k++) {
      // Ticks on a coarse grid make ties and shared boundaries common; some spill outside the span.
      const start = int(260) - 20, length = int(80)
      intervals.push({ cause: KNOWN[int(KNOWN.length)]!, start, end: start + length })
    }
    const p = partitionTask(intervals, from, to)
    const context = `case ${index}: ${JSON.stringify({ from, to, intervals })}`
    expect(Object.values(p.elapsed).reduce((a, b) => a + b, 0), context).toBe(to - from)
    let cursor = from
    for (const segment of p.segments) {
      expect(segment.start, context).toBe(cursor)
      expect(segment.end, context).toBeGreaterThan(segment.start)
      cursor = segment.end
    }
    expect(cursor, context).toBe(to)
    for (let t = from; t < to; t++) {
      const active = intervals.filter(i => i.start <= t && i.end > t).map(i => i.cause)
      const segment = p.segments.find(s => s.start <= t && s.end > t)!
      expect(segment.cause, `${context} at ${t}`).toBe(primaryOf(active))
    }
    for (const cause of KNOWN) {
      const own = intervals.filter(i => i.cause === cause)
        .reduce((sum, i) => sum + Math.max(0, Math.min(to, i.end) - Math.max(from, i.start)), 0)
      expect(p.accumulated[cause], context).toBe(own)
    }
  }
})
