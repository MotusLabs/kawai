# Delta: team-process-metrics

## ADDED Requirements

### Requirement: Repeat findings are measured by contract clause
Kawai SHALL report the repeat finding share: of the items of counted failing reviews submitted in the window on a task's second or later reviewed result that raise or keep open a finding and cite a contract clause, the share whose clause an item of a counted review on an earlier result of that task already cited. A ledger reopening SHALL NOT be required. Items citing no contract clause SHALL be left out and counted in the metric's coverage.

#### Scenario: The same clause fails twice
- **WHEN** a task's first result gets a counted failing finding on clause A3, and its second result gets a counted failing review with one item on A3 and one on I2
- **THEN** the second review contributes one repeat of two cited items

#### Scenario: A new finding id on an old clause is a repeat
- **WHEN** the review of a third result raises a finding with a new id that cites a clause an item on the first result cited
- **THEN** the item counts as a repeat

#### Scenario: The first reviewed result cannot repeat
- **WHEN** a task's first reviewed result gets three failing items
- **THEN** none of them enters the metric

#### Scenario: An item without a contract clause
- **WHEN** an item on a second result names only the task revision and no contract clause
- **THEN** it is left out of the share and counted as uncited in the metric's coverage

#### Scenario: An uncounted review
- **WHEN** an advisory review that is not counted repeats a clause
- **THEN** its items do not enter the metric and are not earlier citations for later items

### Requirement: Sessions per reviewed task are counted on both sides
For tasks with a counted review submitted in the window, Kawai SHALL report the mean number of distinct submitters of the task's results and the mean number of distinct authors of its counted reviews, both over the task's history up to the window's end. A task SHALL enter the cohort once per window. A human SHALL count as one submitter or author.

#### Scenario: Three writers and two reviewers
- **WHEN** a task reviewed in the window has five results submitted by three sessions and four counted reviews by two sessions
- **THEN** it contributes three to writer sessions and two to reviewer sessions

#### Scenario: One task, several reviews in the window
- **WHEN** a task gets three counted reviews in the window
- **THEN** it enters the cohort once

#### Scenario: Earlier sessions count
- **WHEN** a task reviewed in the window had its first two results submitted by another session before the window
- **THEN** that session is counted among its writers

### Requirement: Results replaced before review are measured
Kawai SHALL report the unreviewed result share: of results submitted in the window that have a counted review or a newer result of the same task, the share replaced by the newer result with no counted review. A result with neither SHALL be left out as pending. The breakdown SHALL say what the records show between the two results: a failed check of the replaced result, else a newer task revision on its successor, else unknown.

#### Scenario: Replaced after a failed check
- **WHEN** a result's recorded check fails and the same session submits a newer result before any counted review
- **THEN** the first result counts as unreviewed with the cause failed check

#### Scenario: Replaced after a task revision
- **WHEN** a result with no failed check is replaced by a result submitted under a newer task revision, with no counted review between
- **THEN** it counts as unreviewed with the cause task revision

#### Scenario: Replaced with no recorded cause
- **WHEN** a result is replaced under the same task revision with no failed check and no counted review
- **THEN** it counts as unreviewed with the cause unknown

#### Scenario: A reviewed result
- **WHEN** a result gets a counted review and is then replaced
- **THEN** it enters the denominator and does not count as unreviewed

#### Scenario: A pending result
- **WHEN** a result submitted in the window has no counted review and no newer result at the read
- **THEN** it is left out of the metric

### Requirement: Loop metrics follow the quality family's rules
The repeat finding share, the two session counts, and the unreviewed result share SHALL belong to the quality family and use its windows, baselines, sample floor, slices, and drill lists. Each SHALL declare its side: the repeat share and the unreviewed share on the author side with first-pass review yield as guard, the session counts on the team side as context. The metric definition version SHALL rise, and a snapshot stored before it SHALL read them as absent, never as zero.

#### Scenario: A thin window
- **WHEN** four tasks contribute to the repeat finding share in a window
- **THEN** the value is shown with its sample of four and marked insufficient

#### Scenario: A report frozen before the change
- **WHEN** a report submitted under the earlier definition version is opened
- **THEN** it shows its original values and version, and the loop metrics are absent from it

#### Scenario: Agents read the same values
- **WHEN** a lead reads its team's metrics through the read-only tool
- **THEN** it receives the loop metrics with the values, samples, and drill lists the Metrics tab shows
