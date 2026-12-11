## ADDED Requirements

### Requirement: The Plans list hides closed plans by default
The Plans list SHALL show only open plans (displayed state Draft, Ready, or In progress) by default. A Show closed plans toggle SHALL list every plan, and its label SHALL state how many closed plans it would reveal. The toggle SHALL apply to the list only; opening a plan by its id SHALL show its detail whatever its state. The toggle SHALL be kept per team for as long as the browser tab is open, never sent to the server.

#### Scenario: Closed plans hidden by default
- **WHEN** a team has plans in the states Draft, In progress, Completed, and Cancelled and the human opens the Plans list
- **THEN** only the Draft and In progress plans are listed, and the toggle reads Show closed plans (2)

#### Scenario: Toggle shows every plan
- **WHEN** the human turns Show closed plans on for that team
- **THEN** all four plans are listed in the server's order

#### Scenario: Closed plan opened by id
- **WHEN** the URL names a Completed plan while closed plans are hidden
- **THEN** that plan's detail opens, and **← All plans** returns to the list with the plan still hidden

#### Scenario: Toggle survives a visit to a plan
- **WHEN** the human turns the toggle on, opens a plan, and goes back to the list
- **THEN** the toggle is still on and the closed plans are still listed

#### Scenario: Only closed plans
- **WHEN** every plan of the team is closed and the toggle is off
- **THEN** the list says there are no open plans and offers the toggle, instead of saying the team has no plans

### Requirement: The Plans list filters by search
The Plans list SHALL offer a search input that narrows the listed plans, in the client, to those whose title or id contains the trimmed query, ignoring case. An empty query SHALL filter nothing. The search SHALL combine with the closed-plan toggle, and when no listed plan matches, the list SHALL say that no plan matches the query. The query SHALL be kept per team like the toggle.

#### Scenario: Search by title ignores case
- **WHEN** open plans titled "Wave C" and "Billing" are listed and the human types `  wave ` into the search
- **THEN** only "Wave C" is listed

#### Scenario: Search by id
- **WHEN** the human types the id of a listed plan
- **THEN** only that plan is listed

#### Scenario: Search does not reveal hidden plans
- **WHEN** the only plan matching the query is Completed and the toggle is off
- **THEN** no plan is listed and the list says no plan matches, with the toggle still offering the closed plans

#### Scenario: Search across closed plans
- **WHEN** the toggle is on and the query matches one Completed plan
- **THEN** that Completed plan is listed
