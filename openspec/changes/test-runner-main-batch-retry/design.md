# Design

## Context

See proposal.md for the motivation and the evidence.

Current behaviour (master a1bd41fc):
- `scripts/test-runner.ts` runs one `bun test --parallel=N` main batch, then each selected real-tmux file in its own process. `runBatchesAndPublish` (`scripts/runPlan.ts`) throws on a main-batch failure, so the run stops before any real-tmux file and before the timings record is published.
- A failed real-tmux file is collected instead. After the last one, one or two failed files rerun once each, alone (`MAX_REAL_TMUX_RETRIES = 2`), and `--no-retry` turns this off (check-time-optimization D2).
- JUnit reports:
  - Under a full check (`KAWAI_TEST_JUNIT_DIR`), every batch writes a report into the check's directory. The planned-report manifest `planned.json` lists them, and a real-tmux rerun's report `replaces` the first attempt's whole report in the test-list merge.
  - Outside a check, only real-tmux batches write a report, into the run root's private directory; the main batch writes none.
  - Each `<testcase>` carries its file.
- The runner writes its retries to `real-tmux-retries.json` in the check's directory. `scripts/lib/checkRun.ts` copies them into the record as `retries: { file, failures }[]`. An unreadable file is logged and the pass is recorded without retries.
- Nothing prints a record's retries:
  - a reused pass prints only its time, worktree and step durations;
  - the recorded-pass fact (`readRecorded` in `src/server/verification/resultChecks.ts`, shared by Kawai and `scripts/verify-result.ts`) has a note only on `warn`.
- The real-tmux selection (`scripts/lib/realTmuxSelection.ts`) already computes the working tree's merge-base with the local `origin/master` ref, without fetching.
- The nightly workflow runs each real-tmux file through the runner as an explicit argument, so it has no main batch. CI's `test:ci` runs `--skip-real-tmux` under `CI=true`, and the agent-runtime release runs `bun run check --full-properties --no-retry`.

## Goals / Non-Goals

**Goals:**
- A load-induced failure of one or two unchanged main-batch files no longer costs a whole new full check.
- Every retry is recorded and shown wherever a pass is read: the check's own output, the record, the result checks and `verify-result`. The first attempt's failures are kept with it.
- A branch cannot certify its own changed test file through a retry.

**Non-Goals:**
- Changing the real-tmux retry: its cap, its rules, or its use in the nightly run.
- Making individual tests load-tolerant. Per-test timeout fixes continue separately where a test is near its limit even alone.
- Rerunning single tests instead of files.
- A structured retries field in `ResultCheckFacts` or the client. D7 uses the existing note, and a structured field is a follow-up.

## Decisions

### D1. Cap: two main-batch files per run, separate from the real-tmux cap

When the main batch's report names three or more failed files, nothing is rerun and the step fails. The real-tmux cap stays at two. The two caps are independent, so one pass retries at most four files, all of them recorded.

Evidence: in every load miss since 2026-11-30, one or two files failed. Relay 864cc7f2 lost two files: `prePush.integration` (two tests) and `codexTransport`. A regression in a shared helper typically fails many files at once.

Alternatives:
- One file. Rejected: Relay's miss would still have cost an hour.
- Three or more files, or a percentage of the batch. Rejected: a broken helper that fails three files would then pass on its reruns when its failure is timing-dependent. The cost of a larger cap grows faster than the benefit.
- One cap of two shared across both tiers. Rejected: the tiers fail for different reasons (contention in the parallel batch, PTY timing in the serial one). A shared cap would make a main-batch retry use up the real-tmux retry, and the reverse, for no added safety.
- No cap. Rejected: it removes the only signal that separates contention from breakage.

### D2. Eligibility: any failure of a named, unchanged file, all or nothing

A failed main batch is retried only when all of these hold. They are checked in this order, and the first that does not hold decides the failure message:
1. Retries are on: no `--no-retry`.
2. `CI` is not `true`.
3. The run is full: no explicit test files and no `-t` or `--test-name-pattern` (`planRun`'s `fullRun`). `--skip-slow` and `--skip-real-tmux` runs are still full.
4. The main batch's report is readable and names at least one failed file. A failed `<testcase>`, or a failing `<testsuite>` with a file attribute, names its file. If any failure in the report has no file attribution, the report counts as naming none.
5. The report names at most two failed files (D1).
6. A merge-base with `origin/master` exists.
7. No failed file differs from that merge-base in the working tree. This is the same diff the real-tmux selection uses. Untracked counts as changed.

If any condition fails, no file is rerun, even an eligible one beside it. A failure in any test of a failed file makes the file eligible: assertions, wall-clock `until` deadlines, the runner's 20 s timeout, and an unhandled error attributed to the file all count.

Alternatives:
- Retry only timeouts. Rejected: half the evidence class is test-internal deadlines. P4's `until` "condition not met in time", T1's 4.4 s against 4 s and A2 are ordinary failures in JUnit and in Bun's output. Bun's "timed out after" wording is not a stable interface either.
- A per-file opt-in such as `// @retry-on-load`. Rejected: it requires knowing the next victim in advance. That is the per-test approach that did not converge.
- Rerun the eligible files and fail on the others. Rejected: the run fails either way, so the reruns only cost time.
- No diff guard. Rejected: a branch could add a nondeterministic test and certify it on a lucky rerun. All six evidence cases were outside their branch's diff, so the guard costs nothing on the observed class. It is incomplete: a change in an imported module can make an unchanged test flaky. D7's visibility covers that.
- Treat no merge-base as "unchanged". Rejected: an unknown diff must fail closed, as the real-tmux selection treats it as "run everything".

### D3. When and how a main-batch file reruns

The reruns run right after the main batch, before any real-tmux file, one after another, in the order the report names the files.

Each rerun is `bun test --parallel=1 --timeout=20000 --preload scripts/test-preload.ts <passthrough> ./<file>`:
- `--parallel=1` keeps per-file isolation;
- it carries no `--timings` flags;
- it carries its own reporter arguments;
- it gets the run's environment, including `KAWAI_TEST_DB_TEMPLATE` and the case profile (`CI` and `KAWAI_FULL_PROPERTIES`), so it repeats the same seeds.

Every eligible rerun runs, even after one fails. Then:
- if any rerun failed, the step fails, naming each such file with both attempts' failing tests, and no real-tmux file runs;
- if every rerun passed, the main batch counts as passed and the run continues exactly as after a passing main batch: publish (D6), then the real-tmux batches with their own retry rules.

A handled signal refuses the next batch as today (`BatchRefusedError`): no record is written, and the exit is 130 or 143.

Alternatives:
- Rerun after the real-tmux batches. Rejected: real-tmux files must not run after an unresolved main-batch failure (RT1 today), and the main batch's own workers, the main source of contention, have already exited when it ends.
- Rerun the failed files together in one `--parallel` batch. Rejected: "alone" is what removes the run's own contention, and the real-tmux retry already means alone.
- Rerun the whole main batch. Rejected: about 45 minutes at 2 workers, under the same load.

### D4. The main batch always writes a report when a retry is possible

With `junitReportDir` set, the main batch already writes into it. Otherwise `planBatches` gives the main batch a report in the private directory, as real-tmux batches get one today. Two exceptions:
- a caller's own reporter in the passthrough still wins, and the run then has no runner-read report, so condition 4 fails;
- an explicit-file run writes no private main-batch report, since condition 3 fails anyway.

`readJUnitFailures` gains a per-file reading that returns failed files with their failing tests, or null when the report is unreadable or a failure has no file.

Alternative: parse Bun's console output, as the nightly script does. Rejected: the report is already the record's source of truth, and it carries the file per test case.

### D5. Record, retries file, plan and test list

- **Record.** `RecordRetry` gains `tier?: 'main' | 'real-tmux'`. The writer always sets the tier. A reader takes a missing tier as `real-tmux`, since every older retry was one, and treats any other value as malformed. A malformed `retries` field still reads as no retries in `readRecord` (I5), but `retriesUnreadable` is set so that D7 can say so. Old Kawai builds ignore the extra key and show the entry as before.
- **Retries file.** The runner writes every retry of the run, both tiers, in run order, to one retries file in the check's directory. The file is written only when a retry happened.
- **Unreadable retries.** If the unit step passed but the retries file is present and unreadable or malformed, `runCheck` writes no record and returns a failure. The check prints `check: test failed: the runner's retries file is unreadable` and exits 1. This replaces today's logged degrade, which recorded a pass with its retries lost and breaks the contract's I1.
- **Plan.** A `planned.json` rerun entry gains an optional `file`.
  - Without `file`, the entry replaces a whole report, as the real-tmux reruns do today.
  - With `file`, it replaces only that file's entries in the replaced report. Several entries may name the same `replaces` report when their files differ.
  - Two entries for the same report and file, or a filed entry beside an unfiled one for the same report, make the plan malformed. The merge then writes no list.
  - Each rerun's entry is appended before the rerun starts, as today.
- **Merge.** For a filed replacement, the merge drops every entry of that file from the replaced report, including its failed test cases, and takes that file's entries from the rerun's report. A failure left anywhere else still makes the whole list null, so all-or-nothing is unchanged.

Alternatives:
- A separate `mainRetries` field. Rejected: every reader would need two lists, and an old reader would drop the new one silently. With the tier, an old reader still shows the file.
- Record the pass without a test list when a main file was retried. Rejected: citations would read `run-unknown` on most passes on this host.
- Keep the logged degrade for an unreadable retries file. Rejected: it hides a retry from every reader.

### D6. Timings record

After every rerun passes, the runner publishes the snapshot the main batch wrote (`--update-timings`), exactly as after a passing main batch. Reruns carry no timings flags, so their alone-durations never enter the record, and a retried file keeps its contended first-attempt duration. If the snapshot is missing or does not parse, nothing is published and the run is unaffected. Whether Bun 1.4.5 writes the snapshot after a failed batch is probed in task 1.1. The rule holds either way: TM3 is the fallback. If a rerun fails, nothing is published, as today.

Alternatives:
- Never publish after a retry. Rejected: on this host most passes would retry, the record would go stale, and scheduling would degrade.
- Write the rerun's duration for the retried file. Rejected: an alone-duration understates the file under contention and would move it later in the longest-first order. The misplaced-file report already judges by the shortest kept snapshot, so one inflated first attempt does not name a file.

### D7. Certificate and visibility

The certificate stays the recorded pass:
- the pre-push hook accepts a pass whatever its retries (main spec, unchanged);
- the content key does not change;
- `--full-properties` reuse depends on the profile only.

A pass now means that every executed test passed on its file's last attempt, with at most two files per tier rerun once, alone, each recorded with its first attempt's failures.

Visibility:
- **The check.** On a fresh pass and on a reused one, `bun run check` prints `check: retried <tier> <file> — first attempt: <failures, or "no failing test named">`, one line per retry, after the step lines.
- **The result checks.** For a matching record with retries, the recorded-pass fact stays `pass` and its note reads `passed after retrying <n> file(s): <file> (<tier>), …`, capped by the existing name cap. Kawai and `verify-result` get it from the same `readRecorded`, so both show it, and reviewers read the failures in the record or the check log.
- **Unreadable retries.** A matching record whose retries are present but malformed gives `warn` with the note `the record's retries are unreadable`.

Alternatives:
- `warn` for any pass with retries. Rejected: `verify-result` would exit 1 and Kawai would flag most results, which sends writers back to the hour-long rerun this change removes.
- Refuse such a pass at pre-push. Rejected for the same reason.
- A structured `retries` fact in `ResultCheckFacts`. Deferred: it changes a versioned shared type and the client, and the note carries the same names now.

### D8. CI, `--full-properties` and the nightly run

- **`CI=true`.** No main-batch retry. CI runs on uncontended runners and is the team's flake detector. A retry there would hide nondeterminism, and CI keeps no record that could carry it. The release workflow already passes `--no-retry`.
- **`--full-properties`.** Retries stay on, and a rerun runs the same full profile. The full-profile certificate runs are the longest (P4's 1,000 cases took 335 s in one file), so a miss costs the most there. Relay's full-profile miss is in the evidence.
- **Nightly.** Unchanged. It passes real-tmux files as explicit arguments, so it has no main batch, and condition 3 excludes explicit runs anyway. Its existing real-tmux retry is out of scope.

Alternatives:
- Retry under CI too. Rejected: it removes the one place where a flaky test fails visibly.
- Turn retries off under `--full-properties`. Rejected: that would keep the most expensive misses.
- Have the nightly run the whole main batch with retries off. Rejected: it is out of scope, and CI already runs the main batch without retries on every merge.

### D9. One switch

`--no-retry` turns off both tiers, on the runner and through `bun run check --no-retry`. No separate flag is added.

Alternative: `--no-main-retry`. Rejected: the contract's I2 asks for one switch, and nobody has asked for a split.

## Acceptance oracles

### Table MB: a failed main batch (runner, full or not)

Inputs:
- `main`: pass or fail.
- `off`: `--no-retry`.
- `ci`: `CI=true`.
- `full`.
- `named`: the report is readable and names at least one failed file, every failure attributed.
- `F`: the number of failed files.
- `mb`: a merge-base exists.
- `chg`: some failed file differs from the merge-base.
- `reruns`.

Outputs:
- `rerun`: the files rerun.
- `tmux`: whether the real-tmux batches run.
- `step`: the unit step's result.
- `rec`: the main-tier retries in the record.

The guards are checked in order D2 1–7, and the first false guard decides the row.

| id | main | off | ci | full | named | F | mb | chg | reruns | rerun | tmux | step | rec |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| MB1 | pass | * | * | * | * | 0 | * | * | * | none | yes | per RT rows | none |
| MB2 | fail | no | no | yes | yes | 1 | yes | no | pass | that file, once, alone | yes | per RT rows | the file with its first-attempt failures, tier `main` |
| MB3 | fail | no | no | yes | yes | 2 | yes | no | both pass | each file once, in report order | yes | per RT rows | both files, in report order |
| MB4 | fail | no | no | yes | yes | 1–2 | yes | no | any fail | every failed file once | no | fail, naming each still-failing file with both attempts' failures | no record |
| MB5 | fail | no | no | yes | yes | ≥3 | * | * | * | none | no | fail, naming the files and the cap | no record |
| MB6 | fail | no | no | yes | yes | 1–2 | yes | yes | * | none | no | fail, naming each changed file | no record |
| MB7 | fail | no | no | yes | yes | 1–2 | no | * | * | none | no | fail, saying there is no merge-base | no record |
| MB8 | fail | no | no | yes | no | * | * | * | * | none | no | fail, saying no failed file is named | no record |
| MB9 | fail | yes | * | * | * | * | * | * | * | none | no | fail, saying retries are off | no record |
| MB10 | fail | no | yes | * | * | * | * | * | * | none | no | fail, saying CI never retries | no record |
| MB11 | fail | no | no | no | * | * | * | * | * | none | no | fail, as today | no record |
| MB12 | fail | no | no | yes | yes | 1–2 | yes | no | signal during a rerun | the rerun in flight is reaped | no | exit 130 or 143 | no record |
| MB13 | fail | no | no | yes | yes | 1 | yes | no | pass, then one real-tmux file fails and passes alone | the main file, then the real-tmux file | yes | pass | one `main` entry, then one `real-tmux` entry |

Unreachable:
- `F` ≥ 1 with `named` = no. `named` = no means the report names no file, so `F` is not defined and is a don't-care in MB8.
- `main` = pass with `F` ≥ 1. A passing batch names no failure.
- `F` = 0 with `main` = fail and `named` = yes. "Names at least one" excludes it.

Completeness: every combination matches exactly one row.
- `main` = pass → MB1.
- `main` = fail, by the first false guard in D2's order: `off` → MB9, `ci` → MB10, not `full` → MB11, not `named` → MB8, `F` ≥ 3 → MB5, no `mb` → MB7, `chg` → MB6.
- All guards true: MB2 or MB3 by `F` when every rerun passes, MB4 when any rerun fails, MB12 when a signal arrives during a rerun.
- MB13 is MB2 composed with RT3. It is listed because it is the only row that records both tiers.

### Table TM: the timings record after a retry

| id | state | published |
|---|---|---|
| TM1 | full run, main batch passes, snapshot parses | the snapshot (today's behaviour) |
| TM2 | full run, main batch fails, every rerun passes, snapshot parses | the main batch's snapshot, holding every file's first-attempt duration, including the retried file's; no rerun duration |
| TM3 | full run, every rerun passes, snapshot missing or unparseable | nothing, and the step still passes |
| TM4 | a rerun fails | nothing; the record on disk is byte-identical |
| TM5 | explicit files or a `-t` filter | never (today's behaviour) |

### Table RC: record, plan, merge and visibility

| id | input | observable outcome |
|---|---|---|
| RC1 | a check passes after one main-batch retry | the record's `retries` is `[{ file, failures, tier: 'main' }]`, with `failures` equal to the first report's failing tests. The test list holds the rerun's entries for that file, the main report's entries for every other file, and no failed entry |
| RC2 | a check passes after one real-tmux retry | the entry's tier is `real-tmux`, and the list is as today |
| RC3 | a stored retry has no `tier` | it reads as `real-tmux` |
| RC4 | a stored retry has `tier: 'other'` | the record reads as no retries with `retriesUnreadable` set |
| RC5 | the unit step passes and the retries file is malformed | no record and no test list are written, the check exits 1, and the output says the retries are unreadable |
| RC6 | the unit step passes and there is no retries file | the record has no `retries` field |
| RC7 | a fresh pass with retries | one `check: retried …` line per retry, with tier, file and first-attempt failures |
| RC8 | a reused pass with retries | the same lines, and no step runs |
| RC9 | the recorded-pass fact on a matching record with two retries | status `pass`, and the note names both files with their tiers. `verify-result` exits 0 when every other fact is green |
| RC10 | the recorded-pass fact on a matching record with malformed retries | status `warn`, with the note `the record's retries are unreadable` |
| RC11 | pre-push on a tree whose pass has a `main` retry | the push is accepted without a check |
| RC12 | a plan with two filed reruns replacing the same main report for different files | valid; the merge replaces both files' entries |
| RC13 | a plan with two filed reruns for the same report and file, or a filed and an unfiled rerun of the same report | malformed; the merge writes no list |
| RC14 | a filed replacement where the main report also fails a test in another file | the merge writes no list (all-or-nothing) |

### Property P1: retries are exactly what was rerun

- **Invariant (contract I1, I2).** For any run:
  - every file the runner reruns appears in the returned retries exactly once, with its tier and its first attempt's failures;
  - no file appears that was not rerun;
  - no file is rerun twice;
  - with `--no-retry`, no rerun command is ever issued;
  - the run passes exactly when the reference model (Tables MB and RT) says it does.
- **Generator.** The repository's existing seeded PRNG helper, or a 32-bit LCG written inline, with no new dependency, and fixed seed `0x5EED7A1B`. Each case draws:
  - 0–4 failed main files, each with 0–3 named failures;
  - a changed flag per file;
  - merge-base presence;
  - `off`, `ci` and `full` flags;
  - `named` (or not);
  - a pass or fail outcome per rerun;
  - 0–3 failed real-tmux files with their rerun outcomes.
- **Seam.** `runBatchesAndPublish`, with injected `runCommand`, `failingFiles`/`failingTests` and eligibility facts. It records every command issued.
- **Cases.** 400 declared, looped to `propertyCases(400)`.

### Production composition rows

Per oracle hazard M1, these rows run the real composition, not the injected seam:

- **PC1.** `bun scripts/test-runner.ts`, with no file arguments and `--skip-real-tmux`, run in a disposable git repository. The repository has a local `origin/master` ref at its base commit and two committed test files. One of them fails on its first run and passes on its second, using a marker file outside the repository.
  - Asserts MB2: exit 0, the file ran twice, and the retries file names it with tier `main` when `KAWAI_TEST_JUNIT_DIR` is set.
  - With the flaky file modified in the working tree, asserts MB6: exit non-zero, no second run.
- **PC2.** `runCheck` over a stub lint and typecheck and the real runner on the PC1 repository. Asserts RC1 and RC7, then RC8 on a second `runCheck`.

## Risks / Trade-offs

- [A genuinely flaky test, failing about one run in ten for reasons unrelated to load, passes on its rerun and certifies] → It is recorded, printed and noted in the result checks (D7). CI still runs without retries. A file that appears in retries repeatedly is the signal to fix it.
- [A change to an imported module makes an unchanged test flaky, and the diff guard misses it] → It is visible as above. The guard is a cheap filter, not a proof.
- [Bun writes no timings snapshot after a failed batch] → TM3: nothing is published for that run, and scheduling uses the previous record.
- [A rerun under the full profile adds up to about 6 minutes (P4)] → Against an hour-long full rerun, this is the intended trade.
- [Load can also make a rerun fail] → The step fails as today, naming both attempts. Nothing is lost compared with now.
- [The merge-base is read from the local `origin/master` ref, which may be stale] → Same as the real-tmux selection. A stale ref makes more files read as changed, so it fails closed.

## Migration Plan

1. Tasks 1–2: the runner and its reports, with Tables MB and TM and the RT1 rows updated.
2. Task 3: record, check and result checks, with Table RC.
3. Task 4: the production-composition rows, docs and the AGENTS.md paragraph.

Records written before this change read unchanged (RC3). Rollback is a revert: entries with a tier stay readable by the old parser, which ignores the key.

## Open Questions

- Does Bun 1.4.5 rewrite the `--update-timings` snapshot when the batch fails? Task 1.1 probes it. Either answer fits D6 (TM2 or TM3), and nothing in the specs or tasks depends on it.

## Implementation contract

### Acceptance
- A1: In a full run with retries on and `CI` not `true`, one or two failed main-batch files that the report names, each unchanged since the merge-base, are each rerun once, alone, before any real-tmux file. The step passes only when every rerun passes. Every other case fails without a rerun, as Table MB states (MB1–MB13).
- A2: The record names every retry with its tier and first-attempt failures. The test list takes a retried main file's entries from its rerun. A filed plan replacement follows RC12–RC14. An unreadable runner retries file fails the check unrecorded (RC1–RC6).
- A3: `bun run check` prints each retry on fresh and reused passes. The recorded-pass fact is `pass` with a note naming the retried files, or `warn` for malformed retries. Pre-push accepts a pass with retries (RC7–RC11).
- A4: The timings record after a retry follows Table TM (TM1–TM5).
- A5: The delta spec's scenarios hold, each with an `@covers` test.

### Invariants
- I1: A run that retries a file records which file retried, with its tier and first-attempt failures. No reader sees a pass with a retry without being able to see the retry (P1, RC5, RC9).
- I2: `--no-retry` turns every retry off, on the runner and through `bun run check` (MB9, RT6, P1).
- I3: The content key, record pruning, the pre-push acceptance rule, the real-tmux retry's cap and rules, and the nightly workflow are unchanged.
- I4: Under `CI=true`, explicit files or a test-name filter, a main-batch failure fails the run without a rerun, as today.

### Scope
- scripts/runPlan.ts
- scripts/test-runner.ts
- scripts/planBatches.ts
- scripts/lib/retryWiring.ts
- scripts/lib/realTmuxRetries.ts
- scripts/lib/junitReports.ts
- scripts/lib/realTmuxSelection.ts
- scripts/lib/checkRun.ts
- scripts/check.ts
- scripts/__tests__/**
- src/server/checks/checkRecords.ts
- src/server/verification/resultChecks.ts
- src/server/__tests__/**
- AGENTS.md
- openspec/changes/test-runner-main-batch-retry/**

### Verification
- V1: Table-driven tests of MB1–MB13, TM1–TM5 and RC1–RC14, with the rows committed verbatim.
- V2: P1 runs 400 declared cases from seed `0x5EED7A1B` through `propertyCases`.
- V3: PC1 and PC2 run the real runner and check in a disposable repository.
- V4: Each named mutant fails at least one row: the D1 cap check removed (MB5); the diff guard removed (MB6); the `CI` guard removed (MB10); the tier dropped from the written record (RC1); a rerun given `--timings` flags (TM2); the unreadable-retries file recorded anyway (RC5).
- V5: `openspec validate test-runner-main-batch-retry --strict` passes, and `bun run check` passes on the clean committed head.

### Excluded
- X1: Per-test timeout changes and changes to individual test files other than the runner's own tests.
- X2: A structured retries field in `ResultCheckFacts` or any client change.
- X3: Changing the real-tmux retry, the nightly workflow or CI workflows.
- X4: Fetching `origin` to compute the merge-base.
