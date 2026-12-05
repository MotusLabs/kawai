# Design

## Context

The December 4 timing snapshots put the landing-result identity file at 423–798 seconds and the Codex capacity property at 137–605 seconds. These are whole-file times from shared worktrees with varying load and case profiles. They identify candidates for profiling. Each file already runs alongside other work, so a file-level gain reduces total worker time and may yield a smaller improvement in full-check wall time.

The landing fixture provisions real plan changes, creates a second commit per lane, submits real results, and calls the production landing mechanisms against the real stores. Its exhaustive matrix covers 144 status, reference, pin, and mechanism combinations in addition to named rows and seeded histories. The Codex fixture sends human input and mail through the composed session manager, drives the fake app-server protocol, and advances a fake retry clock. Real-time waits still poll for first start, backoff, continuation, and idle. The local `origin/master` ref includes a longer first-start budget and newer retry behavior than the exploration checkout. Use a current base for implementation and record its SHA.

## Goals / Non-Goals

**Goals**

- Reduce repeated setup or waiting on one verified hotspot while keeping its regression tests equivalent.
- Establish a cold-gate wall-time improvement and preserve the full pass and its test evidence.

**Non-Goals**

- Test selection, worker tuning, cache expansion, retry and timeout policy, CI orchestration, and release changes are outside this change.

## Decisions

### D1. Select a fixture using measured phase times

Run the two candidates through the isolated runner with the pinned Bun and the reduced case profile. Time landing provisioning, Git preparation, case execution, and cleanup. Time Codex first start, backoff, continuation, and idle separately, distinguishing actual work from polling delay. Use temporary instrumentation isolated from the comparison runs. Select the larger repeatable cost that can be removed while satisfying the existing oracles. If neither has a viable candidate, record the measurements and stop before changing the fixtures.

### D2. Change only the selected fixture

For landing, reuse Git objects or setup inputs only where the operation is fixture preparation. Preserve the two distinct commit identities per lane, sibling and foreign execution boundaries, branch and worktree ownership, fresh mutable state, and result submission through the real service. Provisioning and the direct and integration mechanism follow-ons continue to exercise the same production paths. Prefer a file-local change so unrelated matrix cases keep their setup.

For Codex, await observable progress from the existing fake server or composed session manager where a notification can establish the exact predicate. Check current state and subsequent progress so both early and late notifications work. A notification for an unrelated turn must leave the wait pending. Keep the existing deadline, use it when progress is missing, and remove listeners on completion, timeout, and cleanup. Preserve the production dispatcher, the same human and mail paths, and the order of stimuli and fake-clock moves. Keep existing polling on boundaries without an equivalent progress signal.

### D3. Measure parity and elapsed time on matched trees

Run the selected file on the base and candidate with both case profiles. Compare exact case counts, case identities and generated inputs, assertions, coverage annotations, and test titles. Use the same deterministic seed streams, including the seeded-prefix rule. For the landing file include all 144 exhaustive combinations and the named rows. For Codex compare the first 250 cases and all 1,000 cases generated from seed `0xCA9AC20`. Run the applicable negative controls on disposable copies of both versions, restore the original source, and verify the clean candidate separately.

For the end-to-end comparison use two paired cold reduced-profile checks, in base/candidate then candidate/base order. Use clean snapshots in a disposable repository with independent check records so forced runs cannot remove a teammate's pass. Keep the Bun pin, dependencies, worker count, merge-base used for test selection, and workspace load comparable. Run `bun run check --force --no-retry` for each measurement, outside CI mode. Capture total wall time, test-step duration, executed/skipped/todo inventory, real-tmux selection, and retry evidence. Record contention and repeat any pair invalidated by interference or an incomplete run. Require both valid pairs to improve and their median wall-time reduction to reach 30 seconds. The 30-second floor is an acceptance threshold for this proposal, based on the scope of one fixture. The existing full-property CI and production build checks remain required wherever they currently apply.

## Acceptance oracles

| ID | Stimulus | Observable outcome | Negative control |
| --- | --- | --- | --- |
| O1 | Each existing landing input, when landing is selected | The original row, history, result acceptance, landed state, log and journal expectations hold, with distinct identity across lanes | Substitute a later result for the authorizing result on the same commit. The existing same-commit oracle must reject it. |
| O2 | Each existing capacity input, when Codex is selected | The same protocol trace is driven to its original outcome and produces zero quota events and cooldowns | Route a capacity failure through quota handling. The seeded property must fail. |
| O3a | Correct progress already happened or arrives after a Codex wait starts, if the wait changes | A satisfied predicate resolves once and the waiter releases its resources | Remove the initial state check or the live progress observation. The corresponding case must fail. |
| O3b | Only unrelated progress arrives, or the Codex wait is cleaned up, if the wait changes | Unrelated progress leaves the wait pending. Timeout retains the existing diagnostic and teardown releases listeners and timers | Let any notification resolve the wait, or retain the listener after timeout or teardown. The corresponding case must fail. |
| O4 | Candidate and base complete the same cold full-check invocation | Both record a full pass with the same original test identities and outcomes, profile, and real-tmux selection. Any new fixture guard tests pass and are listed explicitly. | Drop a baseline test row from a copy of the evidence. The inventory comparison must reject the mismatch. |

The parity check uses the existing generators and recorded seeds. Any focused tests added for a new waiter use fixed event orderings and a controlled clock or an explicit deadline signal. They cover completion, timeout, and cleanup at the actual waiter used by the property.

## Risks / Trade-offs

- A faster fixture could accidentally collapse two identities or bypass the production behavior. Compare case inputs and the applicable oracle under mutation.
- An event-driven wait could miss a notification or advance on stale progress. Verify the state predicate on entry and after notifications and exercise both orderings at the waiter.
- Shared load can swamp a small speedup. Record matched repeats and report the timings of every valid pair.

## Migration Plan

Land the selected fixture and its verification as one test-only change. Roll back by reverting the fixture change if the timing or parity checks regress.

## Implementation contract

### Acceptance
- A1: Phase timings for both candidates identify the selected cost and the patch reduces it in same-profile runs on the pinned base and candidate.
- A2: All original cases, seeded inputs, assertions, coverage annotations, and production paths in the selected file are preserved. The applicable regression control fails on the base and candidate.
- A3: Both matched cold full-check pairs pass with equivalent original test inventories and outcomes. Both candidate runs are faster and their median wall-time reduction is at least 30 seconds.

### Invariants
- I1: Landing cases retain distinct commit, task, change, and execution identities wherever the original case distinguished them. Mutable case state stays independent.
- I2: Codex cases retain their protocol inputs, ordering, and fake-clock transitions. Waiters resolve when the original predicate holds, report the existing diagnostic at the deadline, and release resources on teardown.
- I3: Gate selection, isolation, case profiles, retry semantics, full-pass recording and reuse, and build and release checks remain unchanged.

### Scope
- src/server/__tests__/landingResultIdentityProperties.test.ts
- src/server/__tests__/executionMatrixHarness.ts
- src/server/__tests__/codexCapacityLimits.property.test.ts
- src/server/__tests__/helpers/codexCapacityManager.ts
- src/server/__tests__/helpers/codexCapacityWait.ts
- src/server/__tests__/codexCapacityWait.test.ts
- openspec/changes/speed-up-full-check-fixtures/**

### Verification
- V1: Compare the selected test on base and candidate in both profiles with recorded cases and outcomes. Demonstrate O1 or O2 with its negative control and verify O3a and O3b if the Codex wait changes.
- V2: Record the two paired wall-time results and their inventories under D3. Demonstrate O4 by removing a baseline row from a disposable evidence copy and observing the parity comparison fail.

### Excluded
- X1: Changes to both candidate fixtures in the same implementation.
- X2: Production code, dependency and Bun pin changes, check runner and hook changes, test tier or timeout changes, altered case profiles, and CI workflow changes.
