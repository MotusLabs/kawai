# Tasks

Every table row in design.md (MB, TM, RC) is committed verbatim as a table-driven test, together with the code it covers. The result maps each oracle id to a test title and a killed mutant. Each scenario of the delta spec gets an `@covers` annotation on its test.

## 1. Main-batch reports and failed files

- [ ] 1.1 Probe once, under the pinned Bun, whether a failed `bun test --parallel=2 --timings=<snap> --update-timings` batch rewrites the snapshot. Record the answer, with the command and Bun version, in the task journal. Verify: the journal entry exists; no code depends on the answer (D6 covers both outcomes).
- [ ] 1.2 `scripts/planBatches.ts`: in a full run with no check directory, give the main batch a report in the private directory (D4). A caller's own reporter still wins, and explicit-file runs plan none. Verify with `planBatches.test.ts` rows: full run without the check directory → a private main report; with a caller reporter → none; explicit files → none; the check directory → today's report, unchanged.
- [ ] 1.3 `scripts/lib/junitReports.ts`: a per-file failure reader that returns `{ file, failures }[]` in report order, or null when the report is unreadable or any failure lacks a file. Verify with fixture reports: two failing files; a suite-level error with a file; a failure without a file (null); a missing file (null). Mutant: ignore the unattributed failure. It must fail the null row.

## 2. The main-batch retry in the runner

- [ ] 2.1 `scripts/runPlan.ts`: on a main-batch failure, apply D2's guards in order, then D3's reruns, and return the retries with tiers. Extend `RetryWiring` with the main-batch facts: the full-run flag, `CI`, the failed files, and the eligibility from the merge-base. Commit Table MB as table-driven tests in `scripts/__tests__/runPlanRetry.test.ts`. Rewrite the existing RT1 rows to the MB fallback rows they become: RT1 with retries on, F=1 and a named file is now MB2, and the rest are MB8–MB11. Verify MB1–MB13. Mutants: remove the cap check (kills MB5); remove the diff guard (kills MB6); remove the `CI` guard (kills MB10); stop at the first failed rerun instead of running every eligible one (kills MB4).
- [ ] 2.2 `scripts/lib/realTmuxSelection.ts`: export the merge-base and the changed-path test it already computes, without fetching. `scripts/lib/retryWiring.ts` uses it for D2's conditions 6–7. Verify with a disposable repository: no `origin/master` → MB7; a modified file and an untracked file → changed; an unchanged file → eligible.
- [ ] 2.3 `scripts/lib/retryWiring.ts` and `scripts/planBatches.ts`: a main-batch rerun is `bun test --parallel=1` over the one file, with the run's timeout, preload and passthrough, and with no `--timings` flags. Its report is appended to the plan as a filed rerun before it starts (D5). Verify with `planBatches.test.ts` rows on the exact rerun command. Mutant: keep `--timings` on the rerun (kills TM2).
- [ ] 2.4 `scripts/test-runner.ts` and `scripts/runPlan.ts`: publish the timings after the reruns pass (D6), and write the retries file with every retry and its tier. Update the header comment. Verify TM1–TM5 with injected publish doubles that check the path they receive. TM4 asserts the record file is byte-identical.
- [ ] 2.5 Property P1 in `scripts/__tests__/runPlanRetry.test.ts`, with seed `0x5EED7A1B`, 400 declared cases looped to `propertyCases(400)`, and the model taken from Tables MB and RT. Verify: it passes, and it fails under the 2.1 mutants and under a mutant that records a rerun twice.

## 3. Record, merge, check output and result checks

- [ ] 3.1 `src/server/checks/checkRecords.ts`: `tier` on `RecordRetry`, defaulting to `real-tmux` when absent, malformed for any other value, and `retriesUnreadable` on read. Verify RC3 and RC4, plus the existing older-record rows unchanged.
- [ ] 3.2 `scripts/lib/junitReports.ts`: filed rerun entries in `planned.json`, with the RC12 and RC13 plan validity rules and the filed replacement in the merge (D5). Verify RC1's list shape, RC12, RC13 and RC14. Mutant: replace the whole main report for a filed rerun (kills RC1's list rows).
- [ ] 3.3 `scripts/lib/checkRun.ts` and `scripts/lib/realTmuxRetries.ts`: one retries file for both tiers. A present but unreadable file fails the check unrecorded (RC5), and an absent one records no retries (RC6). Verify RC1, RC2, RC5 and RC6. Mutant: record the pass anyway when the file is malformed (kills RC5).
- [ ] 3.4 `scripts/check.ts`: print `check: retried <tier> <file> — first attempt: …` on fresh and reused passes. Verify RC7 and RC8 from the command's output.
- [ ] 3.5 `src/server/verification/resultChecks.ts`: the recorded-pass note for retries, and `warn` for unreadable retries (D7). Verify RC9 and RC10 through `computeResultFacts`, and `verify-result`'s exit code for RC9. Mutant: drop the note (kills RC9).
- [ ] 3.6 Pre-push: verify RC11 with the existing push-hook fixture, seeding a pass whose `retries` holds a `main` entry. No hook code changes.

## 4. Production composition and docs

- [ ] 4.1 PC1: the real runner in a disposable git repository with a local `origin/master` ref and a test that fails only on its first run (marker outside the repository). Assert MB2, then MB6 with the file modified. Declare the runner path in the test's headers as the suite requires. Verify: both rows pass, and PC1 fails with the 2.1 diff-guard mutant.
- [ ] 4.2 PC2: `runCheck` with stub lint and typecheck and the real runner on the PC1 repository. Assert RC1 and RC7, then RC8 on a second call.
- [ ] 4.3 AGENTS.md's Commands paragraph: the main-batch retry, its guards and cap, `--no-retry` for both tiers, the record tier, and the check's retry lines. Verify: the `@reads` guard and any AGENTS.md-reading tests pass.
- [ ] 4.4 Add `@covers` annotations for every scenario in the delta spec. Run `bun run check` on the clean committed head and `bun scripts/verify-result.ts --commit <head>` with the coverage map. Verify: both exit 0, and the result maps every MB, TM and RC row and P1, PC1 and PC2 to a test title and a killed mutant.

## Workflow follow-up

- Archive after the implementation lands. The change shares no requirement header with per-result-suite or pre-push-bun-pin, so the archive order among them is free.
- Consider a follow-up proposal for a structured retries field in `ResultCheckFacts` and the client (D7, deferred).
