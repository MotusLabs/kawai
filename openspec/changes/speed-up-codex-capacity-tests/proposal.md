# Proposal

## Why

`src/server/__tests__/codexCapacityLimits.property.test.ts` (P4) is a
long-running part of the full check. At `origin/master` (`7fe23b2c`, pinned
Bun `1.4.5`), an isolated reduced-profile run (250 cases, 1,331 assertions,
load ~6.7) took 134.54 seconds. The shared full-check timing record
(`<git-common-dir>/kawai-checks/timings.json`) is last-writer-wins across
linked worktrees, and stores no commit SHA. It holds the last published full
run: a filtered run never rewrites it, and a full run that passes after a
main-batch rerun with a stale snapshot keeps the previous record
(`scripts/runPlan.ts:307-310`), so its figures may come from an earlier run on
another worktree's tree. As dated samples from 2026-12-11, P4 recorded 105.16
seconds (rank #4) in
`timings-20261211T193902Z-3544245.json` (`2026-12-11T19:39:02Z`) and
137.31 seconds (rank #5) in `timings-20261211T224947Z-805244.json`
(`2026-12-11T22:49:47Z`, from the full check on the docs-only commit
`af5996ff` whose code and tests match `7fe23b2c`). In the earlier archived
investigation at `9cd68c07` (Bun `1.4.5`), a file-backed isolated run took
77.8 seconds while an in-memory SQLite trial took 19.2 seconds. The other
three `capacityManager` callers (`codexCapacityManager.test.ts`,
`workflowCodexTurns.test.ts`, and `codexCapacityActivity.test.tsx`) took
7.68 seconds combined in an isolated run on `7fe23b2c` (Bun `1.4.5`), and the
five `packages/agent-runtime/__tests__/codexCapacity*.test.ts` files summed to
1.66 seconds in `timings-20261211T224947Z-805244.json` (1.57 seconds in
`timings-20261211T193902Z-3544245.json`). P4 observes a live manager and its
quota state within one process, so opting P4 into an in-memory database
fixture is a targeted speedup candidate.

## What Changes

- Give `src/server/__tests__/codexCapacityLimits.property.test.ts` (P4) an
  in-memory SQLite opt-in through its existing Codex capacity manager fixture
  (`src/server/__tests__/helpers/codexCapacityManager.ts`). Keep the fixture's
  file-backed default for its other callers
  (`src/server/__tests__/codexCapacityManager.test.ts`,
  `src/server/__tests__/workflowCodexTurns.test.ts`, and
  `src/client/__tests__/codexCapacityActivity.test.tsx`).
- Add storage assertions (F1/F2) in `codexCapacityLimits.property.test.ts` and
  `codexCapacityManager.test.ts` and verify their negative controls.
- Validate the same seeded chains, outcomes, quota assertions, and
  capacity-to-quota negative control on both database configurations.
- Measure paired isolated runs against current master with the pinned Bun
  (`1.4.5`).

## Capabilities

This is a **test-only change** with no spec-level behavior changes and no delta
specs (`skip_specs: true` in `.openspec.yaml`).

### New Capabilities

None (test-only change).

### Modified Capabilities

None (test-only change).

## Impact

The change is limited to the test-only capacity manager helper
(`src/server/__tests__/helpers/codexCapacityManager.ts`), the P4 property test
(`src/server/__tests__/codexCapacityLimits.property.test.ts`), and the
default-path capacity manager test
(`src/server/__tests__/codexCapacityManager.test.ts`). No production code,
schema, shared runner, or main-spec files change. The existing
`profile-limit-handling`, `codex-chat-sessions`, and `dev-checks` specs supply
the acceptance baseline. None of the source proposal (`1fe05b0a`) has landed
on `origin/master` (`7fe23b2c`). The earlier 77.8 s / 19.2 s trial is recorded
in `openspec/changes/archive/2026-12-06-speed-up-full-check-fixtures/design.md`
under "D1: the costs."
