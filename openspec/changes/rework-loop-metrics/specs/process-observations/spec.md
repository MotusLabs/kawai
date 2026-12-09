# Delta: process-observations

## ADDED Requirements

### Requirement: Bottleneck shares read tasks active in the window
The bottleneck assessment SHALL take its elapsed-time shares, its coverage share, and its task count only from tasks active in the window. A task is active when a status change, an assignment's creation or start, a result, a finding submission, an acceptance, or a completed turn recorded for the task falls in the window. Mail alone SHALL NOT make a task active. The stage metrics SHALL keep their definitions and values.

#### Scenario: Old blocked tasks no longer decide the assessment
- **WHEN** a 7-day window holds 43 tasks that were blocked before it began and have no activity in it, and 12 active tasks whose known elapsed time is 60% execution and fixes
- **THEN** the assessment names execution as the bottleneck over 12 tasks and does not name intentional waiting

#### Scenario: An active blocked task still counts as waiting
- **WHEN** a task becomes blocked inside the window and stays blocked to its end
- **THEN** its dependency time enters the shares, because its status change falls in the window

#### Scenario: A task with only mail is idle
- **WHEN** a task's only recorded event in the window is a reminder message delivered to its owner
- **THEN** the task is left out of the shares and counted as idle backlog

#### Scenario: A long turn keeps its task active
- **WHEN** a task has no status change, assignment, result, or finding in a 1-day window, and a turn recorded for it completes inside the window
- **THEN** the task is active and its execution time enters the shares

#### Scenario: The stage metric is unchanged
- **WHEN** the same window is read before and after this change
- **THEN** elapsed task time by primary cause has the same value, breakdown, and drill list

### Requirement: Idle backlog is reported beside the bottlenecks
When a window holds tasks that overlap it and are not active in it, the assessment SHALL carry one idle-backlog entry with their count, their elapsed hours in the window, that time's share of all elapsed time in the window, and their median age at the window's end. The entry SHALL give no faster-model advice and SHALL NOT be subject to the sample floor. With no such task the entry SHALL be absent.

#### Scenario: Idle backlog beside an execution bottleneck
- **WHEN** a window holds 43 idle tasks with a median age of 33 days and 12 active tasks dominated by execution
- **THEN** the assessment carries the execution entry over 12 tasks and an idle-backlog entry naming 43 tasks and a 33-day median age

#### Scenario: Only idle tasks
- **WHEN** every task that overlaps the window is idle
- **THEN** the assessment carries the idle-backlog entry and no other entry

#### Scenario: No idle tasks
- **WHEN** every task that overlaps the window is active in it
- **THEN** the assessment carries no idle-backlog entry

### Requirement: A rework assessment reads accumulated agent time
The assessment SHALL carry a rework entry when accumulated fix time in the window is at least accumulated first-time execution time, read over the active tasks that have either. The entry SHALL name first-pass review yield and fix iterations as the figures to read with it and SHALL give no faster-model advice. Below the sample floor of such tasks it SHALL be marked insufficient. Reviewer time SHALL NOT enter this comparison.

#### Scenario: Fix time exceeds execution
- **WHEN** 20 active tasks accumulate 474 agent hours in fix stages and 89 in first-time execution
- **THEN** the assessment carries a rework entry in the execution form with a share of 474 over 563

#### Scenario: Execution exceeds fix time
- **WHEN** 20 active tasks accumulate 40 agent hours in fix stages and 90 in first-time execution
- **THEN** the assessment carries no rework entry

#### Scenario: Equal time fires the rule
- **WHEN** 12 active tasks accumulate 30 agent hours in fix stages and 30 in first-time execution
- **THEN** the assessment carries a rework entry with a share of one half

#### Scenario: A thin sample is marked
- **WHEN** 4 active tasks accumulate 30 agent hours in fix stages and 10 in first-time execution
- **THEN** the rework entry is marked insufficient

### Requirement: The rework assessment falls back when execution is thin
When fewer tasks than the sample floor contribute first-time execution time in the window while at least that many contribute fix time, the rework entry SHALL instead compare fix time with all accumulated agent time, reviewer time included, and fire at one half or more. The entry SHALL say which form produced it.

#### Scenario: Fix-only window
- **WHEN** 15 active tasks accumulate 100 agent hours in fix stages and 60 in review, and 2 of them accumulate 5 hours of first-time execution
- **THEN** the assessment carries a rework entry in the all-agent-time form with a share of 100 over 165

#### Scenario: Fallback below one half
- **WHEN** 15 active tasks accumulate 40 agent hours in fix stages and 100 in review, and none has first-time execution
- **THEN** the assessment carries no rework entry
