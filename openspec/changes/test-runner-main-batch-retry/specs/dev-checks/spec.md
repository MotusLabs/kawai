## ADDED Requirements

### Requirement: A failed main-batch file is retried once in a full run
In a full run with retries on and `CI` not `true`, when the main batch's failure is complete and names one or two failed files, each unchanged since its merge-base with `origin/master`, the runner SHALL rerun each once, alone, before any real-tmux file. The main batch SHALL pass only when every rerun passes. Any other failed main batch SHALL rerun no file and SHALL fail the unit step.

#### Scenario: One load-failed file
- **WHEN** a full run's main batch fails completely in one file the branch does not change, that file passes when rerun alone, and every selected real-tmux file passes
- **THEN** the unit step passes, the file ran exactly twice, and every selected real-tmux file ran after its rerun

#### Scenario: Two load-failed files
- **WHEN** two unchanged main-batch files fail completely, each passes when rerun alone, and no real-tmux file is selected
- **THEN** each is rerun once, alone, and the unit step passes

#### Scenario: The rerun fails too
- **WHEN** a failed main-batch file fails again when rerun alone
- **THEN** the unit step fails naming the file and both attempts' failing tests, no real-tmux file runs, and no record is written

#### Scenario: Three main-batch files fail
- **WHEN** three main-batch files fail completely in one full run
- **THEN** no file is rerun, no real-tmux file runs, and the unit step fails naming the three files

#### Scenario: A file the branch changes
- **WHEN** a failed main-batch file differs from its merge-base with `origin/master`
- **THEN** no file is rerun, the unit step fails, and its message names the file as changed

#### Scenario: One changed and one unchanged file
- **WHEN** two main-batch files fail and only one of them differs from the merge-base
- **THEN** neither is rerun and the unit step fails

#### Scenario: No merge-base
- **WHEN** a main-batch file fails and `origin/master` is missing or shares no history with HEAD
- **THEN** no file is rerun and the unit step fails

#### Scenario: An incomplete failure
- **WHEN** the main batch fails with one named, unchanged failed file and its failure is not complete
- **THEN** no file is rerun and the unit step fails, naming the first completeness condition that does not hold

#### Scenario: Main-batch retry turned off
- **WHEN** the runner is given `--no-retry` and one unchanged main-batch file fails completely
- **THEN** no file is rerun and the unit step fails

#### Scenario: Under CI
- **WHEN** the runner runs with `CI=true` and one unchanged main-batch file fails completely
- **THEN** no file is rerun and the unit step fails

#### Scenario: Explicit files
- **WHEN** the runner is given explicit test files or a test-name filter, and one of the files fails
- **THEN** no file is rerun and the unit step fails

### Requirement: A main-batch failure is complete only when fully accounted
A main-batch failure SHALL count as complete only when: the child exited 1; its summary reports no error; its file count equals the scheduled files; its total and its pass, skip, todo and fail counts equal the report's cases and root totals; every case names a scheduled file; at least one case failed; and no failed file holds two tests with the same describe path and title. Anything unreadable or unreconciled SHALL count as incomplete.

#### Scenario: A file that failed to load
- **WHEN** one scheduled file throws while loading and another fails one test
- **THEN** the failure is incomplete and no file is rerun

#### Scenario: An error between tests
- **WHEN** the summary reports one error and every count otherwise matches the report
- **THEN** the failure is incomplete because of the error, and no file is rerun

#### Scenario: A file missing from the report
- **WHEN** the summary says 1 pass, 1 fail, 2 tests across 2 files, and the report holds only file A's failed test with root totals of 1 test and 1 failure
- **THEN** the failure is incomplete and no file is rerun

#### Scenario: A passing test reported as skipped
- **WHEN** the summary says 1 pass, 1 fail, 2 tests across 2 files, and the report holds A's failed test and B's test as skipped
- **THEN** the failure is incomplete and no file is rerun

#### Scenario: Duplicate test names in a failed file
- **WHEN** a failed file holds two tests with the same describe path and title
- **THEN** the failure is incomplete and no file is rerun

#### Scenario: A killed or abnormal batch
- **WHEN** the main batch ends by a signal, or with an exit code other than 1
- **THEN** the failure is incomplete and no file is rerun

#### Scenario: A complete failure
- **WHEN** the main batch exits 1, its summary says 1 pass, 1 fail, 2 tests across 2 files with no error, and the report holds A's failed test and B's passed test with matching root totals
- **THEN** the failure is complete and names file A

### Requirement: A rerun passes only when it reruns the first attempt's tests
A main-batch rerun SHALL count as passed only when it exits zero, its own summary and report reconcile as for a complete failure but with no failed case, it ran exactly the tests its file ran in the main batch, each test that passed or failed there passed, and each skipped or todo test kept that status. Otherwise the rerun SHALL fail. The test list SHALL take a retried file's entries from its rerun.

#### Scenario: A rerun that omits a failed test
- **WHEN** file A ran A1, which failed, and A2, which passed, and A's rerun report holds only A2, passed
- **THEN** the rerun fails, the unit step fails, and no record is written

#### Scenario: A rerun with no report
- **WHEN** a rerun exits zero but its report is missing or unreadable
- **THEN** the rerun fails and the unit step fails

#### Scenario: A rerun that runs other tests
- **WHEN** a rerun's report holds a test its file did not run in the main batch, or holds a test twice
- **THEN** the rerun fails and the unit step fails

#### Scenario: A failed test skipped on the rerun
- **WHEN** a test that failed in the main batch is reported skipped by the rerun
- **THEN** the rerun fails and the unit step fails

#### Scenario: A skipped test that passes on the rerun
- **WHEN** a test skipped in the main batch is reported passed by the rerun
- **THEN** the rerun fails and the unit step fails

#### Scenario: The test list after a retry
- **WHEN** a check passes after file A was retried, with A1 and A2 passing on the rerun, and file B passed in the main batch
- **THEN** its test list holds A1 and A2 from the rerun and B's tests from the main batch, each exactly once, and no failed entry

### Requirement: A retried run's timings come from a fresh main-batch snapshot
When the main batch passes only after its reruns, the runner SHALL publish the timings record from the main batch's snapshot only when that snapshot is fresh: written after the batch started and different from its seed. A rerun's duration SHALL NOT enter the record. A missing, unreadable or unchanged snapshot SHALL publish nothing and keep no new run snapshot, and SHALL NOT fail the run. A failed rerun SHALL publish nothing.

#### Scenario: Published after a retry
- **WHEN** a full run with no real-tmux file selected passes after one main-batch file was rerun, and the main batch rewrote its snapshot
- **THEN** the published record holds the main batch's durations for every file, including the retried one, and no rerun's duration

#### Scenario: An untouched seed
- **WHEN** the run was seeded with a previous record, the failed main batch left the snapshot byte-identical to that seed, its reruns pass, and no real-tmux file is selected
- **THEN** the timings record and the kept run snapshots are unchanged, and the unit step passes

#### Scenario: No snapshot after a failed batch
- **WHEN** the main batch's reruns pass, the failed main batch left no readable snapshot, and no real-tmux file is selected
- **THEN** no timings record is published and the unit step still passes

#### Scenario: A failed rerun
- **WHEN** a main-batch rerun fails
- **THEN** the timings record and the kept run snapshots on disk are unchanged, and the unit step fails

### Requirement: A check takes a pass's retries from the planned-report manifest
The check SHALL require its test step to leave a readable planned-report manifest whose rerun entries name their tier and file in run order, and SHALL take each retry's file from its entry and its failures from the report it replaces. A missing or unreadable manifest, a missing main-batch or rerun report, a report on disk the manifest does not list, a main rerun whose first report names no failure in its file, or a failed main file with no main rerun SHALL fail the check with no record.

#### Scenario: A manifest that vanished
- **WHEN** the unit step passes but its planned-report manifest is missing when the check reads it
- **THEN** no record is written and the check exits non-zero, saying the manifest is missing

#### Scenario: An unplanned rerun report
- **WHEN** a rerun report is on disk but its entry and report name are absent from an otherwise valid manifest
- **THEN** no record is written and the check exits non-zero, naming the unplanned report

#### Scenario: A main retry with no first-attempt failure
- **WHEN** the manifest lists a main rerun of file A and the first main-batch report holds no failed test in A
- **THEN** no record is written and the check exits non-zero

#### Scenario: A failed main file with no rerun entry
- **WHEN** the first main-batch report fails files A and B, and the manifest lists a passing main rerun of A only
- **THEN** no record is written and the check exits non-zero, naming B

#### Scenario: A test step with an empty manifest
- **WHEN** the test step passes and leaves a manifest that plans no report
- **THEN** the check records the pass without a test list and without retries

#### Scenario: A pass with retries
- **WHEN** the manifest lists a main rerun of A and a real-tmux rerun of T, and every planned report is on disk
- **THEN** the record names A with tier `main` and its first-attempt failed tests, then T with tier `real-tmux`, in the manifest's order

#### Scenario: A main retry beside a reportless real-tmux retry
- **WHEN** main file A passes its exact rerun, and real-tmux file T fails leaving no readable report, then passes alone
- **THEN** the check records the pass with A as `main` with its failed tests, then T as `real-tmux` with an empty list, and no test list

### Requirement: Checks and result facts show a pass's retries
`bun run check` SHALL print each retried file, its tier and first-attempt failing tests, both when it records a pass and when it reports a recorded one. Kawai's recorded-pass fact and `scripts/verify-result.ts` SHALL keep `pass` for a matching pass with retries and name the retried files in the note. A stored record whose `retries` field is present but malformed SHALL count as no pass for reuse, pre-push and that fact, and the check SHALL say so.

#### Scenario: A fresh pass with a retry
- **WHEN** `bun run check` passes after one main-batch file was retried
- **THEN** its output names the file, the tier `main`, and the first attempt's failing tests

#### Scenario: A reused pass with a retry
- **WHEN** `bun run check` reports a recorded pass that has a retry
- **THEN** it prints the same file, tier, and failing tests, and runs no step

#### Scenario: The result's recorded-pass fact
- **WHEN** `scripts/verify-result.ts` checks a commit whose matching recorded pass retried one file, and every other fact is green
- **THEN** the recorded-pass fact reads `pass`, its note names the retried file, and the script exits zero

#### Scenario: A stored record with malformed retries
- **WHEN** the only record for a tree has a `retries` field that is present but malformed, whoever wrote it
- **THEN** `bun run check` says the record's retries are unreadable and runs every step, the recorded-pass fact reads `warn` with that note, and the pre-push hook treats the tree as having no pass

### Requirement: `--no-retry` asks for a pass without retries
`bun run check --no-retry` SHALL pass `--no-retry` to the unit runner and SHALL reuse only a recorded pass without retries. A recorded pass with retries SHALL make it run every step, and its fresh pass SHALL replace that record. Under `CI=true` the check's unit step SHALL rerun no main-batch file.

#### Scenario: A retried pass does not answer `--no-retry`
- **WHEN** the tree's recorded pass has a retry and `bun run check --no-retry` runs
- **THEN** every step runs, and a pass replaces the record with one without retries

#### Scenario: A retry-free pass answers `--no-retry`
- **WHEN** the tree's recorded pass has no retries and `bun run check --no-retry` runs
- **THEN** it reports the recorded pass and runs no step

#### Scenario: A check under CI
- **WHEN** `bun run check` runs with `CI=true` and one unchanged main-batch file fails completely
- **THEN** no file is rerun, no record is written, and the check exits non-zero

## MODIFIED Requirements

### Requirement: Slowest files start first
After a full run whose main batch passed, on its first attempt or after its reruns, the runner SHALL record each file's duration from the main batch, and the next run SHALL schedule files longest-first from that record. A retried run whose main-batch snapshot is not fresh SHALL record nothing. A missing or unreadable record SHALL fall back to an unordered run, never a failure.

#### Scenario: Recorded timings
- **WHEN** a previous full run recorded timings
- **THEN** the next run starts the files with the longest recorded durations first

#### Scenario: No record
- **WHEN** no timing record exists
- **THEN** the suite runs normally and writes one at the end

#### Scenario: A retried run with a stale snapshot
- **WHEN** a full run passes after a main-batch rerun and its main-batch snapshot is unchanged since its seed
- **THEN** the timings record is not rewritten

### Requirement: A failed real-tmux file is retried once
When the run has no main batch, or once it passed with or without reruns, a failing real-tmux file SHALL NOT stop the remaining selected ones. After them, the runner SHALL rerun each failed one once, alone. When at most two failed and every rerun exited zero, the unit step SHALL pass; otherwise it SHALL fail. An unresolved main-batch failure SHALL fail the run before any real-tmux file. `--no-retry` or a caller's own reporter SHALL disable every retry.

#### Scenario: One timing failure
- **WHEN** the main batch passes and one real-tmux file fails, then passes when rerun alone
- **THEN** the unit step passes and the remaining selected real-tmux files all ran

#### Scenario: A run with only real-tmux files
- **WHEN** the runner is given only one real-tmux file as an explicit argument, and it fails once, then passes when rerun alone
- **THEN** the unit step passes and the file ran exactly twice

#### Scenario: The rerun fails too
- **WHEN** a failed real-tmux file fails again when rerun alone
- **THEN** the unit step fails, naming the file and both attempts' failing tests

#### Scenario: Three real-tmux files fail
- **WHEN** three real-tmux files fail in one run
- **THEN** no real-tmux file is rerun and the unit step fails

#### Scenario: Both tiers retried
- **WHEN** k unchanged main-batch files and j real-tmux files each fail once and pass when rerun alone, for each k and j of 1 or 2
- **THEN** the unit step passes and the record names k retries of tier `main` followed by j of tier `real-tmux`

#### Scenario: A main retry, then three real-tmux failures
- **WHEN** two main-batch files pass on their reruns and then three real-tmux files fail
- **THEN** the two main-batch reruns ran, no real-tmux file is rerun, the unit step fails, and no record is written

#### Scenario: No real-tmux tier
- **WHEN** a main-batch file passes on its rerun and no real-tmux file is selected or the run skips them
- **THEN** the unit step passes and the record names only the `main` retry

#### Scenario: A main-batch failure
- **WHEN** a file in the main batch fails and its reruns do not resolve it, or the main-batch retry does not apply
- **THEN** no real-tmux file runs and the unit step fails

#### Scenario: Retries turned off
- **WHEN** the runner is given `--no-retry` or its own `--reporter-outfile`, and one real-tmux file fails
- **THEN** no file is rerun and the unit step fails

### Requirement: A recorded pass names its retries and case profile
A full pass SHALL record each retried file with its tier (`main` or `real-tmux`) and first-attempt failing tests, each real-tmux file skipped as unaffected with the merge-base, and the case profile (`reduced` or `full`). A real-tmux retry with no readable first report SHALL record an empty list, meaning unknown. A retry without a tier SHALL read as `real-tmux`; a record without these fields as no retries and an unknown profile. Pre-push SHALL accept a readable pass.

#### Scenario: Pass after a retry
- **WHEN** a full check passes after one real-tmux file was retried
- **THEN** its record names that file, the tier `real-tmux`, and the first attempt's failing tests, and its test list holds the rerun's outcomes

#### Scenario: A real-tmux retry with no first report
- **WHEN** a real-tmux file exits non-zero leaving no readable report, then passes when rerun alone with a report that holds no test case
- **THEN** the record names that file with tier `real-tmux` and an empty failures list

#### Scenario: Pass after a main-batch retry
- **WHEN** a full check passes after one main-batch file was retried
- **THEN** its record names that file, the tier `main`, and the first attempt's failed tests, never an empty list

#### Scenario: An older record
- **WHEN** a record written before the case profile existed is read
- **THEN** it reads as having no retries and an unknown case profile

#### Scenario: A retry entry without a tier
- **WHEN** a record written before this change names a retry without a tier
- **THEN** that retry reads as tier `real-tmux`

#### Scenario: Pushing a reduced pass
- **WHEN** the pushed commit's tree has a recorded pass with the `reduced` profile
- **THEN** the pre-push hook accepts it

#### Scenario: Pushing a pass with a main-batch retry
- **WHEN** the pushed commit's tree has a readable recorded pass that retried a main-batch file
- **THEN** the pre-push hook accepts it

#### Scenario: A full-profile rerun
- **WHEN** `bun run check --full-properties` runs a test whose reduced prefix passes but a later declared case fails on every run
- **THEN** the main batch and the rerun both evaluate that case and fail, and no record is written
