# Tasks

## 1. Workflows

- [x] 1.1 `.github/workflows/ci.yml`: the quality-gates job runs on pull requests only and drops its coverage steps; a new `coverage` job runs on pushes only, with the coverage pass and an `always()` upload kept 7 days; the e2e job runs on pull requests only. Verify: `src/server/__tests__/ciCoverageOnPush.test.ts`.
- [x] 1.2 `.github/workflows/release.yml`: the four platform uploads set `retention-days: 1`. Verify: `src/server/__tests__/ciCoverageOnPush.test.ts`.

## 2. Follow-up for the owner

- [x] 2.1 Delete the release binary artifacts already stored: 1,856 artifacts (69.5 GB) older than a day deleted on 2026-12-07, none failed.
