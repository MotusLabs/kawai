# Proposal

## Why

Agents, journal notes, mail, and decision cards name tasks by id — the full
`task-<uuid>` or its short form such as `task-b557e64f` — but the Team page's
Tasks tab cannot find a task from one. Its search box matches only title and
current direction (`TaskTree.tsx`, `taskMatches`), and no row or detail shows
the id, so the human cannot even confirm which task an id names. Today the
only path is hand-editing the Team page URL.

## What Changes

- The Tasks search box also matches task ids: the full id, the bare UUID, or
  an id prefix written as `task-<hex>` or as 8 or more bare hex characters,
  case-insensitive and trimmed. Id matching adds to the title/direction match;
  it never replaces it, so a word that happens to be hex still finds titles.
- A task found by its id is listed even when it is closed or outside the
  active filters, with a note on its row that the filters would hide it.
- Pressing Enter in the search box opens a task's detail when the text
  id-matches exactly one task; with several matches the list just narrows.
- Each task row shows the short id (`task-` and the first 8 hex characters),
  with the id match marked; the task detail shows the full id with a Copy
  button.
- The placeholder becomes "Search title, direction, or task id".

No server, protocol, or storage change: the Tasks tab already holds every
task of the team from the `team-tasks-snapshot` push and searches in the
browser.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `team-workspace`: adds requirements that the Tasks search finds a task by
  its id, that Enter opens a single id match, and that rows and detail show
  the task id. The existing "Tasks search and collapse" requirement is not
  modified, so this change does not collide with `team-workspace-redesign`,
  which modifies it.

## Impact

- `src/client/components/team/TaskTree.tsx` — id matching, the short-id row
  label and its mark, the outside-filters note.
- `src/client/components/team/TeamTasksView.tsx` — the filter bypass for id
  matches, Enter-to-open, the placeholder.
- `src/client/components/team/TeamTaskDetail.tsx` — the full id and Copy.
- A new pure helper module for id-query parsing, with unit tests; component
  tests in `src/client/__tests__/teamTasks.test.tsx`; one Playwright check.
- Interaction: `team-workspace-redesign` (not started) moves the search into
  the Tasks area's List and Board views and adds a command palette whose CP1
  row already opens a task by id. Its Board view and palette should reuse
  this change's id-query helper; whichever lands second rebases onto the
  other.
