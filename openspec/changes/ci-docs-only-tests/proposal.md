# Proposal

## Why

A pull request that changes only documentation (the `scripts/docs-only-changes.sh` rule) already skips e2e, but its quality-gates job still runs the whole unit suite, the dependency scan, and the build: about 20 minutes, 19 of them in the unit suite. Between 2026-11-07 and 2026-12-07, 38 of the 139 merged pull requests touched only `openspec/`, `docs/`, or markdown files (counted by a simpler rule than the script's). That is roughly 500–600 runner minutes a month, and every archive pull request waits the full 20 minutes for CI.

Documentation can still break unit tests: the spec-coverage guard reads the specs, the recovery-matrix test reads `docs/recovery-matrix.md`, and other tests read `AGENTS.md` and `docs/`. Each such test names those paths in its `@reads` header, and the pre-commit hook already runs exactly those tests for a docs-only commit.

## What Changes

- On a docs-only pull request the quality-gates job runs lint, the type check, and the hook's declaration pass: the fast-tier unit files whose `@reads` header matches a changed path, through the suite runner. It skips the full unit suite, the dependency scan, and the build.
- `scripts/ci-docs-tests.ts <base> <head>` lists the range's changed paths, refuses a range that holds a non-docs path or an escape, and runs that selection with the hook's own `selectAffectedTests` and `runAffectedTests`.
- The quality-gates job keeps reporting on every pull request, so Kawai's CI floor (lint, typecheck, unit tests) stays covered by a reported check. A failed or cancelled classification runs the full job.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `github-workflows`: "Pull-request CI runs the unit suite once".

## Impact

- `.github/workflows/ci.yml`, `scripts/ci-docs-tests.ts`, `scripts/__tests__/ciDocsTests.test.ts`, `src/server/__tests__/ciCoverageOnPush.test.ts`.
- A slow-tier (`*.integration.test.ts`) or real-tmux file that reads documentation no longer runs on a docs-only pull request, matching the pre-commit hook. The nightly real-tmux run and the next code pull request still run them.
