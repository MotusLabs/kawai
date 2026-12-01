# Tasks

Every table row in design.md (MB, MC, RR, CT, TM, EV, RC, NR) is committed verbatim as a table-driven test, together with the code it covers. The result maps each oracle id to a test title and a killed mutant. Each scenario of the delta spec gets an `@covers` annotation on its test.

## 1. Completeness, reports and rerun reading

- [ ] 1.1 `scripts/lib/bunSummary.ts`: parse Bun's final summary into pass, fail and error counts and the `Ran T tests across F files.` line. Return null when the summary is absent. Pin the design's probe as fixture output under Bun 1.4.5: the load error, the late async throw and the zero-test file. Verify: the probe's output parses to `2 pass`, `3 fail`, `1 error` and `5 tests across 4 files`. A missing summary is null. Mutant: read an absent `error` line as unknown instead of 0, which must fail the MC1 row.
- [ ] 1.2 `scripts/test-runner.ts`: tee each `bun test` child's stdout and stderr to the runner's own streams, keeping the last 64 KiB of each. Return them with the exit code or signal. Verify: the terminal output is byte-identical to the child's for a fixture child, and a child writing 1 MiB keeps exactly its last 64 KiB.
- [ ] 1.3 `scripts/planBatches.ts`: in a full run with no check directory, give the main batch a report in the private directory (D2 guard 4, D4). A caller's reporter still wins, and explicit-file runs plan none. Verify with `planBatches.test.ts` rows covering the four cases (private report, caller reporter, explicit files, check directory).
- [ ] 1.4 `scripts/lib/junitReports.ts`: the completeness judgement over the exit, the summary, the report and the scheduled files (C-a to C-f), and the per-file test identity sets. Commit Table MC. Verify MC1–MC10. Mutants: drop the error check (kills MC2 and MC3); drop the file-count check (kills MC6).
- [ ] 1.5 The rerun judgement in `scripts/lib/junitReports.ts`, from D3. Commit Table RR. Verify RR1–RR9. Mutant: drop the identity-set comparison (kills RR2 and RR4).

## 2. The main-batch retry in the runner

- [ ] 2.1 `scripts/runPlan.ts`: the main tier's outcome per D2, D3 and D11, the real-tmux tier after it, and the composed result. Extend `RetryWiring` with the main-batch facts: full run, `CI`, report ownership, completeness, failed files, eligibility and rerun reports. Commit tables MB and CT. Re-title the existing RT1 rows `MB8 (was RT1): …` with unchanged assertions. Verify MB1–MB13 and CT1–CT10. Mutants: drop the cap check (kills MB5); drop the diff guard (kills MB6); drop the `CI` guard (kills MB10); stop at the first failed rerun instead of running every eligible one (kills MB4).
- [ ] 2.2 `scripts/lib/realTmuxSelection.ts`: export the merge-base and the changed-path test, without fetching. `scripts/lib/retryWiring.ts` uses them for guards 7 and 8. Verify in a disposable repository: with no `origin/master`, MB7; a modified file and an untracked file each read as changed; an unchanged file is eligible.
- [ ] 2.3 `scripts/lib/retryWiring.ts` and `scripts/planBatches.ts`: the rerun command (`--parallel=1` over the one file, with the run's timeout, preload and passthrough, its own report and no `--timings` flags). Its `{report, replaces, file, tier}` plan entry is appended before the rerun starts. Verify with `planBatches.test.ts` rows on the exact command, and a plan-order test showing the entry precedes the spawn. Mutant: keep `--timings` on the rerun (kills TM2's no-rerun-duration assertion).
- [ ] 2.4 `scripts/test-runner.ts` and `scripts/runPlan.ts`: freshness and publication per D7. Commit Table TM. Verify TM1–TM6 with publish doubles that check the path they receive. TM3–TM5 assert that the record and the kept snapshots are byte-identical. Mutant: drop the freshness test (kills TM4).
- [ ] 2.5 `scripts/lib/realTmuxRetries.ts` and `scripts/test-runner.ts`: write `retries.json` on every passing run that planned the manifest, with an empty list when there was no retry, and rerun nothing in either tier when the runner has a caller's reporter (EV11). Verify EV1's runner side and EV11.
- [ ] 2.6 Property P1 in `scripts/__tests__/runPlanRetry.test.ts`: inline LCG, seed `0x5EED7A1B`, 400 declared cases through `propertyCases(400)`, with tables MB, RR and CT plus the RT rows as the model. Verify: it passes, and fails under the 2.1 mutants and under a mutant that records a rerun twice.

## 3. Evidence, record, check CLI and result facts

- [ ] 3.1 `scripts/lib/checkRun.ts`: the evidence check of D6 against `planned.json`. Commit Table EV. Verify EV1–EV10. EV4 uses a directory at the file's path, and a 000-mode file when not running as root. Mutants: read a missing file as none (kills EV3); drop the plan comparison (kills EV6).
- [ ] 3.2 `src/server/checks/checkRecords.ts` and `scripts/lib/treeRecord.ts`: the tier, with a missing tier read as `real-tmux`, and `retriesUnreadable`. A record with unreadable retries is no pass for the check's reuse and for the pre-push lookup. Verify RC3 and RC4's record and push parts, plus the existing older-record rows, unchanged.
- [ ] 3.3 `scripts/lib/junitReports.ts`: filed main reruns in the plan and the per-file replacement in the merge. Verify RC1's list shape, RC9, RC10 and RC11. Mutant: replace the whole main report for a filed rerun (kills RC1's list).
- [ ] 3.4 `scripts/check.ts` and `scripts/lib/checkRun.ts`: retry lines on fresh and reused passes; the unreadable-retries line; reuse under `--no-retry` (retry-free passes only) and its forwarding. Commit Table NR. Verify RC5, RC6, RC4's check part, and NR1–NR6 from the command's output. Mutants: allow `--no-retry` to reuse a retried pass (kills NR1); drop the retry lines (kills RC5).
- [ ] 3.5 `src/server/verification/resultChecks.ts`: the retries note on `pass`, and `warn` with the unreadable note for a record whose retries are malformed. Verify RC7 and RC4's fact part through `computeResultFacts`, and `verify-result`'s exit code for RC7. Mutant: drop the note (kills RC7).
- [ ] 3.6 Verify RC8 with the existing push-hook fixture, seeding a readable pass whose `retries` holds a `main` entry, and a second fixture whose `retries` is malformed (no pass).

## 4. Production composition and docs

- [ ] 4.1 PC1 (a–c): the real runner in a disposable repository with a local `origin/master` ref and `CI` unset, as `realTmuxRetry.integration.test.ts` does. Verify all three rows pass, and that PC1 b fails under the 2.1 diff-guard mutant and PC1 c under the 1.4 error-check mutant.
- [ ] 4.2 PC2 (a–e): the real `scripts/check.ts` CLI, run in a disposable repository whose `package.json` stubs `lint` and `typecheck` with `true` and whose `test` script is the real runner, in a controlled environment. Verify every row passes, and that PC2 a and b fail with the retry lines dropped, and PC2 c fails with `--no-retry` forwarding dropped.
- [ ] 4.3 AGENTS.md's Commands paragraph should cover the main-batch retry, its guards, completeness and cap, `--no-retry` for both tiers and its reuse rule, the retry evidence rule, the record tier, and the check's retry lines. Update the runner's header comment. Verify the `@reads` guard and the AGENTS.md-reading tests pass.
- [ ] 4.4 Add `@covers` annotations for every scenario in the delta spec. Run `bun run check` on the clean committed head, then `bun scripts/verify-result.ts --commit <head>` with the coverage map. Verify that both pass and that the result maps every row, P1, PC1 and PC2 to a test title and a killed mutant.

## Workflow follow-up

- Archive after the implementation lands. The change shares no requirement header with per-result-suite or pre-push-bun-pin, so they can be archived in any order.
- Consider a follow-up proposal for a structured retries field in `ResultCheckFacts` and the client (D8, deferred).
