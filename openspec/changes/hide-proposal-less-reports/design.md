# Design

## Context

See proposal.md, "Why", for the motivation. The current path:

- `ProcessReportStore.reports(teamId)` returns every stored report ordered
  `created_at DESC, rowid DESC`, each with its stored proposals.
- `ProcessReportService.list(teamId, limit?, { keepActionable? })` reads the
  first `limit` reports. With `keepActionable`, it then appends every older
  report holding an actionable proposal (undecided, or accepted without a
  current link), so the result stays newest first. Freshness comes from
  `reportFreshness` over all stored reports.
- Two callers use it. `MetricsConnections.send` builds the human's
  `process-metrics-snapshot` with `REPORTS_IN_SNAPSHOT` (20) and
  `keepActionable: true`. The agent tool `process_reports_list` passes its
  `limit` (default 10, max 50) and nothing else, and spreads the returned
  `ReportList` into its response with each report's snapshot removed
  (`reportTools.ts`), so every `ReportList` field reaches agents.
- A report outside the snapshot opens by id through `process-report-open`,
  which reads `ProcessReportService.report` and never consults the list.
- The client keeps `message.reports` in `metricsStore` and renders
  `ReportList`, whose section heading counts `view.reports.length`.

## Goals / Non-Goals

**Goals:**
- Filter only the human's snapshot, on the server, so the payload shrinks
  as well as the list.
- Keep each window's newest proposal-less report listed, whatever its age
  relative to the bound.
- Tell the human how many reports were hidden.

**Non-Goals:**
- No deletion, retention, or migration. Stored reports are unchanged.
- No change to `process_reports_list`, `process_report_get`, report
  references, freshness, the Needs a link and Unproposed changes sections,
  or opening a report by id.
- No filter toggle ("show all") in the UI. A hidden report stays reachable
  by its link, and agents read every report up to their limit.
- The Daily digests list is not touched.

## Decisions

### D1. "Without proposals" means zero stored proposals

A report is proposal-less when it was submitted with no proposals. A report
whose proposals are all decided and linked still has proposals, and it is
listed under today's rules: within the bound, or not at all past it.
Alternative considered: hiding every report with nothing left to act on.
Rejected, because a decided proposal's outcome is what the human returns to
read, and the user asked about reports without proposals only.

### D2. A snapshot-only method; `list` stays as it is

`ProcessReportService` gains `snapshotReports(teamId, limit)`, which returns
a new type, `SnapshotReportList`: `{ reports, freshness,
hiddenWithoutProposals }`. `MetricsConnections.send` calls it with
`REPORTS_IN_SNAPSHOT` in place of `list(teamId, REPORTS_IN_SNAPSHOT, {
keepActionable: true })`. Its steps:

1. `stored` is the store's order (newest first).
2. `kept` is the set of ids holding, for each window, the first stored
   report with zero proposals. This is that window's newest one, with ties
   on `created_at` broken by `rowid DESC`, as the store orders them.
3. `visible` is `stored` without every zero-proposal report outside `kept`.
   `hiddenWithoutProposals` is `stored.length - visible.length`.
4. The first `limit` entries of `visible` are listed.
5. Each later entry of `visible` is appended in order when it holds an
   actionable proposal (today's rule) or its id is in `kept`.
6. `freshness` is `reportFreshness` over all of `stored`, as today, so a
   hidden report still dates its window.

The bound is applied after the filter (step 4 runs on `visible`), so 20
listed rows are 20 rows worth reading. The list is newest first because
steps 4 and 5 both keep `stored` order.

`list`, its signature, and `ReportList` (`{ reports, freshness }`) are not
changed. `process_reports_list` spreads `list`'s result into its response
(`reportTools.ts`), so keeping the count off `ReportList` keeps the agent
response's fields, reports, limit (default 10, at most 50), and freshness
exactly as they are. A field added to `ReportList`, even as 0, would reach
agents; that is mutant M6.

Alternatives considered: an option on `list` (rejected: the shared return
type carries the count to agents), and filtering in `ReportList.tsx`
(rejected: the snapshot would still carry every hidden report, and the
bound would still be spent on them).

### D3. The wire field and its display

`process-metrics-snapshot` gains `hiddenWithoutProposals: number`.
`metricsStore` keeps it beside `reports` (0 in the initial view). When it is
above 0, `ReportList` renders one line under the freshness line, with test id
`reports-hidden`: "N earlier report(s) without proposals hidden" ("report"
when N is 1). The Reports section heading keeps counting the listed reports.

### Acceptance oracles

Per stored report, in `snapshotReports(team, 20)`:

| id | proposals | window's newest proposal-less | position in `visible` | actionable | listed | counted hidden |
|----|-----------|-------------------------------|-----------------------|------------|--------|----------------|
| H1 | ≥ 1 | n/a | within the first 20 | * | yes, at its place | no |
| H2 | ≥ 1 | n/a | after the first 20 | yes | yes, in the tail | no |
| H3 | ≥ 1 | n/a | after the first 20 | no | no | no |
| H4 | 0 | yes | within the first 20 | n/a | yes, at its place | no |
| H5 | 0 | yes | after the first 20 | n/a | yes, in the tail | no |
| H6 | 0 | no | not in `visible` | n/a | no | yes |

Unreachable: a report with 0 proposals is never actionable, and a report
with proposals is never in `kept`. Every report matches exactly one row by
its proposal count, its `kept` membership, and (for H1–H5) its position.

Snapshot examples (exact values over a fixed clock; the delta scenarios of
"The Metrics tab hides older reports without proposals" carry them):

| id | team's reports, newest first | `reports` (ids, in order) | `hiddenWithoutProposals` | `freshness` |
|----|------------------------------|---------------------------|--------------------------|-------------|
| K1 | R1–R20 with rejected proposals; 7d A without proposals; 7d B without proposals; 3d C with an undecided proposal; 1d D with a rejected proposal | R1–R20, A, C | 1 (B) | not asserted (K2 is the freshness witness) |
| K2 | R1–R20, all 1d with rejected proposals, created 1–20 hours before the read; 7d S with a rejected proposal, created 50 hours before the read; no other 7d report | R1–R20 (S absent) | 0 | 7d: `latestReportId` S, `ageHours` 50 |

K1 covers H1, H5 (A), H2 (C), H6 (B) and H3 (D) in one list, and its two
older 7d reports tell "the window's newest proposal-less report" from "any
proposal-less report past the bound". K2 is the human freshness witness: S
is H3, outside the returned rows, and the only 7d report, so its id and age
can come only from freshness over every stored report (D2 step 6).

Properties (seeded, no new dependency):

- P1 (partition and order). Generator: 0–60 reports over random windows
  with random `created_at` (including equal ones), each with 0–2 proposals
  in random states (undecided, rejected, accepted with or without a link).
  Seam: a real `ProcessReportService` over `freshTestDatabase`, reports
  inserted through the store, a fixed clock. Property: the listed ids are a
  newest-first subsequence of `stored`. Each listed report matches H1, H2,
  H4, or H5, and each unlisted one H3 or H6. At most one proposal-less
  report per window is listed. `hiddenWithoutProposals` equals the H6
  count. `freshness` equals `reportFreshness(stored, now)`, listed or not.
  Seed `0x5EED_4E1D`, 200 cases through `propertyCases(CASES)`.
- P2 (agent read unchanged). Same generator, with a random `limit` in 1–50
  per case. Seam: the real `reportHandlers` over the same service, called
  as `process_reports_list({ limit })`. Property: the response's own keys
  are exactly `freshness` and `reports`; its report ids are
  `stored.slice(0, limit)` in order, proposal-less ones included; each
  report's keys are those of `readReport` minus `snapshot`; and `freshness`
  equals `reportFreshness(stored, now)`. Seed `0x5EED_4E1E`, 100 cases
  through `propertyCases(CASES)`.

Agent oracles (examples; exact values over a fixed clock):

| id | team's reports, newest first | call | response |
|----|------------------------------|------|----------|
| G1 | 12 reports: 3 with proposals, 9 proposal-less over 1d, 3d, 7d (6 of them hidden in the tab) | `process_reports_list({ limit: 20 })` | keys exactly `freshness`, `reports`; all 12 ids in stored order; no `hiddenWithoutProposals` key anywhere |
| G2 | the same 12 | `process_reports_list({})` | the newest 10 ids in stored order (default limit) |
| G3 | the same 12, where one hidden 7d report was inserted with `ProcessReportStore.insertReport` with a small synthetic snapshot whose first metric's `drill.messages` holds 60 refs with short ids, so that once the list is cut to 50 it serializes below `COMPACT_METRICS_BYTES` (32,000) and the byte loop removes nothing | `process_report_get({ report_id })` of that hidden report | compact, as today: that list holds 50 refs, its owner carries `messagesTotal: 60`, and the snapshot has `projectionTruncated: true` |
| G4 | the same 12 | `process_report_get({ report_id, detail: 'full' })` of the same report | whole, as today: the stored snapshot with all 60 refs and the live measurement status, and no `messagesTotal` or `projectionTruncated` |

G3 and G4 use a snapshot that compaction actually shortens, so they tell the
two modes apart; a hidden report is read exactly as a listed one. Exactly 50
refs survive only under the byte bound: `compactMetrics` first cuts each
list to 50, then drops entries from the largest list while the JSON is
32,000 bytes or more. A probe of the real `compactMetrics` over one
metric's 60 message refs kept 50 refs at 813 bytes with 4-character ids,
but 39 refs at 31,703 bytes with 800-character ids. The G3 test therefore asserts
that its compacted snapshot serializes below 32,000 bytes before it asserts
the 50 refs. The human
open (`process-report-open`) still returns the whole snapshot (V4).

## Risks / Trade-offs

- [A useful summary is hidden with its report] → Every hidden report opens
  by URL, agents still read it, and the newest one per window stays listed.
  The summary of a report without proposals is the same period's metrics,
  which the families below show live.
- [The human may expect "Reports (N)" to be the total] → The hidden line
  states the rest in the same section.
- [More snapshot reads per report] → None. The snapshot already reads every
  stored report for freshness. The filter is one pass over the same array.

## Migration Plan

None. The change is read-side only. Rollback is reverting the code: stored
data is untouched, and an older client ignores the new field.

## Implementation contract

### Acceptance
- A1: `ProcessReportService.snapshotReports` returns, for every stored report, the listing and hidden count that rows H1–H6 and examples K1 and K2 state, newest first, with the newest-20 bound applied after the filter and freshness over every stored report (D2 steps 1–6).
- A2: `list`, its signature, and `ReportList` are unchanged. `process_reports_list` returns exactly what rows G1 and G2 and property P2 state: the keys `freshness` and `reports` only, the newest reports up to its limit (default 10, at most 50) in stored order with proposal-less ones included, the same per-report fields, and no hidden count.
- A3: `process-metrics-snapshot` carries `hiddenWithoutProposals`, and the human's snapshot is built by `snapshotReports`; its `freshness` names a report outside the list when that report is its window's newest (K2). A hidden report reads exactly as a listed one: `process-report-open` returns its whole snapshot, and `process_report_get` returns it compact by default (G3) and whole with detail `full` (G4).
- A4: The Reports section shows the `reports-hidden` line, worded as D3 states, only when the count is above 0, and the section heading counts the listed reports.

### Invariants
- I1: No stored report, proposal, decision, link, or reference is written, deleted, or migrated by this change.
- I2: The Needs a link section and every older report with an actionable proposal are listed as before.
- I3: At most one report without proposals per window is listed in the snapshot.

### Scope
- `src/server/metrics/reportService.ts`
- `src/server/metrics/reportRead.ts`
- `src/server/metrics/metricsConnections.ts`
- `src/shared/metricsMessages.ts`
- `src/shared/processReports.ts`
- `src/client/stores/metricsStore.ts`
- `src/client/components/team/metrics/ReportList.tsx`
- `src/client/components/team/metrics/MetricsReports.tsx`
- `src/server/__tests__/**`
- `src/client/__tests__/**`
- `docs/architecture/metrics.md`

### Verification
- V1: `src/server/__tests__/reportListFilter.test.ts` commits rows H1–H6 verbatim as a table-driven test over a real `ProcessReportService.snapshotReports`. It kills M1 (`kept` takes each window's oldest proposal-less report), M2 (the bound is applied to `stored` before the filter), and M3 (step 5 drops a `kept` report past the bound, failing H5). Example K1, committed as a literal test, kills M7 (step 5 appends every proposal-less report past the bound, listing B) and M8 (step 5 drops older actionable reports, omitting C).
- V2: The same file runs P1 and P2 through `propertyCases` with the stated seeds and counts. P1 kills M4 (`hiddenWithoutProposals` also counts H3 reports). P2 kills M5 (`list` applies the filter).
- V3: `src/server/__tests__/reportTools.test.ts` commits rows G1–G4 as literal tests through `reportHandlers`. G1 asserts the response's exact key set and the 12 ids in order, and kills M6 (`hiddenWithoutProposals` added to `ReportList`, so it reaches the agent response). G3 and G4, over the small synthetic snapshot whose compacted JSON stays below 32,000 bytes, assert 50 refs with `messagesTotal: 60` and `projectionTruncated: true` by default and all 60 refs with detail `full`, and kill M9 (`process_report_get` skips compaction for a report the tab hides).
- V4: `src/server/__tests__/reportConnections.test.ts` updates its "older reports with work left" test to the new snapshot: its newest proposal-less 1d report, then the accepted, rejected, and undecided 7d reports (all with proposals, so within the bound), asserts `hiddenWithoutProposals` is 19, and opens one hidden 1d report by id with its whole snapshot. A new test in the same file builds example K2 at a fixed clock, opens the human snapshot (`process-metrics-open`), and asserts that S is absent from `reports` while the 7d `freshness` row carries `latestReportId` S and `ageHours` 50; it kills M10 (`snapshotReports` computes freshness from the listed rows, leaving the 7d row empty).
- V5: `src/client/__tests__/metricsReports.test.tsx` asserts the `reports-hidden` line for counts 0, 1, and 2, with D3's wording.
- V6: Each delta scenario has a `@covers` annotation above the test that asserts its THEN, and `bun run check` passes on the committed tree.
- V7: After `bun run build`, a Playwright capture of the Insights page, from a disposable checkout and database seeded with reports with and without proposals on a spare port (never the live server), shows the hidden line and only the kept proposal-less reports. The capture is attached to the result.

### Excluded
- X1: No deletion, pruning, or retention of reports.
- X2: No change to the Daily digests list.
- X3: No UI toggle to show hidden reports.
- X4: No committed e2e spec. V7 is a one-off capture.
