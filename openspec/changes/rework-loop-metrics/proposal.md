# Proposal

## Why

The Metrics tab did not surface the review rework loop that a manual read of the week to 2026-12-08 found: 474 agent hours in fix stages against 89 in execution, first-pass review yield 35% (n=20), and 20 of 81 failing findings repeating an earlier one, at least 12 of them on the same contract clause. Three things hid it:

1. The bottleneck rules read elapsed task time by primary cause over every task that overlaps the window. 43 blocked tasks with a median age of 33 days put 6,920 dependency-wait hours into a 7-day window, 97% of known time, so the `intentional-wait` rule fired every day and the `execution` rule (which needs 50%) never could. Another 6,038 hours had no recorded stage: 46%, just under the 50% that reports insufficient coverage.
2. No rule reads accumulated agent time, the one metric where fix work shows against first-time execution.
3. No metric describes the loop itself. The repeat count, the number of writer and reviewer sessions a change went through, and the results replaced before any review were all read by hand from 35 result records.

`delivery-outcome-metrics` does not cover this: its rules compare landed changes, integrations, and tokens with a baseline, and its `review_rounds_per_landed_change` counts findings, not rounds. It is also blocked on an unmet prerequisite. This change depends on nothing that is open.

## What Changes

- **The bottleneck rules read active work.** The assessment reads its own population, the tasks whose open spans (from creation and recorded status changes before the window's end) overlap the window, and takes its shares from those that had activity in the window: a status change, an assignment's creation, a recorded claim or delivery of its instruction, a result, a finding submission, or a completed turn recorded for the task. Other mail is not activity. Claims and deliveries are read from the instruction message's append-only history, never from the assignment's current times, and a result's stored acceptance time is not read. A claim is activity; work runs only from a recorded delivery, to the earliest of the instruction's reset or terminal event, the stop the stage metrics already use, the task's close, and the window's end. A review is queued only while its instruction's history proves it waiting before delivery, never after a terminal event. Parked time keeps its cause in elapsed time and adds no agent hours. A gap in an instruction's history ends what was proved at the last event before it. A task closed before status changes were recorded, and an instruction whose history is partial or missing, are counted as unplaced and contribute only what recorded events prove. Tasks with none are left out of the shares and reported beside them as idle backlog, with their count and age. The stage metrics keep their cohort, definitions, and values, for live and past windows.
- **A rework rule.** A new bottleneck assessment fires when fix time is at least as large as first-time execution time in accumulated agent hours, on a sufficient sample of tasks. It names first-pass yield and fix iterations as the figures to read beside it and gives no faster-model advice. When the execution side is below the sample floor it reads fix time as a share of all accumulated agent time instead, and says which form it used.
- **Four loop metrics** (three figures, one of them on two sides) in the quality family, over the existing windows, baselines, sample floor, and drill lists:
  - repeat findings: of the blocking items the ledger accepted, and the dispositions keeping a finding open, in counted failing reviews recorded in the window on a second or later reviewed result of a task, among those citing a contract clause, the share whose clause such an item on an earlier reviewed result of that task already cited (earlier by the recorded successor link, never by id; this order decides repeats only), whether or not the ledger reopened the earlier finding. Its sample counts tasks, not items;
  - sessions per reviewed task: for tasks with a counted review submitted in the window, the mean number of distinct sessions that submitted its results, and the mean number that submitted its counted reviews, over records dated before the window's end;
  - unreviewed results: of results submitted in the window, the share replaced by their recorded successor before any counted review, judged at the successor's submission time, split into a new task revision and unknown. Result checks are not read as a cause: they store separate facts and no failed verdict. Results with neither a review nor a successor are pending and left out. Both shares are attributed to the task's author-side owner, the first result's author under the existing rule, which is unchanged.
- `team_metrics` and the Metrics tab carry the new entries with their values. The daily digest keeps its change detection and view: a changed digest stores the new entries whole and shows them by rule and sufficiency, and a change in their size alone is stored as a no-change digest.
- The four new metric ids are refused as a process proposal's expected effect for now, so a report written after this change can still be read by the previous build.
- Not in this change: owner-set absolute floors, a proposal kind for code or OpenSpec changes, the Lead's report instructions (user-level configuration), and any change to `delivery-outcome-metrics`.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `process-observations`: the bottleneck assessment reads its own population as of the window's end and takes its shares from active tasks, reporting idle backlog apart; a rework assessment is added over accumulated agent time; the stage metrics and the digest's change detection are stated as unchanged.
- `team-process-metrics`: four metrics are added (repeat findings, writer and reviewer sessions per reviewed task, unreviewed results) with their as-of rules, cohorts, attribution, samples, and tool reads, and they are refused as proposal effects for now.

## Impact

- `src/server/metrics/stages/bottlenecks.ts` and the stage facts it reads; `src/shared/processMetrics.ts` (metric registry, the assessment's rule names); the quality-family computations; the Metrics tab's bottleneck and quality sections; `team_metrics` compact and full reads; the expected-effect check in `reportService.ts`. The digest's code is not changed.
- The metric definition version rises, and reports frozen before it read the new metrics as absent.
- Reads only durable records that exist today: task histories, assignments, results with their successor links and task revisions, the findings ledger with its counted flags, replacements, and clause citations, and turn ends. No table or column is added.
- `docs/architecture/metrics.md` and `docs/operations/process-observability.md`.
- Settled in design (the four choices below are the author's proposals; the owner asked to move the draft forward and has not ruled on them):
  - mail alone is not activity; a completed turn recorded for the task is (D1);
  - a finding with no contract clause cannot count as a repeat and is reported as uncited (D5);
  - the rework rule is one constant, a share of one half, in two forms, with boundary fixtures declared before it is read (D4);
  - the Prometheus export gains nothing in this change (D7).
- The figures above come from one week and from a sample skewed toward large changes; they motivate the measurement and prove no threshold.
