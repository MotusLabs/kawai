# team-process-metrics Specification

## Purpose
Computes a fixed set of development-process metrics for one team over 1-, 3-, and 7-day windows, each with its sample size, baseline, and paired guard, and shows the same numbers to the human in the Team page and to agents through a read-only tool.

## Requirements

### Requirement: Metrics are computed per team and window at read time
Kawai SHALL compute the metric set for one team over a window of 1, 3, or 7 days ending at the time of the read, from that team's durable records only. Metric values SHALL NOT be stored. The same team, window, slice, and end time SHALL yield the same values on every surface.

#### Scenario: Two surfaces, one number
- **WHEN** the human's Metrics tab and an agent's `team_metrics` call read the 7d window at the same moment
- **THEN** both report identical values

#### Scenario: Another team's records
- **WHEN** another repository's team delivers mail in the window
- **THEN** none of it counts toward this team's metrics

### Requirement: Window cohorts are read with their full history
A metric's cohort SHALL be chosen by an event inside the window (a first `done`, a delivery, a submission, a finding, a turn end). Each member's history SHALL then be read whole, whenever it happened: creation, every status transition, every result and finding, every recorded turn, and the agent start before each. An interval crossing the window's start SHALL count only its part inside.

#### Scenario: Task created long before the window
- **WHEN** a task created 20 days ago is first done inside the 7d window
- **THEN** it is in the lead-time cohort with its full 20-day lead time

#### Scenario: Reopened task closed again
- **WHEN** a task first done 10 days ago is reopened and done again inside the 7d window
- **THEN** it is not in the window's lead-time cohort, and its reopen counts toward reopen rate

#### Scenario: Tokens before the window
- **WHEN** a task first done in the window had turns 9 days earlier
- **THEN** those turns count toward its tokens per task

#### Scenario: History pruned
- **WHEN** a cohort task's earliest turns are older than usage retention
- **THEN** its tokens value is marked partial

### Requirement: Every value carries its sample, baseline, and sufficiency
Each metric value SHALL carry its sample size `n`, the same metric over the immediately preceding window of equal length as its baseline, and an insufficient-sample flag when `n` is below 10. A metric with `n` of 0 SHALL read as no data, never as zero. The threshold SHALL be shown wherever the flag is.

#### Scenario: Small sample
- **WHEN** the 1d first-pass review yield rests on 3 reviewed tasks
- **THEN** it shows `n = 3`, its baseline, and the insufficient-sample flag

#### Scenario: No data
- **WHEN** no task closed in the window
- **THEN** task lead time reads as no data, not 0

### Requirement: Flow metrics
Kawai SHALL report task lead time (creation to first transition to `done`, for tasks first done in the window, p50 and p90) and mail wait (delivery time minus the later of creation and scheduled time, for mail delivered in the window, p50 and p90, normal and urgent apart).

#### Scenario: Reopened and closed again
- **WHEN** a task is done, reopened, and done again in the window
- **THEN** its lead time ends at the first `done`

#### Scenario: Scheduled mail
- **WHEN** mail scheduled for 09:00 is delivered at 09:02
- **THEN** its wait counts as 2 minutes

### Requirement: Quality metrics
Kawai SHALL report first-pass review yield (of tasks whose first result received its first findings in the window, the share where no finding on that result fails), finding fail rate (of findings submitted in the window, the share failing), fix iterations (results per task first done in the window, minus one), and reopen rate (reopens per `done` transition, both in the window).

#### Scenario: First result fails, second passes
- **WHEN** a task's first result gets a failing finding and its second passes
- **THEN** the task counts as not passing first time and has one fix iteration

#### Scenario: Two reviewers disagree
- **WHEN** one reviewer passes a result and another fails it
- **THEN** the result does not count as passing first time

### Requirement: Overhead metrics
Kawai SHALL report each group's share of the team's mail sent in the window, task mail per task first done in the window by sender group, and friction: messages parked, forwarded, held uncertain, or dead-lettered in the window, in total and per task.

#### Scenario: Coordinator load
- **WHEN** the lead sends 40 of 80 messages in the window
- **THEN** the lead's mail share reads 50% with `n = 80`

### Requirement: Capacity metrics
Kawai SHALL report, per profile, limit tax (hours in the window routing treated the profile as cooling, plus hours messages spent parked) and tokens: the team's recorded turn usage in the window by group and profile, and tokens per task first done in the window from all recorded turns of those tasks.

#### Scenario: Coordinator tokens
- **WHEN** the lead's turns run without a task
- **THEN** their tokens count in the group totals but in no task's tokens per task

### Requirement: Cooling time follows the routing rule
Cooling time SHALL reconstruct routing at each instant from a profile's own final events and its provider's provider-scoped finals. Each window's latest final decides its end at the earliest of reset (one hour after the event if unknown), qualifying receipt or routing read boundary. The latest active end decides the profile cooldown. The union SHALL count once within each metric or baseline window.

#### Scenario: A shorter reset supersedes a longer one
- **WHEN** a final event resetting in five hours is followed a minute later by a final event resetting a minute after that
- **THEN** about two minutes of cooling are counted, not five hours

#### Scenario: A short later window does not shorten a weekly one
- **WHEN** a final event for window `seven_day` resets in three days and a later provider-scoped event for window `five_hour` resets two hours after it
- **THEN** cooling counts until the `seven_day` reset (clipped by routing's read window), not the `five_hour` one

#### Scenario: Event outside the read cutoff
- **WHEN** a final event's reset is 30 hours after it
- **THEN** cooling counts only until routing stops reading that event, 24 hours after it

#### Scenario: A sibling model's provider-scoped event counts
- **WHEN** `glm` of provider `zai` has a final provider-scoped event and `glm-flash` of the same provider has no event of its own
- **THEN** `glm-flash`'s cooling time includes that event's cooldown, while a model-scoped window event on `glm` would count in `glm`'s cooling time alone

#### Scenario: A fresh receipt cuts off historical cooling at receipt
- **WHEN** a final event at 09:00 has a reset later that day and matching headroom is received at 09:10
- **THEN** a read ending at 09:05 counts five minutes, one ending at 09:10 counts ten minutes, and a later read spanning the same event counts only ten minutes for it, including after restart

#### Scenario: Overlap and renewed limits use their own intervals
- **WHEN** another window stays active past a recovery receipt and a new final event of the recovered window arrives later
- **THEN** cooling is the union of the applicable intervals, clipped separately to the metric and baseline windows, and the new event starts its own interval

#### Scenario: Recovery and actual park time are counted separately
- **WHEN** a receipt ends cooling and advances a parked resume whose holder remains busy
- **THEN** cooling time is cut at receipt but parked time continues until the work's park episode actually closes

#### Scenario: A later receipt leaves a frozen report alone
- **WHEN** a report snapshot has already been stored and a later receipt ends a time-window cooldown
- **THEN** fresh metric reads use the receipt when within their cutoff, and the stored snapshot remains unchanged

### Requirement: Guard metrics are paired and shown together
Each efficiency metric SHALL be shown beside its fixed guard: task lead time with the share of done tasks that have an accepted result; group mail share, fix iterations, and finding fail rate with reopen rate; tokens per task with first-pass review yield for the same slice. No surface or tool SHALL change a metric's definition or its guard.

#### Scenario: Faster but unverified
- **WHEN** lead time drops while the accepted-result share also drops
- **THEN** both appear side by side for the same window

### Requirement: Coverage shows what the records miss
Kawai SHALL report, for tasks first done in the window, the share with at least one result, with findings on a result, and with an accepted result, and SHALL state beside quality metrics that work reviewed only by mail is not counted.

#### Scenario: Reviews by mail only
- **WHEN** most tasks close without submitted results or findings
- **THEN** coverage shows the low shares and the quality metrics show their small `n`

### Requirement: Each metric declares whose work it measures
Each metric SHALL declare one attribution side: author (the task's owner: first-pass yield, fix iterations, tokens per task), reviewer (each finding's author: finding fail rate), sender (mail metrics), turn (token totals), or team (lead time, mail wait, reopen rate, coverage, limit tax). A metric SHALL be sliceable only on its own side.

#### Scenario: Reviewer metric on the reviewer side
- **WHEN** finding fail rate is sliced by group
- **THEN** each finding counts under its reviewer's group, not the developer's

#### Scenario: Team metric is not sliced
- **WHEN** lead time is shown under a group slice
- **THEN** it is marked not sliceable rather than guessed

### Requirement: Each task has one author-side owner
A task's author-side owner SHALL be the start that produced its first result: the submitter's latest start at or before that result. Each task SHALL count once, wholly under its owner: its first-pass outcome, all its fix iterations, and all its recorded tokens, whoever spent them. A task without a result SHALL fall under `no result`. A slice SHALL also report how many of its tasks had later results from other versions.

#### Scenario: Two developers on one task
- **WHEN** dev A's first result fails review and dev B, under another prompt hash, submits the passing second result
- **THEN** the task counts once under A's start with one fix iteration and all its tokens, and A's slice reports one mixed task

#### Scenario: No double counting
- **WHEN** first-pass yield is sliced by group file hash
- **THEN** the slices' `n` sum to the unsliced `n`

### Requirement: Metrics can be sliced
Kawai SHALL slice a metric by the group, profile, group file hash, or a named memory file's hash of the agent start that did the work on that metric's side: the latest start of that session at or before the work. A slice SHALL keep its own `n`, baseline, and flag. Work with no recorded start SHALL fall into an `unrecorded` slice.

#### Scenario: Comparing reviewer prompt versions
- **WHEN** reviewers ran under two group file hashes in the 7d window
- **THEN** finding fail rate sliced by group file hash shows each reviewer hash's value and `n`

#### Scenario: Comparing developer prompt versions
- **WHEN** devs ran under two group file hashes
- **THEN** first-pass yield sliced by group file hash splits by the hash each task's owner ran under

#### Scenario: Two reviewers on one result
- **WHEN** two reviewers with different prompt hashes each file findings on one result
- **THEN** each finding counts once under its own reviewer's hash

#### Scenario: Work before recording began
- **WHEN** a result was submitted before agent starts were recorded
- **THEN** it counts under `unrecorded` when sliced by prompt version

### Requirement: The Team page has a Metrics tab
The Team page SHALL have a Metrics tab with a window choice (1d, 3d, 7d) and a slice choice, showing every metric with its value, `n`, baseline, flag, and guard, grouped by family, and SHALL let the human open the tasks and threads behind a metric. Controls SHALL disable while disconnected.

#### Scenario: Drill-down
- **WHEN** the human opens the friction metric for the 3d window
- **THEN** the affected messages are listed and each opens its thread

#### Scenario: Location restored
- **WHEN** the human reloads the page on the Metrics tab with the 7d window chosen
- **THEN** the Metrics tab opens with the 7d window

### Requirement: Agents read metrics through a read-only tool
The `kawai-team` server SHALL offer `team_metrics` (a window, an optional slice, an optional `detail` of `compact` (default) or `full`), returning the caller's team metrics with the Metrics tab's values. A compact read SHALL stay under 32 KB, keep every value, `n`, baseline, and flag, and mark each shortened list with its total; a full read SHALL return every drill row. Neither SHALL change anything, need approval cards, or change a metric definition, guard pairing, or sample threshold.

#### Scenario: Lead reads its team
- **WHEN** the lead calls `team_metrics` with window `7d`
- **THEN** it receives its own team's metric set with `n`, baselines, flags, and guards, in under 32 KB

#### Scenario: Unknown window
- **WHEN** an agent calls `team_metrics` with window `30d`
- **THEN** the call is refused naming the allowed windows

#### Scenario: Same values as the tab
- **WHEN** the Metrics tab and a compact `team_metrics` call read the 7d window in the same cache period
- **THEN** every value, `n`, baseline, flag, and the measurement status are identical

#### Scenario: Compact marks shortened lists
- **WHEN** a compact read shortens a metric's message drill list of 2,595 refs
- **THEN** the metric carries at most 50 of them, `messagesTotal` 2,595, and the read is marked `projectionTruncated`

#### Scenario: Full detail is lossless
- **WHEN** an agent calls `team_metrics` with window `7d` and detail `full`
- **THEN** every drill row, breakdown row, and slice row equals the tab's read

#### Scenario: Measurement status in both details
- **WHEN** the export families are budget-unavailable
- **THEN** compact and full reads both carry the measurement status `budget-unavailable`

### Requirement: Agents page metric drill lists
`team_metrics_drill` SHALL page one drill list (`tasks`, `messages`, or `toolStreaks`) of one metric from a live window or a report of the caller's team, each page with the list's total and a cursor bound to team, source, window end, metric, list, page size, and, for tool streaks, the high-water mark. Following cursors SHALL reach every entry of unchanged records exactly once. Bad arguments and mismatched or foreign cursors SHALL be refused with no entries.

#### Scenario: Paging a message list to the end
- **WHEN** an agent pages `mail_share` messages for 7d with limit 200 from the first page until the cursor is null
- **THEN** all 2,595 refs are returned once in id order and every page states total 2,595

#### Scenario: Short list ends on its first page
- **WHEN** a metric has 12 task refs
- **THEN** the first page holds all 12, total 12, and a null cursor

#### Scenario: Live pages keep their window end
- **WHEN** page 2 is read an hour after page 1, with source records unchanged
- **THEN** it is computed for page 1's window end, not for now

#### Scenario: Tool streaks keep their high-water mark
- **WHEN** new abandoned streaks are recorded while an agent pages `tool_abandoned_streaks`
- **THEN** the remaining pages and the total stay those of the first page's high-water mark

#### Scenario: Unknown metric or list
- **WHEN** an agent names metric `velocity`, or list `toolStreaks` for a metric without tool streaks
- **THEN** the call is refused naming the allowed values, through either tool runtime

#### Scenario: Cursor bound to its request
- **WHEN** a cursor is malformed, carries another team, or is sent with a different limit
- **THEN** the call is refused with no entries, through either tool runtime

#### Scenario: Another team's report
- **WHEN** a drill names a report of another team
- **THEN** the call is refused as an unknown report

### Requirement: The Metrics tab reads metrics whole
The Metrics tab's reads SHALL NOT be compacted or capped. Every drill entry, breakdown, and slice row stays reachable there, and compacting or paging an agent read SHALL NOT change the value the tab shares with it.

#### Scenario: Tab keeps the whole drill list
- **WHEN** the human opens `mail_share` in the Metrics tab for a 7d window with 2,595 messages behind it, after an agent's compact read in the same cache period
- **THEN** all 2,595 messages are listed

### Requirement: Metric inputs are retained for two windows
Every record a metric reads SHALL be retained for at least 14 days, so the longest window and its baseline are complete. Limit events SHALL be retained 15 days for metrics, while cooldown and routing decisions keep reading only their own window.

#### Scenario: 7d limit tax
- **WHEN** a final limit event happened 10 days ago
- **THEN** it still counts toward the 7d baseline's limit tax

#### Scenario: Routing unaffected
- **WHEN** a final limit event happened 3 days ago
- **THEN** it does not make the profile cool down now

### Requirement: Tool metrics
Kawai SHALL report per window: failure rate by tool/class; the closed-cohort first-attempt success rate of exact `kawai-team` tools, eligible only when the turn's same-snapshot `turn_ended` fact shows coverage version 1 without taint (excluded turns read partial/unrecorded, never successes or zeros); abandoned streaks; and mean failures before recovery. They carry turn attribution and slice by group/profile; every read and push SHALL carry current effective status, even with cached numbers.

#### Scenario: Misleading schema shows up
- **WHEN** in the window `task_submit_result` succeeded on 2 of 10 first attempts and every other `kawai-team` tool on all of them
- **THEN** the first-attempt breakdown reads 20% for `task_submit_result` with `n = 10`

#### Scenario: Weak model gives up more
- **WHEN** the window holds three abandoned streaks, all on one profile
- **THEN** slicing by profile shows all three under that profile

#### Scenario: Tainted turn excluded, not failed
- **WHEN** a turn's closure carries the history-unknown taint
- **THEN** its first attempts are excluded as partial and the metric's coverage states so, rather than counting them as failures or successes

#### Scenario: Status change reaches open views without a refresh
- **WHEN** two teams have the Metrics tab open with cached numbers and the export status alone changes to `budget-unavailable`
- **THEN** both views receive the new status without a report commit or manual refresh, their cached numbers unchanged

#### Scenario: Failed status write shows unknown everywhere
- **WHEN** views are open with cached numbers and a write of either status key fails while its stored value stays the same
- **THEN** direct reads and the scrape show that status `unknown` at once, both views receive `unknown` after one delay, and a repeated failure sends nothing new

#### Scenario: Recovered status is pushed
- **WHEN** a later write or verification of that key succeeds with the stored value unchanged
- **THEN** both views receive the restored status, while an unrelated rolled-back transaction sends nothing

#### Scenario: Status visible while export is disabled
- **WHEN** the export families are budget-unavailable
- **THEN** `team_metrics` reports the measurement status `budget-unavailable` in its compact projection instead of rendering empty tool families as data

#### Scenario: Healthy recovery ticks leave views unchanged
- **WHEN** healthy ticks have unchanged recovery status and counts
- **THEN** checkedAt, raw checkpoint bytes and all-field canonical status stay unchanged, with no cache invalidation or push; failed/unverified recovery still requires a successful process verification

### Requirement: Observation definitions are shared across surfaces
The Metrics view, team tools and Prometheus export SHALL share observation definitions, units and scope. Histogram approximations SHALL be distinguished from exact read-time percentiles.

#### Scenario: Different percentile methods
- **WHEN** Prometheus estimates a percentile from histogram buckets
- **THEN** it is documented as an approximation and is not claimed to equal the Metrics view's exact percentile

### Requirement: Tool metric drill-down opens the first failed call
The Tools drill-down SHALL reach every abandoned streak of the window through any number of pages of at most 50 entries, behind a stable cursor bound to team, slice, window end, page size, and a high-water mark, each page carrying the total; the inline drill stays at most 50 plus the total, with the five longest recovered streaks. Opening one SHALL reveal its first failed call, or report `not-found`, `archived`, or `unreadable` instead of clearing silently.

#### Scenario: Open an abandoned streak
- **WHEN** the human opens an abandoned streak in the 3d window
- **THEN** its chat opens with the first failed tool call revealed

#### Scenario: More abandoned streaks than one page
- **WHEN** the window holds 2,501 abandoned streaks and the tab pages with page size 50
- **THEN** 51 pages of at most 50 entries reach every streak exactly once, and each page carries the total 2,501

#### Scenario: Cursor bound to its request
- **WHEN** a cursor from one slice or page size is sent with another, or the cursor is malformed
- **THEN** the page is refused with an error and no entries

#### Scenario: Later streaks do not shift pages
- **WHEN** new abandoned streaks are recorded while the human pages through the list
- **THEN** the remaining pages and the total stay those of the first page's high-water mark

### Requirement: Tool metric reads avoid multiplicative history scans
Tool metric reads SHALL NOT re-examine a team's entire observation history for each completed turn or live session. They SHALL preserve the requested team's cohort, ordering, and single-read snapshot, including closure facts outside the tool-completion window. This applies to the Metrics tab, agent reads, and report generation.

#### Scenario: Large single-team history
- **GIVEN** a team has thousands of completed turns and unrelated retained observations
- **WHEN** its tool metrics are computed for a window and baseline
- **THEN** closure matching uses the relevant session and turn identities without repeating a team-wide history scan per completed turn
- **AND** returned closures are exactly those with matching tool completions in the requested interval, ordered by their recorded sequence

#### Scenario: Live sessions with unrelated history
- **GIVEN** live sessions and retained tool observations belong to the requested team
- **WHEN** tool metrics determine which sessions are live
- **THEN** matching examines each live session's observations without repeating a team-wide scan per live session
- **AND** a valid live turn remains represented when its session has an in-window tool completion, including one from another turn of that session

#### Scenario: Closure outside the completion window
- **WHEN** a tool completion is inside the requested interval and its same-session, same-turn closure is retained outside that interval
- **THEN** the closure is included with its existing coverage and taint information
- **AND** a completion exactly at the interval start is included and one exactly at the interval end is excluded

#### Scenario: Other identities cannot satisfy a match
- **WHEN** retained tool completions belong only to another team, another session, or another turn
- **THEN** they do not qualify a closure of the requested team, session, and turn

#### Scenario: Concurrent closure commit
- **WHEN** another connection commits a turn closure and removes its live state after the metrics read has established its snapshot
- **THEN** that metrics read keeps the original closure and live-state view
- **AND** a subsequent fresh read sees the committed closure and updated live state

### Requirement: Early advice does not waive evidence sufficiency
Existing sample thresholds SHALL remain on statistical metrics and proposal outcomes. Provisional incident advice SHALL be available below those thresholds, but SHALL retain the small sample flag and SHALL NOT present an undetermined outcome as demonstrated improvement.

#### Scenario: One handoff
- **WHEN** a successful handoff supplies the only comparison sample
- **THEN** its observed outcome can inform provisional advice while the comparative metric remains insufficient

### Requirement: Acceptance time is the primary optimization metric
Kawai SHALL add p50/p90 task creation-to-first-result-acceptance durations, using tasks whose first acceptance falls in the selected window. It SHALL pair them with tokens per accepted task, first-pass review yield, fix iterations and reopen evidence, showing coverage and sample counts. Existing first-done lead time SHALL keep its current definition and name.

#### Scenario: Done without acceptance
- **WHEN** a task is marked done without an accepted result
- **THEN** it can count toward existing first-done lead time but not toward acceptance-time completion

#### Scenario: Reaccepted task
- **WHEN** a task first accepted before the window is reopened and accepted again inside it
- **THEN** it contributes rework evidence without re-entering the first-acceptance cohort

### Requirement: Stage measurements distinguish turnaround and execution
Metrics SHALL show elapsed stage and wait durations separately from accumulated agent execution, with count, coverage and drill-down. Review turnaround SHALL NOT be labeled active review time. Concurrent stage/wait causes SHALL follow the declared non-overlapping task-time attribution while preserving other causes in detail.

#### Scenario: Review handoff still queued
- **WHEN** a task is in review but its handoff has not been delivered
- **THEN** its elapsed review time is classified as queueing rather than reviewer execution

### Requirement: Unfinished work is visible beside completion metrics
Each metric window SHALL also show currently unaccepted open-task count, age distribution and current stage/waits. Closed tasks without acceptance SHALL be shown as a coverage gap. Incomplete usage and unknown intervals SHALL be identified rather than presented as fully measured zeros.

#### Scenario: Completion bias
- **WHEN** short tasks finish while several long tasks remain blocked
- **THEN** completion metrics are accompanied by those unfinished tasks and their ages

### Requirement: Report snapshots keep their definition version
Existing report snapshots SHALL retain the observation definition version and values with which they were created; recommendation evidence and reports SHALL use the same definitions as the Metrics view.

#### Scenario: Definition changes after a report
- **WHEN** a metric definition version changes after a report was submitted
- **THEN** the report still shows its original values with its original definition version

### Requirement: Loop metrics read counted reviews as of the window's end
The loop metrics SHALL read only structured review or QA submissions the findings ledger counted when it recorded them. At a cutoff a submission SHALL be effective when it was recorded before the cutoff and no replacement of it was recorded before the cutoff. Submissions of a task SHALL be ordered by ledger sequence. A reviewed result SHALL be one with a submission effective at the window's end. Text reviews SHALL NOT enter.

#### Scenario: A review replaced after the window still counts in it
- **WHEN** a counted review recorded inside a past window is replaced by its author after that window's end
- **THEN** a read of that window counts the original review and its author, and a read of the window holding the replacement counts the replacement

#### Scenario: A text review
- **WHEN** a result's only review is a text verdict with no structured items
- **THEN** the result is not a reviewed result for the loop metrics

#### Scenario: A counted QA submission
- **WHEN** the ledger counts a structured submission that answers a QA handoff
- **THEN** it is read like a counted review

#### Scenario: Two submissions at the same instant
- **WHEN** two counted submissions of a task carry the same time
- **THEN** the one with the lower ledger sequence is the earlier

### Requirement: Repeat citations follow the recorded successor link
In deciding which reviewed results are earlier for a repeat, a result SHALL be later than another of its task when the other is its ancestor through recorded successor links. Where no chain of links connects two results in either direction, the one with the strictly earlier submission time SHALL be the earlier. Two unlinked results with equal times SHALL be unordered, and neither SHALL count as earlier. A result's id SHALL NOT decide this order.

#### Scenario: A successor at the same instant whose id sorts first
- **WHEN** a result and its recorded successor carry the same time, the successor's id sorts before its predecessor's, and both have counted reviews citing clause A3
- **THEN** the successor is the later result and its A3 item is the repeat

#### Scenario: Unlinked results at the same instant
- **WHEN** two results of a task with no recorded link between them carry the same time and both have counted reviews citing clause A3
- **THEN** neither is earlier and no repeat is counted between them

#### Scenario: Unlinked results at different times
- **WHEN** two results written before successor links were recorded carry different times
- **THEN** the one submitted first is the earlier

### Requirement: Repeat findings are measured by contract clause
Kawai SHALL report the repeat finding share. An item is of eligible kind when it cites a contract clause and, in an effective failing submission, is a blocking item the ledger accepted or a disposition keeping a finding open. The share's items are those of eligible kind recorded in the window on a result with an earlier reviewed result. One is a repeat when an item of eligible kind on an earlier reviewed result cites its clause. Uncited items SHALL be counted apart.

#### Scenario: The same clause fails twice
- **WHEN** a task's first result gets an accepted blocking item on clause A3, and its second result gets a failing review with accepted blocking items on A3 and I2
- **THEN** the second review contributes one repeat of two eligible items

#### Scenario: A new finding id on an old clause is a repeat
- **WHEN** the review of a third result raises an accepted blocking finding with a new id on a clause an eligible item on the first result cited
- **THEN** the item counts as a repeat

#### Scenario: The first reviewed result cannot repeat
- **WHEN** a task's first reviewed result gets three accepted blocking items
- **THEN** none of them enters the share's items

#### Scenario: The first reviewed result supplies citations
- **WHEN** a task's first reviewed result has an accepted blocking item on A3, recorded before the window, and its successor's review in the window has an accepted blocking item on A3
- **THEN** the successor's item is a repeat, although the first result's item is not among the share's items

#### Scenario: An advisory item beside a blocking one
- **WHEN** a failing review of a second result has an accepted blocking item on I2 and an advisory item on A3, and an eligible item on the first result cited A3
- **THEN** the review contributes one eligible item and no repeat

#### Scenario: An item without a contract clause
- **WHEN** an accepted blocking item on a second result names only the task revision and no contract clause
- **THEN** it is left out of the share and counted as uncited in the metric's coverage

#### Scenario: A resolved disposition
- **WHEN** a review of a second result records a finding of the first result as resolved
- **THEN** that disposition is not an eligible item

### Requirement: The repeat share's sample counts tasks
The repeat finding share's value SHALL be all repeats over all eligible items, and its sample SHALL be the number of distinct tasks with at least one eligible item, in the whole read and in each slice. Its drill list SHALL be those tasks. It SHALL be attributed to each task's author-side owner, with first-pass review yield as its guard; both keep their existing first-result rule.

#### Scenario: Twelve items on four tasks
- **WHEN** four tasks each have three eligible items in the window and five of the twelve are repeats
- **THEN** the value is five twelfths, the sample is four, the value is marked insufficient, and the drill list holds the four tasks

#### Scenario: A later writer's task stays with its owner
- **WHEN** a task's first result was submitted by writer A and the result whose review repeats a clause was submitted by writer B
- **THEN** the repeat is counted in A's slice, beside A's first-pass review yield

#### Scenario: An equal-time successor whose id sorts first owns the task
- **WHEN** a result by writer A and its recorded successor by writer B carry the same time, the successor's id sorts first, and counted failing reviews cite clause A3 on A's result and then on B's
- **THEN** B's item is a repeat by the successor link, and it is counted in B's slice beside B's first-pass review yield, because the existing owner rule reads B's result as the task's first

### Requirement: Sessions per reviewed task are counted on both sides
For tasks with an effective counted submission recorded in the window, Kawai SHALL report the mean number of distinct submitters of the task's results and the mean number of distinct authors of its effective counted submissions, both over records dated before the window's end. A task SHALL enter the cohort once per window. A human SHALL count as one submitter or author. Both SHALL be team-side context metrics.

#### Scenario: Three writers and two reviewers
- **WHEN** a task reviewed in the window has five results submitted by three sessions and four effective counted reviews by two sessions
- **THEN** it contributes three to writer sessions and two to reviewer sessions

#### Scenario: One task, several reviews in the window
- **WHEN** a task gets three counted reviews in the window
- **THEN** it enters the cohort once

#### Scenario: Earlier sessions count
- **WHEN** a task reviewed in the window had its first two results submitted by another session before the window
- **THEN** that session is counted among its writers

#### Scenario: A later session does not count
- **WHEN** a past window is read after a new session submitted a result for the task once the window had ended
- **THEN** that session is not counted among the task's writers in that window

### Requirement: Results replaced before review are measured
Kawai SHALL report the unreviewed result share over results submitted in the window. When a result's recorded successor was submitted before the window's end, the result is reviewed if a counted submission on it was effective at the successor's submission time, and unreviewed otherwise. With no such successor it is reviewed if a counted submission on it is effective at the window's end, and otherwise pending and left out. The share is unreviewed results over reviewed and unreviewed ones.

#### Scenario: A reviewed result
- **WHEN** a result gets a counted review and is then replaced
- **THEN** it counts as reviewed

#### Scenario: A review after the replacement
- **WHEN** a result is replaced, and a counted review of it is recorded afterwards
- **THEN** it counts as unreviewed

#### Scenario: A review replaced after the successor
- **WHEN** a result gets a counted review, is then replaced by its successor, and afterwards, before the window's end, its reviewer replaces that review with a new one on the same result
- **THEN** the result still counts as reviewed

#### Scenario: A review at the successor's instant
- **WHEN** a result's first counted review carries the same time as its successor's submission
- **THEN** the result counts as unreviewed

#### Scenario: A pending result
- **WHEN** a result submitted in the window has no counted review and no successor before the window's end
- **THEN** it is left out of the metric

#### Scenario: A successor after the window
- **WHEN** a result submitted in a past window had no review, and its successor was submitted after that window's end
- **THEN** a read of that window leaves it out as pending, whenever the read is made

#### Scenario: A late review cannot change a past window
- **WHEN** a result was replaced unreviewed inside a past window, and a counted review of it was recorded after that window's end
- **THEN** a read of that window counts it as unreviewed

### Requirement: An unreviewed result's cause comes from task revisions only
The unreviewed result share's breakdown SHALL say task revision when the successor was submitted under a higher task revision than the replaced result, and unknown otherwise. Result checks SHALL NOT be read as a cause: they record separate facts and no failed verdict. The share SHALL be attributed to the task's author-side owner with first-pass review yield as its guard; its sample SHALL be the reviewed and unreviewed results.

#### Scenario: Replaced after a task revision
- **WHEN** an unreviewed result is replaced by a result submitted under a newer task revision
- **THEN** it counts with the cause task revision

#### Scenario: Replaced with no recorded cause
- **WHEN** an unreviewed result is replaced under the same task revision
- **THEN** it counts with the cause unknown

#### Scenario: A check does not name the cause
- **WHEN** an unreviewed result's check shows a recorded pass and a conflict with a peer branch, or finishes after the replacement, and the task revision is unchanged
- **THEN** the cause is unknown

#### Scenario: A later writer's result stays with the task's owner
- **WHEN** a task's first result was submitted by writer A and a later result by writer B is replaced unreviewed
- **THEN** it is counted in A's slice, beside A's first-pass review yield

#### Scenario: An equal-time successor's predecessor replaced unreviewed
- **WHEN** a result by writer A and its recorded successor by writer B carry the same time, the successor's id sorts first, and A's result had no counted review before the successor
- **THEN** A's result counts as unreviewed in B's slice, beside B's first-pass review yield

### Requirement: Loop metrics follow the quality family's rules
The four loop metrics SHALL belong to the quality family and use its windows, baselines, sample floor, and slices. The metric definition version SHALL rise, and a snapshot stored before it SHALL read them as absent, never as zero. A full `team_metrics` read SHALL equal the Metrics tab's read of them; a compact read SHALL equal it in value, sample, baseline, and flags, within its existing byte budget, totals, and shortening marks.

#### Scenario: A report frozen before the change
- **WHEN** a report submitted under the earlier definition version is opened
- **THEN** it shows its original values and version, and the loop metrics are absent from it

#### Scenario: Full detail equals the tab
- **WHEN** an agent reads a window with detail full in the same cache period as the Metrics tab
- **THEN** every loop metric's value, sample, breakdown, and drill row equals the tab's

#### Scenario: A compact read of a long drill list
- **WHEN** 120 tasks are behind the sessions metrics and an agent makes a compact read
- **THEN** the value, sample, baseline, and flags equal the tab's, the list is cut with its total of 120 and the read's truncation mark, and the read stays under its byte budget

#### Scenario: Paging a loop metric's drill list
- **WHEN** an agent pages that task list with `team_metrics_drill` from a live window and from a frozen report
- **THEN** each source returns all 120 refs once in id order, the live pages at the issuing read's window end

### Requirement: Loop metrics are not proposal effects yet
A process proposal SHALL be refused, with nothing written, when an expected effect names one of the four loop metrics. Every metric id accepted before this change SHALL stay accepted. The loop metrics SHALL stay readable in every metrics surface.

#### Scenario: A proposal expecting fewer repeats
- **WHEN** a report is submitted with a proposal whose expected effect is the repeat finding share going down
- **THEN** the submission is refused naming the metric, and no report, proposal, or effect is stored

#### Scenario: An existing effect still works
- **WHEN** a report is submitted with a proposal expecting first-pass review yield to go up
- **THEN** it is stored as before

#### Scenario: The earlier build reads a later report
- **WHEN** the previous build opens a report written after this change, with the loop metrics in its snapshot and an accepted, linked proposal
- **THEN** the report and the proposal's outcome are read without error
