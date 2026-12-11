# dev-checks Specification

## Purpose
Defines the local check pipeline that agents, the lead, and the git hooks run before work is committed or handed on: what a check runs, how a passing result is recorded and reused, and how checks stay fast without weakening them.

## Requirements

### Requirement: A full check runs lint, typecheck, and the unit suite
`bun run check` SHALL run lint, typecheck, and the unit suite against the working tree, stop at the first failing step, exit non-zero naming that step, and exit zero only when all three pass.

#### Scenario: All steps pass
- **WHEN** lint, typecheck, and the unit suite all pass
- **THEN** the check exits zero and reports each step's duration

#### Scenario: A step fails
- **WHEN** typecheck fails
- **THEN** the check exits non-zero naming typecheck, and the unit suite does not run

### Requirement: Passing checks are recorded by content key
A passing check SHALL be recorded under a content key made of the working tree's content identity (tracked and untracked files that git does not ignore), the Bun version, and the platform. A failed or interrupted check MUST NOT be recorded.

#### Scenario: Pass is recorded
- **WHEN** a check passes on a working tree
- **THEN** a record holding the key, the time, and each step's duration is written

#### Scenario: Failure is not recorded
- **WHEN** a check fails or is interrupted
- **THEN** no record is written, and the next check on the same tree runs in full

#### Scenario: Untracked files change the key
- **WHEN** an untracked, non-ignored file is added after a recorded pass
- **THEN** the next check computes a different key and runs in full

### Requirement: A recorded pass is reused across worktrees
A check whose content key matches a recorded pass SHALL report the recorded pass, with its time and the worktree it ran in, and run no step. Records SHALL be visible from every linked worktree of the repository. `--force` SHALL run every step regardless of records.

#### Scenario: Lead re-checks a dev's tree
- **WHEN** a dev's check passed in one worktree and the lead checks out the same content in another worktree
- **THEN** the lead's check reports the recorded pass in seconds and runs no step

#### Scenario: Forced run
- **WHEN** a check is run with `--force` on a tree that has a recorded pass
- **THEN** every step runs, and a pass refreshes the record

#### Scenario: Different Bun version
- **WHEN** a recorded pass was made under another Bun version
- **THEN** the key differs and the check runs in full

### Requirement: The commit hook reuses recorded passes
The pre-commit hook SHALL run lint, typecheck, and affected fast-tier tests for ordinary source commits, and lint, typecheck, and declaration-selected fast-tier tests for docs-only commits. For full-check escapes it SHALL delegate to the recorded-pass mechanism. Partial commit checks MUST NOT record a full pass. This replaces the earlier requirement to run the suite for every source commit and skip it for every docs-only commit.

#### Scenario: Source change
- **WHEN** a commit changes a source file without a full-check escape
- **THEN** the hook runs lint, typecheck, and affected fast-tier tests, and writes no full-pass record

#### Scenario: Documentation read by a test
- **WHEN** a docs-only commit changes a file declared by a fast-tier test
- **THEN** the hook runs that test along with lint and typecheck

#### Scenario: Message-only amend
- **WHEN** a commit is amended without content changes after its clean tree passed
- **THEN** the hook runs lint and typecheck without a full suite, and the recorded full pass remains reusable at push

#### Scenario: Repeated full-check escape
- **WHEN** a commit changes an escape path and its full content key already passed
- **THEN** the hook reports the recorded full pass without repeating the checks

### Requirement: Typecheck is incremental and exact
Typecheck SHALL reuse its previous result in the same worktree, and SHALL report exactly the errors a clean typecheck of the same tree reports. Its incremental state MUST NOT be committed.

#### Scenario: Repeat typecheck after a small edit
- **WHEN** typecheck runs again after one file changed
- **THEN** it finishes faster than a clean run and reports the same diagnostics a clean run would

#### Scenario: Incremental state stays out of git
- **WHEN** typecheck has run in a worktree
- **THEN** `git status` lists no new file from it

### Requirement: The unit suite runs files in parallel isolated workers
The unit suite SHALL run its test files across a fixed number of parallel worker processes, each file with its own global and module registry, so a module mock or global patch in one file never reaches another. Real-tmux integration files SHALL run in a separate serial step.

#### Scenario: A module mock does not leak
- **WHEN** one file installs a module mock and a later file on the same worker imports the real module
- **THEN** the later file sees the real module

#### Scenario: Real-tmux files stay serial
- **WHEN** the full suite runs
- **THEN** the real-tmux integration files run one at a time after the parallel step, and are skipped where real tmux is excluded today

### Requirement: Parallel workers stay within one memory slot
The default worker count SHALL be fixed and documented, chosen so that a full parallel run's peak memory stays within the memory one serial run used before this change. The count SHALL be overridable through an environment variable. If no measured count fits the budget, the existing runner SHALL remain the default until one does. CI MUST NOT increase the measured count merely to match its CPU count.

#### Scenario: Default run fits the slot
- **WHEN** the full suite runs with the default worker count in the shared workspace
- **THEN** its measured peak resident memory does not exceed the recorded peak of the serial runner

#### Scenario: Override
- **WHEN** the worker-count variable is set to 2
- **THEN** the suite runs with 2 workers

### Requirement: Parallel workers stay within the CPU quota
The default worker count SHALL NOT exceed the CPU quota the workspace grants, read from the cgroup quota where one is set rather than from the CPU count the platform reports. The default SHALL be validated with other full suites running at the same time, as the shared workspace runs them.

#### Scenario: Quota below the reported CPU count
- **WHEN** the cgroup CPU quota is 6 and the platform reports 16 CPUs
- **THEN** the default worker count is at most 6

#### Scenario: Busy workspace
- **WHEN** the full suite runs with the default worker count while two serial full suites run in the same workspace
- **THEN** no test fails on its timeout

### Requirement: Parallel files never share runner-provided paths
Each test file SHALL receive fresh temporary database, log, Claude config, and Codex directories from the runner, including sequential files on the same worker. The parent runner SHALL clean up its run root after all child processes exit, on success or failure.

#### Scenario: Concurrent files and the default database path
- **WHEN** two files on different workers both use the runner-provided database path
- **THEN** each opens a different file

#### Scenario: Worker reused for another file
- **WHEN** a worker finishes one file and loads another
- **THEN** the second file receives different runner-provided paths, and both file roots are cleaned up after the run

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

### Requirement: The slow tier is selectable
Files named `*.integration.test.ts` and the real-tmux files SHALL form the slow tier. The runner SHALL run both tiers by default and SHALL accept an option that excludes the slow tier. After a published full run the runner SHALL keep that run's snapshot beside the record and SHALL keep the newest five. No file whose shortest duration across the kept snapshots is over 5 s MAY sit outside the slow tier, unless it is listed with a reason.

#### Scenario: Excluding the slow tier
- **WHEN** the runner is asked to exclude the slow tier
- **THEN** no `*.integration.test.ts` or real-tmux file runs

#### Scenario: A slow file outside the tier
- **WHEN** a file outside the slow tier is over 5 s by its shortest duration across the kept run snapshots and is not listed with a reason
- **THEN** the runner's timing report names it as misplaced

#### Scenario: A load spike
- **WHEN** a file outside the slow tier is over 5 s in one kept run snapshot and under 5 s in another
- **THEN** the timing report does not name it

### Requirement: Full-check records list the tests that ran
A full pass SHALL also record, beside its record, every test that ran, read from the runner's machine-readable reports. Each entry holds:
- the test's file, describe path, and title;
- whether it passed, was skipped, or was a todo.

The list SHALL be written before its record and removed with it. A missing or unreadable list SHALL read as unknown, never as a failure or as an empty run.

#### Scenario: Pass with its test list
- **WHEN** a full check passes
- **THEN** its record names a test list holding every executed test, with its outcome

#### Scenario: Pruned together
- **WHEN** a record is pruned for age or count
- **THEN** its test list is removed with it

#### Scenario: Record without a list
- **WHEN** a record written before this change is read
- **THEN** its tests read as unknown

#### Scenario: Interrupted writing
- **WHEN** the check is interrupted after writing the list but before writing the record
- **THEN** no record exists, and the next prune removes the orphaned list

### Requirement: A local script reports a result's checks
`scripts/verify-result.ts` SHALL print, for a worktree and a commit (HEAD by default), the commit, worktree, recorded-pass, base, and coverage checks that Kawai records, computed by the same module. Instead of open tasks, it SHALL compare against the head of every other listed worktree.

It SHALL use no network, and SHALL exit non-zero when a check fails.

#### Scenario: Same answer as Kawai
- **WHEN** the script and Kawai check the same commit with the same records and base
- **THEN** they report the same commit, worktree, recorded-pass, base, and citation outcomes

#### Scenario: A failing check
- **WHEN** the checked commit conflicts with the base
- **THEN** the script lists the conflicting files and exits non-zero

#### Scenario: Coverage from a file
- **WHEN** the script is given a coverage map file
- **THEN** it checks each citation as Kawai does

### Requirement: Real-tmux files run only when affected
Each real-tmux file SHALL declare the paths it exercises. A full run SHALL run a real-tmux file only when the working tree differs from its merge-base with `origin/master` in a declared path, the file itself, or a shared trigger (Bun pin, manifest, lockfile, runner, server entry points, test helpers), or when there is no merge-base. An explicit file argument or `--all-real-tmux` SHALL run it.

#### Scenario: An unrelated change
- **WHEN** a branch changes only files under `src/server/plans/` and no real-tmux file declares them
- **THEN** no real-tmux file runs, and the run reports each one as skipped, unaffected

#### Scenario: A terminal change
- **WHEN** a branch changes a file that `output-coalescing` declares
- **THEN** that file runs, and real-tmux files that do not declare it are skipped

#### Scenario: A shared trigger
- **WHEN** a branch changes the Bun pin or the lockfile
- **THEN** every real-tmux file runs

#### Scenario: No merge-base
- **WHEN** `origin/master` is missing or shares no history with HEAD
- **THEN** every real-tmux file runs

#### Scenario: Forced
- **WHEN** the runner is given `--all-real-tmux`
- **THEN** every real-tmux file runs, whatever the diff

#### Scenario: An undeclared file
- **WHEN** a real-tmux file has no declaration, or a declared path matches no file in the tree
- **THEN** the guard test fails, naming the file and the declaration

### Requirement: A nightly run executes every real-tmux file
A scheduled workflow SHALL run every real-tmux file on master once a day. On failure, it SHALL open an issue, or comment on its open one, naming each failing test.

#### Scenario: A nightly failure
- **WHEN** a real-tmux test fails in the scheduled run
- **THEN** the workflow fails and an open issue names the failing test and the run

#### Scenario: A repeated failure
- **WHEN** the scheduled run fails while its issue is still open
- **THEN** it comments on that issue instead of opening another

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

### Requirement: Local runs execute a reduced case profile
A test declaring a case count of 50 or more SHALL run the first quarter of its seeded cases, rounded up, in local runs, and the declared count when `CI=true` or when the check is given `--full-properties`. A reduced run SHALL use the same seeds as the first cases of a full run. Test titles SHALL keep the declared count.

#### Scenario: Local run
- **WHEN** a test declaring 300 seeded cases runs locally without `CI=true`
- **THEN** it runs cases 1 to 75 with the seeds the full run uses for them

#### Scenario: CI run
- **WHEN** the same test runs with `CI=true`
- **THEN** it runs all 300 cases

#### Scenario: Full properties on request
- **WHEN** `bun run check --full-properties` runs
- **THEN** every such test runs its declared count and the record's profile is `full`

#### Scenario: A small declared count
- **WHEN** a test declares 40 cases
- **THEN** it runs all 40 locally and in CI

### Requirement: Real-tmux tests do not fail on machine speed
A real-tmux test SHALL NOT assert on a wall-clock duration or a ratio of durations, and a wait inside it SHALL allow at least half of the test's timeout. Durations MAY be printed as diagnostics.

#### Scenario: Throttled reconnect under load
- **WHEN** `throttled-reconnect` runs while the workspace's CPUs are contended and single-attach still transfers under 75% of double-attach's bytes
- **THEN** the test passes, whatever the measured times

#### Scenario: Slow terminal-ready
- **WHEN** `terminal-ready` arrives 20 s after the attach in `output-coalescing`
- **THEN** the test still checks the ordering and passes when the order holds

### Requirement: Test databases start from a migrated template
The runner SHALL migrate one template database per run, and a test that asks for a fresh database SHALL get a copy of it, at the current schema version, with no pre-migration backups. Tests of migrations and backups SHALL keep migrating a new database.

#### Scenario: A fresh test database
- **WHEN** a test asks for a fresh database under the runner
- **THEN** it opens at the current schema version and no pre-migration backup is taken for it

#### Scenario: A migration test
- **WHEN** a migration test opens a new database
- **THEN** every migration runs and takes its pre-migration backup, as in production

#### Scenario: No runner
- **WHEN** a test asks for a fresh database under a bare `bun test`
- **THEN** it gets a newly migrated database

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

### Requirement: Source commits run lint, typecheck, and affected tests
For a commit that is not docs-only, the pre-commit hook SHALL run lint, typecheck, and only the fast-tier unit test files affected by the change: files reaching a changed file through imports, and files declaring a runtime read that matches a changed path. It MUST NOT run the full suite unless the change touches a path outside the import graph.

#### Scenario: Leaf module change
- **WHEN** a commit changes one source module imported by three test files
- **THEN** the hook runs lint, typecheck, and those three test files

#### Scenario: Nothing affected
- **WHEN** a commit's changed source files are reached by no test file and declared by none
- **THEN** the hook runs lint and typecheck, runs no tests, and succeeds

#### Scenario: Slow tier left out
- **WHEN** an affected file is in the slow tier
- **THEN** the commit hook does not run it, and reports the number of slow-tier candidates excluded

#### Scenario: Runtime-only selection
- **WHEN** a fast-tier file declares a changed document but imports no changed module
- **THEN** it still runs

#### Scenario: Selection overlap
- **WHEN** a fast-tier file declares a changed document and also imports a changed module
- **THEN** it runs exactly once

#### Scenario: Working-tree changes contribute
- **WHEN** an unstaged or untracked non-ignored file matches a runtime-read declaration or full-check escape
- **THEN** that path contributes to selection, the hook reports it, and renames consider both paths

### Requirement: Changes outside the import graph run the full check
A commit that changes the test runner, check or hook scripts, the hooks themselves, `package.json`, the lockfile, `.bun-version`, TypeScript configuration, or a test preload SHALL run the full check through the recorded-pass mechanism instead of affected tests.

#### Scenario: Lockfile change
- **WHEN** a commit changes `bun.lock`
- **THEN** the hook runs the full check, and a recorded pass for the same content key skips it

### Requirement: Tests declare the repository files they read
A test file that reads a repository file at runtime SHALL list that path or glob in an `@reads` header. A guard test SHALL fail, naming the file and the path, when a test file's source names a repository documentation, group, workflow, or OpenSpec path that its header does not declare.

#### Scenario: Undeclared read
- **WHEN** a test file contains the literal path `AGENTS.md` and has no `@reads` header covering it
- **THEN** the guard test fails naming that file and `AGENTS.md`

#### Scenario: Declared read selects the test
- **WHEN** a commit changes `.kawai/groups/lead.md` and a test declares `@reads: .kawai/groups/*.md`
- **THEN** that test is among the affected tests the hook runs

### Requirement: Docs-only commits run the tests that read them
Unless a full-check escape applies, a docs-only commit SHALL run lint, typecheck, and only the fast-tier test files whose `@reads` declarations match a changed path. The same slow-tier exclusion as source commits SHALL apply.

#### Scenario: AGENTS.md edit
- **WHEN** a docs-only commit changes `AGENTS.md`
- **THEN** the hook runs the test files declaring `AGENTS.md`

#### Scenario: Unread doc
- **WHEN** a docs-only commit changes a document no test declares
- **THEN** the hook runs lint and typecheck only

### Requirement: Pushes require a full check of the pushed tree
The pre-push hook SHALL allow pushing a commit only when a full check passed for that commit's tree on the current platform and architecture, under the current Bun version or the Bun version pinned by the commit's own `.bun-version`. When no such pass exists and that pin differs from the current Bun, it SHALL refuse without running a check. Otherwise, when the working tree is clean at that commit, it SHALL run the full check; else it SHALL refuse, naming the commit and how to check it.

#### Scenario: Recorded pass
- **WHEN** the pushed commit's tree has a recorded full pass under the current Bun version or the commit's own pin
- **THEN** the push proceeds without running checks, naming the pass's Bun version

#### Scenario: Unchecked tip with a clean tree
- **WHEN** the pushed commit is HEAD, the working tree is clean, no pass is recorded, and the commit's own pin is absent, not a usable version, or the current Bun version
- **THEN** the hook runs the full check and allows the push only if it passes

#### Scenario: Unchecked commit that is not checked out
- **WHEN** the pushed commit is not the clean working tree and has no recorded pass
- **THEN** the push is refused with a message naming the commit and `bun run check` on a checkout of it, under the commit's pin when it differs from the current Bun

#### Scenario: Multiple pushed refs
- **WHEN** stdin names two unchecked commits and only the first matches the clean working tree
- **THEN** the hook buffers and evaluates every ref before any check, refuses the push naming the refused second ref by its commit id, lists the first as not checked, and runs no check when any ref is refused

#### Scenario: Annotated commit tag
- **WHEN** a pushed annotated tag points to a commit whose tree has a recorded full pass under the current Bun version or the commit's own pin
- **THEN** the hook looks up the peeled commit tree and allows the push

#### Scenario: Deleting a branch
- **WHEN** a push only deletes a remote branch
- **THEN** the hook runs no check

#### Scenario: Recorded pass under the pinned Bun
- **WHEN** the pushed commit's `.bun-version` pins a Bun other than the current one, and its tree has a recorded full pass under that pin on the current platform and architecture
- **THEN** the push proceeds without running checks, naming the pinned Bun as the pass's version

#### Scenario: Bun mismatch without a pass
- **WHEN** the pushed commit pins a Bun other than the current one and its tree has no recorded full pass under either version, even with HEAD at that commit and a clean working tree
- **THEN** the push is refused without running a check, naming the current and pinned Bun and `bun run check` under the pinned Bun on a clean checkout

#### Scenario: Pin matching the current Bun
- **WHEN** the pushed commit pins the current Bun, it is HEAD, the working tree is clean, and no pass is recorded
- **THEN** the hook runs the full check and allows the push only if it passes

#### Scenario: Missing or malformed pin
- **WHEN** the pushed commit's tree has no `.bun-version`, or its trimmed content is not a `MAJOR.MINOR.PATCH` version
- **THEN** the hook accepts only a pass under the current Bun and otherwise behaves as without a pin, running the full check on a clean HEAD

#### Scenario: Dirty and changed-during-check paths print escaped
- **WHEN** the dirty list of a refusal, or the changed-during-the-check list of a settlement, contains a path with whitespace or a control character
- **THEN** the hook prints that path with those characters escaped in a marked form no listed path can equal, and a path with neither prints unchanged

#### Scenario: Pass under another Bun version
- **WHEN** the pushed commit's tree has a recorded full pass only under a Bun that is neither the current one nor the commit's pin
- **THEN** the hook treats the tree as having no recorded pass
