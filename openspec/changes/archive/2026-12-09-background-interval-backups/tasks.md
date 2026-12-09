# Tasks

All tasks land in one implementation pull request that carries this active
change, delta included. The main-spec sync and the dated archive move are a
later task with its own scope (design, Migration Plan). Section 1 is the
pinned production-entry checkpoint: stop after it, report, and expand only
after the Lead releases sections 2–6. Oracle ids refer to design.md,
"Acceptance oracles".

## 1. Production-entry checkpoint (D1, D2, D4, D7)

- [x] 1.1 Add `src/server/dbSafety/backupProtocol.ts`: the request builders (no stall parameter), the strict request and line parsers, and the 64 KiB cap.
  - Verify: tables K and R.
  - Landed evidence: result-9779e36c (1828f99b, PR #537, merge a48c7c7d; counted pass findings-e72fadc1; check 8dda9646358f), coverage `1.1 Verify` (backupProtocol.test.ts, tables K and R).
- [x] 1.2 Add `src/server/dbSafety/backupCopier.ts` (D2, rollback path) and `backupSupervisor.ts` (D3). Include the `acquiring` / `armed` handshake, so the supervisor's bound runs before the copier's first SQLite call. Dispatch both roles in `src/server/index.ts` with literal top-level `await import()`.
  - Verify: P1 with the real processes from source.
  - Landed evidence: result-9779e36c (1828f99b, PR #537, merge a48c7c7d; counted pass findings-e72fadc1; check 8dda9646358f), coverage `1.2 Verify` (P1 production witness, intervalBackupProcess.test.ts); Section 1 checkpoint note-eb93801e.
- [x] 1.3 Route `snapshot('interval')` and `tick()` through D5's pre-spawn guards and D4's publication block. `snapshotSync` keeps `take()` and `finish()`.
  - Verify: the production witness passes. M1 and M2, applied through the same witness, fail it as targeted. The P2 control on the scheduled path names no good file. Record all runs in the task journal.
  - Landed evidence: result-9779e36c (1828f99b, PR #537, merge a48c7c7d; counted pass findings-e72fadc1; check 8dda9646358f), coverage `1.3 Verify`; witness runs with M1, M2 and the P2 control journaled in note-eb93801e; M1 also killed by B3 (findings-e72fadc1 F2).
- [x] 1.4 Busy acquisition (r4): an attempt that cannot take the read lock within `acquireBusyMs` fails at `acquire`, visibly and without moving the marker, and the next tick after contention recovers.
  - Verify: C1 and C8 with the real scheduler. Record the pacing comparison and its recommendation in the task journal.
  - Landed evidence: result-9779e36c (1828f99b, PR #537, merge a48c7c7d; counted pass findings-e72fadc1; check 8dda9646358f), coverage `1.4 Verify` (C1, C8, intervalBackupContention.test.ts); pacing comparison and recommendation (unpaced) in note-107dc058.

## 2. Publication and ownership (D4)

- [x] 2.1 The `created` identity, the synchronous publication block, ownership-checked cleanup and `setAside`, and the asynchronous directory fsync.
  - Verify: P2–P5, P8, and P9, with no-follow `lstat` identity at publication and around the check. Mutants M3, M4, M5, and M13 are killed by P2, P4/P9, P5, and P8.
  - Landed evidence: result-9779e36c (1828f99b, PR #537, merge a48c7c7d; counted pass findings-e72fadc1; check 8dda9646358f), coverage `2.1 Verify`; M3, M4, M5 and M13 kills in the A2 clause note.

## 3. Identity, modes, and memory (D2, D5, D8)

- [x] 3.1 The serving `HAS_MOVED` and journal-mode guards, `expect`, and the copier's identity bracket and header check.
  - Verify: C3–C6. Mutants M10 and M11 are killed by C4 and by C3/C6.
  - Landed evidence: result-9779e36c (1828f99b, PR #537, merge a48c7c7d; counted pass findings-e72fadc1; check 8dda9646358f), coverage `3.1 Verify`; M10 and M11 kills in the I1 clause note.
- [x] 3.2 The WAL path: `serialize()` in one read transaction, then header normalization.
  - Verify: P6, P10. Mutant M12 is killed by P6; M19 by P10.
  - Landed evidence: result-9779e36c (1828f99b, PR #537, merge a48c7c7d; counted pass findings-e72fadc1; check 8dda9646358f), coverage `3.2 Verify`; M12 kill in the I1 clause note, M19 kill (P10) in the A1 clause note.
- [x] 3.3 The staging bound, enforced before the prefetch, on the locked rollback descriptor, and on the WAL snapshot's logical size.
  - Verify: C7, C9, C10. Mutant M16 is killed by C9 and C10.
  - Landed evidence: result-9779e36c (1828f99b, PR #537, merge a48c7c7d; counted pass findings-e72fadc1; check 8dda9646358f), coverage `3.3 Verify` and `I1 (staging bound on the locked image)`; M16 kill, findings-e72fadc1 F1.

## 4. Lock release, lifecycle, and freshness (D3, D5)

- [x] 4.1 The copier timer with asynchronous reads, the supervisor kill at `acquireBusyMs + lockBudgetMs + 500` ms from `armed`, and the acquisition busy bound.
  - Verify: L1–L3, L8, L10, and C1–C2. Mutants M8, M9, M15, and M18 are killed by L1, L2, and L8.
  - Landed evidence: result-9779e36c (1828f99b, PR #537, merge a48c7c7d; counted pass findings-e72fadc1; check 8dda9646358f), coverage `4.1 Verify`; M8, M9, M15 and M18 kills in the I1 clause note and the summary's Controls section; findings-e72fadc1 F4.
- [x] 4.2 The deadline, `stop()`, parent-death polls, and reap-before-clear on the supervisor's `copier-exit` evidence. Unresolved cleanup keeps the slot.
  - Verify: L4–L7 and L9. Mutant M7 is killed by L4, L5, and L9.
  - Landed evidence: result-9779e36c (1828f99b, PR #537, merge a48c7c7d; counted pass findings-e72fadc1; check 8dda9646358f), coverage `4.2 Verify`; M7 kill in the I2 clause note; findings-e72fadc1 F5.
- [x] 4.3 The marker read before the spawn and stored at publication.
  - Verify: F1–F7. Mutant M6 is killed by F3 and F4.
  - Landed evidence: result-9779e36c (1828f99b, PR #537, merge a48c7c7d; counted pass findings-e72fadc1; check 8dda9646358f), coverage `4.3 Verify`; M6 kill in the A3 clause note.

## 5. Packaged build and regressions (D7, D9)

- [x] 5.1 Add the slow-tier `src/server/__tests__/backupChildPackaged.integration.test.ts`. It compiles from `release.yml`'s entrypoint list, using the fixture-only cadence variable for B3 if that is needed.
  - Verify: B1–B3. Mutant M14 is killed by B1 and B3; M1 by B3.
  - Landed evidence: result-9779e36c (1828f99b, PR #537, merge a48c7c7d; counted pass findings-e72fadc1; check 8dda9646358f), coverage `5.1 Verify`; M14 kill in note-b75ca9cb, M1 kill by B3 in findings-e72fadc1 F2.
- [x] 5.2 Regressions on the synchronous paths.
  - Verify: S1–S3 (M17 killed by S1), and the existing `databaseBackups.test.ts` and `schemaMigrations.test.ts` cases pass, moved to the new path where they exercised the interval.
  - Landed evidence: result-9779e36c (1828f99b, PR #537, merge a48c7c7d; counted pass findings-e72fadc1; check 8dda9646358f), coverage `5.2 Verify`; M17 kill by S1, findings-e72fadc1 F3.

## 6. Documentation, matrix, measurement

- [x] 6.1 Update `docs/architecture/database.md`, `docs/operations/database-backups.md` (the two processes, the operating model, the leftover `.partial`, and the fixture variable if it was added), and `docs/recovery-matrix.md` ("Torn backup" citations, plus the two new rows from D10).
  - Verify: `recoveryMatrix.test.ts` and the `@reads` guard pass.
  - Landed evidence: result-9779e36c (1828f99b, PR #537, merge a48c7c7d; counted pass findings-e72fadc1; check 8dda9646358f), coverage `6.1 Verify`; the three documents changed in PR #537.
- [x] 6.2 Run the V2 measurement (design, "Large-database lag method").
  - Verify: the result carries base and candidate tables per profile, warm and cold, plus commit latency, lock duration, completed copies, the controls, and host and load.
  - Landed evidence: result-9779e36c (1828f99b, PR #537, merge a48c7c7d; counted pass findings-e72fadc1; check 8dda9646358f), summary section "Final V2 on the corrected runtime" (cb62080a, runtime identical at 1828f99b); dense lag maxima 123 ms warm and 289 ms cold are labelled unmet; note-5873f753.
- [x] 6.3 Add `@covers` annotations for every scenario of this delta. Do not sync the main spec or archive the change here.
  - Verify: `openspec validate background-interval-backups --strict`, the `specCoverageGuard` test, and a clean pinned `bun run check`.
  - Landed evidence: result-9779e36c (1828f99b, PR #537, merge a48c7c7d; counted pass findings-e72fadc1; check 8dda9646358f), coverage `6.3 Verify`: an @covers annotation for each of the 17 delta scenarios, strict validation, and the clean pinned check.
