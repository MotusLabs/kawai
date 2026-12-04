# Tasks

## 1. Id-query helper

- [x] 1.1 Add `src/client/components/team/taskIdQuery.ts` with `parseTaskIdQuery`, `taskIdMatches`, and `shortTaskId` (design D1) and a current header comment.
- [x] 1.2 Add `src/client/__tests__/taskIdQuery.test.ts` with rows P1–P12 and M1–M7 committed verbatim as table-driven tests.
  - Verify: P4/P5 kill the mutant "drop the 8-hex minimum"; M5 kills "substring instead of prefix"; Q2 kills "match on the first 8 hex only".
- [x] 1.3 Add properties Q1 and Q2 (seeds `0x7a5c` and `0x1d5e`, 200 cases each, looped through `propertyCases`).
  - Verify: Q1 kills "id match replaces text match"; Q2 kills "substring instead of prefix".

## 2. Tasks tab search

- [x] 2.1 In `TaskTree.tsx`, make `filterTree` keep a node whose title/direction or id matches (D2), show `shortTaskId` in `data-testid="task-id"` with the matched prefix marked (D4), and render the "Hidden by the current filters" note (`data-testid="task-outside-filters"`) for tasks the view marks as outside the filters.
- [x] 2.2 In `TeamTasksView.tsx`, build the tree from `visibleTasks ∪ idMatched` and pass the outside-filters set (D2); add the Enter handler that selects the single id match through `select`, ignoring IME composition (D3); change the placeholder to `Search title, direction, or task id` (D5).
- [x] 2.3 In `TeamTaskDetail.tsx`, show the full id (`data-testid="task-detail-id"`) under the title with a Copy button using `copyTextExact` and the failure status (D4).
- [x] 2.4 Add component tests in `src/client/__tests__/teamTaskIdSearch.test.tsx` (a new file: `teamTasks.test.tsx` would pass 500 lines) driving the real `TeamTasksView` for rows E2–E8, plus A3 (row id, detail id, Copy success and failure) and A4, each with a literal `@covers: team-workspace › <requirement> › <scenario>` annotation.
  - Verify: E2 kills "id match respects filters"; E6 kills "Enter on first match"; E4 kills "replace text match with id match"; E8 kills "id-matched tasks always render as roots".
- [x] 2.5 Confirm I1 with a test that a non-id search lists the same tasks as before for a fixed fixture (title, direction, and filter cases taken from the existing search tests).
- [x] 2.6 After merging master's `team-workspace-redesign`, carry the id search into its layouts: List and Tree pass the outside-filters set to `TaskRow`, Board cards show `TaskIdLabel` and the note, and `docs/architecture/team-page.md` says so.
  - Verify: the Board test kills "Board omits the outside-filters set".

## 3. Browser check and docs

- [x] 3.1 Add an e2e case to `tests/e2e/team-page.spec.ts`: seed a task, type its short id in the Tasks search, press Enter, and assert the detail opens and the URL names the task (A5); run it against `dist/client` after `bun run build`.
- [x] 3.2 Update the Task UI bullet in `docs/architecture/tasks.md`: search covers task ids (additive, past filters, Enter opens a single match), rows show the short id, and the detail shows the full id with Copy.
- [x] 3.3 Run `openspec validate team-task-id-search --strict` and `bun run check` on the clean committed tree; map every oracle id (P1–P12, M1–M7, E2–E8, Q1–Q2) to its test title and killed mutant in the result.

## Workflow follow-up

- On archive, the three ADDED requirements join `openspec/specs/team-workspace/spec.md`; every scenario needs its `@covers` annotation (2.4, 3.1).
- If `team-workspace-redesign` lands first, rebase 2.1–2.2 onto its Tasks area List/Board search; if this lands first, the redesign's palette (CP1) and Board view call `taskIdQuery.ts`.
