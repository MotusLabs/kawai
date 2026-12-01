## ADDED Requirements

### Requirement: A failed main-batch file is retried once in a full run
In a full run with retries on and `CI` not `true`, when the main batch fails and its report names one or two failed files, each unchanged since its merge-base with `origin/master`, the runner SHALL rerun each once, alone, before any real-tmux file. The main batch SHALL pass only when every rerun passes. With more files, a changed file, no merge-base, or no named file, no file SHALL be rerun and the unit step SHALL fail.

#### Scenario: One load-failed file
- **WHEN** a full run's main batch fails in one file the branch does not change, and that file passes when rerun alone
- **THEN** the unit step passes, the file ran exactly twice, and every selected real-tmux file ran after its rerun

#### Scenario: Two load-failed files
- **WHEN** two unchanged main-batch files fail and each passes when rerun alone
- **THEN** each is rerun once, alone, and the unit step passes

#### Scenario: The rerun fails too
- **WHEN** a failed main-batch file fails again when rerun alone
- **THEN** the unit step fails naming the file and both attempts' failing tests, and no real-tmux file runs

#### Scenario: Three main-batch files fail
- **WHEN** three main-batch files fail in one full run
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

#### Scenario: No failed file named
- **WHEN** the main batch exits non-zero and its report is missing, unreadable, or names no failed file
- **THEN** no file is rerun and the unit step fails

#### Scenario: Main-batch retry turned off
- **WHEN** the runner is given `--no-retry` and one unchanged main-batch file fails
- **THEN** no file is rerun and the unit step fails

#### Scenario: Under CI
- **WHEN** the runner runs with `CI=true` and one unchanged main-batch file fails
- **THEN** no file is rerun and the unit step fails

#### Scenario: Explicit files
- **WHEN** the runner is given explicit test files or a test-name filter, and one of the files fails
- **THEN** no file is rerun and the unit step fails

### Requirement: A retried run's timings come from the main batch
When the main batch passes only after its reruns, the runner SHALL publish the timings record from the main batch's own snapshot, as for a passing main batch. A rerun's duration SHALL NOT enter the record. When that snapshot is missing or unreadable, or a rerun fails, the runner SHALL publish nothing, and a missing snapshot SHALL NOT fail the run.

#### Scenario: Published after a retry
- **WHEN** a full run passes after one main-batch file was rerun and the main batch's snapshot parses
- **THEN** the published record holds the main batch's durations for every file, including the retried one, and no rerun's duration

#### Scenario: No snapshot after a failed batch
- **WHEN** the main batch's reruns pass but the failed main batch left no readable snapshot
- **THEN** no timings record is published and the unit step still passes

#### Scenario: A failed rerun publishes nothing
- **WHEN** a main-batch rerun fails
- **THEN** the timings record on disk is unchanged

### Requirement: Result checks name a pass's retries
`bun run check` SHALL print each retried file with its tier and first-attempt failing tests, both when it records a pass and when it reports a recorded one. The recorded-pass fact in Kawai's result checks and in `scripts/verify-result.ts` SHALL stay `pass` for a matching pass that has retries, and its note SHALL name the retried files. A matching record whose retries cannot be read SHALL make that fact `warn`.

#### Scenario: A fresh pass with a retry
- **WHEN** `bun run check` passes after one main-batch file was retried
- **THEN** its output names the file, the tier `main`, and the first attempt's failing tests

#### Scenario: A reused pass with a retry
- **WHEN** `bun run check` reports a recorded pass that has a retry
- **THEN** it prints the same file, tier, and failing tests, and runs no step

#### Scenario: The result's recorded-pass fact
- **WHEN** `scripts/verify-result.ts` checks a commit whose matching recorded pass retried one file, and every other fact is green
- **THEN** the recorded-pass fact reads `pass`, its note names the retried file, and the script exits zero

#### Scenario: Unreadable retries in a record
- **WHEN** the matching record's `retries` field is present but malformed
- **THEN** the recorded-pass fact reads `warn` and its note says the retries are unreadable

### Requirement: A check whose retries cannot be read records nothing
When the unit step passes but the runner's retries file is present and cannot be read, the check SHALL write no record and SHALL exit non-zero, saying the retries are unreadable. A run that retried nothing SHALL write no retries file, and its absence SHALL read as no retries.

#### Scenario: Unreadable runner retries
- **WHEN** the unit step passes but the runner's retries file is malformed
- **THEN** no record is written and the check exits non-zero, saying the retries are unreadable

#### Scenario: No retries file
- **WHEN** the unit step passes without any retry
- **THEN** the runner writes no retries file and the check records the pass without retries

## MODIFIED Requirements

### Requirement: A failed real-tmux file is retried once
A failing real-tmux file SHALL NOT stop the remaining selected real-tmux files. After them, the runner SHALL rerun each failed one once, alone. When the main batch passed, at most two real-tmux files failed, and every rerun passed, the unit step SHALL pass. Otherwise the run SHALL fail. A main-batch failure that is not retried SHALL fail the run before any real-tmux file runs, and `--no-retry` SHALL disable every retry.

#### Scenario: One timing failure
- **WHEN** the main batch passes and one real-tmux file fails, then passes when rerun alone
- **THEN** the unit step passes and the remaining selected real-tmux files all ran

#### Scenario: The rerun fails too
- **WHEN** a failed real-tmux file fails again when rerun alone
- **THEN** the unit step fails, naming the file and both attempts' failing tests

#### Scenario: Three real-tmux files fail
- **WHEN** three real-tmux files fail in one run
- **THEN** no file is rerun and the unit step fails

#### Scenario: A main-batch failure
- **WHEN** a file in the main batch fails and the main-batch retry does not apply
- **THEN** no file is rerun, no real-tmux file runs, and the unit step fails

#### Scenario: Retries turned off
- **WHEN** the runner is given `--no-retry` and one real-tmux file fails
- **THEN** no file is rerun and the unit step fails

### Requirement: A recorded pass names its retries and case profile
A full pass SHALL record each retried file with its tier (`main` or `real-tmux`) and first-attempt failing tests, each real-tmux file skipped as unaffected with the merge-base, and the case profile (`reduced` or `full`). Its test list SHALL take a retried file's tests from its rerun. A retry without a tier SHALL read as `real-tmux`; a record without these fields as no retries and an unknown profile. The pre-push hook SHALL accept a pass whatever its retries and profile.

#### Scenario: Pass after a retry
- **WHEN** a full check passes after one real-tmux file was retried
- **THEN** its record names that file, the tier `real-tmux`, and the first attempt's failing tests, and its test list holds the rerun's outcomes

#### Scenario: Pass after a main-batch retry
- **WHEN** a full check passes after one main-batch file was retried
- **THEN** its record names that file, the tier `main`, and the first attempt's failing tests, and its test list holds the rerun's outcomes for that file and the main batch's for every other file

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
- **WHEN** the pushed commit's tree has a recorded pass that retried a main-batch file
- **THEN** the pre-push hook accepts it
