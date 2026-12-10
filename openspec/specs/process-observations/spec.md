# process-observations Specification

## Purpose
Preserve attributed observations of Kawai-managed development compactly, so intra-turn timing stays inspectable without the stored detail dominating the database or its backups.

## Requirements

### Requirement: Turn activity is recorded as per-turn phase totals
Kawai SHALL record a managed turn's model activity as the seconds spent in each activity phase, stored once on the turn's end observation, and SHALL NOT store a separate observation per phase segment. Totals SHALL include every completed, failed, interrupted, and process-ended turn; a turn closed by a restart SHALL carry the totals known at its last checkpoint and be marked partial.

#### Scenario: Turn with many phase changes
- **WHEN** a managed turn alternates between thinking, requesting, and running tools seventy times and completes
- **THEN** exactly one turn-end observation records the seconds per phase, and no per-segment activity observation exists for the turn

#### Scenario: Restart mid-turn
- **WHEN** the server stops during a turn and restarts
- **THEN** the turn ends as process-ended with the phase totals known at its last checkpoint, marked partial, and the unobserved gap is recorded

### Requirement: Tool calls and requests are stored once, at completion
Kawai SHALL store each tool call and each approval or question of a managed turn as one observation, written when it completes or when the turn closes with it still open, and SHALL NOT store a separate observation for its start. The observation SHALL carry its start time and duration.

#### Scenario: One call, one row
- **WHEN** a turn runs a shell call that fails after 41 seconds
- **THEN** exactly one tool observation exists for the call, with its start time, 41 seconds, and outcome failed

#### Scenario: Call open at turn end
- **WHEN** a turn is interrupted while a tool call is running
- **THEN** one partial tool observation records the call with outcome unavailable, and no start observation exists

#### Scenario: Answered question
- **WHEN** an agent's question waits 3 minutes and is answered
- **THEN** one request observation records kind question, its start time, 180 seconds, and outcome answered

### Requirement: Unmatched request resolutions are counted, not stored
A request resolution with no open approval or question in the live turn SHALL NOT be stored as an observation; the turn SHALL count such resolutions on its end observation.

#### Scenario: Auto-approved tool
- **WHEN** a tool is granted under the auto approval policy and its resolution arrives without an approval request
- **THEN** no request observation is stored and the turn's unmatched-resolution count increases by one

### Requirement: Observation keys and team scope are stored once
Each observation SHALL record its team once, on the observation itself. The retained key ledger SHALL hold only durable-source keys that must outlive detail retention; keys of live chat facts SHALL be deduplicated by the observation's own unique key and leave with it. Duplicate delivery SHALL still count each stored source at most once.

#### Scenario: Duplicate chat event
- **WHEN** the same turn-start event is delivered twice
- **THEN** one turn-start observation exists and no ledger row is written for it

#### Scenario: Durable source after pruning
- **WHEN** a usage row's observation was pruned and the reconciler scans usage again
- **THEN** the retained ledger key prevents recording that usage a second time

### Requirement: Existing detail is compacted once
The schema migration that introduces compact storage SHALL delete stored per-segment activity observations, tool and request start observations, and unmatched request observations, together with their ledger keys and team associations, and SHALL leave every other observation, export total, checkpoint, and durable key unchanged.

#### Scenario: Upgrade with ten days of detail
- **WHEN** a database holding activity segments, tool start and result rows, and orphan request rows is migrated
- **THEN** no activity segment, start row, or unmatched request observation remains, tool result rows remain readable, and the exported lifetime totals are identical before and after

### Requirement: Observations cover managed work only
Kawai SHALL collect process observations for its managed chats and team tasks, including managed chats without a task. Each observation SHALL retain its available team, task, assignment, result, session, turn and agent-start identities and observed time. External terminal sessions SHALL NOT enter these observations.

#### Scenario: Task-less coordination
- **WHEN** a managed lead chat completes a turn with no task
- **THEN** its observations belong to the team and chat, carry no task, and do not inflate a task's measured execution

#### Scenario: External terminal activity
- **WHEN** an external Codex terminal session writes a log
- **THEN** no process observation is collected from that log

### Requirement: Observation ingestion is idempotent and non-blocking
Each source observation SHALL have a stable identity and SHALL count at most once across duplicate delivery and replay. Observation failures SHALL leave chat, task and mailbox outcomes unchanged and SHALL expose a collection-health failure and an incomplete measurement interval.

#### Scenario: Duplicate completion
- **WHEN** the same turn completion reaches the recorder twice
- **THEN** its duration, usage reference and exported observation count are recorded once

#### Scenario: Recording fails
- **WHEN** an observation cannot be stored while a result is accepted
- **THEN** acceptance proceeds normally and coverage indicates the missing measurement rather than a successful zero-duration record

### Requirement: Primary completion is recorded result acceptance
The primary completion duration SHALL run from task creation to its first recorded result acceptance. It SHALL retain the accepted result, actor, mechanism and applicable task revision. Closure without acceptance SHALL be reported as missing acceptance. Reopening SHALL retain the first duration and add rework evidence without silently starting a new task.

#### Scenario: Integration acceptance
- **WHEN** Kawai accepts a result after landing on an integration branch
- **THEN** the timer ends at that acceptance, identifies integration landing, and does not claim promotion to the default branch

#### Scenario: Task reopened
- **WHEN** an accepted task reopens and later accepts another result
- **THEN** its first-acceptance duration is unchanged and subsequent work and acceptance remain visible as rework

### Requirement: Turn timing includes non-completing outcomes
Kawai SHALL record available turn start/end times and per-turn activity totals for completed, failed, interrupted and process-ended turns. Restart uncertainty SHALL be marked. Usage SHALL retain its provider-reported scope and completeness; missing usage on interrupted turns SHALL NOT be presented as zero measured consumption.

#### Scenario: Interrupted turn
- **WHEN** a managed turn is interrupted after running tools
- **THEN** its known execution time is retained while missing final usage is labeled unavailable

### Requirement: Context and compaction are structured observations
Context observations SHALL retain model, effort, agent-start provenance, configured threshold, measured context tokens, threshold source and approximation. Compaction observations SHALL retain available trigger, before/after tokens, start/end times, outcome and related context failures. Missing measurements SHALL remain unknown and different provider token definitions SHALL remain distinguishable.

#### Scenario: Boundary without post size
- **WHEN** a driver reports compaction without a usable post-compaction token count
- **THEN** the compaction is recorded with unknown post size rather than zero or an invented reduction

#### Scenario: Approximate threshold
- **WHEN** only the model context window is known
- **THEN** comparisons identify that value as an approximate threshold and do not claim it was the configured auto-compaction trigger

### Requirement: History has bounded retention and visible coverage
Fact observations (task, acceptance, usage, turn outcome) SHALL be retained 90 days by default and intra-turn interval detail (activity, tool, request, context, turn start, attribution) 14 days. Export totals and source identities SHALL survive pruning. Reads SHALL identify recording start, gaps, retained horizon and usage omissions. Stored observations SHALL exclude credentials, raw prompts and raw tool output.

#### Scenario: Interval detail ages out first
- **WHEN** a tool interval and an acceptance were both recorded 15 days ago
- **THEN** the tool interval is pruned, the acceptance remains, and the stated detail horizon is no older than 14 days

#### Scenario: Existing history
- **WHEN** an old task has results but no recorded stage intervals
- **THEN** known facts remain usable and missing stage/usage coverage is stated rather than backfilled as measured activity

### Requirement: Source availability is explicit during staged delivery
Kawai SHALL expose which observation sources are installed, available, unsupported or awaiting integration, separately from measurement values and coverage. Missing provider, dispatch or context-recovery integrations SHALL NOT prevent recording supported managed-chat/task facts. Source absence SHALL NOT imply zero usage, shared-account identity or a verified routing alternative.

#### Scenario: Independent foundation
- **WHEN** managed turn/task observation sources are available but shared-provider or canonical incident adapters are not
- **THEN** supported facts are recorded with their actual identity and coverage, unavailable sources are identified, and no account-capacity or canonical-incident facts are invented

### Requirement: Quota observations preserve identity and freshness
Quota history SHALL retain the effective provider/account identity, applicable model and window scope, reported usage/reset, source, per-window observation time, receipt time and collection outcome. A failed or status-only update SHALL NOT freshen older window values. Provider catalog changes SHALL NOT relabel past observations.

#### Scenario: Host-login fallback
- **WHEN** a routed model's report describes an unrelated host Claude login
- **THEN** the report retains that source and does not establish capacity for the routed provider

#### Scenario: Failed refresh
- **WHEN** a refresh fails after a successful quota observation
- **THEN** both the failure and the old observation remain visible with the old window timestamp

### Requirement: Incident alternatives use facts available at the time
At quota/context incidents Kawai SHALL freeze the eligible alternatives, routing constraints, effective cooldowns and latest known quota observations with their age. Historical analysis SHALL use observations available by the incident time and SHALL NOT substitute later quota reports or today's configuration.

#### Scenario: Capacity arrives later
- **WHEN** provider B first reports capacity after provider A's incident
- **THEN** the original incident shows B's capacity as unknown and later advice is a new assessment

### Requirement: Recommendation evidence outlives observation detail
Incident recommendations, their immutable assessments and frozen evidence summaries SHALL survive observation pruning. A detailed link to a pruned observation SHALL state that the record expired instead of disappearing.

#### Scenario: Detail pruned
- **WHEN** an observation referenced by an older recommendation is pruned
- **THEN** its frozen evidence summary remains readable and its detailed link states that the record expired

### Requirement: Stage and execution state are independent
Kawai SHALL retain workflow-stage intervals for implementation, review, fixes, QA and acceptance and independently retain execution and waiting intervals. Queueing, model activity, tools, human requests, quota, context, CI, dependencies, staffing, landing slots, holds and pauses SHALL be distinguishable when known. Unsupported or unobserved intervals SHALL be unknown.

#### Scenario: Review queue
- **WHEN** a review handoff waits 90 minutes before a reviewer starts a 20-minute turn
- **THEN** the review stage shows its queue delay separately from observed reviewer execution

#### Scenario: Intentional hold
- **WHEN** a plan change is held by its owner
- **THEN** the hold contributes to elapsed completion time, is identified as intentional waiting, and is not classified as slow model execution

### Requirement: Parallel execution does not inflate task elapsed time
Task elapsed breakdowns SHALL use non-overlapping intervals with a declared attribution rule and show concurrent causes in drill-down. Accumulated agent durations SHALL be reported separately and SHALL be allowed to exceed task elapsed time. Open tasks SHALL show age and current stage/waits alongside completion cohorts.

#### Scenario: Concurrent reviewers
- **WHEN** two reviewers work simultaneously for 20 minutes
- **THEN** accumulated reviewer execution is 40 minutes while the task's elapsed review interval is 20 minutes

#### Scenario: Long-running incomplete task
- **WHEN** a task has no accepted result after two days
- **THEN** it remains visible with its age and waits and is not treated as a zero-duration completion

### Requirement: Bottleneck shares read tasks active in the window
The bottleneck assessment SHALL take its elapsed-time shares, its coverage share, and its task count only from the active tasks of its population. A task is active when a status change, an assignment's creation, a recorded claim or delivery of its instruction, a result, a finding submission, or a completed turn recorded for the task is dated inside the window. Other mail, and a running assignment alone, SHALL NOT make a task active.

#### Scenario: Old blocked tasks no longer decide the assessment
- **WHEN** a 7-day window holds 43 tasks blocked before it began with no activity in it, and 12 active tasks whose known elapsed time is 50% execution, 10% fixes, 10% running review, 15% queued review, and 15% dependency, with 20% of their elapsed time unknown
- **THEN** of the four existing rules the assessment names only execution, over 12 tasks

#### Scenario: An active blocked task still counts as waiting
- **WHEN** a task becomes blocked inside the window and stays blocked to its end
- **THEN** its dependency time enters the shares, because its status change falls in the window

#### Scenario: A task with only mail is idle
- **WHEN** a task's only recorded event in the window is a reminder message delivered to its owner
- **THEN** the task is left out of the shares and counted as idle backlog

#### Scenario: A long turn keeps its task active
- **WHEN** a task has no status change, assignment event, result, or finding in a 1-day window, and a turn recorded for it completes inside the window
- **THEN** the task is active and its execution time enters the shares

#### Scenario: A stale running assignment is not activity
- **WHEN** a blocked task holds an assignment delivered before the window with no later event, and nothing else is recorded for it in the window
- **THEN** the task is idle, although its assignment counts as running throughout the window

### Requirement: The assessment's population is read as of the window's end
The assessment's population SHALL be the tasks whose open spans overlap the window by more than zero. A span opens at the task's creation or at a recorded move out of done or cancelled, and closes at a recorded move into them, else at the window's end. Only status changes recorded before the window's end SHALL be read. A result's stored acceptance time SHALL NOT be read.

#### Scenario: A span that closes at the window's start
- **WHEN** a task's only span closes exactly at the window's start and nothing else is recorded for it in the window
- **THEN** the task is outside the population and is counted neither as active nor as idle

#### Scenario: A task closed after the window is read as it stood
- **WHEN** a window that ended last week is read today, and a task blocked since before that window was closed yesterday
- **THEN** the task is idle backlog in that window with its whole window as dependency time, as it was when read before the close

#### Scenario: A reopened task has a second span
- **WHEN** a task was accepted, then reopened before a past window's end, and the same result is accepted again after that end
- **THEN** every read of that window keeps the reopened span running to the window's end

### Requirement: Assignment activity is read from the instruction's recorded history
An assignment's claim and delivery SHALL be read from the recorded history of its instruction message, in that history's order and only up to the window's end; its current claim and delivery times SHALL NOT be read. A claim opens an attempt and is activity with no running time. A requeue, release, retry, forward, cancellation, discard, or dead-letter closes the attempt, whatever claim the message keeps. A further claim opens another attempt.

#### Scenario: A delivery after the window is not read
- **WHEN** an assignment is claimed one minute before a past window's end and its instruction is delivered one minute after it
- **THEN** the task is active in that window by the claim and its assignment has no running time in it

#### Scenario: A claim requeued after the window
- **WHEN** an assignment's instruction is claimed inside a past window and requeued after its end, which clears the assignment's current claim
- **THEN** every read of that window keeps the task active by the claim, with no running time

#### Scenario: A delivered instruction released after the window
- **WHEN** an assignment's instruction is delivered inside a past window and released after its end
- **THEN** every read of that window keeps the task active and its work running from the delivery to the window's end

#### Scenario: An uncertain claim retried and claimed again
- **WHEN** one instruction is claimed, held as uncertain, retried, claimed again, and delivered inside the window
- **THEN** there are two attempts, the first with no running time and the second running from its delivery

#### Scenario: A dead-lettered instruction that keeps its claimant
- **WHEN** a fix instruction is delivered at 09:00 and dead-lettered at 10:00, the message still naming its claimant, and no result follows
- **THEN** the fix runs for one hour

### Requirement: Running time starts at a recorded delivery and ends at the earliest stop
An attempt's work SHALL run from its recorded delivery to the earliest of: the event closing the attempt; the stop the stage metrics apply to that kind of assignment (a review's first findings or its reviewed result's replacement, a fix's or execution's next result, the assignment's supersession); the close of the task's span; and the window's end. Time held as uncertain SHALL NOT run.

#### Scenario: A result before the release
- **WHEN** a fix is delivered at 09:00, its result is submitted at 10:00, and its instruction is released at 14:00
- **THEN** the fix runs for one hour

#### Scenario: A release before the result
- **WHEN** a fix is delivered at 09:00, its instruction is released at 10:00, and a result is submitted at 14:00
- **THEN** the fix runs for one hour

#### Scenario: A review whose result is replaced
- **WHEN** a review is delivered at 09:00, the reviewed result is replaced at 09:20, findings arrive at 09:30, and the instruction is forwarded at 12:00
- **THEN** the review runs for twenty minutes

#### Scenario: The task closes first
- **WHEN** an execution instruction is delivered at 09:00, its task is cancelled at 11:00, and the instruction is dead-lettered at 12:00
- **THEN** the execution runs for two hours

### Requirement: Review queue time is proved waiting before delivery
A review's queued time SHALL be only the time its instruction's history proves it waiting: queued, held for a request, reserved for a spawn, or claimed, from the event that proves the state. Uncertain, delivered, parked, and terminal states SHALL NOT be queue time. A requeue, release, or retry SHALL start waiting again at its own time. Waiting SHALL end at the same stops as running, and time no event proves SHALL carry no assignment cause.

#### Scenario: A dead-lettered review does not queue
- **WHEN** a review instruction is sent at 08:00, delivered at 09:00, and dead-lettered at 10:00 with its claimant kept, and its task and reviewed result are still open at 17:00 with no findings
- **THEN** the review has one queued hour and one running hour, and no review cause after 10:00

#### Scenario: A dead review retried
- **WHEN** that instruction is retried at 13:00 and delivered again at 14:00
- **THEN** queueing resumes at 13:00 and running at 14:00, and the time from 10:00 to 13:00 is never queued

#### Scenario: A cutoff before the retry
- **WHEN** that history is read with a window ending at 12:00, before and after the retry is written
- **THEN** both reads give one queued hour, one running hour, and nothing after 10:00

#### Scenario: An instruction dead-lettered at its send
- **WHEN** a review instruction is dead-lettered as it is sent
- **THEN** its history is complete, it has no queued or running time, and it is not counted as unplaced

### Requirement: A parked attempt keeps its cause and adds no agent time
While an attempt is parked it SHALL stay one attempt, and its time SHALL keep the assignment's cause in elapsed task time under the ordinary cause order. Accumulated agent time, which the rework assessment reads, SHALL count only time with running evidence: after a recorded delivery and not parked. An unpark SHALL resume only an attempt that is still open.

#### Scenario: A fix parked for three hours
- **WHEN** a fix is delivered at 09:00, parked at 10:00, unparked at 13:00, and its result is submitted at 14:00
- **THEN** it is one attempt with five elapsed fix hours and two accumulated agent hours

#### Scenario: A parked instruction cancelled
- **WHEN** a fix is delivered at 09:00, parked at 10:00, and cancelled at 12:00 with no result
- **THEN** it has three elapsed fix hours and one accumulated agent hour

### Requirement: History that cannot be proved is counted, never filled in
A task closed before status changes were recorded carries one backfilled close whose time is only an upper bound. The time from its creation to that close SHALL give no span, and the task SHALL be counted as unplaced in every window that time overlaps; a later recorded reopening SHALL give a span. An instruction history that does not begin at its send, or has a gap, SHALL be counted as unplaced and SHALL contribute only what its recorded events show.

#### Scenario: A task closed before status changes were recorded
- **WHEN** a task's only status record is the backfilled close, and a window before that close's time and a window across it are read
- **THEN** in both the task is outside the population and counted as unplaced

#### Scenario: A window after the backfilled close
- **WHEN** a window that begins after that close's time is read
- **THEN** the task is outside the population and is not counted as unplaced

#### Scenario: A backfilled task reopened later
- **WHEN** that task is reopened by a recorded status change after the backfilled close
- **THEN** it is in the population from the reopening on, and still counted as unplaced in windows overlapping the earlier time

#### Scenario: A queued instruction is fully covered
- **WHEN** an assignment's instruction history holds only its send
- **THEN** the assignment has no attempt and no running time and is not counted as unplaced

#### Scenario: A history that begins at a delivery
- **WHEN** the first recorded event of a fix instruction is a delivery at 09:00 and the fix's result follows at 11:00
- **THEN** the fix runs for two hours and the assignment is counted as unplaced

#### Scenario: An assignment with no instruction history
- **WHEN** an assignment names no instruction message
- **THEN** it has no running time and is counted as unplaced

### Requirement: A gap in an instruction's history ends what was proved
Where a recorded event does not follow its predecessor (a missing sequence number, or a previous state that does not match), the proved time SHALL end at the last event before the gap and the time across it SHALL carry no assignment cause and no agent time. After a gap only a valid event proving a waiting state SHALL start waiting, and only a recorded delivery SHALL start running; an unpark SHALL NOT.

#### Scenario: A missing park row
- **WHEN** a fix's history of delivery at 09:00, park at 10:00, unpark at 13:00, and result at 14:00 is read with its park row missing
- **THEN** the assignment is counted as unplaced and has no elapsed fix time and no agent time, where the whole history gives five elapsed hours and two agent hours

#### Scenario: A gap whose next row matches
- **WHEN** a history of delivery, park, unpark, a second park, and a second unpark is read with the first park and unpark rows missing, so the second park's previous state matches the delivery
- **THEN** the missing sequence numbers alone mark the gap, and the assignment is unplaced with no running time

#### Scenario: A later release proves only what follows it
- **WHEN** a review sent at 08:00, delivered at 09:00, parked at 10:00, released at 12:00, delivered again at 13:00, with findings at 14:00, is read with its park row missing
- **THEN** it is queued from 08:00 to 09:00 and from 12:00 to 13:00, runs from 13:00 to 14:00, has no review cause from 09:00 to 12:00, and is counted as unplaced

### Requirement: The stage metrics keep their cohort and values
Elapsed task time by primary cause and accumulated agent time SHALL keep their task cohort, attribution, values, breakdowns, and drill lists. The bottleneck population SHALL be read beside them and SHALL add no task to them, so a task the stage metrics do not load can still be counted by the assessment.

#### Scenario: The stage metric is unchanged
- **WHEN** the same records and window are read before and after this change
- **THEN** elapsed task time by primary cause and accumulated agent time have the same values, breakdowns, and drill lists

#### Scenario: A task only the assessment counts
- **WHEN** a past window is read after a task that was idle and blocked throughout it has been closed
- **THEN** the assessment counts the task as idle backlog and the stage metrics have the values they had without it

### Requirement: Idle backlog is reported beside the bottlenecks
When the population holds tasks that are not active, the assessment SHALL carry one idle-backlog entry with their count, their elapsed hours in the window, that time's share of the population's elapsed time, and their median age at the window's end. The entry SHALL give no faster-model advice and SHALL NOT be subject to the sample floor. With no such task the entry SHALL be absent.

#### Scenario: Idle backlog beside an execution bottleneck
- **WHEN** a window holds 43 idle tasks with a median age of 33 days and 12 active tasks dominated by execution
- **THEN** the assessment carries the execution entry over 12 tasks and an idle-backlog entry naming 43 tasks and a 33-day median age

#### Scenario: Only idle tasks
- **WHEN** every task of the population is idle
- **THEN** the assessment carries the idle-backlog entry and no other entry

#### Scenario: No idle tasks
- **WHEN** every task of the population is active
- **THEN** the assessment carries no idle-backlog entry

### Requirement: A rework assessment reads accumulated agent time
The assessment SHALL carry a rework entry when accumulated fix time of the active tasks in the window is above zero and at least their accumulated first-time execution time. The entry SHALL name first-pass review yield and fix iterations as the figures to read with it and SHALL give no faster-model advice. With fewer tasks than the sample floor contributing either time it SHALL be marked insufficient. Reviewer time SHALL NOT enter this comparison.

#### Scenario: Fix time exceeds execution
- **WHEN** 20 active tasks contribute 474 agent hours of fix time and 14 of them contribute 89 hours of first-time execution
- **THEN** the assessment carries a rework entry in the execution form with a share of 474 over 563

#### Scenario: Execution exceeds fix time
- **WHEN** 12 active tasks each contribute both, with 40 agent hours of fix time and 90 of first-time execution in all
- **THEN** the assessment carries no rework entry

#### Scenario: Equal time fires the rule
- **WHEN** 12 active tasks each contribute both, with 30 agent hours of fix time and 30 of first-time execution in all
- **THEN** the assessment carries a rework entry with a share of one half

#### Scenario: A thin sample is marked
- **WHEN** 4 active tasks contribute 30 agent hours of fix time and 10 of first-time execution, and no other task contributes either
- **THEN** the rework entry is in the execution form and marked insufficient

#### Scenario: Reviewer time does not hide rework
- **WHEN** 20 active tasks contribute 474 agent hours of fix time, 14 of them contribute 89 of first-time execution, and reviewers accumulate 400 hours on the same tasks
- **THEN** the rework entry is still present in the execution form with a share of 474 over 563

#### Scenario: No agent time
- **WHEN** the active tasks accumulate no fix time and no execution time
- **THEN** the assessment carries no rework entry

### Requirement: The rework assessment falls back when execution is thin
When fewer tasks than the sample floor contribute first-time execution time while at least that many contribute fix time, the rework entry SHALL instead compare fix time with all accumulated agent time of the active tasks, reviewer time included, and fire at one half or more. The entry SHALL say which form produced it.

#### Scenario: Execution exactly at the floor
- **WHEN** 15 tasks contribute 100 agent hours of fix time, exactly 10 tasks contribute 20 hours of first-time execution, and reviewers accumulate 300 hours
- **THEN** the rework entry is in the execution form with a share of 100 over 120

#### Scenario: Execution one below the floor
- **WHEN** 15 tasks contribute 100 agent hours of fix time, exactly 9 tasks contribute 20 hours of first-time execution, and reviewers accumulate 300 hours
- **THEN** the all-agent-time form applies, its share is 100 over 420, and no rework entry is carried

#### Scenario: Fix-only window
- **WHEN** 15 tasks contribute 100 agent hours of fix time, 2 tasks contribute 5 hours of first-time execution, and reviewers accumulate 60 hours
- **THEN** the assessment carries a rework entry in the all-agent-time form with a share of 100 over 165

#### Scenario: Fallback at exactly one half
- **WHEN** 15 tasks contribute 80 agent hours of fix time, none contributes first-time execution, and reviewers accumulate 80 hours
- **THEN** the assessment carries a rework entry in the all-agent-time form with a share of one half

#### Scenario: Fallback below one half
- **WHEN** 15 tasks contribute 40 agent hours of fix time, none contributes first-time execution, and reviewers accumulate 100 hours
- **THEN** the assessment carries no rework entry

### Requirement: The digest's bottleneck evidence stays rule and sufficiency
The new entries SHALL enter the daily digest under its existing contract (process-recommendations, "Each team receives one daily reassessment digest") with no change to it: an entry contributes its rule and sufficiency to the digest's evidence, beside the recommendation and experiment evidence; a changed digest stores its entries whole; the digest view shows each entry's rule and sufficiency. Hours, share, count, form, and age SHALL be read in the Metrics tab and `team_metrics`.

#### Scenario: Only the backlog's size changed
- **WHEN** two consecutive scheduled digests find the same recommendations and experiments and the same entries by rule and sufficiency, while the idle backlog grew from 43 to 45 tasks
- **THEN** the second digest is stored as no change, with no entries and a reference to the first, and the Metrics read at the same instant shows 45

#### Scenario: A new rule changes the digest
- **WHEN** a scheduled digest finds a rework entry that the previous digest did not have
- **THEN** the digest is stored as changed with its entries whole, the rework entry's hours, share, and form included, and the view lists each entry's rule and sufficiency

#### Scenario: Sufficiency changes the digest
- **WHEN** a rework entry that was insufficient in the previous digest is sufficient in the next
- **THEN** the digest is stored as changed
