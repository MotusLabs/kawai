# Design

## Context

See proposal.md for the motivation and the evidence.

Current behaviour, master a1bd41fc:
- **Runner.** `scripts/test-runner.ts` runs one `bun test --parallel=N` main batch, then each selected real-tmux file in its own process.
  - On a main-batch failure, `runBatchesAndPublish` (`scripts/runPlan.ts`) throws. Nothing runs after it, and the timings record is not published.
  - A failed real-tmux file is collected. After the last real-tmux file, one or two failed files rerun once each, alone (`MAX_REAL_TMUX_RETRIES = 2`). `--no-retry` turns this off (check-time-optimization D2).
  - The child's stdio is inherited, so the runner never reads it.
- **Reports.**
  - Under a full check (`KAWAI_TEST_JUNIT_DIR`), every batch writes a JUnit report into the check's directory. The manifest `planned.json` lists them. A real-tmux rerun's entry `replaces` the first report in the merge.
  - The manifest is written only when the run plans at least one report.
  - `appendPlannedRerun` silently returns when the plan cannot be read, so the rerun then runs unlisted.
  - Outside a check, only real-tmux batches write a report, into a private directory.
- **Retries sidecar.** The runner writes `real-tmux-retries.json` only when a retry happened. `readRetriesRecord` returns `[]` on any read error: a missing file, `EACCES` or `EISDIR`. It returns `null` only for readable invalid content. `checkRun` logs that `null` and records the pass without retries, so in the base a lost sidecar silently yields a pass that names no retry.
- **Readers.** Nothing prints a record's retries. The recorded-pass fact (`readRecorded`, shared by Kawai and `scripts/verify-result.ts`) has a note only on `warn`. `readRecord` reads a malformed `retries` field as none.
- **Merge-base.** The real-tmux selection already computes the working tree's merge-base with the local `origin/master` ref, without fetching.
- **Nightly.** It passes real-tmux files as explicit arguments, so its runs have no main batch.
- **CI.** `test:ci` is `--skip-real-tmux` under `CI=true`. The agent-runtime release runs `bun run check --full-properties --no-retry`.
- **Pre-commit.** It runs explicit files for affected tests. It runs `bun run check` for its full-check escapes: a selection error, a D2 escape path such as the runner itself, and a message-only amend with no recorded pass.

Bun 1.4.5 conventions, from two scratch probes outside the repository:
- **Probe 1: four files, `--parallel=2`.** One failing test, a late async throw, zero tests, and a throw at load.
  - Exit 1.
  - The console said `2 pass`, `3 fail`, `1 error`, `Ran 5 tests across 4 files.`
  - The JUnit root said `tests="4" failures="2"`. The load error and the zero-test file are absent from the report.
  - The late throw was attributed to the next test of its own file.
  - `--update-timings` rewrote the seeded snapshot after the failure.
- **Probe 2: one file.** One failing test, `test.skip`, `test.todo`, and two tests both titled `a4`.
  - The console printed `2 pass`, `1 skip`, `1 todo`, `1 fail` and `Ran 5 tests across 1 file.`, with `file` in the singular. A zero count is omitted.
  - The JUnit root and suite said `tests="5" failures="1" skipped="2"`.
  - A skip is `<skipped />` and a todo is `<skipped message="TODO" />`.
  - The two `a4` cases share a title and differ only in `line`.

## Goals / Non-Goals

**Goals:**
- A load-induced failure of one or two unchanged main-batch files no longer costs a whole new full check.
- A main-batch retry certifies only when both conditions hold:
  - the first attempt's failing set is complete and unambiguous;
  - the rerun provably reran exactly those tests, and they passed.

  Any missing or inconsistent evidence fails closed, with no record.
- No retry of a passing run is invisible. Its evidence is the check's own plan, never a payload that could go missing.
- A branch cannot certify its own changed test file through a retry.

**Non-Goals:**
- Changing what a real-tmux retry certifies. The tier keeps today's exit-code rule (D7). The only change is that a caller's reporter now disables it (D5).
- Making individual tests load-tolerant.
- Rerunning single tests instead of files.
- A structured retries field in `ResultCheckFacts` or in the client.

## Decisions

### D1. Cap: two main-batch files per run, separate from the real-tmux cap

When a complete main-batch failure names three or more files, nothing is rerun and the step fails. The real-tmux cap stays at two. One pass therefore retries at most four files.

Evidence: every load miss since 2026-11-30 failed one or two files. Relay 864cc7f2 lost two, `prePush.integration` and `codexTransport`.

Alternatives:
- One file. Rejected: Relay's miss would still have cost an hour.
- Three or more files, or a percentage. Rejected: a broken helper with timing-dependent failures would pass on its reruns.
- One cap shared by both tiers. Rejected: the tiers fail for different reasons, and one tier's retry would use up the other's.
- No cap. Rejected: it removes the signal that separates contention from breakage.

### D2. Eligibility: guards in a fixed order, all or nothing

The first guard that fails decides the row (Table MB) and the message:
1. Retries are on. Neither `--no-retry` nor `KAWAI_TEST_NO_RETRY=1` is set (D9).
2. `CI` is not `true`.
3. The run is full: no explicit files and no `-t` or `--test-name-pattern`. `--skip-slow` and `--skip-real-tmux` runs are still full.
4. The runner owns its reports: no caller `--reporter-outfile` and no `--reporter=junit`.
5. The failure is complete (D4).
6. At most two files failed.
7. A merge-base with `origin/master` exists.
8. No failed file differs from that merge-base in the working tree. An untracked file counts as changed.

When any guard fails, no file is rerun. Any failing test makes its file eligible. That includes assertions, wall-clock `until` deadlines and the runner's 20 s timeout.

Alternatives:
- Retry only timeouts. Rejected: half the evidence is test-internal deadlines (P4's `until`, T1, A2), which look like ordinary failures.
- A per-file opt-in. Rejected: it requires knowing the next victim in advance.
- Rerun the eligible files beside ineligible ones. Rejected: the run fails anyway.
- No diff guard. Rejected: a branch could certify its own new nondeterministic test.
- Treat a missing merge-base as unchanged. Rejected: fail closed instead.

### D3. One outcome function judges both attempts

`outcome(role, exit, summary, report, scheduled, first?)` returns either the attempt's complete list of test cases or the first condition that fails. The conditions are checked in this order:
- **C-a.** The exit code is as expected: 1 for the first attempt, 0 for a rerun. A signal or any other code fails.
- **C-b.** The kept output holds Bun's final summary, ending with `Ran T tests across F file(s).`. Its `pass`, `skip`, `todo`, `fail` and `error` lines read 0 when absent, which is Bun's convention.
- **C-c.** `error` = 0.
- **C-d.** `F` equals the scheduled file count: the batch's files for the first attempt, 1 for a rerun.
- **C-e.** The report parses completely, and its cases reconcile with the summary:
  - the number of cases = root `tests` = `T`;
  - failed cases = root `failures` = `fail`;
  - passed cases = `pass`;
  - plain `<skipped/>` cases = `skip`;
  - `<skipped message="TODO"/>` cases = `todo`;
  - root `skipped` = `skip` + `todo`.
- **C-f.** Every case carries a `file` attribute that names a scheduled file.
- **C-g (first attempt only).** No file with a failed case holds two cases with the same describe path and title. Bun gives such cases distinct `line` attributes, but generated tests share a line, so duplicates fail closed. A rerun is not judged by C-g: a duplicate in a rerun breaks C-h's one-to-one comparison.
- **C-h (role-specific).**
  - First attempt: at least one case failed.
  - Rerun: no case failed, and its cases equal the first attempt's cases for that file one-to-one by (describe path, title). Every first-attempt passed or failed case passed. Every skip or todo kept its status.

A scheduled file absent from the report is allowed only because C-e's total proves it contributed no case. That is how zero-test files are handled.

The first attempt is **complete** when C-a to C-h hold. Its failing set is the failed cases, grouped by file. A rerun **passes** when C-a to C-h hold for it.

So the round-1 and round-2 reproductions each fail one condition:
- the load error fails C-c;
- the file missing from the report fails C-e's total;
- a passed test reported as skipped fails C-e's pass and skip counts;
- duplicate names in a first attempt's failed file fail C-g, and a duplicate in a rerun fails C-h;
- a rerun that omits A1, adds a test, skips a failed test, or passes a skipped one fails C-h.

To read the summary, the runner tees each child's stdout and stderr to its own streams, as now, and keeps the last 64 KiB of each.

Alternatives:
- The JUnit report alone. Rejected: Probe 1 shows it omits load errors and zero-test files.
- Separate rule sets for the first attempt and the rerun. Rejected: two sets of reconciliation edges. One function has one set.
- Matching duplicates by `line`. Rejected: generated tests share a line. Failing closed is smaller.
- Attributing errors between tests by stack trace. Rejected: stacks name helpers too, so the attribution is unreliable.

### D4. When and how a main-batch file reruns

The reruns run right after the main batch, before any real-tmux file, one at a time, in report order. Each is `bun test --parallel=1 --timeout=20000 --preload scripts/test-preload.ts <passthrough> ./<file>`:
- it carries its own JUnit report;
- it carries no `--timings` flags;
- it runs in the run's environment (`KAWAI_TEST_DB_TEMPLATE`, `CI`, `KAWAI_FULL_PROPERTIES`), so it uses the same seeds and the same profile.

Every eligible rerun runs, even after one fails. If any fails, the step fails, naming each such file with both attempts' failing tests. No real-tmux file then runs, and no record is written. A handled signal refuses the next batch, as today.

Alternatives:
- Rerun after the real-tmux batches. Rejected: real-tmux files must not run after an unresolved main-batch failure.
- Rerun the failed files together in parallel. Rejected: "alone" is what removes the run's own contention.
- Rerun the whole main batch. Rejected: about 45 minutes, under the same load.

### D5. The plan is the evidence; the sidecar is removed

The runner:
- writes `planned.json` at plan time on **every** run that has a check report directory. When a caller's reporter means it plans no report, the manifest says so: `{"reports":[]}`;
- appends each rerun's entry before the rerun spawns. Every rerun entry, in both tiers, is `{tier, file, report, replaces}`: `tier` is `main` or `real-tmux`, and `file` is the scheduled test file the runner reran. Entries stay in append (execution) order; the writer never sorts them, unlike today's lexicographic sort of report names. If the append fails, the retry is abandoned and the step fails;
- reruns nothing in either tier when it has a caller's reporter.

The check derives a pass's retries itself. Each manifest rerun entry, in manifest order, gives a retry `{tier, file, failures}`. The retry's `tier` and `file` come from the entry, never from test-case attribution in a report:
- a main entry's `failures` are the failed cases of `file` in the replaced main report;
- a real-tmux entry's `failures` are the failing tests of its replaced report, or `[]` when that report is unreadable.

It writes **no record**, and exits 1 with a line naming the cause, when:
- **(a)** the manifest is missing, unreadable or malformed. That includes a rerun entry without a valid `tier` or `file`, two entries for one tier and file, and two entries for one report;
- **(b)** a planned main-batch report, a rerun's own report, or a main entry's replaced report is missing or unreadable. Only a **real-tmux** entry's replaced report may be absent (the fallback below);
- **(c)** a `*.junit.xml` in the directory is not in the manifest: an orphan rerun report;
- **(d)** a main entry's replaced report holds no failed case in its `file`;
- **(e)** a main entry's per-file replacement cannot be made: its rerun report's cases for `file` do not reconcile with the replaced report's cases for `file`, as C-h requires. This applies to main entries only; a real-tmux entry never triggers (e);
- **(f)** a file with a failed case in the main batch's first report has no main rerun entry. Every such file needs exactly one main entry whose rerun reconciles under (e). Real-tmux entries are unaffected (RTU2).

The manifest is required from **every** test step. In production that step is always the runner. Fixtures with stub test steps write `{"reports":[]}`, which records a pass without a test list and without retries, as stub passes do today.

A check without a report directory passes `KAWAI_TEST_NO_RETRY=1` to its steps. That only happens through the `junit: null` test seam.

**Real-tmux fallback.** This keeps today's behaviour, in every composition:
- when a real-tmux file exits nonzero and leaves no readable first report, then reruns to exit 0, the record names it, from its entry's `file`, with `failures: []`, which means the first-attempt tests are unknown. That holds even when its rerun report holds no test case naming it (a zero-test file);
- that missing first report is the one tolerated absence, and only for real-tmux entries;
- the pass then records **no test list**, as today, whether or not main entries are present. Main entries are still checked by (b), (d) and (e), so a main retry beside the fallback keeps its proof and its recorded failures.

**Record.**
- `RecordRetry` gains `tier`. A missing tier reads as `real-tmux`.
- `readRecord` treats a present but malformed `retries` field as **no pass**, whoever wrote it. This is judged on the stored record alone, independent of any runner artifact. The same applies to the pre-push lookup (`treeRecord.ts`) and the recorded-pass fact.

**Merge.** For a main entry, the merge replaces only that file's entries in the main report. C-h makes the replacement exact. A real-tmux entry replaces its whole first report, as today; when that report is absent, the merge yields no list, and the pass records none.

Alternatives:
- Keep the sidecar and cross-check it against the plan. Rejected: round 2 showed that each cross-check had its own gaps (vanished plan, empty payload). With no sidecar there is nothing to disagree.
- Require evidence only when the step "is the runner". Rejected: that is guessing, which is the gap F1 names. The Lead decided this in note-3c8db2fc.
- Refuse a real-tmux pass with an unknown first attempt. Rejected by the Lead's decision (note-5f538f6b): it changes real-tmux certification outside the approved shape.

### D6. Timings: only a fresh main-batch snapshot is published

Before spawning the main batch, the runner keeps the seed bytes and the spawn time. After the reruns pass, it publishes the snapshot only when the snapshot is **fresh**:
- it parses;
- its mtime is at or after the spawn;
- its bytes differ from the seed's.

Otherwise it publishes nothing and keeps no new run snapshot, and the run is unaffected. Reruns carry no timings flags. A failed rerun publishes nothing, and the step fails, by D4. A first-attempt pass publishes as today. "Slowest files start first" is MODIFIED to match.

Alternatives:
- Publish whenever the snapshot parses. Rejected: an untouched seed would duplicate stale data in the kept five.
- Never publish after a retry. Rejected: the record would go stale on this host.
- Use rerun durations. Rejected: they understate contention.

### D7. What a pass certifies, per tier, and who sees it

- **A `main` retry** certifies the D3 conditions. The first attempt's failure was complete and unambiguous, its failed tests are recorded (never empty), and the rerun ran the identical tests and passed them.
- **A `real-tmux` retry** certifies only today's rule. The file exited nonzero, then exited 0 alone. Its first-attempt failing tests are recorded when its report was readable. `[]` means unknown. Its rerun report replaces the whole first report.

Visibility:
- `scripts/check.ts` prints `check: retried <tier> <file> — first attempt: <failures, or "unknown">` for each retry, on fresh and reused passes.
- The recorded-pass fact stays `pass`, with the note `passed after retrying <n> file(s): <file> (<tier>), …`. A stored record with malformed retries is no pass: the fact reads `warn` with the note `the record's retries are unreadable`, and the check prints that line and runs every step.
- Pre-push accepts any readable pass.

`--no-retry`:
- `bun run check --no-retry` forwards the flag.
- It reuses only a recorded pass without retries, as `--full-properties` reuses only a `full` or unknown pass.
- A retried pass makes it run every step. Its pass replaces the record, and a failure removes the record, as every failed check does.
- The default request reuses any readable pass.

Alternatives:
- `warn` for any retry. Rejected: it would send writers back to the hour-long rerun.
- Let `--no-retry` reuse any pass. Rejected: a request for a retry-free certificate would get a retried one.
- A structured retries fact. Deferred.

### D8. CI, `--full-properties`, nightly and pre-commit entry points

- **`CI=true`.** No main-batch retry, because CI is the flake detector.
- **`--full-properties`.** Retries are on, and the rerun keeps the full profile. A deterministic failure beyond the reduced prefix fails both attempts (PC2 e).
- **Nightly.** Unchanged. Its runs hold only real-tmux files, so the main tier is absent (D10), and its real-tmux tier behaves as today.
- **Pre-commit.** The affected-test pass runs explicit files, so it gets no main-batch retry. Its full-check escapes run `bun run check` and get the retry like any check. These are a selection error, a D2 escape path including the runner itself, and an uncached message-only amend.
- **Pre-push.** The hook's fallback check gets the retry too.

Alternatives:
- Retry under CI. Rejected: it would hide flakiness.
- No retries under `--full-properties`. Rejected: those misses are the most expensive.
- No retries for the pre-commit escapes. Rejected: a different certificate meaning per entry point.

### D9. One switch

- `--no-retry` turns off both tiers, on the runner and through `bun run check`.
- `KAWAI_TEST_NO_RETRY=1` is the environment form. It exists so that a check without a report directory can turn retries off, and it is set nowhere else.

Alternative: a separate `--no-main-retry` flag. Rejected: the contract's I2 asks for one switch.

### D10. The tiers compose over both states

Each tier is in one state:
- `absent`: no files of that tier scheduled. The main tier is absent in a tmux-only explicit run such as the nightly. The real-tmux tier is absent when none is selected, under `--skip-real-tmux` or `--skip-slow`, or in an explicit run with no real-tmux file.
- `passed`: first attempt.
- `retried(k)`: k files passed alone.
- `failed`: main per Table MB; real-tmux when it has three or more failures, a failed rerun, or one or two failures with retries off or a caller reporter.

The real-tmux tier runs only when the main tier is `absent`, `passed` or `retried`. The step passes exactly when no tier is `failed`. Recorded retries are the main tier's in report order, then the real-tmux tier's, and exist only on a pass. A failed step names every attempted rerun in its message and records nothing.

## Acceptance oracles

### Table MB: the main tier's outcome

Inputs: `off` (`--no-retry` or the env), `ci`, `full`, `own` (the runner owns its reports), `cmpl` (D3, first attempt), `F` (failed files), `mb` (a merge-base exists), `chg` (a failed file is changed), and the reruns' outcomes (Table OR).

| id | main | off | ci | full | own | cmpl | F | mb | chg | reruns | outcome | attempted |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| MB0 | none scheduled | * | * | * | * | * | * | * | * | * | absent | none |
| MB1 | pass | * | * | * | * | * | 0 | * | * | * | passed | none |
| MB2 | fail | no | no | yes | yes | yes | 1 | yes | no | pass | retried(1), with its failed tests | that file |
| MB3 | fail | no | no | yes | yes | yes | 2 | yes | no | both pass | retried(2), in report order | both |
| MB4 | fail | no | no | yes | yes | yes | 1–2 | yes | no | any fail | failed, naming each still-failing file with both attempts' failures | every failed file |
| MB5 | fail | no | no | yes | yes | yes | ≥3 | * | * | * | failed: cap, naming the files | none |
| MB6 | fail | no | no | yes | yes | yes | 1–2 | yes | yes | * | failed: changed, naming each changed file | none |
| MB7 | fail | no | no | yes | yes | yes | 1–2 | no | * | * | failed: no merge-base | none |
| MB8 | fail | no | no | yes | yes | no | * | * | * | * | failed: incomplete, naming the first failing C-x | none |
| MB9 | fail | yes | * | * | * | * | * | * | * | * | failed: retries off | none |
| MB10 | fail | no | yes | * | * | * | * | * | * | * | failed: CI | none |
| MB11 | fail | no | no | no | * | * | * | * | * | * | failed: not a full run | none |
| MB12 | fail | no | no | yes | no | * | * | * | * | * | failed: caller reporter | none |
| MB13 | fail | no | no | yes | yes | yes | 1–2 | yes | no | signal during a rerun | interrupted: exit 130 or 143, no record | the files up to the signal |

Unreachable combinations:
- `pass` with `F` ≥ 1.
- `cmpl` = yes with `F` = 0, because C-h requires a failed case.
- `F` is a don't-care where `cmpl` = no.

Completeness: every combination matches exactly one row. No main files gives MB0; pass gives MB1. On a fail, the first false guard in D2's order picks the row: off → MB9, ci → MB10, not full → MB11, not own → MB12, not cmpl → MB8, `F` ≥ 3 → MB5, no mb → MB7, chg → MB6. With every guard holding, the reruns pick MB2, MB3, MB4 or MB13.

**Base RT1 fixtures.** These are in `runPlanRetry.test.ts`. Their main batch throws with no summary or report.
- The rows with retries on become MB8. They assert the diagnostic `incomplete: C-b` (no summary), and keep their outcome: fail, no rerun, no real-tmux.
- The rows with retries off become MB9. They assert `retries off`.
- They are re-titled `MB8 (was RT1): …` and `MB9 (was RT1): …`.

### Table OC: the first attempt (D3, role = first)

Scheduled files are A and B unless the row says otherwise.

| id | exit | summary | report | complete? (first failing condition) |
|---|---|---|---|---|
| OC1 | 1 | 1 pass, 1 fail, T=2, F=2 | A1 failed, B1 passed; root tests=2, failures=1, skipped=0 | yes; failing set {A: A1} |
| OC2 | 1 | Probe 1: 2 pass, 3 fail, 1 error, T=5, F=4, with 4 scheduled | tests=4, failures=2 | no (C-c) |
| OC3 | 1 | 1 pass, 1 fail, 1 error, T=2, F=2 | as OC1 | no (C-c, the only failing condition) |
| OC4 | 1 | 1 pass, 1 fail, T=2, F=2 | only A1 failed; root tests=1, failures=1 (round-1 F2 reproduction) | no (C-e: total) |
| OC5 | 1 | 1 pass, 1 fail, T=2, F=2 | A1 failed, B1 skipped; root tests=2, failures=1, skipped=1 (round-2 advisory reproduction) | no (C-e: pass/skip) |
| OC6 | 1 | as OC1 | root failures=2, one failed case listed | no (C-e) |
| OC7 | 1 | `Ran 2 tests across 1 file.` with 2 scheduled | as OC1 | no (C-d) |
| OC8 | 1 | as OC1 | a failed case naming an unscheduled file, or with no `file` | no (C-f) |
| OC9 | 1 | 3 pass, 1 fail, T=4, F=2 | in A: A1 failed and two passed cases both titled `a4` in the same describe path; B1 passed; root tests=4, failures=1, skipped=0 (C-a to C-f hold) | no (C-g) |
| OC10 | SIGKILL, or 2 | * | * | no (C-a) |
| OC11 | 1 | no `Ran … across …` line | * | no (C-b) |
| OC12 | 1 | as OC1 | missing, empty, or cut mid-element | no (C-e) |
| OC13 | 1 | 2 pass, T=2, F=2 | A1 and B1 passed | no (C-h: no failed case) |
| OC14 | 1 | 1 pass, 1 skip, 1 todo, 1 fail, T=4, F=2 | A1 failed, A2 `<skipped/>`, A3 `<skipped message="TODO"/>`, B1 passed; skipped=2 | yes; failing set {A: A1} |

### Table OR: a rerun of file A (D3, role = rerun)

A's first attempt: A1 failed, A2 passed, A3 skipped, A4 todo.

| id | exit | rerun report (summary consistent unless stated) | counts as |
|---|---|---|---|
| OR1 | 0 | A1 pass, A2 pass, A3 skip, A4 todo | passed |
| OR2 | 0 | A2 pass, A3 skip, A4 todo, with A1 missing (round-1 F3 reproduction) | failed (C-h) |
| OR3 | 0 | missing or unreadable | failed (C-e) |
| OR4 | 0 | OR1 plus A5 pass | failed (C-h) |
| OR5 | 0 | A1 skip, A2 pass, A3 skip, A4 todo | failed (C-h) |
| OR6 | 0 | A1 pass, A2 pass, A3 pass, A4 todo (round-2 RR9) | failed (C-h) |
| OR7 | 1 | any | failed (C-a) |
| OR8 | 0 | A1 fail | failed (C-h: a failed case) |
| OR9 | 0 | OR1, with the summary reporting 1 error | failed (C-c) |
| OR10 | 0 | OR1 with A1 twice, both passed; summary 3 pass, 1 skip, 1 todo, T=5, F=1, matching the report (round-2 F3 duplicate reproduction) | failed (C-h, the only failing condition) |
| OR11 | 0 | OR1, with the summary saying `across 2 files` | failed (C-d) |

### Table EV: the check's evidence (D5)

| id | input | check outcome |
|---|---|---|
| EV1 | valid manifest, no rerun entries, every report present | records; no retries |
| EV2 | manifest lists a main rerun of A, then a real-tmux rerun of T; all reports present | records `[{main, A, [A1]}, {real-tmux, T, <T's first failures>}]` |
| EV3 | manifest missing after a passing step (round-2 F1 reproduction) | no record, exit 1, "manifest missing" |
| EV4 | manifest unreadable (`EACCES`, or a directory at the path) or malformed: a rerun entry with no `tier`, `tier: 'other'`, or no `file`; two entries for one tier and file; two entries for one report | no record, exit 1 |
| EV5 | a `*-rerun-*.junit.xml` on disk whose entry and report name were stripped from an otherwise valid manifest (round-2 advisory orphan) | no record, exit 1, naming the unplanned report |
| EV6 | manifest lists a rerun whose own report is missing | no record, exit 1 |
| EV7 | manifest lists a main rerun of A, and the replaced main report has no failed case in A (round-2 empty-failures reproduction) | no record, exit 1 |
| EV8 | the main-batch report is missing | no record, exit 1 |
| EV9 | stub test step with manifest `{"reports":[]}` | records; no list, no retries |
| EV10 | runner with a caller's `--reporter-outfile`: manifest `{"reports":[]}`, and a file fails | the runner reruns nothing; the step fails |
| EV11 | check without a report directory (the `junit: null` seam) and a file fails | steps get `KAWAI_TEST_NO_RETRY=1`; nothing is rerun |
| EV12 | a main entry's rerun report holds a failed case in its `file`, or cases that differ from the replaced report's for that file | no record, exit 1 |
| EV13 | a main rerun of A appended at manifest index 9 (report `…-9-…`), then a real-tmux rerun of T at index 10 (report `…-10-…`), so lexicographic order would put T first | records A (`main`) then T (`real-tmux`), in append order |
| EV14 | the main batch's first report fails A and B; the manifest lists only A's main rerun, and A's rerun reconciles (round-4 F12 reproduction) | no record, exit 1, naming B as a failed main file with no rerun |
| RTU1 | a real-tmux file T exits nonzero with no readable first report, then its rerun exits 0 with a report holding no test case (zero tests); no main rerun | records `{real-tmux, T, []}` (unknown), T taken from the entry's `file`; no test list, as today |
| RTU2 | main file A fails completely and passes its exact rerun; then real-tmux T behaves as RTU1 (round-3 F4 reproduction) | pass; records `[{main, A, [A1]}, {real-tmux, T, []}]`; no test list |

### Table CT: the tiers composed (D10)

k and j each range over {1, 2}, so tests enumerate 1+1, 1+2, 2+1 and 2+2.

| id | main | real-tmux | step | recorded |
|---|---|---|---|---|
| CT1 | absent | absent | pass | none |
| CT2 | absent | passed | pass | none |
| CT3 | absent | retried(j) (nightly shape) | pass | j `real-tmux` |
| CT4 | absent | failed | fail | none |
| CT5 | passed | absent | pass | none |
| CT6 | passed | passed | pass | none |
| CT7 | passed | retried(j) | pass | j `real-tmux` |
| CT8 | passed | failed | fail | none |
| CT9 | retried(k) | absent | pass | k `main` |
| CT10 | retried(k) | passed | pass | k `main` |
| CT11 | retried(k) | retried(j) | pass | k `main`, then j `real-tmux`, in append order; a reportless real-tmux retry records `[]` and drops the test list (RTU2) |
| CT12 | retried(k) | failed: ≥3, a failed rerun, or off/caller with 1–2 failures | fail; attempted k main plus any real-tmux reruns | none |
| CT13 | failed | not run | fail | none |
| CT14 | any state but failed | a signal during any rerun | exit 130 or 143 | none |

### Table TM: the timings record (D6)

The real-tmux tier is absent in every row (none selected), so the main-tier outcome is the step's outcome.

| id | state | published | main tier | step |
|---|---|---|---|---|
| TM1 | the main batch passes on its first attempt | as today | passed | pass |
| TM2 | a retried run with a fresh snapshot | the snapshot, with first-attempt durations for every file and no rerun duration; one new kept snapshot | retried(1) | pass |
| TM3 | a retried run whose snapshot is missing or does not parse | nothing; the record and kept snapshots byte-identical | retried(1) | pass |
| TM4 | a retried run whose snapshot is byte-identical to its seed, or older than the spawn | nothing; byte-identical | retried(1) | pass |
| TM5 | a main-batch rerun fails | nothing; byte-identical | failed | **fail** |
| TM6 | explicit files or a `-t` filter, with one main file failing | never | failed (MB11) | fail |

### Table RC: record, plan, merge and visibility

| id | input | observable outcome |
|---|---|---|
| RC1 | a check passes after one main retry of A | `retries: [{file: A, failures: [A1], tier: 'main'}]`; the test list as in the spec's "test list after a retry" |
| RC2 | a stored retry has no tier | reads as `real-tmux` |
| RC3 | a stored record whose `retries` is not a list, or has an entry with `tier: 'other'` or a non-string failure, written directly to the records directory | no pass: the check prints the unreadable line and runs every step; pre-push finds no pass; the fact reads `warn` with the note |
| RC4 | a fresh pass with retries | one `check: retried …` line per retry; `unknown` for RTU1's `[]` |
| RC5 | a reused pass with retries | the same lines, and no step runs |
| RC6 | the fact on a matching record with two retries | `pass`, with a note naming both files and their tiers; `verify-result` exits 0 when the other facts are green |
| RC7 | pre-push on a tree with a readable pass that has a `main` retry | accepted |
| RC8 | two main reruns replacing the same report, for different files | valid; the merge replaces both files' entries |
| RC9 | a main replacement while another file's failure remains | no list, then EV14 |

### Table NR: reuse under `--no-retry` and CI (D7)

| id | request | recorded pass | outcome |
|---|---|---|---|
| NR1 | `--no-retry` | has retries | runs every step; a pass replaces the record with one without retries |
| NR2 | `--no-retry` | no retries | reuse |
| NR3 | `--no-retry --full-properties` | `full`, no retries | reuse |
| NR4 | `--no-retry --full-properties` | `full`, with retries | runs every step |
| NR5 | default | has retries | reuse, printing the retry lines |
| NR6 | default, with `CI=true` and one complete unchanged main failure | none | no rerun, no record, exit non-zero |

### Property P1: attempted versus recorded retries

- **Seam.** `runBatchesAndPublish`, with injected `runCommand`, outcome-function results, rerun results and eligibility facts. It records every command issued.
- **Generator.** An inline 32-bit LCG with fixed seed `0x5EED7A1B` and no new dependency. Each case draws:
  - the main tier as absent or with 0–4 failed files, with 1–3 failures each;
  - per-file changed flags;
  - whether a merge-base exists;
  - the `off`, `ci`, `full` and `own` flags;
  - completeness: yes, or one OC failure;
  - per-rerun outcomes from OR;
  - the real-tmux tier as absent or with 0–3 failures, plus rerun outcomes.
- **Cases.** 400 are declared, looped to `propertyCases(400)`.
- **Properties:**
  - **(a)** at most one rerun per file, and at most two per tier;
  - **(b)** the step passes exactly when the CT model, built from MB, OR and the RT rows, says so;
  - **(c)** on a pass, the returned retries equal the attempted reruns, as (tier, file, first failures), main before real-tmux, and no `main` entry has empty failures;
  - **(d)** on a failure, nothing is returned and the message names every attempted rerun;
  - **(e)** with `off`, no rerun is issued;
  - **(f)** with `ci`, not `full`, not `own`, or not complete, no main rerun is issued.

### Production composition rows

Per oracle hazard M1, these rows exercise the production composition.

**PC1** runs `bun <repo>/scripts/test-runner.ts --skip-real-tmux` with no file arguments, in a disposable git repository set up like `realTmuxRetry.integration.test.ts`: the preload is copied, a local `origin/master` ref sits at the base commit, and `CI` is unset. Real `bun test` children run. It asserts:
- (a) MB2: exit 0; the flaky file ran twice; with `KAWAI_TEST_JUNIT_DIR` set, the manifest lists its main rerun entry.
- (b) MB6: with the flaky file modified in the working tree, exit non-zero and no second run.
- (c) MB8: a file that throws at load beside the flaky file gives exit non-zero, no rerun, and a diagnostic naming `C-c`. Removing C-c makes the diagnostic name `C-e` instead, so this row kills that mutant.

**PC2** runs the real `bun <repo>/scripts/check.ts`. Its cwd is a disposable repository whose `package.json` has `lint` and `typecheck` set to `true` and `test` set to `bun <repo>/scripts/test-runner.ts`, in the controlled environment of PC1. It asserts:
- (a) RC1 and RC4: the fresh output has the `check: retried main …` line, and the record has tier `main` and failures `[A1]`.
- (b) RC5: a second invocation reports the recorded pass with the same line and runs no step.
- (c) NR1: with `--no-retry`, every step runs, the flaky first attempt fails with no rerun, the exit is non-zero, and the record is removed.
- (d) NR6: with `CI=true` in a fresh repository, no rerun, no record, and a non-zero exit.
- (e) With `--full-properties`, a fixture test declares 60 cases, runs 15 when `KAWAI_FULL_PROPERTIES` is unset, and fails case 40 on every run. The main batch and the rerun both fail on case 40, and no record is written. Without the flag the check passes with profile `reduced`.

## Risks / Trade-offs

- [Residual risk, named by the spec verification: a branch-caused flaky or parallel-only failure in an *unchanged* test that imports changed code can certify locally after an alone rerun] → The diff guard sees only the test file itself. The retry is recorded, printed and noted. CI never retries the main batch, so the PR's CI still fails on a parallel-only or deterministic failure.
- [A genuinely flaky test passes on its rerun] → It gets the same visibility, and CI runs without retries.
- [Fail-closed costs on the evidence class] → An error between tests (the codexStopOrder case with its unhandled error) and duplicate titles in a failed file both make a failure incomplete, so neither is retried.
- [Bun changes its summary or JUnit conventions] → Completeness then fails to reconcile, and the run fails as today. Task 1.1 pins both probes as fixture tests, so a Bun upgrade shows the change.
- [A real-tmux retry with `failures: []`] → It means unknown. This is today's semantics, kept by the Lead's decision. It prints as `unknown`.
- [Teeing child output] → Only the last 64 KiB per stream is kept. The terminal output is unchanged.
- [A full-profile rerun costs up to about 6 minutes] → Small against an hour-long full rerun.
- [A stale local `origin/master` ref] → More files read as changed, which fails closed.

## Migration Plan

1. Tasks 1–2: the outcome function, reports, the retry, the manifest evidence and timings, with Tables MB, OC, OR, CT, TM and P1. The RT1 rows are re-titled.
2. Task 3: the check's evidence, the record, the CLI, reuse and the result fact, with Tables EV, RC and NR, plus the stub-manifest fixture updates.
3. Task 4: PC1, PC2 and the docs.

Records written before this change stay readable (RC2). A stored record with malformed retries was already unreadable as to its retries. It now counts as no pass, and the next check reruns.

Rollback is a revert. Retry entries with a tier stay readable by the old parser.

## Implementation contract

### Acceptance
- A1: The main tier follows Table MB, and the tiers compose per Table CT (MB0–MB13, CT1–CT14).
- A2: The outcome function decides completeness and rerun success per Tables OC and OR (OC1–OC14, OR1–OR11).
- A3: The check takes retries only from the manifest and the reports it plans, and fails closed per Table EV (EV1–EV14, RTU1, RTU2). A stored record with malformed retries is no pass (RC3).
- A4: The record, the merge, the check CLI's retry lines and the result fact follow Table RC (RC1–RC9).
- A5: Reuse under `--no-retry` and CI follows Table NR (NR1–NR6).
- A6: Timings follow Table TM (TM1–TM6), and "Slowest files start first" holds as modified.
- A7: The delta spec's scenarios hold, each with an `@covers` test.

### Invariants
- I1: Every retry of a passing run is recorded with its tier. A `main` retry always lists its first-attempt failed tests. Missing, orphaned or inconsistent evidence never yields a pass (P1 c, EV3–EV8, EV12, EV14). A retry's file always comes from its manifest entry (RTU1, EV13).
- I2: `--no-retry` (and `KAWAI_TEST_NO_RETRY=1`) turns every retry off. `bun run check --no-retry` reuses no retried pass (MB9, NR1, P1 e).
- I3: The content key, record pruning, the nightly workflow and CI workflows are unchanged. The real-tmux cap and its exit-code rule are unchanged; only a caller's reporter now turns that tier's retry off. Pre-push accepts any readable pass.
- I4: Under `CI=true`, explicit files, a test-name filter or a caller's reporter, a main-batch failure fails without a rerun.

### Scope
- scripts/runPlan.ts
- scripts/test-runner.ts
- scripts/planBatches.ts
- scripts/lib/retryWiring.ts
- scripts/lib/realTmuxRetries.ts
- scripts/lib/junitReports.ts
- scripts/lib/realTmuxSelection.ts
- scripts/lib/checkRun.ts
- scripts/lib/treeRecord.ts
- scripts/lib/bunSummary.ts
- scripts/lib/attemptOutcome.ts
- scripts/check.ts
- scripts/__tests__/**
- src/server/checks/checkRecords.ts
- src/server/verification/resultChecks.ts
- src/server/__tests__/**
- AGENTS.md
- openspec/changes/test-runner-main-batch-retry/**

### Verification
- V1: Table-driven tests of MB, OC, OR, EV, CT, TM, RC and NR, with the rows committed verbatim.
- V2: P1 runs 400 declared cases from seed `0x5EED7A1B` through `propertyCases`.
- V3: PC1 (a–c) and PC2 (a–e) run the real runner and the real check CLI in disposable repositories.
- V4: Each named mutant fails at least one row:
  - the cap removed (MB5);
  - the diff guard removed (MB6, PC1 b);
  - the `CI` guard removed (MB10, PC2 d);
  - C-c removed (OC3, PC1 c);
  - the C-e total removed (OC4);
  - the C-e pass/skip reconciliation removed (OC5);
  - C-g removed (OC9);
  - retry identity taken from test-case attribution instead of the entry (RTU1);
  - manifest entries sorted instead of kept in append order (EV13);
  - the reportless exemption extended to main entries, or (e) applied to real-tmux entries (EV6, RTU2);
  - the C-h one-to-one comparison removed (OR2, OR4, OR6);
  - a missing manifest read as empty (EV3);
  - the orphan check removed (EV5);
  - the empty-main-failures check removed (EV7);
  - the every-failed-main-file check (f) removed (EV14);
  - the freshness test removed (TM4);
  - retry lines dropped from `check.ts` (PC2 a, b);
  - `--no-retry` forwarding dropped (PC2 c);
  - `--no-retry` allowed to reuse a retried pass (NR1).
- V5: `openspec validate test-runner-main-batch-retry --strict` passes, and `bun run check` passes on the clean committed head.

### Excluded
- X1: Per-test timeout changes, and edits to test files other than the runner's, the check's and the records' own tests and fixtures.
- X2: A structured retries field in `ResultCheckFacts`, or any client change.
- X3: Changes to real-tmux retry certification other than the caller-reporter rule, and changes to the nightly or CI workflows.
- X4: Fetching `origin` to compute the merge-base.
