# Design

## Context

Facts read from the base (master a48c7c7d); task 1.1 pins each as a test before any other edit.

- `assessBottlenecks` (`src/server/metrics/stages/bottlenecks.ts`) takes one value, `stage_elapsed_hours`, and reads its breakdown by primary cause. Shares are over known time; the unknown share is over all time. Thresholds: queue 25%, wait 25%, execution 50%, unknown 50%. The task count is the metric's drill total, and fewer than `MIN_SAMPLE` (10) marks an entry insufficient.
- `stageObservations` (`stages/workflowFamilies.ts`) emits `stage_elapsed_hours` for every loaded task created before the window's end, clipped to the window, and `agent_execution_hours` per running cause (`review-running`, `fix`, `execution`) from raw running intervals, which may overlap.
- A `dependency` interval is a task's `blocked` status span (`stages/stageFacts.ts`), so a task blocked for a month contributes the whole window.
- The assessment has two readers: `computeMetrics.ts` (the Metrics tab and `team_metrics`) and `workflow/processWorkflow.ts` (the daily digest, over the 1d read).
- `BottleneckAssessment` (`src/shared/processMetrics.ts`) has `rule`, `causes`, `share`, `hours`, `tasks`, `insufficient`, `advice`, `fasterModel`. `METRIC_DEFINITION_VERSION` is 2; a snapshot without the field reads as 1.
- The metrics query loads results (`submitterSession`, `createdAt`, `acceptedAt`) and findings (`resultId`, `verdict`, `authorSession`) but not a finding submission's `counted` flag, its items, a result's `supersedes_result_id` or `task_revision`, or result checks.
- A finding item has `item_kind` (`finding` or `disposition`), `clause`, `clause_id`, and `disposition`. On a task with no contract, items carry the revision identity in `clause` and a null `clause_id`.
- A turn usage row carries `taskId` and `endedAt`.
- Result checks live in `team_task_result_checks` with a status and versioned facts (`src/server/verification/`).

## Goals / Non-Goals

**Goals**

- The bottleneck entries describe the work that moved in the window.
- Fix work shows against first-time execution without a manual read.
- The three loop figures read by hand on 2026-12-08 become metrics with samples, baselines, and drill lists.

**Non-Goals**

- Owner-set thresholds or absolute floors.
- New recommendation kinds, proposal kinds, or changes to the Lead's report instructions.
- The Prometheus export: it gains none of the new values here (D7).
- Any change to `delivery-outcome-metrics` or to existing metric definitions.

## Decisions

### D1. Activity is a stored fact with a time in the window

A task is active in `[from, to)` when one of these has its time there: a status event; an assignment's creation or its start (delivery, else claim); a result's submission; a result's acceptance; a finding submission; the end of a turn whose usage row names the task. Everything else, mail included, does not count.

Mail was the open question. It is excluded because reminder and stall mail is sent to exactly the tasks this change wants out of the shares, and a message that leads to work produces a turn end, which counts. An open running interval alone does not count either: a stale claimed assignment on a blocked task has one for as long as it stays open.

Alternative considered: activity as "accumulated agent time above zero in the window". Rejected for the stale-assignment case above.

### D2. The rules read a second view of the same observations

`stage_elapsed_hours` and `agent_execution_hours` keep their observations, values, and drill lists. The assessment takes a prepared input instead of one metric value:

- elapsed hours by primary cause over active tasks, with their count;
- elapsed hours, count, and ages of the idle tasks (tasks with elapsed time in the window that are not active);
- accumulated agent hours by running cause over active tasks, with the count of tasks contributing fix time, execution time, and either.

Both readers build that input from the same function, so the digest and the Metrics tab cannot disagree. The four existing rules keep their thresholds and wording and read the active view. With no active task they produce nothing.

### D3. Idle backlog is one more entry

Rule `idle-backlog`: `tasks` is the idle count, `hours` their elapsed hours in the window, `share` those hours over all elapsed hours in the window (active and idle), `fasterModel` `none`, `insufficient` false, and a new optional field `ageP50Hours` with the nearest-rank median age at the window's end. It is absent when no task is idle. Carrying it as an entry is what lets the digest and `team_metrics` show it through the list they already carry.

### D4. The rework rule

Let F, E, and R be accumulated `fix`, `execution`, and `review-running` hours over active tasks, and nF, nE the tasks contributing each.

- Execution form, when nE ≥ `MIN_SAMPLE`, or when nF < `MIN_SAMPLE` as well: fires when F > 0 and F ≥ E. `share` = F / (F + E). `tasks` is the count contributing F or E, and `insufficient` is `tasks < MIN_SAMPLE`.
- All-agent-time form, when nE < `MIN_SAMPLE` and nF ≥ `MIN_SAMPLE`: fires when F / (F + E + R) ≥ 0.5. `share` is that quotient, `tasks` is nF.

Both forms are one constant, a share of one half, over two denominators. A new optional field `form` (`execution` or `all-agent-time`) says which. `causes` is `['fix']`, `hours` is F, `fasterModel` is `none`, and the advice names first-pass review yield and fix iterations. The execution rule is unchanged and can fire beside it: one reads elapsed time, the other agent time.

The threshold is a starting point taken from the rule's meaning (fixing costs at least as much as writing), not from the one observed week. Fixture cases for both sides of each boundary are declared in the tasks before the constant is read.

### D5. Repeat findings

Cohort: items of counted failing submissions made in the window, on a result that is not the task's first reviewed result, whose `item_kind` is `finding`, or `disposition` with a disposition other than resolved, and whose `clause_id` is not null. The item is a repeat when an item of a counted submission on an earlier result of the same task has the same `clause_id`. Items with a null `clause_id` are counted as uncited in the metric's coverage and never match: on a task without a contract every item names the revision identity, and matching on it would call every second-round item a repeat. Tasks without contracts therefore contribute nothing, which the coverage count makes visible.

Metric id `repeat_finding_share`, unit share, author side (the task's owner), lower is better, guard `first_pass_yield`.

### D6. Sessions per reviewed task, and unreviewed results

`writer_sessions_per_reviewed_task` and `reviewer_sessions_per_reviewed_task`: cohort is tasks with a counted submission in the window, once each; the values are distinct result submitters and distinct counted-submission authors over the task's history up to the window's end; a human is one identity. Team side, context role, no guard.

`unreviewed_result_share`: results submitted in the window. Denominator: those with a counted submission or a successor (`supersedes_result_id` naming them). Numerator: those with a successor and no counted submission. A result with neither is pending and left out, so the newest result of every open task does not depress the figure. Breakdown `replacedAfter`: `check-failed` when a settled check of the replaced result failed, else `task-revision` when the successor's `task_revision` is higher, else `unknown`. A base update has no durable record of its own today and reads as `unknown`. Author side (the replaced result's submitter), lower is better, guard `first_pass_yield`.

### D7. Version, surfaces, export

`METRIC_DEFINITION_VERSION` becomes 3. Stored snapshots keep their version and values; the new metric ids and entry rules are absent from them, and readers treat absence as not measured. The Metrics tab shows the new entries in the bottleneck section and the four metrics in the quality section through the registry. `team_metrics` and the digest carry them through existing fields. The Prometheus export is unchanged: its gauges are a fixed bounded list, and adding to it is a separate decision.

The metrics query gains the columns D5 and D6 need (`counted`, items with `clause_id`, `supersedes_result_id`, `task_revision`, check outcomes), loaded in the read's existing transaction for the loaded tasks only. No table or migration is added.

## Acceptance oracles

Table B, bottleneck entries (active tasks unless stated; floor 10):

| # | State | Entries |
|---|---|---|
| B1 | 43 idle blocked tasks; 12 active, known time 60% execution and fix | `execution` over 12; `idle-backlog` 43 |
| B2 | the same window read by the old rule | (control) `intentional-wait` only |
| B3 | a task blocked inside the window | its dependency time in the shares |
| B4 | only idle tasks | `idle-backlog` only |
| B5 | no idle task | no `idle-backlog` |
| B6 | mail only | idle |
| B7 | turn end only | active |
| B8 | F 474, E 89, 20 tasks | `rework`, form `execution`, share 474/563 |
| B9 | F 40, E 90 | no `rework` |
| B10 | F 30, E 30, 12 tasks | `rework`, share 1/2 |
| B11 | F 30, E 10, 4 tasks | `rework`, insufficient |
| B12 | F 100, R 60, E 5 on 2 tasks, nF 15 | `rework`, form `all-agent-time`, share 100/165 |
| B13 | F 40, R 100, E 0, nF 15 | no `rework` |
| B14 | F 0, E 0 | no `rework` |

Properties:

- PM1 (the stage metrics are untouched): for any seeded task history, `stage_elapsed_hours` and `agent_execution_hours` have the values, breakdowns, and drill lists of the base. Seed `0x524c4d31`, 200 cases.
- PM2 (partition): for any seeded history and window, active and idle tasks are disjoint, their union is the tasks with elapsed time in the window, and the active hours plus the idle hours equal the metric's total. Seed `0x524c4d32`, 200 cases.
- PM3 (one assessment): for any seeded history, the digest's reader and the Metrics reader return the same entries for the same team, window, and end. Seed `0x524c4d33`, 100 cases.
- PM4 (repeat bound): the repeat share's numerator never exceeds its denominator, a task's first reviewed result contributes nothing, and removing every uncounted submission changes nothing. Seed `0x524c4d34`, 200 cases.

## Risks / Trade-offs

- [A long task with one event a week drops out of the 1d digest on quiet days] → Its turn ends keep it active while an agent works; when nothing happens it is idle by this definition, and the idle entry reports it.
- [Tasks without contracts are invisible to the repeat share] → Stated in D5 and shown as the uncited count; matching on free text was rejected as unfalsifiable.
- [The rework threshold comes from one argument, not from data] → It is one named constant with boundary fixtures; changing it later is a definition-version change.
- [More columns in the metrics read] → Loaded for the loaded tasks in the same transaction; task 3.4 measures the read against the base on the largest fixture.

## Migration Plan

No schema change. Deploying the build raises the definition version; reports frozen earlier keep theirs. Rolling back to the earlier build reads later snapshots with entries and metric ids it does not know: task 1.1 pins that the earlier readers ignore unknown rules and ids, and if they do not, that becomes a task of this change before anything else.

## Implementation contract

- A1: The four existing bottleneck rules read active tasks only, with unchanged thresholds (Table B1–B7).
- A2: `idle-backlog` is present exactly when an idle task has elapsed time in the window, with count, hours, share, and median age (B1, B4, B5).
- A3: `rework` fires as D4 gives, in the stated form (B8–B14).
- A4: The four loop metrics have the cohorts, sides, guards, and breakdown of D5 and D6.
- I1: `stage_elapsed_hours` and `agent_execution_hours` are unchanged (PM1).
- I2: Active and idle partition the window's tasks and hours (PM2).
- I3: Both readers produce the same assessment (PM3).
- I4: No table, migration, or Prometheus series is added.
- Scope: `src/server/metrics/**`, `src/shared/processMetrics.ts`, the Metrics tab's bottleneck and quality sections under `src/client/components/team/`, `docs/architecture/metrics.md`, `docs/operations/process-observability.md`, and this change's directory.
- V1: `bun run check --full-properties` on the clean committed tree.
- V2: every scenario of both deltas has a `// @covers` test.
- X1: no change to `delivery-outcome-metrics`, recommendation kinds, or user-level configuration.
