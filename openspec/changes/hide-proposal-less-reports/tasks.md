# Tasks

## 1. Server list filter

- [ ] 1.1 Add the `hideProposalLess` option and the `hiddenWithoutProposals` field to `ProcessReportService.list` and `ReportList` in `src/server/metrics/reportService.ts`, following design.md D2 steps 1–5, and verify that `list` without the option returns what it returns today (the existing `reportTools.test.ts` and `reportConnections.test.ts` pass unchanged before 2.1).
- [ ] 1.2 Commit rows H1–H6 verbatim as a table-driven test in `src/server/__tests__/reportListFilter.test.ts` over a real `ProcessReportService` on `freshTestDatabase`. Verify: it passes, and it fails under M1 (each window's oldest proposal-less report kept), M2 (bound applied to `stored` before the filter), and M3 (a `kept` report past the bound dropped, failing H5). Cites H1–H6; kills M1, M2, M3.
- [ ] 1.3 Add P1 and P2 to the same file through `propertyCases(CASES)`, with seeds `0x5EED_4E1D` (200 cases) and `0x5EED_4E1E` (100 cases). Verify: both pass, P1 fails under M4 (`hiddenWithoutProposals` also counts H3 reports), and P2 fails under M5 (the filter applied without the option). Cites P1, P2; kills M4, M5.
- [ ] 1.4 Annotate the tests with `@covers` for the delta scenarios "Older reports without proposals are hidden", "The newest report without proposals stays past the bound", and "Agents still read every report" (the last above a test that calls `process_reports_list` through `reportHandlers` with limit 20 over 12 reports, 9 hidden). Verify with a bare run of `./scripts/__tests__/specCoverageGuard.test.ts`.

## 2. Snapshot wiring

- [ ] 2.1 Add `hiddenWithoutProposals: number` to `process-metrics-snapshot` in `src/shared/metricsMessages.ts` (updating its doc comment on `reports`), and build the snapshot in `MetricsConnections.send` with `hideProposalLess: true`. Verify with `bun run typecheck`.
- [ ] 2.2 Update `src/server/__tests__/reportConnections.test.ts`'s "older reports with work left" test to the new list (the newest of its 20 proposal-less 1d reports, then the actionable older ones), assert `hiddenWithoutProposals` is 19, and open one hidden report by id and assert its whole snapshot, with `@covers` on "A hidden report opens by its link". Verify: the file passes. Cites A3; covers V3.
- [ ] 2.3 Update the "Process reports and proposals" bullet in `docs/architecture/metrics.md`: the snapshot carries every report with a proposal, plus each window's newest report without one, past the newest 20 too, and the hidden count; agent reads are unchanged. Verify by reading the bullet against D2.

## 3. Client

- [ ] 3.1 Keep `hiddenWithoutProposals` in `src/client/stores/metricsStore.ts` (0 in the initial view, set from each snapshot), and render the `reports-hidden` line in `ReportList.tsx` with D3's wording. Verify with `bun run typecheck`.
- [ ] 3.2 Extend `src/client/__tests__/metricsReports.test.tsx` to assert no line at count 0, "1 earlier report without proposals hidden" at 1, and "2 earlier reports without proposals hidden" at 2, with the heading counting listed reports. Verify: the file passes. Cites A4; covers V4.

## 4. Integration

- [ ] 4.1 Run `bun run build`, then take a Playwright capture of the Insights page from a disposable checkout and database seeded with reports with and without proposals, on a spare port (never the live server). Verify by eye that the capture shows the hidden line and only each window's newest report without proposals, and attach it to the result (V6).
- [ ] 4.2 Run the reads and spec-coverage guards bare, then `bun run check` on the clean committed tree, and verify both pass (V5).

## Workflow follow-up

- Archive the change after review, syncing the MODIFIED requirement into `openspec/specs/process-reports/spec.md` and keeping every delta scenario's `@covers` annotation.
