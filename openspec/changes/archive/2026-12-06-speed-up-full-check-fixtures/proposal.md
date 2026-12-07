# Speed up full checks by reducing fixture overhead

## Why

On December 4, the local full check spent a median of 33 minutes testing in the reduced profile and 40 minutes in the full profile. A small set of fixtures repeatedly performs Git setup or waits for protocol progress, so reducing that work can shorten the gate while preserving the cases and assertions it runs.

## What Changes

- Measure setup and execution time in the landing-result identity and Codex capacity property tests on a current baseline.
- Optimize the larger verified cost within one of those fixtures. Keep every existing test title, oracle row, seeded case, assertion, and production boundary exercised.
- Compare cold full-check time, test inventory, and outcomes against the same base with the pinned Bun. Require a measurable improvement and verify that the optimized tests still catch representative regressions.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. The fixtures continue to verify the existing `dev-checks`, `plan-landing`, and `profile-limit-handling` requirements.

## Impact

Implementation is limited to the selected test and its test-owned fixtures. Existing gate inputs, test selection, isolation, retries, pass records, push verification, CI build, and release checks retain their current behavior.
