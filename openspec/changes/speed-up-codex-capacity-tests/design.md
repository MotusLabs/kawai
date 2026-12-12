# Design

## Context

`src/server/__tests__/codexCapacityLimits.property.test.ts` starts one
`capacityManager` (`src/server/__tests__/helpers/codexCapacityManager.ts`) in
`beforeAll` and runs its seeded P4 chains through that manager. The helper
opens a copied file database (`test.db` in a temporary directory) through
`freshTestDatabase` (`src/server/__tests__/helpers/testDatabase.ts`), then
wires the real `ChatSessionManager` (`src/server/chat/ChatSessionManager.ts`),
mailbox, dispatcher, limit store (`limitEvents`), and in-tree Codex driver
(`createCodexDriverWith` in `packages/agent-runtime/src/codex/driver.ts`). The
fake app-server transport and clock (`capacityAppServer` and
`FakeCapacityClock` in
`packages/agent-runtime/__tests__/helpers/capacityAppServer.ts`) control the
test's external events. P4 observes quota state during the manager's lifetime.

At `origin/master` (`7fe23b2c`, Bun `1.4.5`), P4 took 134.54 s in an isolated
reduced-profile run (250 cases, 1,331 assertions, load ~6.7). The shared
full-check timing record (`<git-common-dir>/kawai-checks/timings.json`) is
last-writer-wins across linked worktrees, and stores no commit SHA. It holds
the last published full run: a filtered run never rewrites it, and a full run
that passes after a main-batch rerun with a stale snapshot keeps the previous
record (`scripts/runPlan.ts:307-310`), so its figures may come from an earlier
run on another worktree's tree. As dated samples, P4 took 105.16 s (rank #4)
in
`timings-20261211T193902Z-3544245.json` (`2026-12-11T19:39:02Z`) and 137.31 s
(rank #5) in `timings-20261211T224947Z-805244.json` (`2026-12-11T22:49:47Z`,
from the full check on the docs-only commit `af5996ff` whose code and tests
match `7fe23b2c`). The helper has three other callers, all of which keep the
file-backed default and ran in 7.68 s combined isolated on `7fe23b2c` (Bun
`1.4.5`, 14 tests, 123 assertions):
`src/server/__tests__/codexCapacityManager.test.ts` (W1–W4, W6, W8; 11.71 s in
`timings-20261211T224947Z-805244.json`),
`src/server/__tests__/workflowCodexTurns.test.ts` (0.75 s in that snapshot),
and `src/client/__tests__/codexCapacityActivity.test.tsx` (W7, L15, L11;
2.75 s in that snapshot).

## Goals / Non-Goals

Cut P4 wall time while keeping its current composition, input sequences, and
observable assertions. Scope the storage choice to this fixture invocation. The
other fixture callers include recovery, workflow, and client-activity witnesses
and keep their file-backed setup.

## Decisions

### D1. Test-only opt-in for in-memory SQLite on `capacityManager`

Make the storage choice a test-only opt-in on `capacityManager`. P4 uses
`initDatabase({ path: ':memory:' })` (`src/server/db.ts`), which constructs the
real `SessionDatabase` interface and runs the production migrations in memory
(~26 ms to schema `user_version = 35` at `7fe23b2c`, with `backups = null` and
`PRAGMA database_list` reporting `file: ""` for `main`). The existing
`freshTestDatabase` file-backed path remains the helper default. One database
lives for the same fixture lifetime as before. Both paths use the same manager,
clock, app-server transport, teardown order, and isolated profile homes.

### D2. Preserve P4's seed, counts, annotations, and assertions

Keep P4's `0xca9ac20` seed (title `0xCA9AC20`), `CASES = 1000`,
`propertyCases(CASES)`, exact test title
(`P4: capacity alone produces zero quota limit events (seed 0xCA9AC20, 1,000 cases)`),
both `// @covers: profile-limit-handling › Codex model capacity does not cool a shared login › ...`
annotations (`Sibling profile remains eligible` and
`Exhausted quota snapshot alongside capacity`), input branches, and quota
assertions. The property checks the same two homes (`codexHome`, `otherHome` →
`homeProvider`, `otherProvider`) and three profiles (`codex`, `codex-fast`,
`codex-2`). The file-backed path is the comparison control and exercises the
same property in a scratch tree.

### D3. Paired timing benchmark and target

Measure in fresh runner roots with Bun pinned by the base's `.bun-version`
(`1.4.5` at `7fe23b2c`). Alternate base and candidate for three reduced-profile
pairs, with one test worker (`KAWAI_TEST_WORKERS=1`) and comparable broker
load. Report the wall times and medians. Aim for a candidate median at most
half the base median, based on the archived `9cd68c07` trial (77.8 s
file-backed vs 19.2 s in-memory) and the refreshed `7fe23b2c` base (134.54 s
isolated under Bun `1.4.5`; 137.31 s in dated full-check snapshot
`timings-20261211T224947Z-805244.json`). Keep timing in the benchmark receipt
rather than a wall-clock test assertion. If the target is missed, report the
paired measurements before deciding whether to land.

### Acceptance oracles

| ID | Inputs | Observable result | Negative control |
| --- | --- | --- | --- |
| F1 | Capacity fixture started by P4 | A migrated in-memory SQLite connection backs the live manager. The main database reports no file (`PRAGMA database_list` `file === ''`). | Remove P4's opt-in. The storage check reports a file. |
| F2 | Capacity fixture started with the default options | The main database is a file in the fixture's temporary directory. The focused recovery (`codexCapacityManager.test.ts`), workflow (`workflowCodexTurns.test.ts`), and client-activity (`codexCapacityActivity.test.tsx`) tests still pass. | Make memory the default. The default storage check reports no file. |

Assert F1 in `src/server/__tests__/codexCapacityLimits.property.test.ts` using
the same manager and database that will run the chains. Assert F2 in
`src/server/__tests__/codexCapacityManager.test.ts` using the default
`capacityManager()` call.

**P4 parity.** Run the existing seeded chains at both case profiles on base and
candidate. Compare case indexes, turn-source and ending class sequences, and
quota outcomes. Normalize clock-derived values in any temporary trace. The
reduced profile runs 250 of the same 1,000 cases. Temporarily route a capacity
failure into quota recording on each tree (e.g., disabling `capacityBounded`
filtering in `packages/agent-runtime/src/codex/facts.ts` in disposable copies).
The existing zero-event or cooldown assertion must fail on both.

## Risks / Trade-offs

- The memory path still runs migrations once in `beforeAll` (~26 ms at
  `7fe23b2c`). The paired measurements establish whether removing file
  transactions and the startup backup pays for that startup cost.
- Sidecar files and the fake app-server rollout still need a scratch home. Run
  both variants through the isolated test runner and verify paths and cleanup
  in the fixtures.
- Keep all three default-path callers (`codexCapacityManager.test.ts`,
  `workflowCodexTurns.test.ts`, and `codexCapacityActivity.test.tsx`) in the
  affected check list so enabling the opt-in for P4 does not silently change
  other scenarios.

## Implementation contract

### Acceptance
- A1: F1 shows that the real P4 manager uses an in-memory, fully migrated database (main database reports no file).
- A2: F2 shows that the default remains file-backed (main database is a file in the fixture's temporary directory) and that the existing default-path callers (`src/server/__tests__/codexCapacityManager.test.ts`, `src/server/__tests__/workflowCodexTurns.test.ts`, and `src/client/__tests__/codexCapacityActivity.test.tsx`) pass on that path.
- A3: P4 keeps its `0xca9ac20` seed, exact declared (`1000`) and reduced (`250`) counts, test title, coverage annotations, and no-quota assertions. The capacity-as-quota control fails in both modes.
- A4: A reproducible paired timing receipt reports base and candidate with current base SHA, pinned Bun, case profile, worker count, load, and medians. The receipt records whether the candidate median is at most half the base median.

### Invariants
- I1: The real manager, dispatcher, SQLite stores, in-tree Codex package, and fixture clock and transport remain in the tested path.
- I2: Each fixture uses the same lifecycle and isolated scratch paths. Database state belongs to that fixture instance.

### Scope
- `src/server/__tests__/helpers/codexCapacityManager.ts`
- `src/server/__tests__/codexCapacityLimits.property.test.ts`
- `src/server/__tests__/codexCapacityManager.test.ts`
- `openspec/changes/speed-up-codex-capacity-tests/**`

### Verification
- V1: Drive F1 and F2 through the real fixture and run the existing default-path callers (`src/server/__tests__/codexCapacityManager.test.ts`, `src/server/__tests__/workflowCodexTurns.test.ts`, and `src/client/__tests__/codexCapacityActivity.test.tsx`). Show the corresponding storage controls fail.
- V2: Run P4 on the pinned base and candidate in the reduced and full profiles, verify the existing test title and annotations, and demonstrate the quota-event control in disposable runs.
- V3: Record paired timing evidence (three alternating reduced-profile pairs per D3) and a clean pinned `bun run check --full-properties` before independent review.

### Excluded
- X1: Runtime or schema changes, shared runner changes, polling or timeout tuning, production data, and unrelated fixture conversions.
