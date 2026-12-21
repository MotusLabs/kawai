// harnessWait.test.ts - W4-waits A1, review F1: the bound of a harness wait
// that lasts for the rest of its test (testTimeLeftMs, in the harness wait
// helper), on the points of a test's life such a wait can begin at. Pure
// arithmetic: a fixed start, a clock passed in, and the expected bounds
// written out as numbers.
import { expect, test } from 'bun:test'
import { DEFAULT_TEST_TIMEOUT_MS } from '../../../scripts/planBatches'
import { TEST_END_RESERVE_MS, testTimeLeftMs } from './helpers/harnessWait'

test('a harness wait lasts until the deadline of its test less a reserve, counted from the start of the test', () => {
  // The rows below state the runner's 20 s and a reserve of 1,000 ms: the
  // runner's budget is the one the runner itself gives, and the reserve is
  // at most what the contract allows.
  expect(DEFAULT_TEST_TIMEOUT_MS).toBe(20_000)
  expect(TEST_END_RESERVE_MS).toBe(1_000)
  expect(TEST_END_RESERVE_MS).toBeLessThanOrEqual(1_000)
  const start = 1_760_000_000_000
  // When the wait begins; the clock then, in ms after the start of the test;
  // how long the wait may then last, in ms.
  const rows: Array<[string, number, number]> = [
    ['at the start of the test', 0, 19_000],
    ['1,000 ms after the start of the test (review F1)', 1_000, 18_000],
    ['250 ms before the deadline', 18_750, 250],
    ['at the deadline', 19_000, 0],
    ['6,000 ms past the deadline', 25_000, 0],
  ]
  const wrong = rows
    .filter(([, elapsed, bound]) => testTimeLeftMs(start, start + elapsed) !== bound)
    .map(([when, elapsed, bound]) => `${when}: ${testTimeLeftMs(start, start + elapsed)} ms for ${bound} ms`)
  expect(wrong).toEqual([])
  // Review F1's case: the driver-spawn test reaches the marker wait of its
  // second child about a second in, and under load that marker came 16 s
  // after the child's start. The wait begun then must outlast the marker,
  // as a fixed 15 s from the start of polling did not.
  expect(testTimeLeftMs(start, start + 1_000)).toBeGreaterThan(16_000)
  // Without a clock passed in, the clock is the wall clock's now: a test that
  // began just before has the whole span left, less the time the clock moved
  // in between.
  const began = Date.now()
  const before = Date.now()
  const left = testTimeLeftMs(began)
  const after = Date.now()
  expect(left).toBeLessThanOrEqual(19_000)
  expect(left).toBeGreaterThanOrEqual(19_000 - (after - began))
})
