# Tasks

## 1. Docs-only tests in CI

- [x] 1.1 `scripts/ci-docs-tests.ts`: list a range's changed paths, refuse an empty range, a non-docs path, or an escape, and run the hook's declaration pass. Verify: `scripts/__tests__/ciDocsTests.test.ts`.
- [x] 1.2 `.github/workflows/ci.yml`: the quality-gates job needs `changes` and checks out with depth 2. On a docs-only pull request it runs lint, the type check, and `ci-docs-tests.ts HEAD^1 HEAD` instead of the dependency scan, the unit suite, and the build; a failed or cancelled classification runs the full job. Verify: `src/server/__tests__/ciCoverageOnPush.test.ts`.

## Landed evidence

Closeout 2026-12-11: PR #529 (commit 3d3fad32, merged 6f9a7aca). The delta's MODIFIED "Pull-request CI runs the unit suite once" block is synced byte for byte into `openspec/specs/github-workflows/spec.md`, and this change is archived as `2026-12-11-ci-docs-only-tests`.

- 1.1: `scripts/ci-docs-tests.ts`; tests `scripts/__tests__/ciDocsTests.test.ts`.
- 1.2: `.github/workflows/ci.yml`; tests `src/server/__tests__/ciCoverageOnPush.test.ts`.
