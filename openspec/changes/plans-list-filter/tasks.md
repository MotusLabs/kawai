# Tasks

## 1. Filter model

- [x] 1.1 Add `src/client/components/team/planListFilter.ts` with `filterPlanList(plans, { showClosed, query })` returning `{ listed, closedCount }` per design D1–D2, with a current header comment; verify with `bun run typecheck`.
- [x] 1.2 Add `src/client/__tests__/planListFilter.test.ts`: table T (T1–T5, function-level outputs) committed verbatim as a table-driven test, and property P1 (seed 1210, mulberry32, `propertyCases(200)`); verify V1 and V2 by running `bun run test src/client/__tests__/planListFilter.test.ts` green and confirming mutants M1 (cancelled counted as open), M2 (no `.trim()`), M3 (title-only match), and M4 (`closedCount` after the query) each fail it.

## 2. Plans list UI

- [x] 2.1 In `TeamPlansView.tsx`, read `search` and `filters.showClosed` from `teamWorkspaceStore`'s `plans` slot for `teamPath` (D3), render the **Search plans** input and **Show closed plans (N)** checkbox above the list when the snapshot has plans (D4), list `filterPlanList`'s output, and show the T2/T5 empty messages (`plans-filter-empty`); keep T1's `plans-empty` text; update the file's header comment; verify with `bun run typecheck` and `bun run lint`.
- [x] 2.2 Extend `src/client/__tests__/teamPlansView.test.tsx` (fixtures in `planViewFixtures.ts` as needed) with one test per scenario of both ADDED requirements, each annotated `// @covers: plans › <requirement> › <scenario>`, plus A7 (URL-selected Completed plan opens with the toggle off) and I1 (toggle and typing send no message); verify V3/V4 by running the file green and confirming mutant M5 (toggle kept in `useState`) fails the select → back test.
- [ ] 2.3 Extend `tests/e2e/chat-plans.spec.ts`: after completing Wave C, go **← All plans**, assert Wave C is not listed, check **Show closed plans (1)**, assert it is listed; verify V5 with `bun run build && bun run test:e2e tests/e2e/chat-plans.spec.ts`.
- [ ] 2.4 Update the Plans view bullet in `docs/architecture/plans.md` with the default closed-plan filter, the toggle, and the client-side search kept in the `plans` workspace slot; verify A8 by reading the bullet against the spec.

## 3. Integration

- [ ] 3.1 Run `openspec validate plans-list-filter --strict` and `bun run check` on the clean committed tree; verify both exit 0 (V6).

## Workflow follow-up

- Archive the change after review, adding `@covers` annotations for every ADDED scenario left in the main `plans` spec.
