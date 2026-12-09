# Proposal

## Why

The Metrics tab did not surface the review rework loop that a manual read of the week to 2026-12-08 found: 474 agent hours in fix stages against 89 in execution, first-pass review yield 35% (n=20), and 20 of 81 failing findings repeating an earlier one, at least 12 of them on the same contract clause. Three things hid it:

1. The bottleneck rules read elapsed task time by primary cause over every task that overlaps the window. 43 blocked tasks with a median age of 33 days put 6,920 dependency-wait hours into a 7-day window, 97% of known time, so the `intentional-wait` rule fired every day and the `execution` rule (which needs 50%) never could. Another 6,038 hours had no recorded stage: 46%, just under the 50% that reports insufficient coverage.
2. No rule reads accumulated agent time, the one metric where fix work shows against first-time execution.
3. No metric describes the loop itself. The repeat count, the number of writer and reviewer sessions a change went through, and the results replaced before any review were all read by hand from 35 result records.

`delivery-outcome-metrics` does not cover this: its rules compare landed changes, integrations, and tokens with a baseline, and its `review_rounds_per_landed_change` counts findings, not rounds. It is also blocked on an unmet prerequisite. This change depends on nothing that is open.

## What Changes

- **The bottleneck rules read active work.** The rules take their shares from tasks that had activity in the window: a status change, an assignment, a result, a finding, or a completed turn. Tasks with none are left out of the shares and reported beside them as idle backlog, with their count and age. The stage metrics themselves keep their definitions and values.
- **A rework rule.** A new bottleneck assessment fires when fix time is at least as large as first-time execution time in accumulated agent hours, on a sufficient sample of tasks. It names first-pass yield and fix iterations as the figures to read beside it and gives no faster-model advice. When the execution side is below the sample floor it reads fix time as a share of all accumulated agent time instead, and says which form it used.
- **Three loop metrics** in the quality family, over the existing windows, baselines, sample floor, and drill lists:
  - repeat findings: of blocking findings raised in the window on a second or later reviewed result of a task, the share that cite a contract clause a finding on an earlier result of that task already cited, whether or not the ledger reopened the earlier finding;
  - sessions per reviewed task: for tasks whose review reached a verdict in the window, the mean number of distinct sessions that submitted its results, and the mean number that submitted its counted reviews;
  - unreviewed results: of results submitted in the window, the share replaced by a newer result of the same task before any counted review, split by what came between them where a record says (a failed check, a base update, a new task revision), and otherwise unknown.
- The daily system digest and `team_metrics` carry the new assessment and the idle-backlog line through the fields they already have for bottlenecks.
- Not in this change: owner-set absolute floors, a proposal kind for code or OpenSpec changes, the Lead's report instructions (user-level configuration), and any change to `delivery-outcome-metrics`.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `process-observations`: the bottleneck assessment reads tasks active in the window and reports idle backlog apart; a rework assessment is added over accumulated agent time.
- `team-process-metrics`: three metrics are added (repeat findings, sessions per reviewed task, unreviewed results) with their cohorts, attribution sides, guards, and drill lists.

## Impact

- `src/server/metrics/stages/bottlenecks.ts` and the stage facts it reads; `src/shared/processMetrics.ts` (metric registry, the assessment's rule names); the quality-family computations; the Metrics tab's bottleneck and quality sections; `team_metrics` compact and full reads; the digest content.
- The metric definition version rises, and reports frozen before it read the new metrics as absent.
- Reads only durable records that exist today: task histories, assignments, results, the findings ledger with its clause citations, round and attempt rows for plan changes, and turn ends. No new table is expected; design confirms it.
- `docs/architecture/metrics.md` and `docs/operations/process-observability.md`.
- Open for design:
  - what counts as activity for a task whose only event in the window is mail;
  - whether a finding with no clause citation can count as a repeat (the proposal says no);
  - the rework rule's threshold and its fallback form, which need fixture cases declared before the constants are read;
  - whether the Prometheus export gains the three metrics or leaves them to a later change.
- The figures above come from one week and from a sample skewed toward large changes; they motivate the measurement and prove no threshold.
