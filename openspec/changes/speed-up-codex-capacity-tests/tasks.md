# Tasks

## 1. Establish the baseline

- [ ] 1.1 Record the current master SHA, pinned Bun (`.bun-version`),
  one-worker command (`KAWAI_TEST_WORKERS=1`), and reduced (250) and full
  (1,000) P4 counts in a disposable checkout. Verify the file-backed storage
  signal in F2 and P4's complete seeded run on both profiles. Save a baseline
  run for each profile. Temporarily route capacity into quota recording and
  confirm the P4 zero-event or cooldown assertion fails.

## 2. Opt P4 into memory storage

- [ ] 2.1 Add the test-only storage option to `capacityManager`
  (`src/server/__tests__/helpers/codexCapacityManager.ts`) and opt in from P4
  (`src/server/__tests__/codexCapacityLimits.property.test.ts`). Assert F1 in
  the actual P4 fixture and F2 in the default manager tests
  (`src/server/__tests__/codexCapacityManager.test.ts`) so both read the
  manager's database path (`PRAGMA database_list`). Verify F1, F2, both
  property profiles, `src/server/__tests__/workflowCodexTurns.test.ts`, and
  `src/client/__tests__/codexCapacityActivity.test.tsx`. Show that removing
  P4's opt-in fails F1, defaulting all callers to memory fails F2, and the
  capacity-to-quota control still fails the original P4 assertions.

## 3. Compare and certify

- [ ] 3.1 Record three alternating reduced-profile pairs and compare the
  medians against D3. Verify that storage and normalized seeded P4 parity
  match F1/F2 and P4, and record the controls that guard both paths.
- [ ] 3.2 Run the pinned `bun run check --full-properties` on the clean
  committed candidate. Verify the receipt and record the F1/F2 and P4 test
  titles, input and case counts, killed controls, and timing results for
  independent review.
