## ADDED Requirements

### Requirement: Tasks search finds a task by its id
The Tasks search SHALL also match task ids, trimmed and case-insensitive. An id query is `task-` then hex digits and dashes with at least one hex digit, or bare hex digits and dashes with at least 8 hex digits; dashes never count. It matches every task whose id begins with it, `task-` optional. Id matching SHALL add to the title and direction match, never replace it. A task found by its id SHALL be listed past the active filters, and its row SHALL say so only when those filters would exclude it.

#### Scenario: A short id finds its task
- **WHEN** the human searches `task-b557e64f` and the team has task `task-b557e64f-1c2d-4e5f-8a9b-0c1d2e3f4a5b`
- **THEN** that task is listed with the id match marked, and every other listed task either has an id beginning with `task-b557e64f`, contains the text in its title or direction, or is an ancestor kept so a matching subtask stays under its parent

#### Scenario: Full id, bare UUID, and case
- **WHEN** the human searches ` B557E64F-1C2D-4E5F-8A9B-0C1D2E3F4A5B ` (spaces included)
- **THEN** task `task-b557e64f-1c2d-4e5f-8a9b-0c1d2e3f4a5b` is listed

#### Scenario: A short hex word stays a text search
- **WHEN** the human searches `cafe` and some task's id begins with `task-cafe`
- **THEN** every listed task either contains `cafe` in its title or direction or is an ancestor kept so a matching subtask stays under its parent, and no id match is marked

#### Scenario: A closed task is found by its id
- **WHEN** the human searches the id of a done task and no filter is active
- **THEN** that task is listed with no filter notice

#### Scenario: An id match passes the filters
- **WHEN** the awaiting-human filter is active and the human searches the id of a task that does not await the human
- **THEN** that task is listed and its row says the active filters would hide it, while title and direction matches still respect the filter

#### Scenario: A subtask found by its id
- **WHEN** the human searches a subtask's id and its parent is listed
- **THEN** the subtask is shown under its parent

### Requirement: Enter opens the task a search names by id
Pressing Enter in the Tasks search box SHALL open the detail of the one task the text id-matches, and record it in the URL as selecting a row does. When the text id-matches no task or more than one, Enter SHALL leave the list and selection unchanged.

#### Scenario: Enter on a unique id match
- **WHEN** the human types a task's short id in the search box and presses Enter
- **THEN** that task's detail opens and the URL names the task

#### Scenario: Enter on an ambiguous prefix
- **WHEN** the human searches `task-ab` and two task ids begin with it, then presses Enter
- **THEN** both tasks stay listed and no detail opens

### Requirement: Task rows and detail show the task id
Each task row SHALL show the short id: `task-` and the first 8 hex digits of the UUID. The task detail SHALL show the full id with a Copy control that puts the full id on the clipboard.

#### Scenario: Row shows the short id
- **WHEN** the Tasks list shows task `task-b557e64f-1c2d-4e5f-8a9b-0c1d2e3f4a5b`
- **THEN** its row shows `task-b557e64f`

#### Scenario: Copy the full id
- **WHEN** the human opens that task's detail and presses Copy
- **THEN** the clipboard holds `task-b557e64f-1c2d-4e5f-8a9b-0c1d2e3f4a5b`
