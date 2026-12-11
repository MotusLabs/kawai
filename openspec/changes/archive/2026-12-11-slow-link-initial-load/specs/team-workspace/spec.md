## ADDED Requirements

### Requirement: The Sessions-mode marker subscribes to attention only
While Sessions mode is shown, the client SHALL keep the Team count current through an attention-only subscription to the last team shown. The server SHALL answer and push only that team's attention items, with pushes only on change. Counts, assistive text, and toasts SHALL behave as with the full snapshot. Returning to Team SHALL wait for the current full open reply before showing or resolving task rows.

#### Scenario: Sessions mode receives attention only
- **WHEN** Sessions mode is shown and the last team shown has 875 task rows and 5 attention items
- **THEN** the connection receives those 5 attention items and no task rows, members, summary, or directory for that team

#### Scenario: A change outside attention sends nothing
- **WHEN** a task row of that team changes stage while Sessions mode is shown and the team's attention items stay the same
- **THEN** no message for that team is sent to the connection

#### Scenario: A new approval updates the count live
- **WHEN** a member of that team raises a pending approval while Sessions mode is shown
- **THEN** the Team count rises by one without a manual reload

#### Scenario: Reconnect reconciles without duplicate toasts
- **WHEN** the connection drops and reconnects while Sessions mode is shown and an approval toast was already shown
- **THEN** the Team count matches the server's attention items and that approval's toast is not shown again

#### Scenario: Entering Team mode loads the full snapshot
- **WHEN** the human switches from Sessions to Team mode on that team
- **THEN** Team mode receives the team's full workspace snapshot before it renders task rows

#### Scenario: A pending replacement open retires the old subscription
- **WHEN** a new open for the same connection and team path is awaiting resolution and the team publishes a change
- **THEN** the connection receives no push for its old subscription, and the surviving open receives its own scope's reply

#### Scenario: Cached rows wait for the returning full snapshot
- **WHEN** the human returns from Sessions to Team and the current full open is pending while an already-sent earlier snapshot arrives for the same team and projection
- **THEN** Team waits for the current full open reply before showing task rows or requesting session rows from them

### Requirement: Full opens correlate their direct snapshots
Each foreground full open SHALL use a fresh `requestId`. The server SHALL echo a supplied ID only in that open's direct full snapshot. The client SHALL settle the pending open with a direct snapshot for the same team carrying the matching ID and compatible `closedRows`. A direct full snapshot omitting both fields SHALL remain supported as closed-inclusive, with closed tasks filtered out outside Tasks.

#### Scenario: Only the direct full snapshot carries the request ID
- **WHEN** a client sends a tagged full open, then reopens with a different ID but the same projection
- **THEN** each surviving open's direct snapshot echoes its own ID, and diff keys, attention messages, and pushes are independent of those IDs

#### Scenario: The pending full open waits for its own reply
- **WHEN** a previous tagged snapshot, a full snapshot with `closedRows` but no request ID, a snapshot with the wrong projection, a push, or an attention message arrives before the matching direct reply
- **THEN** the workspace rows and session-row lookups remain gated until the matching direct reply arrives

#### Scenario: A legacy full snapshot still opens Team
- **WHEN** an older server answers a full open with a direct full snapshot that omits both `requestId` and `closedRows`
- **THEN** the client uses its closed-inclusive rows and excludes closed tasks outside Tasks

### Requirement: Closed task rows are sent only to a view that lists them
A team workspace snapshot and its pushes SHALL omit done and cancelled task rows unless requested. Tasks SHALL request them and retain its filters, search and explicit task ID lookup. A filter that needs task-row data SHALL wait for the matching projection. Outside Tasks the palette SHALL list open tasks only, including while a replacement snapshot is pending.

#### Scenario: Today receives open rows only
- **WHEN** Today opens on a team with 796 done or cancelled tasks and 79 other tasks
- **THEN** the workspace snapshot carries exactly the 79 rows that are neither done nor cancelled

#### Scenario: The Tasks area keeps closed-task filters exact
- **WHEN** the Tasks area is open with the Status filter set to done and a group filter set to group G
- **THEN** exactly the done tasks of group G are listed

#### Scenario: The Tasks area still finds closed tasks by search
- **WHEN** the human searches the Tasks area for the title of a cancelled task
- **THEN** that task is listed

#### Scenario: A task that closes leaves the default snapshot
- **WHEN** a task becomes done while Today is open
- **THEN** the next change push no longer carries that task's row

#### Scenario: The palette outside Tasks lists open tasks
- **WHEN** the human opens the command palette from Today and types the title of a done task
- **THEN** no Task entry for it is listed, and an open task with a matching title is

#### Scenario: Row-dependent filters wait for the matching snapshot
- **WHEN** Tasks is waiting for a closed-inclusive projection and a filter requires data from that projection
- **THEN** Tasks shows loading without unverified matches, while explicit task ID lookup remains available

#### Scenario: A stale Tasks snapshot cannot add a closed palette result
- **WHEN** the human leaves Tasks and opens the palette before the replacement snapshot arrives
- **THEN** the palette shows no closed task, even if the retained snapshot included it

### Requirement: The workspace directory names only sessions the snapshot names
The directory in a team workspace snapshot SHALL hold an entry only for a session id that the snapshot's task rows, attention items, or members name. It SHALL hold one for every such session the team's directory knows.

#### Scenario: A large team history stays out of the snapshot
- **WHEN** the team's directory knows 1,071 sessions and the snapshot's rows, items, and members name 4 of them
- **THEN** the snapshot's directory has exactly those 4 entries

#### Scenario: A killed accountable session keeps its name
- **WHEN** an open task's accountable session was killed and the team's directory knows its name
- **THEN** the snapshot's directory carries that session's entry and the task row shows its name

#### Scenario: Summary links and role IDs stay out of the directory
- **WHEN** a directory entry's ID appears only in the morning summary or matches only a group ID
- **THEN** the projected directory omits that entry

### Requirement: Team views request rows only for sessions they name
Team Today and Agents SHALL initially request only unloaded session IDs named by the task rows, attention items, and members they show. Directory entries, summary-only links, and group IDs SHALL add no eager requests. Summary links SHALL keep their existing user-initiated open behavior.

#### Scenario: Today does not fetch the archive
- **WHEN** Today opens on a team whose snapshot names 4 sessions that are not loaded and whose directory lists more sessions
- **THEN** the client requests rows for at most those 4 sessions

#### Scenario: Opening Team does not page through archived chats
- **WHEN** the Team page opens on Today for a team with 1,061 archived chats
- **THEN** the client sends no session-row request for an archived chat that no shown row, item, or member names

#### Scenario: Summary-only links load on demand
- **WHEN** Today shows a summary link to a session named only by that summary, and a group ID is also present in the workspace payload
- **THEN** neither adds an initial session-row request, and selecting the summary link still opens the named session
