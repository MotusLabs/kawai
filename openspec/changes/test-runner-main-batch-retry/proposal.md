# Proposal

## Why

This workspace has 4 CPUs under a cgroup quota and shares its host with other tenants. Since 2026-11-30 nearly every full `bun run check` has failed on a load-induced wall-clock deadline in a main-batch file. Each time the file was different, and it was always outside the branch's diff:
- `codexAppServerClient` T1: 4.4 s against 4 s;
- `prePush.integration`: 20.2 s and 20.8 s against 20 s;
- `codexTransport` A2;
- the `codexCapacityLimits` P4 first-start `until`;
- `codexStopOrder` I1 slices;
- `fakeCodexNamesReceipt`.

Dropping from 4 workers to 2 did not stop it. Each miss costs about an hour of exclusive check-broker time, and fixing timeouts one test at a time (PR #477, task-5f549ad0) does not converge. The evidence is in task-8ba00944 note-ab900cff, task-33b4c2c5 note-48f632e4 and task-5f549ad0's journal.

The runner already reruns a failed real-tmux file once, alone (check-time-optimization D2). That design rejected retrying main-batch files because "main-batch failures are rarely timing failures". The evidence above reverses that premise on this host. The owner approved writing this proposal on 2026-12-01.

## What Changes

**BREAKING (certificate meaning).** In a full run, a main-batch failure is retried when all of these hold:
- retries are on;
- `CI` is not `true`;
- the runner owns its report;
- the failure is complete: the exit code, Bun's console summary and the JUnit report agree, with no error outside a test and no unaccounted file;
- it names one or two failed files;
- each failed file is unchanged since the merge-base with `origin/master`.

Each failed file is then rerun once, alone, right after the main batch. A rerun passes only when it runs exactly the tests its file ran the first time and every one of them passes. Otherwise the step fails as today: no rerun, or a failed rerun, and no real-tmux file runs.

Then:
- **Order.** The real-tmux tier runs after the main tier passes, on the first attempt or after its reruns, with its own rules. One pass retries at most two files per tier.
- **Retry evidence.** On every passing run whose reports it planned, the runner writes its retries, possibly none. The check records a pass only when that evidence is present, readable and equal to the reruns in the planned-report manifest.
  - Missing, unreadable, partial or inconsistent evidence fails the check unrecorded. Today a missing or unreadable sidecar silently records the pass without its retries.
  - A runner given a caller's own reporter reruns nothing.
- **The record.**
  - Its retries gain a tier, `main` or `real-tmux`; an old entry without one reads as `real-tmux`.
  - The test list takes a retried file's tests from its rerun.
  - A record whose retries are present but unreadable is no pass for reuse, pre-push or the result facts.
- **Visibility.** `bun run check` prints each retry, on fresh and reused passes. The recorded-pass fact in Kawai and `scripts/verify-result.ts` stays `pass`, with a note naming the retried files.
- **`--no-retry`.** It turns off both tiers. `bun run check --no-retry` reuses only a retry-free pass.
- **Timings.** After a retry, the timings record is published only from a fresh main-batch snapshot. A rerun's duration never enters it.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `dev-checks`:
  - ADDED:
    - "A failed main-batch file is retried once in a full run"
    - "A main-batch failure is complete only when fully accounted"
    - "A rerun passes only when it reruns the first attempt's tests"
    - "A retried run's timings come from a fresh main-batch snapshot"
    - "A check records a pass only with complete retry evidence"
    - "Checks and result facts show a pass's retries"
    - "`--no-retry` asks for a pass without retries"
  - MODIFIED:
    - "Slowest files start first": a retried run records durations from a fresh main-batch snapshot, or nothing.
    - "A failed real-tmux file is retried once": it runs after a main tier that passed, possibly after reruns, and gains the two-tier compositions.
    - "A recorded pass names its retries and case profile": adds the tier and the full-profile rerun, and pre-push accepts a *readable* pass.

## Overlap

**dev-checks main spec.** Besides the three MODIFIED requirements, two others are touched without being edited:
- "Full-check records list the tests that ran" stays as written. A rerun must run exactly its file's first-attempt tests, so replacing that file's entries keeps every executed test, once.
- "A local script reports a result's checks" keeps the same facts from the same module. A retry note is added beside it as a new requirement, and so is the rule that a record with unreadable retries reads as no pass.

These requirements are unchanged:
- "The slow tier is selectable"
- "Real-tmux files run only when affected"
- "A nightly run executes every real-tmux file"
- "Local runs execute a reduced case profile"
- "Real-tmux tests do not fail on machine speed"
- "Test databases start from a migrated template"

**per-result-suite** (unarchived; its code has landed). Its delta adds "Pushes require a full check of the pushed tree" and modifies "The commit hook reuses recorded passes". This change edits neither requirement, and the two deltas share no header, so they archive in either order. Behaviour at its entry points:
- The commit hook's affected-test pass runs explicit files, so it gets no main-batch retry.
- Each full-check escape runs `bun run check` and gets the retry like any check:
  - a selection error;
  - a D2 escape path, including a commit that edits the runner itself;
  - a message-only amend with no recorded pass.
- The push hook accepts any readable pass whatever its retries. A record with unreadable retries is no pass, so the hook falls through to its fallback check or refusal. Its fallback `bun run check` gets the retry.

**pre-push-bun-pin** (unarchived; its code has landed). It modifies only "Pushes require a full check of the pushed tree". That requirement is not touched here, and the Bun the hook accepts does not depend on retries. There is no conflict and no ordering.

**check-time-optimization** (archived 2026-11-18). This change reverses its D2 rule "a main-batch failure is never retried", for complete failures in full runs only. Its RT1 tests become instances of the MB8 row (incomplete: no completeness evidence) and keep their outcome: fail, no rerun, no real-tmux.

**Residual risk.** A branch-caused flaky or parallel-only failure in an *unchanged* test that imports changed code can still certify locally after an alone rerun. The diff guard sees only the test file itself. Such a retry is recorded and shown everywhere, and CI never retries the main batch.

## Impact

- **Runner:** `scripts/runPlan.ts`, `scripts/test-runner.ts` (tee each child's output and keep the tail), `scripts/planBatches.ts`, `scripts/lib/retryWiring.ts`, `scripts/lib/realTmuxRetries.ts`, `scripts/lib/junitReports.ts` (per-file replacement, completeness totals, identity sets), `scripts/lib/realTmuxSelection.ts` (merge-base reuse), and a new `scripts/lib/bunSummary.ts` (summary parsing).
- **Check and records:** `scripts/lib/checkRun.ts`, `scripts/lib/treeRecord.ts`, `scripts/check.ts`, `src/server/checks/checkRecords.ts`, `src/server/verification/resultChecks.ts`.
- **Tests:** `scripts/__tests__/runPlanRetry.test.ts` (RT1 re-titled to MB8), `planBatches.test.ts`, `testRunner.test.ts`, the check-run, record, push and result-check tests, and new production-composition fixtures.
- **Docs:** `AGENTS.md`'s Commands paragraph, and the runner's header comment.
- **Unchanged:**
  - the content key and record pruning;
  - the pre-commit hook's code;
  - the nightly workflow and the CI workflows. `test:ci` runs under `CI=true`, and the agent-runtime release already passes `--no-retry`.
