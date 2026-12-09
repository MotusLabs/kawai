# Design

The four definitions marked "proposed by the author" below (D1's treatment of mail, D4's threshold, D5's clause match, D7's unchanged export) were chosen by the proposal's writer when the owner asked to move the draft forward; the owner has not ruled on them.

## Context

Facts read from the base (master a48c7c7d), none run; task 1.1 pins each as a test before any other edit.

- `assessBottlenecks` (`src/server/metrics/stages/bottlenecks.ts`) takes one value, `stage_elapsed_hours`, and reads its breakdown by primary cause. The four rules are judged independently, so more than one can fire: queue at 25% of known time, wait at 25%, execution at 50%, unknown at 50% of all time. The task count is the metric's drill total, and fewer than `MIN_SAMPLE` (10) marks an entry insufficient.
- The stage metrics load a task cohort in `loadMetricsInputs` (`metricsQuery.ts`): tasks with a status event, result, finding, or acceptance in `[loadFrom, end)`, plus every task whose status is open now. A task that was open during a past window and has since been closed, with no event in range, is not loaded.
- `taskPartition` (`stages/workflowFamilies.ts`) runs a task's elapsed time from creation to its first acceptance, else its last close before the read's end, else that end, and `stageObservations` emits only positive overlap with the window. A `dependency` interval is a `blocked` status span.
- `loadStageRows` (`stages/stageFacts.ts`) reads an assignment's start as `COALESCE(delivered_at, claimed_at)` with no cutoff. Both are mutable copies: `syncFromMail` (`assignmentStore.ts`) clears or overwrites the assignment's claim when its mail is released or requeued, and the mail row's own times follow its current state. The append-only history is `team_message_events`, keyed by `(message_id, seq)`, written by every mailbox transition (`mailboxStore.ts` `logged`), and an assignment's `message_id` is set in its dispatch transaction.
- A status change writes a `team_task_status_events` row in the same transaction (`taskStore.ts`). Accepting a result goes through `setStatus` and overwrites the result's `accepted_at` (`taskResultStore.ts` `markAccepted`), so re-accepting the same result loses the first acceptance's time; the journal line is prose.
- The assessment has two readers: `computeMetrics.ts` (the Metrics tab and `team_metrics`) and `workflow/processWorkflow.ts` (the daily digest, over the 1d read).
- `composeDigest` (`workflow/digestContent.ts`) builds one evidence hash from three parts: recommendations, experiments, and, for bottlenecks, each entry's rule and `insufficient` flag. When the hash differs from the previous digest's it stores the whole bottleneck entries in the digest's content (`digestStore.ts` writes the content as JSON); when it is equal it still stores a digest, marked no-change, with empty lists and the previous digest's id. The digest view (`SystemDigests.tsx`) renders each entry's rule and sufficiency.
- Findings: a structured submission's row has `structured`, `counted`, `ledger_seq`, and `replaced_by` (`findingSchema.ts`); `countedSubmissionsEver` (`findingStore.ts`) reads the rows counted when recorded, replaced ones included. `TaskResultService` counts a plan task's submission only from its review or QA handoff's claimant and every structured submission elsewhere. A text review has no counted flag. Each item has a class from `classifyFinding` (`src/shared/reviewFindings.ts`): accepted, advisory, unsupported, or out-of-contract; a `clause_id` only when the citation resolves to a contract clause; dispositions carry their finding's clause.
- Results: `insert` (`taskResultStore.ts`) writes a random id, `supersedes_result_id`, and `task_revision` in the submitting transaction, so two results can carry the same time with the successor's id sorting first. A counted submission on a result replaces the earlier counted one on it (`TaskFindingService`, `markReplaced`); on a task with no plan this is allowed after the result has a successor, as long as no counted review of a newer result, later ledger event on its findings, or decided round exists.
- Result checks (`src/server/verification/`): a row is pending, done, or unavailable; a done row stores versioned facts, each with its own status. `recorded` is pass, warn, or unknown; `branches` compares peer branches. No row status or fact is a failed verdict on the result.
- `aggregate` (`slices.ts`) takes a ratio's sample from its denominator. The main spec gives each task one author-side owner, the first result's author (`taskOwner`).
- `reportService.ts` accepts any registry metric id as a proposal's expected effect; `reportOutcomes.ts` reads `METRIC_DEF_BY_ID.get(metric)!` for each stored effect of an accepted, linked proposal.
- `compactMetrics` (`metricsProjection.ts`) cuts `tasks`, `messages`, `breakdown`, `slices`, and `entries` lists to 50 and then until the read is under 32,000 bytes, marking totals and `projectionTruncated`.
- A turn usage row carries `taskId` and `endedAt`. `METRIC_DEFINITION_VERSION` is 2.

## Goals / Non-Goals

**Goals**

- The bottleneck entries describe the work that moved in the window, and a past window reads the same whenever it is read.
- Fix work shows against first-time execution without a manual read.
- The loop figures read by hand on 2026-12-08 become metrics with samples, baselines, and drill lists.

**Non-Goals**

- Owner-set thresholds or absolute floors; new recommendation or proposal kinds; the Lead's report instructions.
- Any change to the stage metrics' cohort, values, or historical behaviour, to the digest's change detection or view, to the Prometheus export, or to `delivery-outcome-metrics`.
- New tables, columns, or telemetry.

## Decisions

### D1. The assessment has its own population, read from append-only history as of the window's end

Every fact below is read with its time before `to`; no mutable copy is read.

Elapsed spans. A task's open spans come from `team_tasks.created_at` and its status events before `to`: a span opens at creation, or at a move out of `done` or `cancelled`; it closes at a move into `done` or `cancelled`, else at `to`. Population P of `[from, to)` is the tasks whose spans overlap the window by more than zero. An acceptance counts only through the status change it causes; `accepted_at` and the journal are not read, so a reopened task's later span is elapsed time here, where the stage metrics stop at the first acceptance. The stage metrics keep their own rule.

P is loaded beside the stage metrics' inputs and adds no task id to them: the legacy cohort misses tasks that were open then and are closed now, and widening it would change the values the stage metrics report for past windows.

Coverage of older histories. A task with no status event at all whose row is closed was closed before status events were recorded (every later change writes one), so its close cannot be placed: it is left out of P and counted in the assessment's `unplaced` count. A task with no status event whose row is open has been open since creation. An acceptance that changes no status leaves no dated durable record and is not read.

Assignment attempts. For an assignment, the events of its `message_id` in `team_message_events`, in `seq` order, with `created_at` before `to`, are cut into attempts: an attempt opens at a `claimed` event; a `delivered` event inside it is its delivery evidence; it closes at the next event that clears the claim (proposed list: `requeued`, `released`, `retried`, `forwarded`, `cancelled`, `discarded`, `dead-lettered`; task 1.1 pins the list against the store's transitions). An assignment with no instruction message, or whose events predate the event log, has no attempt and contributes no running time here; such assignments are counted in `unplaced`.

Activity. A task of P is active when one of these is dated in `[from, to)`: a status event; an assignment's creation; a `claimed` or `delivered` event of an assignment's instruction message; a result's submission; a finding submission, counted or not; the end of a turn whose usage row names the task. Otherwise it is idle.

Proposed by the author: mail does not count unless it is an assignment's instruction being claimed or delivered, because reminder and stall mail goes to exactly the tasks this change wants out of the shares, and mail that leads to work produces a turn end. An open running interval does not count: a stale claimed assignment on a blocked task has one for as long as it stays open.

Cause hours inside P use the stage metrics' partition and priorities over these inputs: `dependency` from `blocked` status spans; holds from the plan hold and pause rows with their own start and end times before `to`; and one running interval per attempt, of the assignment's cause (review queued until the attempt, then running; fix; execution), starting at the attempt's `delivered` event when visible, else its `claimed` event, and ending at the attempt's close, else at the existing end rules read before `to` (the handoff's findings, the next result, supersession, the span's close), else at `to`. So a claim inside a window that is requeued after `to` stays a claim and a running start in that window, and a second claim of the same message after a retry is a second attempt.

### D2. One prepared input, two readers

The assessment takes a prepared input built by one function from P:

- elapsed hours by primary cause over active tasks, and their count;
- the idle tasks' count, elapsed hours in the window, and ages at `to`;
- the `unplaced` count of D1;
- accumulated agent hours by running cause over active tasks, with nF (tasks contributing fix time), nE (tasks contributing execution time), and their union.

The four existing rules keep their thresholds, independence, and wording and read the active view. With no active task they produce nothing.

### D3. Idle backlog is one more entry

Rule `idle-backlog`: `tasks` the idle count, `hours` their elapsed hours in the window, `share` those hours over P's elapsed hours, `fasterModel` `none`, `insufficient` false, and an optional field `ageP50Hours`, the nearest-rank median age at `to`. Absent when no task is idle.

### D4. The rework rule

Let F, E, and R be accumulated `fix`, `execution`, and `review-running` hours over active tasks.

- Execution form, when nE ≥ `MIN_SAMPLE`, or when nF < `MIN_SAMPLE`: fires when F > 0 and F / (F + E) ≥ 1/2. `tasks` is the union count, `insufficient` is `tasks < MIN_SAMPLE`. R is not read.
- All-agent-time form, when nE < `MIN_SAMPLE` and nF ≥ `MIN_SAMPLE`: fires when F > 0 and F / (F + E + R) ≥ 1/2. `tasks` is nF.

An optional field `form` (`execution` or `all-agent-time`) says which. `causes` is `['fix']`, `hours` is F, `share` the quotient, `fasterModel` `none`. Proposed by the author: the threshold of one half, taken from the rule's meaning (fixing costs at least as much as writing), not from the one observed week. The existing execution rule is unchanged and can fire beside this one.

### D5. Counted reviews, result order, and repeat findings

A submission enters the loop metrics when `structured = 1` and `counted = 1`, whichever handoff kind it answered. At a cutoff C it is effective when its `created_at` is before C and it has no replacement whose `created_at` is before C. Submissions of a task order by `ledger_seq`.

Result order comes from the stored link first. Y is proven later than X when X is an ancestor of Y through `supersedes_result_id`. When no chain of links connects two results of a task in either direction (results written before the link existed), Y is proven later than X when X's `created_at` is strictly earlier. Two unlinked results with equal times are unordered: neither is earlier. Ids never decide order, so a successor whose random id sorts before its predecessor's is still the later result.

A reviewed result, for a window ending at `to`, has a submission effective at `to`. An item is of eligible kind when it is a `finding` with class accepted, or a disposition that keeps its finding open, in an effective failing submission, with a non-null `clause_id`. Advisory, unsupported, out-of-contract, and resolved items are never of eligible kind.

Cohort (the denominator): items of eligible kind in submissions recorded in the window, on a result that has at least one proven-earlier reviewed result. Repeat (the numerator): a cohort item whose `clause_id` equals that of an item of eligible kind on a proven-earlier reviewed result of the task. The earlier item needs no cohort membership: an accepted item on the task's first reviewed result is not in the cohort and does supply citations for its successors. An item that would be in the cohort but for a null `clause_id` is counted as uncited in coverage.

Proposed by the author: matching on `clause_id` only. A task without a contract cites the revision identity on every item, so matching on clause text would call every second-round item a repeat; such tasks contribute nothing and the uncited count shows it.

`repeat_finding_share`: one observation per task with `num` repeats and `den` cohort items. The value is Σnum / Σden. The sample is the number of tasks with `den > 0`, in the whole read and in each slice, through a new aggregation that counts observations instead of the denominator; the drill list is those tasks. Attribution is `taskOwner`, the guard `first_pass_yield`, lower is better.

### D6. Sessions per reviewed task, and unreviewed results

`writer_sessions_per_reviewed_task` and `reviewer_sessions_per_reviewed_task`: cohort is tasks with a submission effective at `to` and recorded in the window, once each; values are distinct result submitters and distinct authors of effective submissions, over records before `to`; a human is one identity. Team side, context role, no guard.

`unreviewed_result_share`, for a result X submitted in the window, with S the result whose `supersedes_result_id` is X:

1. S is visible (its `created_at` is before `to`): X is reviewed when a counted submission on X is effective at the cutoff S's `created_at`, that is, recorded strictly before S and not replaced before S; otherwise X is unreviewed.
2. S is not visible: X is reviewed when a counted submission on X is effective at `to`; otherwise X is pending and left out.

The cutoff freezes the answer: a review Q1 recorded before S keeps X reviewed when Q2 replaces Q1 after S, and a review first recorded at or after S, or at or after `to`, changes nothing. A review and a successor with equal times read as unreviewed. One observation per reviewed or unreviewed result, the existing ratio aggregation, sample the denominator. Breakdown `replacedAfter`: `task-revision` when S's `task_revision` is higher than X's, else `unknown`. Checks are not read: no stored fact is a failed verdict on the exact result, a missing or warning `recorded` fact is not a failure, and `branches` describes peers. This is a stated limit, not new telemetry. Attribution is `taskOwner` (the first result's author, also when a later writer submitted X), guard `first_pass_yield`, lower is better.

### D7. Version, surfaces, rollback

`METRIC_DEFINITION_VERSION` becomes 3. Stored snapshots keep their version and values.

- Metrics tab and `team_metrics` detail full: the whole read. Compact: the same value, sample, baseline, and flags; lists cut by the existing projection with totals and `projectionTruncated`; the 32,000-byte budget unchanged. Cut lists are reached with `team_metrics_drill`, live at the issuing read's end and from a frozen report.
- Digest: unchanged code and contract (`process-recommendations`, "Each team receives one daily reassessment digest"). The bottleneck part of its evidence hash stays rule and sufficiency, beside the recommendation and experiment parts. A changed digest stores the whole entries, so the new entries are stored with their values and new fields; the view shows their rule and sufficiency. With recommendations and experiments unchanged, a change in an entry's count, age, share, or form alone leaves the hash equal: the next digest is still stored, as no-change, with empty lists and the previous digest's id.
- Reports: the four new ids are refused as a proposal's expected effect at the server write (`reportService.ts`), before any row is written, while the version-2 reader is a supported rollback target. That reader dereferences every stored effect's registry entry, so a stored effect on an id it does not know would throw; snapshots are safe only if it ignores unknown ids and rules, which task 1.1 pins on the base. Lifting the refusal is a later change.
- Proposed by the author: the Prometheus export gains nothing.

Other active changes, compared against the base: `bounded-metrics-and-task-get` replaces the compact default (no drill lists, named-metric expansion with cursors) and `process-observability` adds requirements to the same two capabilities. Neither shares a requirement with this change and neither is a prerequisite. If `bounded-metrics-and-task-get` lands first, the compact scenario here is read under its default (no lists) and the new ids must expand by name; task 3.6 runs whichever form the base then has.

The metrics query gains what D1, D5, and D6 need (P's task ids and status events, the message events of assignments' instruction messages, `structured`, `counted`, `ledger_seq`, `replaced_by`, items, `supersedes_result_id`, `task_revision`), in the read's transaction. No table or column is added.

## Acceptance oracles

Table B, bottleneck entries (floor 10). The fixture is a live 7-day read (168 h): 43 tasks blocked before the window, open at the read, with no event in it (7,224 h of dependency), and 12 active tasks with 1,000 h of elapsed time, 200 h of it unknown.

| # | State | Entries |
|---|---|---|
| B1 | the 12 active tasks' known 800 h: execution+fix 480, review-queued 120, dependency 120, review-running 80; agent time F 100, E 300, nF 12, nE 12 | `execution` (480/800) over 12 and `idle-backlog` (43 tasks, 7,224 h, share 7,224/8,224); none of `intentional-wait` (120/800), `queue-investigation` (120/800), `insufficient-coverage` (200/1,000), `rework` (100/400) |
| B2 | the same records through the base rule at the same live read, where the legacy query loads all 55 tasks | (control) `intentional-wait` only (7,344/8,024); not `execution` (480/8,024), `queue-investigation` (120/8,024), or `insufficient-coverage` (200/8,224) |
| B3 | B1 with known 800 h: execution+fix 400, dependency 200, review-queued 120, review-running 80 | `execution` and `intentional-wait`, both over 12; `idle-backlog` |
| B4 | only idle tasks | `idle-backlog` only |
| B5 | no idle task | no `idle-backlog` |
| B6 | mail only; stale running assignment only | idle |
| B7 | turn end only; `claimed` event only | active |
| B8 | the task's only span closes exactly at `from` | outside P |
| B9 | past window; task blocked throughout, closed after `to`; read before and after the close | idle in P both times; stage metrics as the base's each time (the base omits the task after the close) |
| B10 | `claimed` at `to` − 1 min, `delivered` at `to` + 1 min | active; running from the claim |
| B11 | `claimed` in the window, `requeued` after `to`; read before and after the requeue | active both times; running from the claim to `to` |
| B12 | `delivered` in the window, `released` after `to`; read before and after the release | active both times; running from the delivery to `to` |
| B13 | `claimed`, `retried`, `claimed` again, all in the window | two attempts; the first ends at the retry |
| B14 | accepted and reopened before `to`, the same result re-accepted after `to`; read before and after | the reopened span ends at `to` both times |
| B15 | no status event, row closed | outside P, counted as unplaced |

Table R, rework (F, E, R in hours; nF, nE, union in tasks):

| # | F | E | R | nF | nE | union | Entry |
|---|---|---|---|---|---|---|---|
| R1 | 474 | 89 | 0 | 20 | 14 | 20 | execution form, 474/563 |
| R2 | 474 | 89 | 400 | 20 | 14 | 20 | execution form, 474/563 (control: R in the denominator gives 474/963 and no entry) |
| R3 | 40 | 90 | 0 | 12 | 12 | 12 | none |
| R4 | 30 | 30 | 0 | 12 | 12 | 12 | execution form, 1/2 |
| R5 | 30 | 10 | 0 | 4 | 4 | 4 | execution form, insufficient |
| R6 | 100 | 20 | 300 | 15 | 10 | 15 | execution form, 100/120 |
| R7 | 100 | 20 | 300 | 15 | 9 | 15 | all-agent-time form applies, 100/420, none |
| R8 | 100 | 5 | 60 | 15 | 2 | 15 | all-agent-time form, 100/165 |
| R9 | 80 | 0 | 80 | 15 | 0 | 15 | all-agent-time form, 1/2 |
| R10 | 40 | 0 | 100 | 15 | 0 | 15 | none |
| R11 | 0 | 0 | 0 | 0 | 0 | 0 | none |

Properties:

- PM1 (the stage metrics are untouched): for any seeded history and any window, live or past, `stage_elapsed_hours` and `agent_execution_hours` have the base's values, breakdowns, and drill lists. Seed `0x524c4d31`, 200 cases.
- PM2 (partition, as of the end): active and idle are disjoint and their union is P; and appending any records dated at or after `to` (status changes, re-acceptances, mailbox transitions including requeue, release, and retry, results, submissions, turns) leaves P, the active set, the attempts, and every entry of that window unchanged. Seed `0x524c4d32`, 200 cases.
- PM3 (one assessment): for any seeded history, team, window, and end, the digest's reader and the Metrics reader receive equal prepared inputs and return equal entries. Seed `0x524c4d33`, 100 cases.
- PM4 (loop metrics as of the end): the repeat share's numerator never exceeds its denominator; a result with no proven-earlier reviewed result contributes nothing to it; result order never contradicts a stored link; and appending any submissions, replacements, results, or checks dated at or after `to` leaves all four loop metrics of that window unchanged. Seed `0x524c4d34`, 200 cases.

## Risks / Trade-offs

- [The assessment counts tasks the stage metrics do not show for a past window, and counts a reopened task's later span where they stop at the first acceptance] → Stated in the spec; the alternative changes historical stage values.
- [Tasks closed before status events existed, and assignments with no event history, cannot be placed] → Left out and counted as unplaced, never filled from a mutable row.
- [A long task with no event on a quiet day is idle in the 1d digest] → Its turn ends keep it active while an agent works; otherwise the idle entry reports it.
- [Tasks without contracts are invisible to the repeat share] → Shown as the uncited count.
- [Unreviewed results mostly read `unknown` as a cause] → No durable record says more today; the breakdown stays honest.
- [The digest does not show backlog size] → Kept as it is on purpose; the values are one click away in Metrics.
- [More rows in the metrics read] → Task 3.1 records statement count and duration against the base on the largest fixture.

## Migration Plan

No schema change. Deploying raises the definition version; reports frozen earlier keep theirs. Rolling back to the version-2 build is supported under two conditions this change enforces or pins: no stored proposal effect names a new id (D7's refusal), and that build's snapshot readers ignore unknown metric ids and bottleneck rules (task 1.1, on the unchanged base). If the second does not hold, the change stops there and the Lead decides the scope; the old build cannot be patched after the fact.

## Implementation contract

- A1: The four existing rules read P's active tasks, independently and with unchanged thresholds (B1–B3, B6, B7).
- A2: P, attempts, and activity are judged from append-only records before `to`: status events and message events, never `accepted_at`, `claimed_at`, or `delivered_at` (B8–B15, PM2).
- A3: `idle-backlog` is present exactly when P has an idle task (B1, B4, B5).
- A4: `rework` fires as Table R gives, in the stated form.
- A5: The loop metrics have D5's and D6's cohorts, ordering, attribution, samples, and breakdown, as of `to` (PM4).
- A6: The four new ids are refused as proposal effects with nothing written; earlier ids are accepted as before.
- I1: The stage metrics are unchanged, live and past (PM1).
- I2: Both readers produce the same assessment (PM3).
- I3: The digest's code, hash parts, stored shape, and view are unchanged; a changed digest stores the new entries whole, and a size-only change stores a no-change digest.
- I4: No table, column, or Prometheus series is added.
- Scope: `src/server/metrics/**`, `src/shared/processMetrics.ts`, the Metrics tab's bottleneck and quality sections under `src/client/components/team/`, `docs/architecture/metrics.md`, `docs/operations/process-observability.md`, and this change's directory.
- V1: `bun run check --full-properties` on the clean committed tree.
- V2: every scenario of both deltas has a `// @covers` test.
- X1: no change to `delivery-outcome-metrics`, recommendation kinds, or user-level configuration.
