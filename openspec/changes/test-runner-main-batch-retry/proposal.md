# Proposal

## Why

This workspace has 4 CPUs under a cgroup quota and shares its host with other tenants. Since 2026-11-30 nearly every full `bun run check` has failed on a load-induced wall-clock deadline in a main-batch file, each time a different file and always outside the branch's diff:
- `codexAppServerClient` T1: 4.4 s against 4 s;
- `prePush.integration`: 20.2 s and 20.8 s against 20 s;
- `codexTransport` A2;
- the `codexCapacityLimits` P4 first-start `until`;
- `codexStopOrder` I1 slices;
- `fakeCodexNamesReceipt`.

Dropping from 4 workers to 2 did not stop it. Each miss costs about an hour of exclusive check-broker time, and fixing timeouts one test at a time (PR #477, task-5f549ad0) does not converge (evidence: task-8ba00944 note-ab900cff, task-33b4c2c5 note-48f632e4, task-5f549ad0's journal).

The runner already reruns a failed real-tmux file once, alone (check-time-optimization D2). That design rejected retrying main-batch files because "main-batch failures are rarely timing failures". The evidence above reverses that premise on this host. The owner approved writing this proposal on 2026-12-01.

## What Changes

- **BREAKING (certificate meaning):** in a full run, a main-batch file that fails is rerun once, alone, right after the main batch. This applies when:
  - retries are on;
  - `CI` is not `true`;
  - the batch's report names at most two failed files;
  - every failed file is unchanged since the merge-base with `origin/master`.

  The unit step passes when every rerun passes. A recorded pass then means that every test passed on its file's last attempt, and that every retried file is listed in the record.
- When any of those conditions fails, the step fails as it does today: no rerun, and no real-tmux file runs.
- `--no-retry` turns off both the main-batch and the real-tmux retries. Explicit-file runs, test-name-filtered runs and `CI=true` runs never retry a main-batch file. The real-tmux retry is unchanged.
- The record's `retries` entries gain a tier, `main` or `real-tmux`. An entry without one reads as `real-tmux`, which covers every record written before this change. The test list takes a retried main-batch file's entries from its rerun, and every other file's from the main batch.
- `bun run check` prints each retried file, its tier and its first-attempt failures, both when a pass is fresh and when a recorded pass is reused. The recorded-pass fact in Kawai's result checks and `scripts/verify-result.ts` names the retried files in its note.
- If the runner's retries file is unreadable, the check records nothing and fails. Today it records the pass without the retries.
- After the reruns pass, the timings record is published from the main batch's own snapshot. A rerun's alone-duration never enters it.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `dev-checks`:
  - modifies "A failed real-tmux file is retried once": its main-batch scenario now applies only when the main-batch retry does not;
  - modifies "A recorded pass names its retries and case profile": adds the tier, and says the test list takes a retried file's tests from its rerun;
  - adds "A failed main-batch file is retried once in a full run";
  - adds "A retried run's timings come from the main batch";
  - adds "Result checks name a pass's retries";
  - adds "A check whose retries cannot be read records nothing".

## Overlap

- **dev-checks main spec.** The change modifies two requirements and adds four, named in Capabilities. The other requirements stay as they are:
  - "Slowest files start first" and "The slow tier is selectable" (D6 only says which snapshot is published);
  - "Full-check records list the tests that ran" (the list still holds every executed test; D5 only picks which attempt supplies a retried file's entries);
  - "A local script reports a result's checks" (same facts, same module; the retry note is added beside it as a new requirement);
  - "Real-tmux files run only when affected";
  - "A nightly run executes every real-tmux file";
  - "Local runs execute a reduced case profile";
  - "Real-tmux tests do not fail on machine speed";
  - "Test databases start from a migrated template".
- **per-result-suite** (unarchived; its code has landed):
  - Its delta adds "Pushes require a full check of the pushed tree" and modifies "The commit hook reuses recorded passes". This change edits neither requirement.
  - The commit hook's affected-test pass runs explicit files, so D2 gives it no main-batch retry.
  - The push hook's fallback `bun run check` gains the retry like any full check.
  - The main spec already says the pre-push hook accepts a pass whatever its retries (D4 keeps that).
  - The two deltas name no requirement in common, so they archive in either order.
- **pre-push-bun-pin** (unarchived; its code has landed): it modifies only "Pushes require a full check of the pushed tree". That requirement is not touched here, and which Bun is accepted does not depend on retries. No conflict, and no ordering.
- **check-time-optimization** (archived 2026-11-18): this change reverses its D2 rule "a main-batch failure is never retried", for full runs only. Its RT1 row ("main fail → fail") becomes the main-batch-retry table's fallback rows in design.md. The existing RT1 tests change with it.

## Impact

- `scripts/runPlan.ts`, `scripts/test-runner.ts`, `scripts/planBatches.ts`, `scripts/lib/retryWiring.ts`, `scripts/lib/realTmuxRetries.ts`, `scripts/lib/junitReports.ts` (file-scoped rerun replacement in the plan and the merge), `scripts/lib/realTmuxSelection.ts` (merge-base reuse), `scripts/lib/checkRun.ts`, `scripts/check.ts`.
- `src/server/checks/checkRecords.ts` (the tier), and `src/server/verification/resultChecks.ts` (the recorded-pass note).
- Tests: `scripts/__tests__/runPlanRetry.test.ts` (RT1 rows change), `planBatches.test.ts`, `testRunner.test.ts`, the check-run and record tests, and the result-check tests.
- `AGENTS.md`'s Commands paragraph; the test-runner header comment.
- Unchanged:
  - the content key, and record pruning;
  - the pre-commit hook;
  - the pre-push acceptance rule;
  - the nightly workflow;
  - CI workflows. `test:ci` runs with `CI=true`, and the agent-runtime release already passes `--no-retry`.
