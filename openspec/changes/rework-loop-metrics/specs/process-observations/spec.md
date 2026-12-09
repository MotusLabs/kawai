# Delta: process-observations

## ADDED Requirements

### Requirement: Bottleneck shares read tasks active in the window
The bottleneck assessment SHALL take its elapsed-time shares, its coverage share, and its task count only from the active tasks of its population. A task is active when a status change, an assignment's creation, claim, or delivery, a result, an acceptance, a finding submission, or a completed turn recorded for the task is dated inside the window. Mail alone, and a running assignment alone, SHALL NOT make a task active.

#### Scenario: Old blocked tasks no longer decide the assessment
- **WHEN** a 7-day window holds 43 tasks blocked before it began with no activity in it, and 12 active tasks whose known elapsed time is 60% execution and fixes, 15% queued review, 15% dependency, and 10% running review, with 20% of their elapsed time unknown
- **THEN** the assessment names execution over 12 tasks and names neither intentional waiting, a review queue, nor insufficient coverage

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
- **WHEN** a blocked task holds an assignment claimed before the window with no later event, and nothing else is recorded for it in the window
- **THEN** the task is idle, although its assignment counts as running throughout the window

### Requirement: The assessment's population is read as of the window's end
The assessment's population SHALL be the tasks with elapsed time above zero inside the window, where a task's elapsed time runs from its creation to its first acceptance, else its close, else the window's end. Membership, activity, and every time read for them SHALL be judged only from records dated before the window's end, so a past window reads the same whenever it is read while its records are retained.

#### Scenario: An acceptance at the window's start with no elapsed time
- **WHEN** a task's first acceptance is recorded exactly at the window's start and nothing else is recorded for it in the window
- **THEN** the task is outside the population and is counted neither as active nor as idle

#### Scenario: A task closed after the window is read as it stood
- **WHEN** a window that ended last week is read today, and a task blocked since before that window was closed yesterday
- **THEN** the task is idle backlog in that window with its whole window as dependency time

#### Scenario: A delivery after the window is not read
- **WHEN** an assignment is claimed one minute before a past window's end and its instruction is delivered one minute after it
- **THEN** the task is active in that window by the claim, and the delivery plays no part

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

### Requirement: The digest keeps its change detection
The daily digest SHALL keep deciding whether anything changed from each bottleneck entry's rule and sufficiency alone, and SHALL show those two. An entry's hours, share, task count, form, and median age SHALL be read in the Metrics tab and through `team_metrics`, not in the digest.

#### Scenario: Only the backlog's size changed
- **WHEN** two consecutive scheduled digests find the same entries by rule and sufficiency while the idle backlog grew from 43 to 45 tasks
- **THEN** the second digest reports no change and refers to the first

#### Scenario: A new rule changes the digest
- **WHEN** a scheduled digest finds a rework entry that the previous digest did not have
- **THEN** the digest reports a change and lists the entries by rule and sufficiency

#### Scenario: Sufficiency changes the digest
- **WHEN** a rework entry that was insufficient in the previous digest is sufficient in the next
- **THEN** the digest reports a change
