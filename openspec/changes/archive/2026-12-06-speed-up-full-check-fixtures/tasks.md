# Tasks

## 1. Confirm the bottleneck

- [x] 1.1 Pin the current base SHA, Bun, lockfile, case profile, and worker count. In a
  disposable checkout, time both files with temporary probes as described in D1. Verify
  that the recorded phase times identify one repeatable cost, then name the selected
  fixture and remove the probes. If neither cost has a safe optimization, record the
  findings and stop the patch. — DONE: base 9cd68c07, Bun 1.4.5, reduced profile, one
  worker, the same temporary probes on both trees, probes removed after measuring (design
  › "D1: the costs"). `landingResultIdentityProperties.test.ts` took 273.4 s (Git
  163.1 s, 59.7%; SQLite 100.9 s, 36.9%); `codexCapacityLimits.property.test.ts` took
  77.8 s, of which only 8.4 s is removable polling delay, and its larger cost, the
  file-backed database, sits outside D2's Codex text (in-memory what-if 19.2 s). Selected
  fixture: the landing file — two repeatable costs that grow with its shared world, the
  manifest-digest `git show` storm (73,308 spawns, 110.1 s) and the file-backed bench
  database (297,505 calls, 100.9 s).

## 2. Optimize and verify one fixture

- [x] 2.1 Implement the selected D2 change. Run the selected test on both trees in the
  reduced and full profiles. Verify case identities, ordered inputs, counts, outcomes,
  production paths, coverage annotations, and lower fixture phase time. For landing,
  verify O1 by substituting a later same-commit result for the authorizing result in
  disposable runs of both trees. For Codex, verify O2 by making capacity take the
  quota-event path on both trees. Confirm that the original oracle catches the intended
  regression in each run and restore the production source. — DONE: the landed patch
  touches only `landingResultIdentityProperties.test.ts` — a template-derived in-memory
  database per test and a lean, forward-only start tree (design › D2): 273.4 s → 50.7 s
  alone (git spawns 78,967 → 13,125; SQLite 100.9 s → 3.6 s; `leanWorld` 1.7 s over 41
  calls). Parity on both trees in both profiles (design › "Parity and controls (V1,
  O1)"): reduced 18 → 19 tests (the added guard), 2,203 → 2,218 assertions, 254 asserted
  cases; full 18 → 19, 3,576 → 3,591 assertions, 398 cases; the same labels in the same
  order on both trees, the seeded-prefix rule holds, and no title, row, seed, assertion
  or coverage annotation changed. O1: with `afterLanded` in
  `src/server/plans/execution/executionLanding.ts` accepting a later same-commit round's
  result, O7, P1 and P3 fail at their acceptance assertions on both trees in both
  profiles, and the production source was restored after every run. The cold pairs stand
  on candidate 3514e91a; the review correction 357a1239 (F1) adds assertions only.
- [x] 2.2 If the Codex wait changes, add table-driven fixture tests for the O3a and O3b
  event orderings through the actual waiter. Verify O3a with the initial-state check and
  live observation each removed in turn. Verify O3b with a waiter that accepts any
  notification and with cleanup that leaves a listener attached. Confirm that each mutant
  fails its corresponding case and that the restored fixture passes. If the landing
  fixture is selected, record that O3a and O3b do not apply. — DONE (N/A by its own
  condition): the landing fixture was selected (1.1), the Codex wait did not change, and
  no waiter was written, so O2, O3a and O3b do not apply (design › "D1: the costs"). The
  Codex fixture and its helpers are untouched by the landed patch (design › D2).

## 3. Verify the full gate

- [x] 3.1 Run the first paired cold checks in base/candidate order under D3. Verify O4 by
  comparing their records and dropping a baseline test row from a disposable evidence
  copy to confirm the comparison fails. Record both wall times, test times, and load
  observations. — DONE: valid pair 1 ran base-1d then cand-1d (design › "Cold pairs (D3,
  O4)"): base-1d 1701.0 s wall, 1675.2 s test step, 13,440 passed, load 2.2 → 6.3, mean
  6.8, max 8.8, no interference; cand-1d 1604.0 s, 1579.4 s, 13,441 passed (the guard),
  load mean 6.5, max 7.7, no interference; reduction 97.0 s. Each run waited 120 s after
  the broker's grant before the timed check, holding the tokens meanwhile. O4: the two
  records compare equal — the same 13,440 original rows with the same outcomes, the
  reduced profile on both, the same real-tmux selection (eight files skipped against the
  same merge-base), the guard named as the only new test, no file retried. Dropping the
  O7 row from a disposable copy of either inventory makes the comparison fail (missing on
  the candidate's copy, an unexpected extra on the base's), and each altered copy also
  disagrees with its record's test count.
- [x] 3.2 Run the second paired cold checks in candidate/base order under D3. Verify O4
  against fresh records, including the missing-row control. Check both pair gains against
  A3 and report all valid samples. Include the applicable oracle IDs, test titles and
  negative-control outcomes, the full test inventory comparison, and the profiles and
  timings. Keep an optimization only if the required checks pass and the wall-time
  threshold is met. — DONE: valid pair 2 ran cand-2c then base-2b: cand-2c 1621.0 s,
  1594.2 s, 13,441 passed, 9.7 load-seconds over 10, clean under the revised screen;
  base-2b 1722.0 s, 1694.8 s, 13,440 passed, no interference; reduction 101.0 s. Both
  pair gains satisfy A3: the candidate run is faster in each valid pair and the median
  wall-time reduction is 99.0 s, above the 30 s floor. O4 verified against fresh records
  including the missing-row control; the oracle IDs are O4 for inventory parity and the
  O1 rows (O7, P1, P3) for the negative control, with the guard test the only new title
  (design › "Parity and controls (V1, O1)" and "Cold pairs (D3, O4)" hold the full
  inventory, profiles and timings). Every sample is reported: pair 1's earlier attempt
  (base-1b/cand-1b, 79.0 s, the candidate contended) and pair 2's first attempt
  (cand-2/base-2, 98.0 s, both flagged by the first load clause) stay supplemental;
  base-1 is discarded as contended; cand-1 ran a draft commit that failed the repo-wide
  `@reads` guard, and cand-2b lost one out-of-diff test, so both were measured again.
  Kept: the required checks pass on both trees and the wall-time threshold is met.

## Landed evidence

- Measured pins: D1/D2/D3 measurements stand on base 9cd68c07; the cold pairs run base
  e2593486 (the fixture patch's parent) against candidate 3514e91a, with the review
  correction 357a1239 differing from it by five lines of the fixture.
- Implementation result result-00966526-22e1-4235-894d-900ee83cd9e3 on the exact reviewed
  head 7082631e; its counted review findings-17de3eb9-bfe1-46a9-822a-fde79ec229f5 passed
  (verdict pass; the ledger's one finding, F1 — the P1 foreign-lane identity — is
  resolved by 357a1239).
- Full gate receipt f7251256bb25: `bun run check --full-properties` on the clean
  committed 7082631e under the pinned Bun 1.4.5, 4 workers, case profile full, 13,441
  tests.
- CI 47645469644 on PR #506: attempt 1 failed at the same SHA outside the diff
  (note-1c50777d) — unit job 146069285124, one failure
  `scripts/__tests__/runnerRoots.test.ts:184` (SIGTERM group cleanup expected a positive
  heartbeat sample and read 0 after the PID and death checks; 13,485 passes; CI disables
  its main-batch retry), and browser job 146069319712, `tests/e2e/chat-images.spec.ts`
  upload refusal/local reset resolved a hidden Chat fixture row (124 passed, 1 skipped).
  Attempt 2 passed on the same head 7082631e; PR #506 merged as 5ff83d8b on 2026-12-06.
