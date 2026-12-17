# Tasks

## 1. Server list filter

- [ ] 1.1 Add `ProcessReportService.snapshotReports(teamId, limit)` and its `SnapshotReportList` type (`reports`, `freshness`, `hiddenWithoutProposals`) in `src/server/metrics/reportService.ts`, following design.md D2 steps 1–6. Leave `list`, its signature, and `ReportList` unchanged. Verify: `git diff` shows no change to `list` or `ReportList`, and the existing `reportTools.test.ts` and `reportConnections.test.ts` pass unchanged before 2.1.
- [ ] 1.2 Commit rows H1–H6 verbatim as a table-driven test in `src/server/__tests__/reportListFilter.test.ts` over a real `ProcessReportService.snapshotReports` on `freshTestDatabase`. Verify: it passes, and it fails under M1 (each window's oldest proposal-less report kept), M2 (bound applied to `stored` before the filter), and M3 (a `kept` report past the bound dropped, failing H5). Cites H1–H6; kills M1, M2, M3.
- [ ] 1.3 Add P1 and P2 to the same file through `propertyCases(CASES)`, with seeds `0x5EED_4E1D` (200 cases) and `0x5EED_4E1E` (100 cases). Verify: both pass, P1 fails under M4 (`hiddenWithoutProposals` also counts H3 reports), and P2, through `reportHandlers`' `process_reports_list`, fails under M5 (`list` applies the filter). Cites P1, P2; kills M4, M5.
- [ ] 1.4 Commit rows G1–G3 as literal tests in `src/server/__tests__/reportTools.test.ts` through `reportHandlers`. G1 asserts the response's exact key set (`freshness`, `reports`), the 12 ids in stored order, and no `hiddenWithoutProposals` key; G2 the newest 10 under the default limit; G3 the whole detail of a hidden report. Verify: they pass, and G1 fails under M6 (`hiddenWithoutProposals` added to `ReportList`). Cites G1–G3; kills M6.
- [ ] 1.5 Annotate the tests with `@covers` for the delta scenarios "Older reports without proposals are hidden" and "The newest report without proposals stays past the bound" (above H-table tests asserting their lists and counts) and "Agents still read every report" (above the G1 test). Verify with a bare run of `./scripts/__tests__/specCoverageGuard.test.ts`.

## 2. Snapshot wiring

- [ ] 2.1 Add `hiddenWithoutProposals: number` to `process-metrics-snapshot` in `src/shared/metricsMessages.ts` (updating its doc comment on `reports`), and build the snapshot in `MetricsConnections.send` from `snapshotReports(teamId, REPORTS_IN_SNAPSHOT)` in place of `list(…, { keepActionable: true })`. Verify with `bun run typecheck`.
- [ ] 2.2 Update `src/server/__tests__/reportConnections.test.ts`'s "older reports with work left" test to the new snapshot (its newest proposal-less 1d report, then the accepted, rejected, and undecided 7d reports), assert `hiddenWithoutProposals` is 19, and open one hidden 1d report by id and assert its whole snapshot, with `@covers` on "A hidden report opens by its link". Verify: the file passes. Cites A3; covers V4.
- [ ] 2.3 Update the "Process reports and proposals" bullet in `docs/architecture/metrics.md`: the snapshot first hides every report without proposals except each window's newest one, then carries the newest 20 reports left, then every older one left that holds an actionable proposal or is its window's newest report without proposals, plus the hidden count; freshness reads every report; `process_reports_list` is unchanged. Verify by reading the bullet against D2 and rows H1–H6.

## 3. Client

- [ ] 3.1 Keep `hiddenWithoutProposals` in `src/client/stores/metricsStore.ts` (0 in the initial view, set from each snapshot), and render the `reports-hidden` line in `ReportList.tsx` with D3's wording. Verify with `bun run typecheck`.
- [ ] 3.2 Extend `src/client/__tests__/metricsReports.test.tsx` to assert no line at count 0, "1 earlier report without proposals hidden" at 1, and "2 earlier reports without proposals hidden" at 2, with the heading counting listed reports. Verify: the file passes. Cites A4; covers V5.

## 4. Integration

- [ ] 4.1 Run `bun run build`, then take a Playwright capture of the Insights page from a disposable checkout and database seeded with reports with and without proposals, on a spare port (never the live server). Verify by eye that the capture shows the hidden line and only each window's newest report without proposals, and attach it to the result (V7).
- [ ] 4.2 Run the reads and spec-coverage guards bare, then `bun run check` on the clean committed tree, and verify both pass (V6).

## Workflow follow-up

- Archive the change after review, syncing the MODIFIED requirement into `openspec/specs/process-reports/spec.md` and keeping every delta scenario's `@covers` annotation.
