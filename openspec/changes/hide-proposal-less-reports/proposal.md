# Proposal

## Why

The Insights page's Reports list is almost all noise. On 2026-12-16 the live
database held 92 process reports, and 91 of them carried no proposal (64 of
64 for 1d, 19 of 19 for 3d, 8 of 9 for 7d). A report without proposals gives
the human nothing to decide or link. After its day it is a stale summary, yet
it fills the newest-20 list and pushes out the reports that matter. The only
thing such a report still shows is that the scheduled check ran, and the
newest one per window is enough to show that.

## What Changes

- The human's Insights snapshot (`process-metrics-snapshot`) leaves out every
  report with zero proposals except the newest such report per window (1d,
  3d, 7d). Reports with at least one proposal are listed as before.
- The newest-20 bound (`REPORTS_IN_SNAPSHOT`) counts the listed reports after
  this filter. The newest report without proposals in each window stays
  listed even when it falls past the bound, and older reports with an
  actionable proposal stay listed as before.
- The snapshot carries the number of reports it left out for having no
  proposals. The Reports section shows it as one line, such as "41 earlier
  reports without proposals hidden".
- Nothing is deleted. A hidden report still opens by its URL
  (`process-report-open`). `process_reports_list`, `process_report_get`,
  report references, and the per-window freshness line are unchanged.
- Non-goal: the Daily digests list is out of scope.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `process-reports`: "Reports are listed with their freshness" changes. The
  Metrics tab lists every report with a proposal, plus only the newest
  proposal-less report per window, and states how many it hid. Agent reads
  stay whole.

## Impact

- `src/server/metrics/reportService.ts` (`list`, behind a new option used
  only by the human's snapshot) and `src/server/metrics/metricsConnections.ts`
  (passes the option and the hidden count).
- `src/shared/metricsMessages.ts`: a new `hiddenWithoutProposals: number`
  field on `process-metrics-snapshot`.
- `src/client/stores/metricsStore.ts` and
  `src/client/components/team/metrics/ReportList.tsx`: keep and show the
  count.
- Tests: `src/server/__tests__/reportConnections.test.ts` (its "older reports
  with work left" test submits 20 proposal-less 1d reports and expects all
  of them listed, so its expectation changes) and
  `src/client/__tests__/metricsReports.test.tsx`.
- `docs/architecture/metrics.md`, the "Process reports and proposals" bullet.
- No migration, no stored-data change, no agent tool change.
