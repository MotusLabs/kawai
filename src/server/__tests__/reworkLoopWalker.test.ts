// The pure instruction-history walker of rework-loop-metrics D1
// (`stages/attempts.ts`): B22c and the coherence and break rules on
// hand-built event lists (pure, as task 1.2c allows for B22c).
import { expect, test } from 'bun:test'
import { walkHistory, type HistoryEvent } from '../metrics/stages/attempts'

const H = 3_600_000
/** Events from `[seq, kind, prevState, hour]` rows. */
const history = (rows: Array<[number, string, string | null, number]>): HistoryEvent[] =>
  rows.map(([seq, kind, prevState, hour]) => ({ seq, kind, prevState, at: hour * H }))
const spans = (walk: ReturnType<typeof walkHistory>) => walk.segments.map(s => [s.state, s.start / H, s.end / H])

test('B22c (pure): an unparked event with no open attempt proves no attempt and no running time', () => {
  // Coherent by seq and prev_state, yet no delivery and park precede it.
  const walk = walkHistory(history([[1, 'sent', null, 8], [2, 'unparked', 'queued', 9]]), 12 * H)
  expect(walk.attempts).toEqual([])
  expect(spans(walk)).toEqual([['waiting', 8, 9]])
  expect(walk.coverage).toBe('complete')
})

test('an unpark inside one coherent delivery, park, and unpark run resumes the same attempt', () => {
  const walk = walkHistory(history([[1, 'sent', null, 8], [2, 'claimed', 'queued', 9], [3, 'delivered', 'claimed', 9],
    [4, 'parked', 'delivered', 10], [5, 'unparked', 'parked', 13]]), 14 * H)
  expect(walk.attempts).toEqual([{ start: 9 * H, firstRunning: 9 * H }])
  expect(spans(walk)).toEqual([['waiting', 8, 9], ['running', 9, 10], ['paused', 10, 13], ['running', 13, 14]])
})

test('events are walked in seq order, not time order, and none at or after `to` is read', () => {
  const rows = history([[2, 'claimed', 'queued', 9], [1, 'sent', null, 8], [3, 'delivered', 'claimed', 12]])
  expect(spans(walkHistory(rows, 12 * H))).toEqual([['waiting', 8, 9], ['waiting', 9, 12]])
  expect(walkHistory(rows, 12 * H).activity).toEqual([9 * H])
  expect(spans(walkHistory(rows, 13 * H))).toEqual([['waiting', 8, 9], ['waiting', 9, 12], ['running', 12, 13]])
})

test('a first event that is not the send is a break; an over-limit dead-letter send is complete with no segment', () => {
  expect(walkHistory(history([[2, 'claimed', 'queued', 9]]), 12 * H)).toMatchObject({ coverage: 'partial', attempts: [{ start: 9 * H }] })
  expect(walkHistory(history([[1, 'dead-lettered', null, 8]]), 12 * H)).toEqual({ segments: [], attempts: [], coverage: 'complete', activity: [] })
  expect(walkHistory([], 12 * H).coverage).toBe('none')
})

test('a terminal event ends waiting and the attempt; a later retry waits from its own time', () => {
  const walk = walkHistory(history([[1, 'sent', null, 8], [2, 'claimed', 'queued', 9], [3, 'delivered', 'claimed', 9],
    [4, 'dead-lettered', 'delivered', 10], [5, 'retried', 'dead', 13], [6, 'claimed', 'queued', 14]]), 15 * H)
  expect(spans(walk)).toEqual([['waiting', 8, 9], ['running', 9, 10], ['waiting', 13, 14], ['waiting', 14, 15]])
  expect(walk.attempts.map(a => a.start / H)).toEqual([9, 14])
})

test('after a break a park or unpark proves nothing; an invalid waiting transition proves nothing either', () => {
  const parked = walkHistory(history([[1, 'sent', null, 8], [2, 'claimed', 'queued', 9], [3, 'delivered', 'claimed', 9],
    [5, 'parked', 'delivered', 10], [6, 'unparked', 'parked', 13]]), 14 * H)
  expect(spans(parked)).toEqual([['waiting', 8, 9]])
  // `requeued` is never written from `delivered`: after a break it proves no queue.
  const invalid = walkHistory(history([[1, 'sent', null, 8], [3, 'requeued', 'delivered', 10]]), 14 * H)
  expect(spans(invalid)).toEqual([])
})
