# Tasks

## 1. Docs-only tests in CI

- [x] 1.1 `scripts/ci-docs-tests.ts`: list a range's changed paths, refuse an empty range, a non-docs path, or an escape, and run the hook's declaration pass. Verify: `scripts/__tests__/ciDocsTests.test.ts`.
- [x] 1.2 `.github/workflows/ci.yml`: the quality-gates job needs `changes` and checks out with depth 2. On a docs-only pull request it runs lint, the type check, and `ci-docs-tests.ts HEAD^1 HEAD` instead of the dependency scan, the unit suite, and the build; a failed or cancelled classification runs the full job. Verify: `src/server/__tests__/ciCoverageOnPush.test.ts`.
