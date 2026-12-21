import { DEFAULT_TEST_TIMEOUT_MS } from '../../../../scripts/planBatches'

// The bound of a harness wait whose condition is real work outside the
// test's own control: a spawned child's start, a handshake over stdio, a
// deferred write. Host load can hold such work for seconds (W4-waits: in one
// full check on the dev host the 2, 3 and 4 s helper defaults all failed
// under load, and every test passed alone), so the wait lasts for the test's
// own timeout rather than a shorter wall clock. The runner gives each test
// 20 s (scripts/planBatches.ts, DEFAULT_TEST_TIMEOUT_MS); the margin leaves
// the wait's own error ahead of Bun's timeout for a wait that starts in the
// test's first seconds. A deadline that is itself the behavior under test (a
// budget the product enforces) keeps its own value and is no harness wait.
export const HARNESS_WAIT_MS = 15_000

/** What a wait that lasts for the rest of its test keeps free after its own
 * deadline, so that its named error comes ahead of Bun's timeout for the
 * test (W4-waits A1: a reserve of at most 1,000 ms). */
export const TEST_END_RESERVE_MS = 1_000

/**
 * How long a harness wait that begins at `now` may last when it is to last
 * for the rest of its test: until the test's own deadline less the reserve,
 * counted from `testStartedAt`, the test's start. HARNESS_WAIT_MS is a fixed
 * span from the start of polling and fits a wait that begins in a test's
 * first seconds; a wait that can begin later would end that span while the
 * test still had time (W4-waits review F1: the driver-spawn test's second
 * child, 1 s in, wrote its marker at 16 s and failed a 15 s wait). The bound
 * is never negative: begun at or past that deadline, the wait is over within
 * one poll interval, with its own error.
 */
export function testTimeLeftMs(testStartedAt: number, now: number = Date.now()): number {
  return Math.max(0, testStartedAt + DEFAULT_TEST_TIMEOUT_MS - TEST_END_RESERVE_MS - now)
}
