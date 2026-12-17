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
  3d, 7d). Reports with at least one proposal stay subject to today's rules.
- The snapshot's list, newest first: the newest 20 (`REPORTS_IN_SNAPSHOT`)
  reports left after that filter, then every older one left after it that
  holds an actionable proposal (as today) or is its window's newest report
  without proposals. Older reports with proposals and nothing to act on
  stay out, as today.
- The snapshot, and only the snapshot, carries the number of reports it left
  out for having no proposals. The Reports section shows it as one line,
  such as "41 earlier reports without proposals hidden".
- Nothing is deleted. A hidden report still opens by its URL
  (`process-report-open`) with its whole detail.
- Unchanged: `process_reports_list` (the same reports up to its limit, the
  same response fields, and no hidden count), `process_report_get`, report
  references, the Needs a link section, and the per-window freshness line,
  which still reads every stored report.
- Non-goal: the Daily digests list is out of scope.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `process-reports`: "Reports are listed with their freshness" changes only
  its agent sentence: `process_reports_list` keeps its limit, fields, and
  reports, including the ones the tab hides. Two scenarios are added for the
  agent list and for compact and full detail of a hidden report. A new
  requirement, "The Metrics tab hides older reports without proposals",
  states the filter, the newest-20 bound after it, both older exceptions,
  the hidden count, and freshness over every stored report.

## Impact

- `src/server/metrics/reportService.ts`: a new snapshot-only method beside
  `list`, which stays unchanged, and `src/server/metrics/metricsConnections.ts`,
  which builds the snapshot from the new method.
- `src/shared/metricsMessages.ts`: a new `hiddenWithoutProposals: number`
  field on `process-metrics-snapshot`.
- `src/client/stores/metricsStore.ts` and
  `src/client/components/team/metrics/ReportList.tsx`: keep and show the
  count.
- Tests: `src/server/__tests__/reportConnections.test.ts` (its "older reports
  with work left" test submits 20 proposal-less 1d reports and expects all
  of them listed, so its expectation changes),
  `src/server/__tests__/reportTools.test.ts` (an oracle that the agent
  response keeps its exact fields and reports), and
  `src/client/__tests__/metricsReports.test.tsx`.
- `docs/architecture/metrics.md`, the "Process reports and proposals" bullet.
- No migration, no stored-data change, no agent tool change.
