# Proposal

## Why

`src/server/__tests__/codexCapacityLimits.property.test.ts` (P4) is a
long-running part of the full check. At `origin/master` (`7fe23b2c`, pinned
Bun `1.4.5`), an isolated reduced-profile run (250 cases) took 134.54 seconds
(load ~6.7), and the test runner's recent full-check timing record
(`timings.json`) ranks it fourth slowest in the suite at 105.16 seconds
(103.48–143.95 seconds across the five 2026-12-11 snapshots). In the earlier
archived investigation at `9cd68c07` (Bun `1.4.5`), a file-backed isolated run
took 77.8 seconds while an in-memory SQLite trial took 19.2 seconds. The other
Codex capacity test files are already fast (`codexCapacityManager.test.ts`
11.47–12.89 s, `codexCapacityActivity.test.tsx` 2.04–3.26 s,
`workflowCodexTurns.test.ts` 0.95–1.51 s, and the
`packages/agent-runtime/__tests__/codexCapacity*.test.ts` files ~1.6 s
combined). P4 observes a live manager and its quota state within one process,
so opting P4 into an in-memory database fixture is a targeted speedup
candidate.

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
