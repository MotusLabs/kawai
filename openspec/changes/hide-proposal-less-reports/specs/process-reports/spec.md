## MODIFIED Requirements

### Requirement: Reports are listed with their freshness
The Metrics tab SHALL list reports newest first with window, author, summary, frozen snapshot, and proposals with their state, and SHALL show the latest report per window and its age. It SHALL list a report without proposals only if it is its window's newest one, bound the list after that, and state how many it hid. `process_reports_list` SHALL return any member the newest reports up to its limit, with no snapshot or hidden count; `process_report_get` SHALL return one report with its snapshot.

#### Scenario: Missed daily report
- **WHEN** no 1d report was submitted for 30 hours
- **THEN** the tab shows the latest 1d report's age as 30 hours

#### Scenario: Listing without snapshots
- **WHEN** an agent calls `process_reports_list` with limit 10
- **THEN** each report carries its id, window, author, period, time, summary, and proposals with their state, and no snapshot

#### Scenario: Tab keeps whole snapshots
- **WHEN** the human opens a report in the Metrics tab
- **THEN** its snapshot is shown whole, with every drill list

#### Scenario: Older reports without proposals are hidden
- **WHEN** a team has five 1d reports without proposals, two 3d reports without proposals, and one 7d report with a proposal
- **THEN** the tab lists the newest 1d report, the newest 3d report, and the 7d report, and states that 5 reports without proposals are hidden

#### Scenario: The newest report without proposals stays past the bound
- **WHEN** a 7d report without proposals is older than the 20 newest reports with proposals
- **THEN** the tab lists it after them, in stored order, as the 7d window's newest report without proposals

#### Scenario: A hidden report opens by its link
- **WHEN** the human opens the link of a report the tab hides
- **THEN** the report is shown whole, as before the change

#### Scenario: Agents still read every report
- **WHEN** an agent calls `process_reports_list` with limit 20 for a team with 12 reports, 6 of them hidden in the tab
- **THEN** the response carries only `reports` and `freshness`, and all 12 reports, newest first, without snapshots
