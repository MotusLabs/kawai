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
