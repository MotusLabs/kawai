# Design

## Context

See proposal.md, "Why". Current state on master (6046a0a9):

- The server pushes every task of the team in `team-tasks-snapshot`
  (`taskConnections.ts`, `store.list(teamId)` — unbounded), and the Tasks
  tab filters and searches in the browser. Nothing here needs the server.
- `TaskTree.tsx` holds the search: `taskMatches` (title + direction,
  lowercase substring), `filterTree` (keeps ancestors of a match),
  `MarkedText`, `directionLine`, and `TaskRow`.
- `TeamTasksView.tsx` computes `visibleTasks`: closed tasks are hidden unless
  a search is active or the Status filter names them, and the read-model
  filters (`filterTeamTaskRows`) narrow the rest. It then calls
  `filterTree(buildTaskTree(visibleTasks), search)`. Selecting a row calls
  `select(id)`, which the URL follows.
- Task ids are `task-${crypto.randomUUID()}` (`taskStore.ts:234`), lowercase.
  `input.id` may override it (tests, imports), so an id is not guaranteed to
  have that shape. `PlanDecisionCard.tsx` already shortens ids with
  `taskId.slice(0, 13)`.
- `src/client/utils/copyText.ts` has `copyTextExact`, which reports whether
  the copy succeeded.

## Goals / Non-Goals

**Goals:** one pure id-query helper used by the search, the Enter shortcut,
and the row label, so the three can never disagree.

**Non-Goals:** no server-side search, no change to the URL grammar, no
global (cross-tab) id lookup or command palette — `team-workspace-redesign`
owns the palette (its CP1) and should call this helper.

## Decisions

### D1 — A pure helper module, `src/client/components/team/taskIdQuery.ts`

Exports:

- `parseTaskIdQuery(text): string | null` — the normalized query or null
  when the text is not an id query (table P below).
- `taskIdMatches(id, query): boolean` — table M below.
- `shortTaskId(id): string` — `id.slice(0, 13)` when the id starts with
  `task-`, else the whole id.

Alternative: put the logic in `TaskTree.tsx`. Rejected: the redesign's
palette and Board view need it without importing row components, and a
separate module tests without React.

### D2 — Id matching is additive and bypasses filters

`filterTree` keeps a node when its title/direction matches **or** its id
matches. `TeamTasksView` builds the tree from `visibleTasks ∪ idMatched`,
where `idMatched` is every task in `view.tasks` whose id matches; a task in
`idMatched` but not in `visibleTasks` renders with the note "Hidden by the
current filters" (`data-testid="task-outside-filters"`). A parent kept by
the filters still nests its id-matched subtask; an id-matched subtask whose
parent is filtered out becomes a root, as `buildTaskTree` already does.

Alternative: respect filters and say "hidden by filters" in the empty
state. Rejected: an id names one task unambiguously, so a filter that hides
it is never what the human meant, and an extra click to clear filters loses
their state.

### D3 — Enter selects a single id match

The search input's `onKeyDown` for Enter computes `view.tasks.filter(id
matches)` (all tasks, ignoring filters, consistent with D2). Exactly one →
`select(that.id)`, the same path a row click takes, so the URL follows. Zero
or several → nothing happens (no `preventDefault` side effects beyond the
input). Enter during IME composition (`event.nativeEvent.isComposing`) is
ignored.

### D4 — Id display and marking

`TaskRow` shows `shortTaskId(task.id)` in a monospace span
(`data-testid="task-id"`) after the status line; after
`team-workspace-redesign` landed (merged 2026-12-03), the List and Tree
layouts render that row, and each Board card (`TaskBoard.tsx`) renders the
same exported `TaskIdLabel` and the outside-filters note. When the query id-matches
the task, the span marks the matched prefix of the short id: the first
`min(13, 5 + rest.length)` characters, where `rest` is the query without
`task-`. The detail shows the full id (`data-testid="task-detail-id"`)
under the title with a Copy button calling `copyTextExact`; on failure a
`role="status"` text "Copy failed — select the id to copy it" appears.

### D5 — Placeholder

`Search title, direction, or task id`. The input keeps
`aria-label="Search tasks"`, so existing tests and e2e locators keep
working.

## Acceptance oracles

Inputs are shown as JS strings; `U` is
`task-b557e64f-1c2d-4e5f-8a9b-0c1d2e3f4a5b`.

**P — `parseTaskIdQuery(text)`** (text is trimmed, then lowercased; `H` is
the set `[0-9a-f-]`)

| id | text | result |
|---|---|---|
| P1 | `'task-b557e64f'` | `'task-b557e64f'` |
| P2 | `'  TASK-B557E64F  '` | `'task-b557e64f'` |
| P3 | `'b557e64f'` (8 hex, bare) | `'task-b557e64f'` |
| P4 | `'b557e64'` (7 hex, bare) | `null` |
| P5 | `'cafe'` | `null` |
| P6 | `'task-'` | `null` |
| P7 | `'task-ab'` | `'task-ab'` |
| P8 | `'task-b557x'` (non-hex after prefix) | `null` |
| P9 | `'b557e64f-1c2d-4e5f-8a9b-0c1d2e3f4a5b'` | `U` |
| P10 | `'--------'` (no hex digits) | `null` |
| P11 | `''` / `'   '` | `null` |
| P12 | `'usage bar'` | `null` |

Rule behind the rows: after trim+lowercase, `task-` + one or more `H`
characters containing at least one hex digit → the text; else, only `H`
characters with at least 8 hex digits → `task-` + text; else `null`.

**M — `taskIdMatches(id, query)`** (`query` from P, non-null)

| id | task id | query | match |
|---|---|---|---|
| M1 | `U` | `'task-b557e64f'` | yes |
| M2 | `U` | `U` | yes |
| M3 | `U` | `'task-b557e64e'` | no |
| M4 | `'task-ab12…'` and `'task-ab34…'` | `'task-ab'` | yes, both |
| M5 | `U` | `'task-557e64f'` (not a prefix) | no |
| M6 | `'import-7'` (custom id, not `task-` shaped) | `'task-b557e64f'` | no — a custom id is found only by title or direction |
| M7 | `'TASK-B557E64F-…'` stored uppercase | `'task-b557e64f'` | yes (id lowercased) |

**E — search box behaviour** (driving `TeamTasksView`)

| id | tasks / filters | text | Enter? | observable |
|---|---|---|---|---|
| E2 | `U` open, filter awaiting-human, `U` not awaiting | `'task-b557e64f'` | — | `U` listed with `task-outside-filters` |
| E3 | `U` done, no filters | `'task-b557e64f'` | — | `U` listed, no outside-filters note |
| E4 | `U` and another task whose title contains `cafe`; `U` title `Cafe menu` | `'cafe'` | — | both listed by text; no `task-id` mark |
| E5 | `U` only match | `'b557e64f'` | yes | detail of `U` open; URL selection = `U` |
| E6 | two ids start `task-ab` | `'task-ab'` | yes | both rows listed; no detail open |
| E7 | no id match | `'task-ffff'` | yes | "No tasks match the search"; no detail open |
| E8 | `U` subtask of listed `P` | `'task-b557e64f'` | — | `U` row nested under `P` (depth 1) |

Unreachable: an id query matching a task absent from `view.tasks` — the
helper only sees loaded tasks, and the snapshot is complete.

**Properties**

- Q1 (additivity): for random task lists (seeded generator over titles from
  a word list mixing hex words like `cafe`, `bead`, and random UUID ids) and
  random needles, the set listed under filters-off is a superset of the set
  listed by the title/direction match alone. Seams: `filterTree` +
  `buildTaskTree` over the helper. Seed `0x7a5c`, 200 cases, looped via
  `propertyCases`.
- Q2 (prefix law): for random UUID ids and any `k` in 1..36, the query
  `parseTaskIdQuery('task-' + uuid.slice(0, k))` matches the id, and with
  the last character replaced by a different hex digit it does not match
  (when the replaced character is a hex digit). Seed `0x1d5e`, 200 cases.

Hazards checked (docs/oracle-hazards.md): **M1** — E rows drive the real
`TeamTasksView` with the store, never a hand-built harness around the
helper; **Several readers disagreeing on derived state** — search,
Enter, and row mark all read `parseTaskIdQuery`/`taskIdMatches` (D1).

## Risks / Trade-offs

- [8-hex bare queries can hit hex words in direction text, e.g.
  `deadbeef`] → additive matching means the result is a superset; at worst
  an extra row is listed.
- [A short prefix such as `task-a` lists many tasks] → intended; Enter does
  nothing until it is unique.
- [Redesign collision] → only ADDED requirements, and the redesign's
  "Tasks search and collapse" text is untouched; whichever lands second
  moves the new behaviour into the List/Board search.

## Migration Plan

Client-only; ships with the next build. Rollback is a revert.

## Implementation contract

### Acceptance

- A1: `parseTaskIdQuery` returns exactly the result of each row P1–P12, and `taskIdMatches` the result of each row M1–M7.
- A2: The Tasks tab, driven through `TeamTasksView` with the real stores, shows the observable result of each row E2–E8.
- A3: Each task row shows `shortTaskId(task.id)` in `data-testid="task-id"`; the detail shows the full id in `data-testid="task-detail-id"`, and Copy writes the full id through `copyTextExact`, showing the failure status when it reports failure.
- A4: The search placeholder reads `Search title, direction, or task id` and the input's accessible name stays `Search tasks`.
- A5: In a real browser, typing a seeded task's short id and pressing Enter opens its detail and the URL names the task.

### Invariants

- I1: With a search text for which `parseTaskIdQuery` returns null, the listed tasks are identical to master's for the same tasks, filters, and text.
- I2: Search, Enter, and the row mark all decide id matches through `taskIdQuery.ts`; no other module tests task ids against search text.
- I3: No client message is sent by searching or pressing Enter other than what selecting a row already sends.

### Scope

- `src/client/components/team/taskIdQuery.ts`
- `src/client/components/team/TaskTree.tsx`
- `src/client/components/team/TeamTasksView.tsx`
- `src/client/components/team/TeamTaskDetail.tsx`
- `src/client/components/team/TaskBoard.tsx`
- `src/client/__tests__/taskIdQuery.test.ts`
- `src/client/__tests__/teamTaskIdSearch.test.tsx`
- `tests/e2e/team-page.spec.ts`
- `docs/architecture/tasks.md`
- `docs/architecture/team-page.md`

### Verification

- V1: Table-driven tests in `taskIdQuery.test.ts` commit P1–P12 and M1–M7 verbatim; mutant "drop the 8-hex minimum" fails P4/P5, mutant "substring instead of prefix" fails M5, and mutant "match on the first 8 hex only" breaks Q2.
- V2: Component tests in `teamTaskIdSearch.test.tsx` cover E2–E8, each with a `@covers` annotation for its delta scenario; mutant "id match respects filters" fails E2, mutant "Enter on first match" fails E6, mutant "replace text match with id match" fails E4.
- V3: Properties Q1 and Q2 run through `propertyCases` with the stated seeds and counts; mutant "id match replaces text match" breaks Q1.
- V4: The e2e test in `team-page.spec.ts` covers A5 against `dist/client` after `bun run build`.
- V5: `openspec validate team-task-id-search --strict` and `bun run check` pass on the clean committed tree.

### Excluded

- X1: No server, WebSocket protocol, database, or URL grammar change.
- X2: No change to the "Tasks search and collapse" requirement text or to any other tab's search.
- X3: No command palette or cross-tab id lookup.
