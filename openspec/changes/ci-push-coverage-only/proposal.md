# Proposal

## Why

GitHub bills kawai's Actions minutes and artifact storage to the organization: in November 2026, 11,637 Linux minutes ($69.82 gross, $4.96 charged) and about 41,500 GB-hours of artifact storage. Two causes dominate.

- A push to master reruns everything the pull request's CI already ran on the same merge result: lint, type check, unit suite, build, and the whole e2e job. Between 2026-11-07 and 2026-12-07, 130 push runs took about 2,800 wall-minutes, and 60 of them were cancelled after about 26 minutes each when the next merge superseded them. Every master commit in that window came through a pull request.
- Every merge creates a release, and each release uploads its four platform binaries as artifacts with the default 90-day retention. About 1,890 such artifacts (roughly 71 GB) were live on 2026-12-07, duplicating the files the GitHub Release already carries.

## What Changes

- On a push to master, `ci.yml` runs only what pull-request CI does not: the coverage pass and its artifact upload. The quality-gates job and the e2e job run on pull requests only.
- The coverage artifact expires after 7 days; the release build's four platform artifacts expire after 1 day, since the publish job in the same run is their only reader.
- The hosted-runner requirement names the exception merged in PR #513: the manual `local-runner-test.yml` probe selects `local-k8s`.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `github-workflows`: "All jobs run on GitHub-hosted runners", "Release binaries cross-compile from a single Linux job", and "Pull-request CI runs the unit suite once".

## Impact

- `.github/workflows/ci.yml`, `.github/workflows/release.yml`, `src/server/__tests__/ciCoverageOnPush.test.ts`.
- Risk accepted: the master ruleset requires neither status checks nor an up-to-date branch, so a pull request's CI can have run against an older base than the one it merges into. A semantic conflict between two merged pull requests is then no longer caught by a push run; the next pull request's CI, the coverage pass, and the nightly real-tmux run still exercise master.
- Unchanged: pull-request CI, the nightly real-tmux workflow, the release and tag workflows' triggers.
