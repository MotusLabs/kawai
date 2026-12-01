# Design

## Context

See proposal.md for the motivation and the evidence.

Current behaviour (master a1bd41fc):
- **Batches.** `scripts/test-runner.ts` runs one `bun test --parallel=N` main batch, then each selected real-tmux file in its own process. On a main-batch failure, `runBatchesAndPublish` (`scripts/runPlan.ts`) throws, so the run stops before any real-tmux file and before the timings record is published. A failed real-tmux file is collected instead. After the last one, one or two failed files rerun once each, alone (`MAX_REAL_TMUX_RETRIES = 2`). `--no-retry` turns this off (check-time-optimization D2). The child's stdio is inherited, so the runner never reads the child's output.
- **Reports.**
  - Under a full check (`KAWAI_TEST_JUNIT_DIR`), every batch writes a JUnit report into the check's directory. The manifest `planned.json` lists them, and a real-tmux rerun's report `replaces` the first attempt's whole report in the test-list merge.
  - Outside a check, only real-tmux batches write a report, into a private directory.
  - A caller's own `--reporter-outfile` suppresses the runner's reports. Real-tmux retries still run then, and their record is lost.
- **The base path from retries to record.**
  - The runner writes `real-tmux-retries.json` only when a retry happened.
  - `readRetriesRecord` (`scripts/lib/realTmuxRetries.ts:19–29`) returns `[]` on any read error, including a missing file *and* an fs error such as `EACCES` or `EISDIR`. It returns `null` only for readable content that is not valid.
  - `checkRun` (`:246–255`) logs `null` and records the pass without retries.
  - So in the base, a lost or unreadable sidecar silently yields a pass that names no retry, and malformed content yields a logged one.
- **Reading retries back.** Nothing prints a record's retries. The recorded-pass fact (`readRecorded` in `src/server/verification/resultChecks.ts`, shared by Kawai and `scripts/verify-result.ts`) has a note only on `warn`. `readRecord` reads a malformed `retries` field as none.
- **The merge-base.** The real-tmux selection (`scripts/lib/realTmuxSelection.ts`) already computes the working tree's merge-base with the local `origin/master` ref, without fetching.
- **Other runners.**
  - The nightly workflow passes real-tmux files as explicit arguments.
  - CI's `test:ci` is `--skip-real-tmux` under `CI=true`.
  - The agent-runtime release runs `bun run check --full-properties --no-retry`.
  - The pre-commit hook runs explicit files for affected tests, and `bun run check` for its full-check escapes: a selection error, a D2 escape path such as the runner itself, or a message-only amend with no recorded pass.

Bun 1.4.5 facts, probed in a scratch directory outside the repository with `bun test --parallel=2 --timings=<seeded snapshot> --update-timings --reporter=junit`. The scratch held four files: one failing test; a late async throw; zero tests; a throw at load. Results:
- **JUnit report.** The file that throws at load and the zero-test file are absent from the report. The load error is not in it at all: the root has `failures="2"` while the console summary says `3 fail`, `1 error`, `Ran 5 tests across 4 files`. The late async throw was attributed to the next test of its own file.
- **Exit code.** It was 1.
- **Snapshot.** `--update-timings` rewrote the seeded snapshot after the failed batch, adding every scheduled file and keeping a stale seed key.

So the JUnit report alone cannot show that a failure is fully accounted for.

## Goals / Non-Goals

**Goals:**
- A load-induced failure of one or two unchanged main-batch files no longer costs a whole new full check.
- No retry is ever invisible. A pass records every retry, and a check whose retry evidence is missing, partial or unreadable records nothing.
- A retry certifies only a fully accounted failure. The rerun must have run, and passed, every test the file ran the first time.
- A branch cannot certify its own changed test file through a retry.

**Non-Goals:**
- Changing the real-tmux retry's cap or rules. The only change on that side is that a caller's own reporter now turns off every retry (D6).
- Making individual tests load-tolerant. Per-test fixes continue where a test is near its limit even alone.
- Rerunning single tests instead of files.
- A structured retries field in `ResultCheckFacts` or the client (D8 uses the note).

## Decisions

### D1. Cap: two main-batch files per run, separate from the real-tmux cap

When a complete main-batch failure names three or more files, nothing is rerun and the step fails. The real-tmux cap stays at two. The caps are independent: one pass retries at most four files (CT6), all of them recorded.

Evidence: in every load miss since 2026-11-30, one or two files failed. Relay 864cc7f2 lost two: `prePush.integration` and `codexTransport`.

Alternatives:
- One file. Rejected: Relay's miss would still have cost an hour.
- Three or more, or a percentage. Rejected: a broken helper that fails three files would pass on its reruns whenever its failure is timing-dependent.
- One cap shared by both tiers. Rejected: the tiers fail for different reasons, and a main retry would use up the real-tmux one.
- No cap. Rejected: it removes the signal that separates contention from breakage.

### D2. Eligibility: guards in a fixed order, all or nothing

A failed main batch is retried only when every guard holds. The first guard that fails decides the message and the MB row:
1. Retries are on: no `--no-retry`.
2. `CI` is not `true`.
3. The run is full: no explicit test files and no `-t` or `--test-name-pattern`. `--skip-slow` and `--skip-real-tmux` runs are still full.
4. The runner owns the main batch's report: no caller `--reporter-outfile` and no `--reporter=junit`.
5. The failure is complete (D4).
6. It names at most two failed files (D1).
7. A merge-base with `origin/master` exists.
8. No failed file differs from that merge-base in the working tree, using the same diff the real-tmux selection uses. An untracked file counts as changed.

If any guard fails, no file is rerun, not even an eligible one beside it. Any failing test makes its file eligible: assertions, wall-clock `until` deadlines and the 20 s runner timeout all count. An unhandled error between tests makes the failure incomplete (D4).

Alternatives:
- Retry only timeouts. Rejected: half the evidence is test-internal deadlines (the P4 `until`, T1, A2), which look like ordinary failures in JUnit and in Bun's output.
- A per-file opt-in such as `// @retry-on-load`. Rejected: it requires knowing the next victim in advance, the approach that did not converge.
- Rerun the eligible files and fail on the others. Rejected: the run fails anyway.
- No diff guard. Rejected: a branch could certify its own new nondeterministic test.
- Treat no merge-base as unchanged. Rejected: an unknown diff fails closed.

### D3. When a main-batch file reruns, and when its rerun passes

The reruns run right after the main batch, before any real-tmux file, one at a time, in the order the report names their files. Each rerun is `bun test --parallel=1 --timeout=20000 --preload scripts/test-preload.ts <passthrough> ./<file>`:
- `--parallel=1` keeps per-file isolation;
- it has no `--timings` flags;
- it writes its own JUnit report;
- its output is captured as in D4;
- it runs in the run's environment (`KAWAI_TEST_DB_TEMPLATE`, `CI` and `KAWAI_FULL_PROPERTIES`), so it repeats the same seeds at the same profile.

A rerun **passes** only when all of these hold:
- it exits 0;
- its report is readable and its root totals match its test cases;
- the set of test identities (file, describe path and title) it ran equals the set its file ran in the main batch's report;
- every test passed, or kept the skipped or todo status it had in the main batch.

Anything else counts as a failed rerun (Table RR): a missing report, an omitted test, an extra test, or a failed test now skipped.

Every eligible rerun runs, even after one fails. If any rerun failed, the step fails, naming each such file with both attempts' failing tests, no real-tmux file runs, and no record is written. If all pass, the main batch counts as passed, and the run continues as after a first-attempt pass (D11).

A handled signal refuses the next batch, as today (`BatchRefusedError`).

Alternatives:
- Accept a rerun on its exit code alone. Rejected: F3's reproduction shows a rerun that drops A1 and passes A2 would certify while A1 never passed.
- Rerun after the real-tmux batches. Rejected: real-tmux files must not run after an unresolved main-batch failure.
- Rerun the failed files together in parallel. Rejected: "alone" is what removes the run's own contention.
- Rerun the whole main batch. Rejected: about 45 minutes, under the same load.

### D4. A complete failure: exit code, console summary and report agree

The runner tees each `bun test` child's stdout and stderr to its own output, as now, and keeps the last 64 KiB of each. The main batch always writes a JUnit report: into the check's directory, or the private directory when there is none (guard 4 excludes a caller's reporter).

A main-batch failure is **complete** only when every one of these holds:
- **C-a.** The child exited with code 1, not by a signal and not with any other code.
- **C-b.** The kept output holds Bun's final summary: the `N pass`, `N fail` and optional `N error` lines, and `Ran T tests across F files.`
- **C-c.** The summary reports no error. An absent `N error` line with a found summary reads as 0.
- **C-d.** `F` equals the number of scheduled main-batch files.
- **C-e.** The report parses completely. Its root `failures` equals the number of `<testcase>` elements with a `<failure>` or `<error>` child, and both equal the summary's `fail` count.
- **C-f.** Every failed test case carries a `file` attribute that names a scheduled file.

If any of these fails, or cannot be read, the failure is incomplete, and no file is rerun (Table MC).

Consequence: one evidence case, the codexStopOrder slice that also left an unhandled error, would not be retried. That is accepted. An error between tests cannot be attributed to a file from Bun's report.

Alternatives:
- The JUnit report alone. Rejected: the probe shows load errors and zero-test files are absent from it, so a report naming one failure can hide an unloaded file.
- The timings snapshot as the file roster. Rejected: it shows which files ran, not whether they failed.
- Attributing an error between tests by its stack trace. Rejected: stack frames can name helpers and other files, so the attribution is not dependable.
- A Bun format change or a reporter of our own. Rejected: it is out of scope, and the summary lines are already what developers read.

### D5. Record, plan and test list

- **Record.** `RecordRetry` gains `tier?: 'main' | 'real-tmux'`. The writer always sets it. A reader takes a missing tier as `real-tmux`, since every older retry was one. Any other value makes the `retries` field malformed (D6). Old Kawai builds ignore the key.
- **Plan.** A `planned.json` rerun entry gains `file` and `tier`.
  - A real-tmux rerun replaces a whole report, as today.
  - A main rerun replaces only its file's entries in the main report. Several main entries may name the same report when their files differ.
  - Duplicate file entries, or a filed entry beside an unfiled one for the same report, make the plan malformed. The merge then writes no list, and D6 fails the check.
- **Merge.** For a main rerun, the merge drops every entry of that file from the main report and takes that file's entries from the rerun. D3's equality of identities makes this exact: the list holds every executed test once, with its final outcome. Any failure left elsewhere makes the list null, as today.

Alternatives:
- A separate `mainRetries` field. Rejected: readers would need two lists, and old readers would drop it silently.
- Keep first-attempt entries for tests the rerun did not run. Rejected: D3 makes such a rerun fail, so no exclusion is left to define, and the main requirement "Full-check records list the tests that ran" stays as written.

### D6. Retry evidence is checked against the plan

- **Writing.** On every run that planned reports into the check's directory (the manifest exists), the runner writes `retries.json` at the end of a passing run, also when no retry happened: `{"retries":[{tier,file,failures}…]}`, in run order.
- **Checking.** `runCheck` records a pass only when the file is present, readable and valid, and its `(tier, file)` pairs equal the reruns listed in `planned.json`, in count and identity.
- **Failing.** A missing file, any fs error, malformed content, a valid list that disagrees with the plan (empty, partial or extra), or an unreadable plan fails the check: no record, exit 1, and a line naming the cause (Table EV).
- **No manifest.** When no manifest exists (stub test steps, or a caller's reporter), the check records as today, without a list and without retries. A runner given a caller's reporter reruns nothing in either tier, so nothing can be hidden there.
- **Malformed records.** A record whose `retries` is present but malformed is **no pass**:
  - `readRecord` returns it with `retriesUnreadable`;
  - the check's reuse refuses it, printing `check: the recorded pass for this tree has unreadable retries; running every step`;
  - the pre-push tree lookup and the recorded-pass fact treat it as missing, and the fact's note says why.

This corrects the base behaviour described in Context. Missing evidence is no longer read as zero retries.

Alternatives:
- Treat absence as no retries, as today. Rejected: F1's reproduction, where the sidecar is removed after a planned rerun, would certify silently.
- Put the retries into the JUnit reports. Rejected: the reports are Bun's, and the manifest is already the runner's plan of record.
- Warn instead of failing on a malformed record. Rejected: a cached pass would then show no retry in `bun run check`.

### D7. Timings record: only a fresh main-batch snapshot is published

Before spawning the main batch, the runner keeps the seed bytes it copied into the snapshot, and the spawn time. After the reruns pass, it publishes the snapshot only when it is **fresh**:
- it parses;
- its mtime is at or after the spawn time;
- its bytes differ from the seed's.

Reruns carry no timings flags, so a retried file keeps its contended first-attempt duration. A non-fresh snapshot publishes nothing and adds no kept run snapshot, so the five kept for the misplaced-file report are untouched. A failed rerun publishes nothing.

Bun 1.4.5 rewrites the snapshot after a failed batch (probe), so TM2 is the normal path. TM3 and TM4 guard other Bun versions. A first-attempt pass publishes as today (TM1). The freshness test applies only to retried runs, so today's behaviour is unchanged.

"Slowest files start first" is MODIFIED to say this: a full run whose main batch passed, first time or after reruns, records durations from the main batch, and a retried run with a stale snapshot records nothing.

Alternatives:
- Publish whenever the snapshot parses. Rejected: F4's reproduction, an untouched seed, would duplicate stale data and push a genuine sample out of the kept five.
- Never publish after a retry. Rejected: on this host most passes would retry, and the record would go stale.
- Write the rerun's alone-duration. Rejected: it understates the file under contention.

### D8. Certificate, visibility and `--no-retry`

The certificate stays the recorded pass. The content key does not change. A readable pass is accepted by pre-push whatever its retries.

A pass now means: every executed test passed on its file's last attempt; at most two files per tier were rerun once, alone, each after a complete failure, with the identical test set; and each retry is recorded with its first-attempt failures.

Visibility:
- **The check CLI.** On a fresh pass and on a reused one, `scripts/check.ts` prints one line per retry after the step lines:

  ```
  check: retried <tier> <file> — first attempt: <failures or "no failing test named">
  ```
- **The result fact.** It stays `pass`, with the note `passed after retrying <n> file(s): <file> (<tier>), …`, capped by the existing name cap. Kawai and `verify-result` share `readRecorded`.

`--no-retry`:
- `bun run check --no-retry` forwards the flag to the runner. It reuses only a recorded pass **without** retries, the way `--full-properties` reuses only a `full` or unknown profile.
- A pass with retries makes it run every step. Its pass replaces the record with a retry-free one, and a failure removes the record, as every failed check already does.
- The default request reuses any readable pass.
- Under `CI=true`, the check's unit step reruns no main-batch file (D2 guard 2), and so records nothing after a main-batch failure.

Alternatives:
- `warn` for any pass with retries. Rejected: `verify-result` would exit 1 and send writers back to the hour-long rerun.
- Let `--no-retry` reuse any pass. Rejected: whoever asks for a retry-free certificate would get a retried one.
- A structured `retries` fact. Deferred: it changes a versioned shared type and the client.

### D9. CI, `--full-properties`, nightly and pre-commit entry points

- **`CI=true`.** No main-batch retry. CI is the flake detector, and it keeps no record to carry a retry.
- **`--full-properties`.** Retries stay on. A rerun uses the same full profile, so a deterministic failure beyond the reduced prefix fails both attempts and certifies nothing (PC2 row e).
- **Nightly.** Unchanged. It passes only real-tmux files, as explicit arguments.
- **Pre-commit.** The affected-test pass runs explicit files, so guard 3 gives it no main-batch retry. Its full-check escapes all run `bun run check` and get the retry like any check:
  - a selection error;
  - a D2 escape path, including a commit that edits the runner itself;
  - a message-only amend whose index tree has no recorded pass.

  A commit that changes the runner is therefore checked by the runner it changes, as today.
- **Pre-push.** The push hook's fallback `bun run check` on a clean HEAD gets the retry too.

Alternatives:
- Retry under CI. Rejected: it removes the one place where flakiness fails visibly.
- Turn retries off under `--full-properties`. Rejected: full-profile misses cost the most.
- Turn retries off for the pre-commit escapes. Rejected: they are full checks, and a different certificate meaning per entry point would surprise readers.

### D10. One switch

`--no-retry` turns off both tiers, on the runner and through `bun run check`.

Alternative: a separate `--no-main-retry`. Rejected: the contract's I2 asks for one switch.

### D11. The tiers compose: the main outcome first, real-tmux after it

The main tier produces one outcome:
- `passed` on the first attempt;
- `passed-after-reruns`, with its retried files;
- `failed-no-rerun`, with the guard that failed;
- `failed-after-reruns`, with each attempted file.

Real-tmux batches run only after `passed` or `passed-after-reruns`. Their outcome follows the RT rows: absent when none is selected or the tier is skipped, otherwise passed, passed after reruns, or failed. A failure is three or more files, or a failed rerun.

- The step passes only when the main tier passed and the real-tmux tier passed or is absent.
- **Recorded** retries are the main retries followed by the real-tmux retries, and exist only on a passing step.
- **Attempted** reruns on a failing step are named in its error message and recorded nowhere, since no record is written.

Table CT gives the composition.

## Acceptance oracles

### Table MB: the main tier's outcome

Inputs:
- `off`: `--no-retry`;
- `ci`: `CI=true`;
- `full`;
- `own`: the runner owns the report;
- `cmpl`: complete (Table MC);
- `F`: failed files;
- `mb`: a merge-base exists;
- `chg`: some failed file is changed;
- `reruns`: their outcomes (Table RR).

Output: the main outcome and the attempted reruns.

| id | main | off | ci | full | own | cmpl | F | mb | chg | reruns | outcome | attempted |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| MB1 | pass | * | * | * | * | * | 0 | * | * | * | passed | none |
| MB2 | fail | no | no | yes | yes | yes | 1 | yes | no | pass | passed-after-reruns: that file, with its first-attempt failures | that file |
| MB3 | fail | no | no | yes | yes | yes | 2 | yes | no | both pass | passed-after-reruns: both files, in report order | both |
| MB4 | fail | no | no | yes | yes | yes | 1–2 | yes | no | any fail | failed-after-reruns, naming each still-failing file with both attempts' failures | every failed file |
| MB5 | fail | no | no | yes | yes | yes | ≥3 | * | * | * | failed-no-rerun: the cap, naming the files | none |
| MB6 | fail | no | no | yes | yes | yes | 1–2 | yes | yes | * | failed-no-rerun: changed, naming each changed file | none |
| MB7 | fail | no | no | yes | yes | yes | 1–2 | no | * | * | failed-no-rerun: no merge-base | none |
| MB8 | fail | no | no | yes | yes | no | * | * | * | * | failed-no-rerun: incomplete, naming the failed C-x condition | none |
| MB9 | fail | yes | * | * | * | * | * | * | * | * | failed-no-rerun: retries off | none |
| MB10 | fail | no | yes | * | * | * | * | * | * | * | failed-no-rerun: CI | none |
| MB11 | fail | no | no | no | * | * | * | * | * | * | failed-no-rerun: not a full run | none |
| MB12 | fail | no | no | yes | no | * | * | * | * | * | failed-no-rerun: caller reporter | none |
| MB13 | fail | no | no | yes | yes | yes | 1–2 | yes | no | signal during a rerun | interrupted: exit 130 or 143, no record | the files up to the signal |

Unreachable rows:
- `main` = pass with `F` ≥ 1 (a passing batch names no failure).
- `cmpl` = yes with `F` = 0 (C-e and C-a need at least one failed case).
- `F` is a don't-care wherever `cmpl` = no, because an incomplete failure has no trusted file set.

Completeness: every combination matches exactly one row. `main` = pass gives MB1. For `main` = fail, the first false guard in D2's order picks the row: off → MB9, ci → MB10, not full → MB11, not own → MB12, not cmpl → MB8, `F` ≥ 3 → MB5, no mb → MB7, chg → MB6. With every guard true, the reruns pick MB2, MB3, MB4 or MB13.

The existing `runPlanRetry.test.ts` RT1 rows give the main batch a failure with no completeness evidence (`failingTests` returns real-tmux names), so under this change they are MB8 instances and keep their meaning: fail, no rerun, no real-tmux. Their titles become `MB8 (was RT1): …`.

### Table MC: completeness of a main-batch failure (D4)

| id | input | complete? |
|---|---|---|
| MC1 | exit 1; summary `2 fail`, no error, `across 40 files` with 40 scheduled; report root `failures="2"` with two failed cases in one scheduled file | yes, naming that file |
| MC2 | one file throws at load and another fails one test (the probe's shape: summary `2 fail, 1 error`, report root `failures="1"`) | no (C-c, C-e) |
| MC3 | summary reports `1 error` beside one named failure | no (C-c) |
| MC4 | report names one failed case and the summary says `2 fail` | no (C-e) |
| MC5 | report root `failures="2"` and one failed case listed | no (C-e) |
| MC6 | `across 39 files` with 40 scheduled | no (C-d) |
| MC7 | a failed case's `file` names an unscheduled file, or has no `file` | no (C-f) |
| MC8 | the child ended by SIGKILL, or exited 2 | no (C-a) |
| MC9 | no `Ran … across … files.` line in the kept output | no (C-b) |
| MC10 | report missing, empty, or cut mid-element | no (C-e) |

### Table RR: when a main-batch rerun passes (D3)

The main batch ran A1 (failed) and A2 (passed) in file A, and A3 (skipped).

| id | rerun exit | rerun report | counts as |
|---|---|---|---|
| RR1 | 0 | A1 pass, A2 pass, A3 skip | passed |
| RR2 | 0 | A2 pass, A3 skip (A1 missing) | failed |
| RR3 | 0 | missing or unreadable | failed |
| RR4 | 0 | A1, A2 and A3 as in RR1, plus A4 pass | failed |
| RR5 | 0 | A1 skip, A2 pass, A3 skip | failed |
| RR6 | 1 | any | failed |
| RR7 | 0 | A1 fail (report disagrees with exit) | failed |
| RR8 | 0 | root totals disagree with its cases | failed |
| RR9 | 0 | A1 pass, A2 pass, A3 pass (was skipped) | failed |

### Table CT: the tiers composed (D11)

| id | main outcome | real-tmux | step | recorded retries | attempted reruns |
|---|---|---|---|---|---|
| CT1 | passed | absent, or none failed | pass | none | none |
| CT2 | passed | 1–2 failed, reruns pass | pass | real-tmux entries | the real-tmux files |
| CT3 | passed-after-reruns (k = 1–2) | absent | pass | k `main` entries | k main |
| CT4 | passed-after-reruns (k) | none failed | pass | k `main` entries | k main |
| CT5 | passed-after-reruns (2) | 2 failed, reruns pass | pass | 4 entries: 2 `main`, then 2 `real-tmux` | 4 |
| CT6 | passed-after-reruns (k) | 1–2 failed, a rerun fails | fail, no record | none | k main and the real-tmux files |
| CT7 | passed-after-reruns (2) | ≥3 failed | fail, no record | none | 2 main, 0 real-tmux |
| CT8 | passed | ≥3 failed, or a rerun fails | fail, no record (RT4 and RT5) | none | as RT |
| CT9 | failed-no-rerun or failed-after-reruns | not run | fail, no record | none | as MB |
| CT10 | any | `--no-retry` | per MB9 and RT6 | none | none |

### Table TM: the timings record (D7)

| id | state | published |
|---|---|---|
| TM1 | the main batch passes on its first attempt | as today |
| TM2 | a retried run whose snapshot is fresh (parses, mtime ≥ spawn, bytes ≠ seed) | the snapshot, holding first-attempt durations for every file and no rerun duration; one new kept run snapshot |
| TM3 | a retried run whose snapshot is missing or does not parse | nothing; record and kept snapshots byte-identical; step passes |
| TM4 | a retried run whose snapshot is byte-identical to its seed, or older than the spawn | nothing; record and kept snapshots byte-identical; step passes |
| TM5 | a rerun fails | nothing; record and kept snapshots byte-identical |
| TM6 | explicit files or a `-t` filter | never, as today |

### Table EV: retry evidence in the check (D6)

| id | manifest | retries file | check outcome |
|---|---|---|---|
| EV1 | no reruns | `{"retries":[]}` | records the pass without retries |
| EV2 | reruns r1 (main, A) and r2 (real-tmux, T) | entries for (main, A) and (real-tmux, T) | records both, with their failures |
| EV3 | lists a rerun | missing | no record, exit 1: "retry evidence is missing" |
| EV4 | any | reading fails (`EACCES`, or a directory at the path) | no record, exit 1: "retry evidence is unreadable" |
| EV5 | any | malformed JSON, or an entry with a bad tier | no record, exit 1: "retry evidence is unreadable" |
| EV6 | lists a rerun | `{"retries":[]}` | no record, exit 1: "evidence disagrees with the plan" |
| EV7 | lists r1 | entries for r1 and an unplanned file | no record, exit 1: disagrees |
| EV8 | lists r1 and r2 | an entry for r1 only | no record, exit 1: disagrees |
| EV9 | unreadable or malformed | any | no record, exit 1 |
| EV10 | absent (stub test step) | absent | records as today, without a list and without retries |
| EV11 | absent because of a caller reporter, and a file fails | — | the runner reruns nothing (MB12, and no real-tmux rerun) |

### Table RC: record, plan, merge and visibility

| id | input | observable outcome |
|---|---|---|
| RC1 | a check passes after one main retry | the record's `retries` is `[{file, failures, tier: 'main'}]`, and the test list is as in the "test list after a retry" scenario |
| RC2 | after one real-tmux retry | tier `real-tmux`, and the list is as today |
| RC3 | a stored retry has no tier | reads as `real-tmux` |
| RC4 | a stored retry has `tier: 'other'`, or `retries` is not a list | the record is no pass: the check prints the unreadable-retries line and runs every step, pre-push finds no pass, and the fact reads `warn` with the note `the record's retries are unreadable` |
| RC5 | a fresh pass with retries | one `check: retried …` line per retry |
| RC6 | a reused pass with retries | the same lines, and no step runs |
| RC7 | the fact on a matching record with two retries | `pass`, with a note naming both files and their tiers; `verify-result` exits 0 when every other fact is green |
| RC8 | pre-push on a tree whose readable pass has a `main` retry | accepted without a check |
| RC9 | a plan with two main reruns replacing the same report for different files | valid; the merge replaces both files' entries |
| RC10 | a plan with two main reruns for the same file, or a filed and an unfiled rerun of one report | malformed: no list, and the check fails (EV9) |
| RC11 | a main replacement while another file's failure remains in the main report | no list (all or nothing) |

### Table NR: reuse under `--no-retry` and CI (D8)

| id | request | recorded pass | outcome |
|---|---|---|---|
| NR1 | `--no-retry` | has retries | runs every step; a pass replaces the record with one without retries |
| NR2 | `--no-retry` | no retries | reuse |
| NR3 | `--no-retry --full-properties` | `full`, no retries | reuse |
| NR4 | `--no-retry --full-properties` | `full`, with retries | runs every step |
| NR5 | default | has retries | reuse, printing the retry lines |
| NR6 | default, `CI=true`, one complete unchanged main failure | none | no rerun, no record, exit non-zero |

### Property P1: attempted versus recorded retries

- **Seam.** `runBatchesAndPublish`, with injected `runCommand`, the main-batch completeness facts, the rerun reports, and eligibility. It records every command issued.
- **Generator.** An inline 32-bit LCG with fixed seed `0x5EED7A1B` (no new dependency). Each case draws:
  - 0–4 failed main files, each with 0–3 failures;
  - a changed flag per file;
  - merge-base presence;
  - the `off`, `ci`, `full` and `own` flags;
  - completeness (yes, or one MC failure);
  - per-rerun outcomes from the RR rows;
  - 0–3 failed real-tmux files with their rerun outcomes, or an absent tier.
- **Cases.** 400 declared, looped to `propertyCases(400)`.
- **Properties.**
  - **(a)** Each file has at most one rerun command, and each tier at most two.
  - **(b)** The step passes exactly when the reference model (tables MB, RR and CT, with today's RT rows) says it passes.
  - **(c)** On a pass, the returned retries equal the attempted reruns, as (tier, file, first failures), with main before real-tmux.
  - **(d)** On a failure, nothing is returned (it throws), and the message names every attempted rerun.
  - **(e)** With `off`, no rerun command is issued.
  - **(f)** With `ci`, not `full`, not `own` or not complete, no main rerun is issued.

### Production composition rows

Per oracle hazard M1, these rows run the real composition, not the injected seam.

**PC1** runs `bun <repo>/scripts/test-runner.ts --skip-real-tmux` with no file arguments, in a disposable git repository like `realTmuxRetry.integration.test.ts`: its preload copied, a local `origin/master` ref at the base commit, `CI` unset. The flaky test fails on its first run only, keyed by a marker in the run root. It runs real `bun test` children and asserts:
- (a) MB2: exit 0, the file ran twice, and the retries file names it with tier `main` when `KAWAI_TEST_JUNIT_DIR` is set;
- (b) MB6: the same with the flaky file modified in the working tree gives a non-zero exit and no second run;
- (c) MC2: a file that throws at load beside the flaky file gives a non-zero exit and no rerun.

**PC2** runs the real check CLI, `bun <repo>/scripts/check.ts`, with its cwd in a disposable repository. That repository's `package.json` sets `lint` and `typecheck` to `true` and `test` to `bun <repo>/scripts/test-runner.ts`, with the controlled environment of PC1. It asserts:
- (a) RC1 and RC5: the fresh output carries the `check: retried main …` line, and the record has tier `main`;
- (b) RC6: a second invocation reports the recorded pass with the same line and runs no step;
- (c) NR1 with `--no-retry`: every step runs, the flaky first attempt fails without a rerun, the exit is non-zero, and the record is gone;
- (d) NR6: with `CI=true`, a fresh repository gives no rerun, no record, and a non-zero exit;
- (e) with `--full-properties`, a fixture test declaring 60 cases that runs 15 when `KAWAI_FULL_PROPERTIES` is unset and fails case 40 on every run: the main batch and the rerun both fail on case 40 in their reports, no record is written, and without the flag the check passes with profile `reduced`.

## Risks / Trade-offs

- [Residual risk, named by the spec verification: a branch-caused flaky or parallel-only failure in an unchanged test that imports changed code can certify locally after an alone rerun] → The diff guard covers only the test file itself. The retry is recorded, printed, and noted in the result fact. CI never retries the main batch, so a parallel-only or deterministic failure still fails the PR's CI run. A repeated retry of one file is the signal to fix it.
- [A genuinely flaky test, failing for reasons unrelated to load, passes on its rerun] → Same visibility, and CI still runs without retries.
- [Unhandled errors between tests make a failure incomplete, so the codexStopOrder evidence case would not be retried] → This is accepted fail-closed behaviour. Bun cannot attribute such an error to a file.
- [Bun changes its summary lines or JUnit totals] → Completeness then fails to parse, and the run fails as today (MC9, MC10). Task 1.1 pins the probe as a fixture test so a Bun upgrade shows it.
- [Teeing the child's output] → Only the last 64 KiB of each stream is kept, and the terminal output is unchanged.
- [A full-profile rerun adds up to about 6 minutes (P4)] → That is small against an hour-long full rerun.
- [Load can make a rerun fail too] → The step fails as today, naming both attempts.
- [A stale local `origin/master` ref] → More files read as changed, which fails closed.

## Migration Plan

1. Tasks 1–2: completeness, reports, the runner retry, its evidence and timings, with tables MB, MC, RR, CT, TM and P1. The RT1 rows are re-titled to MB8.
2. Task 3: record, plan, merge, check CLI, reuse and result fact, with tables EV, RC and NR.
3. Task 4: PC1, PC2, and the docs.

Records written before this change stay readable (RC3). Rollback is a revert. Records with a tier stay readable by the old parser, and records the new code rejects as malformed were already unreadable to it.

## Implementation contract

### Acceptance
- A1: The main tier follows Table MB, and the tiers compose per Table CT. A rerun's pass follows Table RR (MB1–MB13, CT1–CT10, RR1–RR9).
- A2: A main-batch failure is retried only when complete per Table MC, judged from the exit code, the console summary and the report (MC1–MC10).
- A3: The check records a pass only with retry evidence that matches the plan. A record with unreadable retries is no pass anywhere (EV1–EV11, RC4).
- A4: The record names each retry with its tier and first-attempt failures. The test list follows D5, the check CLI prints retries on fresh and reused passes, and the result fact notes them (RC1–RC11).
- A5: Reuse under `--no-retry` and CI follows Table NR (NR1–NR6).
- A6: Timings follow Table TM (TM1–TM6), and "Slowest files start first" holds as modified.
- A7: The delta spec's scenarios hold, each with an `@covers` test.

### Invariants
- I1: Every retry of a passing run is recorded with its tier and first-attempt failures. Missing, partial or unreadable evidence never yields a pass (P1 c, EV3–EV9, RC4).
- I2: `--no-retry` turns every retry off, on the runner and through `bun run check`, and reuses no retried pass (MB9, RT6, NR1, P1 e).
- I3: The content key, record pruning, the nightly workflow and CI workflows are unchanged. The real-tmux cap and rules are unchanged, except that a caller's own reporter now turns its retry off (D6). Pre-push accepts any readable pass, whatever its retries.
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
- scripts/check.ts
- scripts/__tests__/**
- src/server/checks/checkRecords.ts
- src/server/verification/resultChecks.ts
- src/server/__tests__/**
- AGENTS.md
- openspec/changes/test-runner-main-batch-retry/**

### Verification
- V1: Table-driven tests of MB, MC, RR, CT, TM, EV, RC and NR, with the rows committed verbatim.
- V2: P1 runs 400 declared cases from seed `0x5EED7A1B` through `propertyCases`.
- V3: PC1 (a–c) and PC2 (a–e) run the real runner and the real check CLI in disposable repositories.
- V4: Each named mutant fails at least one row:
  - the cap check removed (MB5);
  - the diff guard removed (MB6, PC1 b);
  - the `CI` guard removed (MB10, PC2 d);
  - the summary's error check removed (MC2, MC3, PC1 c);
  - the identity-set comparison removed from the rerun pass (RR2);
  - a missing retries file read as none (EV3);
  - the plan comparison removed (EV6);
  - the freshness test removed (TM4);
  - retry lines dropped from `check.ts` (PC2 a, b);
  - `--no-retry` forwarding dropped (PC2 c);
  - reuse under `--no-retry` allowed for a retried pass (NR1).
- V5: `openspec validate test-runner-main-batch-retry --strict` passes, and `bun run check` passes on the clean committed head.

### Excluded
- X1: Per-test timeout changes, and edits to test files other than the runner's, check's and records' own tests.
- X2: A structured retries field in `ResultCheckFacts`, or any client change.
- X3: Changes to the real-tmux cap or rules other than D6's caller-reporter rule, to the nightly workflow, or to CI workflows.
- X4: Fetching `origin` to compute the merge-base.
