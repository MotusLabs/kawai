# Design

The four definitions marked "proposed by the author" below (D1's treatment of mail, D4's threshold, D5's clause match, D7's unchanged export) were chosen by the proposal's writer when the owner asked to move the draft forward; the owner has not ruled on them.

## Context

Facts read from the base (master a48c7c7d), none run; task 1.1 pins each as a test before any other edit.

- `assessBottlenecks` (`src/server/metrics/stages/bottlenecks.ts`) takes one value, `stage_elapsed_hours`, and reads its breakdown by primary cause. The four rules are judged independently, so more than one can fire: queue at 25% of known time, wait at 25%, execution at 50%, unknown at 50% of all time. The task count is the metric's drill total, and fewer than `MIN_SAMPLE` (10) marks an entry insufficient.
- The stage metrics load a task cohort in `loadMetricsInputs` (`metricsQuery.ts`): tasks with a status event, result, finding, or acceptance in `[loadFrom, end)`, plus every task whose status is open now. A task that was open during a past window and has since been closed, with no event in range, is not loaded.
- `taskPartition` (`stages/workflowFamilies.ts`) runs a task's elapsed time from creation to its first acceptance, else its last close before the read's end, else that end, and `stageObservations` emits only positive overlap with the window. A `dependency` interval is a `blocked` status span.
- `loadStageRows` (`stages/stageFacts.ts`) reads an assignment's start as `COALESCE(delivered_at, claimed_at)` with no cutoff. Both are mutable copies: `syncFromMail` (`assignmentStore.ts`) clears or overwrites the assignment's claim when its mail is released or requeued, and the mail row's own times follow its current state. The append-only history is `team_message_events`, keyed by `(message_id, seq)`: the send writes the first row (`sent`, or `dead-lettered` for a message over the hop limit) with a null `prev_state`, and every later transition writes one row in its own transaction with the state it left (`mailboxStore.ts` `logged`). An assignment's `message_id` is set in its dispatch transaction.
- Mailbox transitions (`mailboxStore.ts`, `mailboxSql.ts`, `mailboxRetry.ts`, `parkedCancel.ts`): `claimed` moves a queued, reserved, or request-held message to claimed; `pushed` leaves it claimed; `delivered` comes from claimed or uncertain; `held-uncertain` only from claimed; `parked` from delivered or parked and `unparked` back to delivered; `requeued` (from claimed or a pre-claim hold), `released` (from delivered or parked), and `retried` from uncertain return it to queued and clear the claim; `retried` from dead also returns it to queued; `forwarded`, `dead-lettered`, `cancelled`, and `discarded` are terminal, and a forwarded or dead-lettered row keeps its stored claim. A claimed message cannot be retried.
- The migration that created `team_task_status_events` wrote one row for each task already closed, with a null `from_status` and `at` set to the task's `updated_at` (`taskStatusEventsSchema.ts`). `setStatus` always writes a non-null `from_status`, so a null one marks the synthetic row, and its time is only an upper bound of the real close.
- `stageIntervals` (`stages/stageFacts.ts`) ends a review interval at the earliest of the handoff's first findings, the assignment's supersession, the reviewed result's supersession, and the task's settlement, and a fix or execution interval at the earliest of the next result after its start, the assignment's supersession, and the settlement.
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

Every fact below is read with its time before `to`; no mutable copy is read. The one record read whatever its time is the migration's synthetic close row, which is written once and never changes.

Elapsed spans. A task's open spans come from `team_tasks.created_at` and its status events before `to`: a span opens at creation, or at a move out of `done` or `cancelled`; it closes at a move into `done` or `cancelled`, else at `to`. Population P of `[from, to)` is the tasks whose spans overlap the window by more than zero. An acceptance counts only through the status change it causes; `accepted_at` and the journal are not read, so a reopened task's later span is elapsed time here, where the stage metrics stop at the first acceptance. The stage metrics keep their own rule.

P is loaded beside the stage metrics' inputs and adds no task id to them: the legacy cohort misses tasks that were open then and are closed now, and widening it would change the values the stage metrics report for past windows.

Coverage of older task histories. A task with the migration's synthetic close row (null `from_status`) was closed before status changes were recorded. The row is immutable and is read as a coverage bound whatever the window: `[created_at, at)` is an unplaced prefix, no span is derived from it, and the task is counted in `unplaced.tasks` for every window that prefix overlaps. A later recorded move out of `done` or `cancelled` opens a span as usual, so the same task can be counted as unplaced and hold a proved span in P. A task with no status event is open since creation. An acceptance that changes no status leaves no dated durable record and is not read.

Assignment states. For an assignment of a task of P, the events of its `message_id` in `team_message_events`, in `seq` order, with `created_at` before `to`, are read as a sequence of proved mailbox states. Each event proves the state the store's transition leaves:

| Event | State it proves | Class |
|---|---|---|
| `sent`, `requeued`, `released`, `retried` | queued (a scheduled message is queued) | waiting |
| `reserved` | spawning | waiting |
| `held-for-request` | awaiting-request | waiting |
| `claimed`, `pushed` | claimed | waiting |
| `held-uncertain` | uncertain | none |
| `delivered` | delivered | running |
| `parked` | parked | paused |
| `unparked` | delivered | running, only as below |
| `forwarded`, `dead-lettered`, `cancelled`, `discarded` | forwarded, dead, cancelled, discarded | terminal |

An event is coherent with its predecessor when its `seq` is the predecessor's plus one and its `prev_state` is the state the predecessor proved; the first event is coherent when its `seq` is 1 and it is the send (`sent`, or `dead-lettered` for a message over the hop limit, both with a null `prev_state`). A state is proved from its event's time to the time of the next coherent event. The last visible event proves its state onward, up to the stops below. A break is a visible event that is not coherent with its predecessor (a missing `seq`, a `prev_state` that does not match, or a first event that is not the send).

At a break, every proved segment ends at the time of the last coherent event before it: that event's own state is proved for no time, and nothing between it and the breaking event is given to the assignment. The supported prefix is kept. After a break, the breaking event and those coherent with it prove states again only from sufficient evidence: an event whose kind and `prev_state` are a transition the store can write, and that proves a waiting state, proves waiting from its own time; a `delivered` event proves running from its own time. A `parked` or `unparked` event after a break proves neither: an unpark resumes running only when the delivery, the park, and the unpark are one coherent run, and it never carries a delivery from before a break forward. A terminal event after a break proves terminal.

An attempt is one coherent run that begins at a `claimed` event, or at a `delivered` event that follows a break, and ends at the next `requeued`, `released`, `retried`, or terminal event, or at a break. A park and its unpark stay inside one attempt. A terminal event ends the attempt and the waiting whatever claimant the row keeps, and a later real `retried` starts waiting again from its own time.

Stops. Every proved running, paused, or waiting segment of an assignment is cut at the earliest of: the semantic stop the stage metrics use for that kind of assignment, read before `to` (review: the handoff's first findings, the assignment's supersession, the reviewed result's supersession; fix and execution: the next result after the segment's attempt began running, the assignment's supersession); the close of the task's open span; and `to`. Waiting is also cut to begin no earlier than the assignment's creation.

Coverage of message histories. A history with no break is complete. A complete history may hold no claim at all (a queued instruction, or one that went terminal while queued, such as the over-limit dead-letter at the send, which has no waiting): zero running, full coverage. An assignment whose visible history has a break, at its start or inside it, is partial, and an assignment with no `message_id` or no visible event has no history. Both are counted in `unplaced.assignments`. A partial history contributes exactly the segments proved above; each visible `claimed` or `delivered` event is still activity. Nothing is inferred across a break, and no current column of the message or assignment row is read.

Cause hours inside P use the stage metrics' partition and priorities over these inputs: `dependency` from `blocked` status spans; holds from the plan hold and pause rows with their own start and end times before `to`; and the assignment's proved segments. Running and paused segments carry the assignment's cause (fix, execution, or review-running). Waiting segments of a review handoff are `review-queued`; waiting segments of a fix or execution assignment carry no cause. Uncertain and terminal states, and time no event proves, carry no assignment cause: that time goes to an independent hold or dependency when one covers it, and is unknown otherwise.

Elapsed time and agent time differ on a pause. A paused segment keeps the assignment's cause in elapsed time, under the ordinary cause priorities, and is left out of accumulated agent hours: those count only proved running segments. So a fix delivered at 09:00, parked from 10:00 to 13:00, with its result at 14:00, has five elapsed fix hours and two accumulated ones.

The mutable copies a later transition rewrites are never read, and only events before `to` are walked, so the same retained events give the same segments whatever is written later: a claim inside a window that is requeued after `to` stays a claim in that window, and a delivery released after `to` keeps running to `to`.

### D2. One prepared input, two readers

The assessment takes a prepared input built by one function from P:

- elapsed hours by primary cause over active tasks, and their count;
- the idle tasks' count, elapsed hours in the window, and ages at `to`;
- the `unplaced` counts of D1, tasks and assignments;
- accumulated agent hours by running cause over active tasks (running evidence only, D1), with nF (tasks contributing fix time), nE (tasks contributing execution time), and their union.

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

Repeat-citation order comes from the stored link first; this order decides only which reviewed results are earlier for a repeat. Y is proven later than X when X is an ancestor of Y through `supersedes_result_id`. When no chain of links connects two results of a task in either direction (results written before the link existed), Y is proven later than X when X's `created_at` is strictly earlier. Two unlinked results with equal times are unordered: neither is earlier. Ids never decide order, so a successor whose random id sorts before its predecessor's is still the later result.

A reviewed result, for a window ending at `to`, has a submission effective at `to`. An item is of eligible kind when it is a `finding` with class accepted, or a disposition that keeps its finding open, in an effective failing submission, with a non-null `clause_id`. Advisory, unsupported, out-of-contract, and resolved items are never of eligible kind.

Cohort (the denominator): items of eligible kind in submissions recorded in the window, on a result that has at least one proven-earlier reviewed result. Repeat (the numerator): a cohort item whose `clause_id` equals that of an item of eligible kind on a proven-earlier reviewed result of the task. The earlier item needs no cohort membership: an accepted item on the task's first reviewed result is not in the cohort and does supply citations for its successors. An item that would be in the cohort but for a null `clause_id` is counted as uncited in coverage.

Proposed by the author: matching on `clause_id` only. A task without a contract cites the revision identity on every item, so matching on clause text would call every second-round item a repeat; such tasks contribute nothing and the uncited count shows it.

`repeat_finding_share`: one observation per task with `num` repeats and `den` cohort items. The value is Σnum / Σden. The sample is the number of tasks with `den > 0`, in the whole read and in each slice, through a new aggregation that counts observations instead of the denominator; the drill list is those tasks. Attribution is `taskOwner`, the guard `first_pass_yield`, lower is better. `taskOwner` and the guard keep their installed rule, the first result by `created_at` then id, and the lineage order does not touch them. Witness: X by writer A and its recorded successor S by writer B carry one time and S's id sorts first; counted failing reviews cite A3 on X and then on S. S's item is a repeat by lineage, the installed order makes S the task's first result and B its owner, so the repeat, the unreviewed observation for X, and the task's `first_pass_yield` all sit in B's slice and A's slice gets nothing from the task.

### D6. Sessions per reviewed task, and unreviewed results

`writer_sessions_per_reviewed_task` and `reviewer_sessions_per_reviewed_task`: cohort is tasks with a submission effective at `to` and recorded in the window, once each; values are distinct result submitters and distinct authors of effective submissions, over records before `to`; a human is one identity. Team side, context role, no guard.

`unreviewed_result_share`, for a result X submitted in the window, with S the result whose `supersedes_result_id` is X:

1. S is visible (its `created_at` is before `to`): X is reviewed when a counted submission on X is effective at the cutoff S's `created_at`, that is, recorded strictly before S and not replaced before S; otherwise X is unreviewed.
2. S is not visible: X is reviewed when a counted submission on X is effective at `to`; otherwise X is pending and left out.

The cutoff freezes the answer: a review Q1 recorded before S keeps X reviewed when Q2 replaces Q1 after S, and a review first recorded at or after S, or at or after `to`, changes nothing. A review and a successor with equal times read as unreviewed. One observation per reviewed or unreviewed result, the existing ratio aggregation, sample the denominator. Breakdown `replacedAfter`: `task-revision` when S's `task_revision` is higher than X's, else `unknown`. Checks are not read: no stored fact is a failed verdict on the exact result, a missing or warning `recorded` fact is not a failure, and `branches` describes peers. This is a stated limit, not new telemetry. Attribution is `taskOwner` (the first result in the installed order, also when another writer submitted X), guard `first_pass_yield`, lower is better. The successor here is always the exact recorded link, never an order.

### D7. Version, surfaces, rollback

`METRIC_DEFINITION_VERSION` becomes 3. Stored snapshots keep their version and values.

- Metrics tab and `team_metrics` detail full: the whole read. Compact: the same value, sample, baseline, and flags; lists cut by the existing projection with totals and `projectionTruncated`; the 32,000-byte budget unchanged. Cut lists are reached with `team_metrics_drill`, live at the issuing read's end and from a frozen report.
- Digest: unchanged code and contract (`process-recommendations`, "Each team receives one daily reassessment digest"). The bottleneck part of its evidence hash stays rule and sufficiency, beside the recommendation and experiment parts. A changed digest stores the whole entries, so the new entries are stored with their values and new fields; the view shows their rule and sufficiency. With recommendations and experiments unchanged, a change in an entry's count, age, share, or form alone leaves the hash equal: the next digest is still stored, as no-change, with empty lists and the previous digest's id.
- Reports: the four new ids are refused as a proposal's expected effect at the server write (`reportService.ts`), before any row is written, while the version-2 reader is a supported rollback target. That reader dereferences every stored effect's registry entry, so a stored effect on an id it does not know would throw; snapshots are safe only if it ignores unknown ids and rules, which task 1.1 pins on the base. Lifting the refusal is a later change.
- Proposed by the author: the Prometheus export gains nothing.

Other active changes, compared against the base: `bounded-metrics-and-task-get` replaces the compact default (no drill lists, named-metric expansion with cursors) and `process-observability` adds requirements to the same two capabilities. Neither shares a requirement with this change and neither is a prerequisite. If `bounded-metrics-and-task-get` lands first, the compact scenario here is read under its default (no lists) and the new ids must expand by name; task 3.6 runs whichever form the base then has.

The metrics query gains what D1, D5, and D6 need (P's task ids and status events, the message events of assignments' instruction messages, `structured`, `counted`, `ledger_seq`, `replaced_by`, items, `supersedes_result_id`, `task_revision`), in the read's transaction. No table or column is added.

## Acceptance oracles

Table B, bottleneck entries (floor 10). Fixture for B1–B3, a live 7-day read (168 h) written through the production services, every assignment delivered at its claim, sequential, never parked, so each cause's accumulated hours equal its primary elapsed hours:

- 43 tasks blocked before the window, open at the read, with no event in it: 7,224 h of dependency. The legacy query loads them because they are open.
- 8 tasks of type A, created 80 h before the end: 15 h before the first delivery (unknown), execution 35 h to its result, review-queued 10 h, review-running 5 h to its findings, then blocked 15 h to the end.
- 4 tasks of type B, created 90 h before the end: unknown 20 h, execution 30 h, review-queued 10 h, review-running 10 h, then a fix delivered and running 20 h to the end.

Sums over the 12: elapsed 1,000 h; unknown 200; known 800 = execution 400, fix 80, review-running 80, review-queued 120, dependency 120. Agent time F 80, E 400, R 80; nF 4, nE 12, union 12. The existing execution rule reads execution, fix, and review-running together.

| # | State | Entries |
|---|---|---|
| B1 | the fixture, new assessment | `execution` (560/800) over 12 and `idle-backlog` (43 tasks, 7,224 h, share 7,224/8,224); none of `intentional-wait` (120/800), `queue-investigation` (120/800), `insufficient-coverage` (200/1,000), `rework` (80/480) |
| B2 | the same records through the base rule at the same live read, where the legacy query loads all 55 tasks | (control) `intentional-wait` only (7,344/8,024); not `execution` (560/8,024), `queue-investigation` (120/8,024), or `insufficient-coverage` (200/8,224) |
| B3 | the fixture with type A's execution 25 h and blocked 25 h: execution 320, fix 80, review-running 80, review-queued 120, dependency 200 | `execution` (480/800) and `intentional-wait` (200/800), both over 12; `idle-backlog`; no `rework` (80/400) |
| B4 | only idle tasks | `idle-backlog` only |
| B5 | no idle task | no `idle-backlog` |
| B6 | mail only; stale running assignment only | idle |
| B7 | turn end only; `claimed` event only | active |
| B8 | the task's only span closes exactly at `from` | outside P |
| B9 | past window; task blocked throughout, closed after `to`; read before and after the close | idle in P both times; stage metrics as the base's each time (the base omits the task after the close) |
| B10 | `claimed` at `to` − 1 min, `delivered` at `to` + 1 min | active by the claim; zero running |
| B11 | `claimed` in the window, `requeued` after `to`; read before and after the requeue | active both times; zero running both times |
| B12 | `delivered` in the window, `released` after `to`; read before and after the release | active both times; running from the delivery to `to` |
| B13 | one message: `claimed`, `held-uncertain`, `retried`, `claimed`, `delivered` | two attempts; the first has no running time, the second runs from its delivery |
| B14 | accepted and reopened before `to`, the same result re-accepted after `to`; read before and after | the reopened span ends at `to` both times |
| B15 | a task with the synthetic close row at T; windows before T, across T, and after T | `unplaced.tasks` counts it in the first two; outside P in all three |
| B16 | B15's task reopened by a recorded status change at T2 > T | a span from T2 in P; still counted for windows overlapping the prefix |
| B17 | fix `delivered` 09:00, result 10:00, `released` 14:00 | 1 h fix (the semantic stop first) |
| B18 | fix `delivered` 09:00, `released` 10:00, result 14:00 | 1 h fix (the mail stop first) |
| B19 | review `delivered` 09:00, reviewed result superseded 09:20, findings 09:30, `forwarded` 12:00 | 20 min review-running |
| B20 | execution `delivered` 09:00, task cancelled 11:00, `dead-lettered` 12:00 | 2 h execution (the span's close first) |
| B21 | `delivered` 09:00, `dead-lettered` 10:00, the row keeping its claimant; no result | 1 h |
| B22 | fix `delivered` 09:00, `parked` 10:00, `unparked` 13:00, result 14:00 | one attempt; elapsed fix 5 h; accumulated fix 2 h |
| B22b | fix `delivered` 09:00, `parked` 10:00, `cancelled` 12:00, no result | elapsed fix 3 h; accumulated fix 1 h |
| B22c | (pure) an `unparked` event with no open attempt | no attempt, no running |
| B23 | a complete history of `sent` only; a complete history of the over-limit `dead-lettered` send only | no attempt, zero running, not unplaced; a review waits from the `sent` in the first and not at all in the second |
| B24 | first visible event `delivered` at 09:00 with `seq` 3, result 11:00 | 2 h running; counted in `unplaced.assignments` |
| B25 | an assignment with no `message_id` | no running; counted in `unplaced.assignments` |
| B26 | review `sent` 08:00, `delivered` 09:00, `dead-lettered` 10:00 with the claimant kept; task and reviewed result open at 17:00, no findings | review-queued 1 h, review-running 1 h; no assignment cause in [10:00, 17:00) (control: the complement of running gives 7 queued hours) |
| B27 | B26, then really `retried` 13:00 and `delivered` 14:00; also read with `to` 12:00 before and after the retry | review-queued [08:00, 09:00) and [13:00, 14:00), review-running [09:00, 10:00) and from 14:00; [10:00, 13:00) never queued; the 12:00 read equals B26's both times |
| B28 | B22's production-written history with only its `parked` row removed | counted in `unplaced.assignments`; elapsed fix 0 h and accumulated 0 h (the delivery is the last coherent event; the unmatched `unparked` revives nothing); the intact history gives 5 h and 2 h |
| B29 | production-written `delivered` 09:00, `parked` 10:00, `unparked` 13:00, `parked` 14:00, `unparked` 15:00, result 16:00, with the first park and unpark rows removed, so the second `parked` row's `prev_state` matches the delivery | the missing `seq` alone is a break: unplaced, 0 h running (intact: elapsed 7 h, accumulated 3 h) |
| B30 | review `sent` 08:00, `delivered` 09:00, `parked` 10:00, `released` 12:00, `claimed` 12:30, `delivered` 13:00, findings 14:00, with the `parked` row removed | unplaced; review-queued [08:00, 09:00) and [12:00, 13:00) (the release is a valid transition proving queued); review-running [13:00, 14:00) only; nothing in [09:00, 12:00) |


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
- PM2 (partition, as of the end): active and idle are disjoint and their union is P; and appending any records dated at or after `to` (status changes, re-acceptances, mailbox transitions including requeue, release, and retry, results, submissions, turns) leaves P, the active set, the attempts, their running intervals, both `unplaced` counts, and every entry of that window unchanged; accumulated hours of a cause never exceed its proved running segments; no assignment cause lies after a terminal event and before a later `retried`; and removing any interior event rows from a history never raises any assignment hour. Seed `0x524c4d32`, 200 cases.
- PM3 (one assessment): for any seeded history, team, window, and end, the digest's reader and the Metrics reader receive equal prepared inputs and return equal entries. Seed `0x524c4d33`, 100 cases.
- PM4 (loop metrics as of the end): the repeat share's numerator never exceeds its denominator; a result with no proven-earlier reviewed result contributes nothing to it; repeat-citation order never contradicts a stored link; attribution of both shares equals `taskOwner`'s; and appending any submissions, replacements, results, or checks dated at or after `to` leaves all four loop metrics of that window unchanged. Seed `0x524c4d34`, 200 cases.

## Risks / Trade-offs

- [The assessment counts tasks the stage metrics do not show for a past window, and counts a reopened task's later span where they stop at the first acceptance] → Stated in the spec; the alternative changes historical stage values.
- [Tasks closed before status events existed, and assignments with a partial or missing event history, cannot be fully placed] → The unprovable part is left out and counted as unplaced, never filled from a mutable row; what visible events prove is kept.
- [An instruction claimed and worked on without a recorded delivery shows activity and no running time] → Agent hours need running evidence; the claim still makes the task active.
- [A long task with no event on a quiet day is idle in the 1d digest] → Its turn ends keep it active while an agent works; otherwise the idle entry reports it.
- [Tasks without contracts are invisible to the repeat share] → Shown as the uncited count.
- [Unreviewed results mostly read `unknown` as a cause] → No durable record says more today; the breakdown stays honest.
- [The digest does not show backlog size] → Kept as it is on purpose; the values are one click away in Metrics.
- [More rows in the metrics read] → Task 3.1 records statement count and duration against the base on the largest fixture.

## Migration Plan

No schema change. Deploying raises the definition version; reports frozen earlier keep theirs. Rolling back to the version-2 build is supported under two conditions this change enforces or pins: no stored proposal effect names a new id (D7's refusal), and that build's snapshot readers ignore unknown metric ids and bottleneck rules (task 1.1, on the unchanged base). If the second does not hold, the change stops there and the Lead decides the scope; the old build cannot be patched after the fact.

## Implementation contract

### Acceptance

- A1: The four existing rules read P's active tasks, independently and with unchanged thresholds (B1–B3, B6, B7).
- A2: P, attempts, and activity are judged from append-only records before `to`: status events and message events, never `accepted_at`, `claimed_at`, or `delivered_at` (B8–B14, PM2).
- A3: `idle-backlog` is present exactly when P has an idle task (B1, B4, B5).
- A4: `rework` fires as Table R gives, in the stated form.
- A5: The loop metrics have D5's and D6's cohorts, ordering, attribution, samples, and breakdown, as of `to` (PM4).
- A6: The four new ids are refused as proposal effects with nothing written; earlier ids are accepted as before.
- A7: Running starts at a recorded delivery and ends at the earliest of the attempt's close, the semantic stop, the span's close, and `to`; review queue is proved waiting only; parked time is elapsed cause and not agent time; a break ends proved segments at the last coherent event and only a valid waiting event or a delivery proves anything after it; synthetic closes and partial or missing histories are counted as unplaced (B10–B13, B15–B30).

### Invariants

- I1: The stage metrics are unchanged, live and past (PM1).
- I2: Both readers produce the same assessment (PM3).
- I3: The digest's code, hash parts, stored shape, and view are unchanged; a changed digest stores the new entries whole, and a size-only change stores a no-change digest.
- I4: No table, column, or Prometheus series is added.

### Scope

- `src/server/metrics/**`
- `src/shared/processMetrics.ts`
- `src/client/components/team/metrics/**`
- `src/server/__tests__/**`
- `src/client/__tests__/metrics*.test.tsx`
- `src/client/__tests__/workflowMetrics.test.tsx`
- `tests/e2e/chat-process-metrics.spec.ts`
- `docs/architecture/metrics.md`
- `docs/operations/process-observability.md`
- `openspec/changes/rework-loop-metrics/**`

### Verification

- V1: `bun run check --full-properties` on the clean committed tree.
- V2: every scenario of both deltas has a `// @covers` test.

### Excluded

- X1: no change to `delivery-outcome-metrics`, recommendation kinds, or user-level configuration.
