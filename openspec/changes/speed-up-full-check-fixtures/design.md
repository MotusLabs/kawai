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

## Measurements

Unless a run says otherwise, every timing below is the selected file alone in a disposable clone, at the base `9cd68c07912d38bd657ded67092cf9353e31c28a` or at the candidate, under Bun 1.4.5. The phase timings use one worker, the reduced profile and the same temporary probes on both trees: wall time, git spawns and SQLite calls per fixture phase. Load is the one-minute load average. Logs, case inventories and check records stay outside the repository.

### D1: the costs

| Candidate | Wall | Where the time goes |
| --- | --- | --- |
| `landingResultIdentityProperties.test.ts` | 273.4 s (load 1.9 → 3.9) | Git 163.1 s (59.7%); SQLite 100.9 s (36.9%) |
| `codexCapacityLimits.property.test.ts` | 77.8 s (load 3.9) | 56.8 s inside 1,590 waits, of which 8.4 s is polling delay |

The landing fixture is selected, for two costs that grow with its shared world:

- **The manifest digest.** The world's master keeps every lane's proposal, and `commitAll` stages each live lane's worktree under the main checkout as a gitlink, so a lane's start commit lists 5 to 435 files (mean 250). The production digest (`artifactsAt` in `src/server/plans/execution/executionDispatch.ts`) spawns one `git show` per file: 73,308 spawns and 110.1 s, 40% of the run. The main checkout's `git add -A` grows with the same tree (331 spawns, 10.9 s).
- **The bench's file-backed SQLite database.** 297,505 calls in 100.9 s, with 4,535 transactions at 11.6 ms each.

The Codex fixture is not selected. D2's wait can remove only the 8.4 s polling delay, 10.8% of its run, and its larger cost, the file-backed database, is outside D2's Codex text: an in-memory what-if of the same file took 19.2 s. No waiter was written, so O2, O3a and O3b do not apply.

What-if runs on the base tree, 18 of 18 tests passing in each: the template database alone 173.0 s; the lean tree alone 226.1 s under load 5 to 6; both 48.1 s.

### D2: the change as landed

The patch touches only `src/server/__tests__/landingResultIdentityProperties.test.ts`. The shared harness and the production code are unchanged.

- **A fresh database per test.** `createMatrixBench(matrix, { database: 'template' })` gives each test its own in-memory database, deserialized from the migrated schema template, as `executionDiagnosisHarness.ts`, `executionConflictMatrixHarness.ts` and `executionConflictStageBoundaries.integration.test.ts` already do. Nothing is shared between tests, so mutable case state stays independent.
- **A lean start tree.** Before every `lanes()` batch, `leanWorld` fast-forwards the world's main checkout, removes every proposal but the test's foreign lane's from `openspec/`, then commits and pushes. It is forward-only: no branch, worktree or pinned commit of an existing lane changes. The main checkout ignores `.worktrees/`, so its commits carry no link for a lane worktree. A lane's start commit then lists the seed, its own batch and the foreign lane's proposal: 6 to 31 files (mean 23).
- **What stays.** Each lane keeps two distinct commits and its own change, task, branch and worktree. The sibling and the foreign lane stay distinct, and the foreign lane's proposal stays on master. Proposals go through the real submission service, provisioning through the production tick, and follow-ons through the real direct and integration paths.

A guard test pins the lean tree and the distinct identities. On a fresh bench a lane's start commit carries its own batch and the live foreign lane's proposal only, with no worktree link and nothing from an earlier batch; a batch shares one base commit and one execution, while each lane keeps its own change, task and second commit. The guard spells no path of the repository: the repo-wide `@reads` guard reads a literal that begins with `openspec/changes/` as a read of the repository's own proposals, and it failed the first cold check of a draft that built the world's proposal paths that way. The guard takes each change's name from the files a start commit lists instead.

Each foreign round reference asserts the identity of the lane it names. The landing effect refuses a round of another change with the same `round-mismatch` as a round of another execution, so an outcome alone cannot tell which lane a case named. Where a case picks its round reference, it asserts on the lane object it receives, under its own label: for another execution, the foreign witness differs from the case's lane in execution and in change; for another change, the sibling shares the case's execution and has a distinct change. That adds one assertion to each such reference, 66 in the reduced profile and 87 in the full profile, and changes nothing else.

| Same probes, base and candidate | Base | Candidate |
| --- | --- | --- |
| Wall | 273.4 s (load 1.9 → 3.9) | 50.7 s (load 4.7 → 7.0, at most 8.7) |
| Git spawns | 78,967 in 163.1 s | 13,125 in 43.4 s |
| `git show` of the manifest digest | 73,308 in 110.1 s | 7,205 in 10.4 s |
| `git add -A` of the main checkout | 331 in 10.9 s | 341 in 0.8 s |
| SQLite calls | 297,505 in 100.9 s | 300,081 in 3.6 s |
| Provisioning tick | 187.6 s | 33.8 s |
| Start of an execution | 13.2 s | 2.2 s |
| Case bodies | 56.2 s | 9.8 s |
| Files in a lane's start commit | 5 to 435 (mean 250) | 6 to 31 (mean 23) |

`leanWorld` costs 1.7 s over its 41 calls. The candidate ran under more load than the base: a second run of the base under load 4.6 to 6.3 took 316.1 s, with 142.2 s in SQLite, so the file-backed database is also the load-sensitive part. A run of the candidate at load 2.3 to 3.0, on the commit before the guard's last change and with the same fixture code, took 48.2 s.

### Parity and controls (V1, O1)

Both trees ran the file in both case profiles with two workers, with the asserted case labels recorded by a temporary probe that is not part of the patch.

| Profile | Base | Candidate | Asserted cases |
| --- | --- | --- | --- |
| Reduced | 18 pass, 2,203 assertions, 300.7 s | 19 pass, 2,218 assertions, 47.7 s | 254, same labels in the same order |
| Full | 18 pass, 3,576 assertions, 571.5 s | 19 pass, 3,591 assertions, 81.3 s | 398, same labels in the same order |

The 18 original tests assert the same on both trees; the nineteenth is the guard, with 15 assertions. The 254 reduced cases are the 144 matrix combinations, the named rows and the first seeded cases of each property (P1 18, P2 16, P3 16). The 398 full cases differ only in the seeded properties (P1 66, P2 64, P3 64), so the reduced labels are the first full labels of each property and the seeded-prefix rule holds. No title, row, seed, assertion or coverage annotation changed.

The guard fails when any of its protections is removed, and on the base tree:

| Tree | Guard |
| --- | --- |
| Candidate | passes |
| Without the trim | fails at the second batch: 4 files expected, 7 listed |
| Without keeping the foreign lane's proposal | fails at the first batch: 4 expected, 3 listed |
| Without the `.worktrees/` ignore | fails at the first lane: 4 expected, 5 listed |
| One file-backed bench for the whole file | fails at its first assertion: 0 tasks expected, 292 present |
| Base tree with the guard appended | fails at its first lane: 4 expected, 453 listed |

O1: with `afterLanded` in `src/server/plans/execution/executionLanding.ts` changed in a disposable copy of each tree to accept a later same-commit round's result in place of the authorizing one, the same three tests fail on both trees in both profiles, each at its acceptance assertion: O7, P1 and P3. The production source was restored after every run.

### Review correction: the foreign lane's identity

The formal review of `000a2fce` found that the fixture could route every foreign-execution case to a lane of the case's own execution without a failure: in a disposable copy `overLanes` still provisioned the foreign witness but handed the sibling to both slots, and the file passed. The correction, `357a1239`, is the assertion of D2. Its controls ran in a disposable clone, at the candidate `3514e91a` and at `357a1239`, in the reduced profile with two workers.

| Disposable copy | Result |
| --- | --- |
| `3514e91a`, the foreign witness aliased to the sibling | passes: 19 tests, 2,218 assertions, 47.49 s |
| `357a1239`, the same alias | fails: 3 of 19 tests, 23.25 s. The row O10 of another execution, the 144-input matrix and P2 each stop at their first foreign-execution case, which names the case's own execution where the assertion requires another |
| `357a1239`, the mirror: the sibling slot naming the foreign witness | fails: 4 of 19 tests, 22.68 s. The row O10 of another change, the 144-input matrix and P2 each stop at their first foreign-change case, which names another execution where the assertion requires the case's own; the guard fails as well |

The fix commit keeps the candidate's cases, inputs and workload. Each profile's two runs followed each other under load 2.8 to 5.0.

| Profile, two workers | Candidate `3514e91a` | Fix `357a1239` | Asserted cases |
| --- | --- | --- | --- |
| Reduced | 19 pass, 2,218 assertions, 47.45 s | 19 pass, 2,284 assertions, 47.69 s | 254, same labels in the same order |
| Full | 19 pass, 3,591 assertions, 81.30 s | 19 pass, 3,678 assertions, 80.63 s | 398, same labels in the same order |

The base's labels are the same as the fix commit's too, and the seeded-prefix rule holds for it. With the probes of the D2 table, one worker, the candidate, the fix and the candidate again took 50.0 s, 47.7 s and 48.7 s under load 5.0 to 5.6, with the same 80 workload counters: 13,125 git spawns, 300,081 SQLite calls, 41 provisioning ticks, 299 lanes, and 6 to 31 files in a lane's start commit. No title, row, seed or coverage annotation changed. The correction adds assertions only, so the cold pairs keep `3514e91a` as their candidate: `357a1239` differs from it by five lines of the fixture.

### Cold pairs (D3, O4)

Each sample is one forced cold reduced-profile check of a fresh snapshot with its own check records: `bun run check --force --no-retry` outside CI mode, with the default four workers, through the shared suite-run broker alone on three CPU tokens. The base is `e2593486`, the fixture patch's parent; the candidate is `3514e91a`. The review correction `357a1239` adds assertions only and changes no provisioning, case or workload (see Parity and controls), so these pairs stand for the submitted head as well. Both snapshots carry `origin/master` at `9cd68c07`, so test selection, the Bun pin and dependencies are the same. Wall time is the check's own: the 4 settled samples waited 120 s after the broker's grant before their check began, and neither that interval nor a queue wait is part of their wall time. Load is the one-minute load average while the check runs.

Validity was fixed in the task journal once two base runs were in and before any candidate sample existed, because the base varies by more than the saving looked for when other worktrees share the machine: those two base runs differ by 136 s. A pair counts when both of its runs pass and neither is contended, and two minutes or more of test activity outside the broker inside a run makes it contended. The load clause was first any one-minute load above 10 while the check runs. That flagged comparable runs for one sample of a few load-seconds, so the Lead revised it during the first settled repeat and before either settled repeat had ended: a run is contended when it carries more than 60 excess load-seconds above 10, each sample's excess over the line times the ten seconds it stands for. The table shows both dispositions, strict and revised. The pairs measured before the revision stay supplemental, and so does a later pair the screen flagged; a pair whose run failed is incomplete. D3 asks for a repeat of either.

| Sample | Wall | Test step | Tests | Load while checking | Interference | Strict | Revised | Landing file | Standing |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| base-1 | 1854.0 s | 1829.7 s | 13,440 passed | 4.0 → 7.2, mean 7.7, max 13.4 | 106.9 load-seconds over 10 in 15 samples | flagged | contended | 456.0 s | discarded |
| cand-1 | 1607.0 s | 1580.7 s | 1 failed, 13,440 passed | — | none | — | — | — | invalid: a draft commit failed the repo-wide `@reads` guard |
| base-1b | 1718.0 s | 1686.2 s | 13,440 passed | 6.6 → 6.4, mean 7.2, max 8.6 | 112 s of foreign test activity, 2.2 process-minutes | clean | clean | 429.0 s | supplemental, pair 1 |
| cand-1b | 1639.0 s | 1613.2 s | 13,441 passed | 6.2 → 5.8, mean 6.9, max 11.8 | 47.4 load-seconds over 10 in 5 samples, 660 s of foreign test activity, 11.0 process-minutes | flagged | contended | 50.1 s | supplemental, pair 1 |
| cand-2 | 1576.0 s | 1552.1 s | 13,441 passed | 9.2 → 6.9, mean 7.0, max 11.3 | 25.0 load-seconds over 10 in 3 samples, 22 s of foreign test activity, 1.8 process-minutes | flagged | clean | 48.6 s | supplemental, pair 2 |
| base-2 | 1674.0 s | 1647.9 s | 13,440 passed | 4.3 → 7.9, mean 6.7, max 10.4 | 4.1 load-seconds over 10 in 1 sample | flagged | clean | 416.0 s | supplemental, pair 2 |
| base-1c | 1835.0 s, 120 s after the grant | 1808.7 s | 13,440 passed | 2.3 → 6.7, mean 8.1, max 12.1 | 81.7 load-seconds over 10 in 8 samples, 90 s of foreign test activity, 3.5 process-minutes | flagged | contended | 450.4 s | supplemental, pair 1 |
| cand-2b | 1581.0 s, 120 s after the grant | 1554.4 s | 1 failed, 13,440 passed | — | 36.1 load-seconds over 10 in 5 samples | — | — | — | invalid: one test of another file failed |
| cand-2c | 1621.0 s, 120 s after the grant | 1594.2 s | 13,441 passed | 1.8 → 6.3, mean 6.6, max 10.8 | 9.7 load-seconds over 10 in 2 samples | flagged | clean | 49.1 s | valid, pair 2 |
| base-2b | 1722.0 s, 120 s after the grant | 1694.8 s | 13,440 passed | 2.1 → 6.6, mean 6.4, max 7.6 | none | clean | clean | 419.1 s | valid, pair 2 |
| base-1d | 1701.0 s, 120 s after the grant | 1675.2 s | 13,440 passed | 2.2 → 6.3, mean 6.8, max 8.8 | none | clean | clean | 398.0 s | valid, pair 1 |
| cand-1d | 1604.0 s, 120 s after the grant | 1579.4 s | 13,441 passed | 2.0 → 6.9, mean 6.5, max 7.7 | none | clean | clean | 48.6 s | valid, pair 1 |

The valid pairs carry A3. Pair 1 ran base-1d first and then cand-1d: the base took 1701.0 s and the candidate 1604.0 s of wall time, a reduction of 97.0 s, with test steps of 1675.2 s and 1579.4 s. Pair 2 ran cand-2c first and then base-2b: the base took 1722.0 s and the candidate 1621.0 s of wall time, a reduction of 101.0 s, with test steps of 1694.8 s and 1594.2 s. The median wall-time reduction is 99.0 s, above the 30 s floor, and both candidate runs are faster. The first clause would have flagged cand-2c, for 9.7 load-seconds.

The valid pairs let the previous job's load settle. Each of their runs waited 120 s after the broker's grant before the timed check began, the same interval for base and candidate, holding the tokens meanwhile. The Lead asked for that after cand-2's first samples over 10 followed its token grant, and before any settled repeat ran. The one-minute load average follows the machine with a time constant of 60 s, so the load at the grant decays to about 14% of itself. The one-minute load at the grant and at the timed start was 6.19 and 2.25 (base-1d), 4.81 and 1.98 (cand-1d), 6.40 and 2.07 (base-2b), 3.79 and 1.76 (cand-2c).

A cold check is a whole check: the landing file takes 398.0 s on the base and 48.6 s on the candidate inside it, one of 1,271 files at four workers, so the wall time falls by less than the file's own saving (A1).

O4: in every valid pair the two records compare equal. The same 13,440 original rows carry the same outcomes, the profile is reduced on both, and the real-tmux selection is the same, eight files skipped as unaffected against the same merge-base. The guard is the only new test on the candidate, named in the comparison, and no run retried a file. Dropping the O7 row from a disposable copy of either inventory makes the comparison fail: from the candidate's copy the row is missing from the candidate, and from the base's copy the candidate's O7 row reads as a new row that is not the expected guard. Each copy also disagrees with its record's test count.

The samples that do not count, with both dispositions:

- **base-1** is discarded: 106.9 load-seconds over 10 in 15 samples, contended under both.
- **cand-1** is invalid: it ran a draft commit, `c99c2a55`, whose new guard failed the repo-wide `@reads` guard. The check exited 1 and recorded no pass. `3514e91a` is the candidate of every later sample.
- **cand-2b** is invalid: 13,440 of its 13,441 tests passed and one failed, `packages/agent-runtime/__tests__/zombieFixture.test.ts` › `unknown-helper cleanup cancels the PID reader and proves death through inherited stdout`: the fixture's identity reader threw `invalid stat for owned pid` for the test's helper process. The change does not touch that package, the test passed in every other cold check on both trees, and on the same snapshot the file passes alone (13 tests in 10.1 s). The pair was measured again.
- **base-1b and cand-1b** (pair 1, second attempt): base-1b 1718.0 s, clean under both (112 s of foreign test activity, 2.2 process-minutes); cand-1b 1639.0 s, contended under both (47.4 load-seconds over 10 in 5 samples, 660 s of foreign test activity, 11.0 process-minutes). Both passed with equal inventories, a reduction of 79.0 s: the reduction is, if anything, an understatement, since the candidate carried the interference.
- **cand-2 and base-2** (pair 2, first attempt): cand-2 1576.0 s, flagged by the first clause, clean under the revised one (25.0 load-seconds over 10 in 3 samples, 22 s of foreign test activity, 1.8 process-minutes); base-2 1674.0 s, flagged by the first clause, clean under the revised one (4.1 load-seconds over 10 in 1 sample, with no foreign test process inside it). Both passed with equal inventories, a reduction of 98.0 s: the reduction is, if anything, an understatement, since the candidate ran beside more interference.
- **base-1c** (pair 1's settled repeat) passed but is contended under the revised screen: 81.7 load-seconds over 10, 1 sample 2 minutes in, 3.8 load-seconds, peak 10.38, beside a commit hook of another worktree that ran outside the broker for half a minute, then 7 samples from 21 to 22 minutes in, 77.9 load-seconds, peak 12.11, with no test process outside the broker seen. 90 s of foreign test activity in all, 3.5 process-minutes. Three niced scripts of another session also ran outside the broker in the first minutes of the timed window, as the Lead disclosed from that session's report; the timing does not attribute the first sample to either activity. Its candidate sample cand-1c was withdrawn before it started, since the pair could no longer count, and the pair was measured again.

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
