## MODIFIED Requirements

### Requirement: Reports are listed with their freshness
The Metrics tab SHALL list reports newest first with window, author, summary, frozen snapshot, and proposals with their state, and SHALL show the latest report per window and its age. `process_reports_list` SHALL return any team member the newest reports up to its limit, including reports the tab hides, without frozen snapshots or a hidden count, and `process_report_get` SHALL return one report with its snapshot.

#### Scenario: Missed daily report
- **WHEN** no 1d report was submitted for 30 hours
- **THEN** the tab shows the latest 1d report's age as 30 hours

#### Scenario: Listing without snapshots
- **WHEN** an agent calls `process_reports_list` with limit 10
- **THEN** each report carries its id, window, author, period, time, summary, and proposals with their state, and no snapshot

#### Scenario: Tab keeps whole snapshots
- **WHEN** the human opens a report in the Metrics tab
- **THEN** its snapshot is shown whole, with every drill list

#### Scenario: Agents still read every report
- **WHEN** an agent calls `process_reports_list` with limit 20 for a team with 12 reports, 6 of them hidden in the tab
- **THEN** the response carries only `reports` and `freshness`, and all 12 reports, newest first, without snapshots

#### Scenario: Agents read a hidden report compactly or whole
- **WHEN** an agent calls `process_report_get` for a report hidden in the tab whose small synthetic snapshot holds 60 short entries in one drill list and serializes below 32,000 bytes once that list is cut to 50, first by default and then with detail `full`
- **THEN** the default snapshot keeps 50 of those entries with the list's total of 60 marked, and the `full` snapshot carries all 60

## ADDED Requirements

### Requirement: The Metrics tab hides older reports without proposals
The Metrics tab SHALL hide every report without proposals except each window's newest such report, and SHALL state how many it hid. Of the reports left, it SHALL list the newest 20, then every older one that holds an undecided proposal or an accepted one without a link, or that is its window's newest report without proposals, all newest first. Freshness SHALL still read every stored report, listed or not.

#### Scenario: Older reports without proposals are hidden
- **WHEN** a team has five 1d reports without proposals, two 3d reports without proposals, and one 7d report with a proposal
- **THEN** the tab lists the newest 1d report, the newest 3d report, and the 7d report, and states that 5 reports without proposals are hidden

#### Scenario: The bound applies after hiding, with both older exceptions
- **WHEN** a team's reports, newest first, are 20 reports with rejected proposals, a 7d report A without proposals, a 7d report B without proposals, a 3d report with an undecided proposal, and a 1d report with a rejected proposal
- **THEN** the tab lists the 20 reports, then A, then the 3d report; it hides B and states that 1 report without proposals is hidden; and it does not list the 1d report

#### Scenario: Freshness reads a report outside the list
- **WHEN** at a fixed time a team has 20 1d reports with rejected proposals and, older than all of them, one 7d report with a rejected proposal created 50 hours earlier, and no other 7d report
- **THEN** the human's `process-metrics-snapshot` omits the 7d report from `reports`, and its 7d `freshness` row carries that report's id as `latestReportId` and an `ageHours` of 50, which the tab shows as the 7d age

#### Scenario: A hidden report opens by its link
- **WHEN** the human opens the link of a report the tab hides
- **THEN** the report is shown whole, as before the change
