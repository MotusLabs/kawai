# Delta: team-process-metrics

## ADDED Requirements

### Requirement: Loop metrics read counted reviews as of the window's end
The loop metrics SHALL read only structured review or QA submissions the findings ledger counted when it recorded them. At a window's end a submission SHALL be effective when it was recorded before that end and no replacement of it was recorded before that end. Submissions of a task SHALL be ordered by ledger sequence and results by submission time, then id. A reviewed result SHALL be one with an effective submission. Text reviews SHALL NOT enter.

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

### Requirement: Repeat findings are measured by contract clause
Kawai SHALL report the repeat finding share over eligible items: items the ledger accepted as blocking, or dispositions keeping a finding open, in effective failing submissions recorded in the window on a task's second or later reviewed result, that cite a contract clause. An item is a repeat when an eligible item on an earlier reviewed result of that task cites the same clause; no ledger reopening is needed. Items citing no contract clause SHALL be counted as uncited in the metric's coverage.

#### Scenario: The same clause fails twice
- **WHEN** a task's first result gets an accepted blocking item on clause A3, and its second result gets a failing review with accepted blocking items on A3 and I2
- **THEN** the second review contributes one repeat of two eligible items

#### Scenario: A new finding id on an old clause is a repeat
- **WHEN** the review of a third result raises an accepted blocking finding with a new id on a clause an eligible item on the first result cited
- **THEN** the item counts as a repeat

#### Scenario: The first reviewed result cannot repeat
- **WHEN** a task's first reviewed result gets three accepted blocking items
- **THEN** none of them enters the metric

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
The repeat finding share's value SHALL be all repeats over all eligible items, and its sample SHALL be the number of distinct tasks with at least one eligible item, in the whole read and in each slice. Its drill list SHALL be those tasks. It SHALL be attributed to each task's author-side owner, with first-pass review yield as its guard.

#### Scenario: Twelve items on four tasks
- **WHEN** four tasks each have three eligible items in the window and five of the twelve are repeats
- **THEN** the value is five twelfths, the sample is four, the value is marked insufficient, and the drill list holds the four tasks

#### Scenario: A later writer's task stays with its owner
- **WHEN** a task's first result was submitted by writer A and the result whose review repeats a clause was submitted by writer B
- **THEN** the repeat is counted in A's slice, beside A's first-pass review yield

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
Kawai SHALL report the unreviewed result share over results submitted in the window, as of its end. A result is reviewed when an effective counted submission on it was recorded before both the window's end and its successor's submission. Otherwise it is unreviewed when its successor, the result recorded as superseding it, was submitted before the window's end. Otherwise it is pending and left out. The share is unreviewed results over reviewed and unreviewed ones.

#### Scenario: A reviewed result
- **WHEN** a result gets a counted review and is then replaced
- **THEN** it counts as reviewed

#### Scenario: A review after the replacement
- **WHEN** a result is replaced, and a counted review of it is recorded afterwards
- **THEN** it counts as unreviewed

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
