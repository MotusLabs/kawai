# Tasks

All tasks land in one implementation pull request that carries this active
change, delta included. The main-spec sync and the dated archive move are a
later task with its own scope (design, Migration Plan). Section 1 is the
pinned production-entry checkpoint: stop after it, report, and expand only
after the Lead releases sections 2–6.
Oracle ids refer to design.md, "Acceptance oracles".

## 1. Production-entry checkpoint (D1, D3, D7)

- [ ] 1.1 Add `src/server/dbSafety/backupChild.ts` with the D2 rollback path, the D6 request and report, and the check through `snapshotWrite.integrityCheck`. It imports only `node:fs`, `node:path`, `bun:sqlite`, and `snapshotWrite.ts`.
  - Verify: P1 runs the real child from source.
- [ ] 1.2 Add `src/server/dbSafety/backupChildProcess.ts`: the pure `backupChildCommand`, the spawn with the environment `{ KAWAI_DB_BACKUP_CHILD: '1' }`, the stdout cap, and `parseChildReport`. Dispatch the variable in `src/server/index.ts` with a top-level `await import()`.
  - Verify: K table, plus B1 against the compiled binary.
- [ ] 1.3 Route `snapshot('interval')` and `tick()` through the D3 publication order. `snapshotSync` keeps `take()` and `finish()`.
  - Verify: the production witness (design, "Production witness") passes. With mutant M1 applied, it fails on the spy and pid assertions. Record both runs in the task journal.

## 2. Publication and failures (D3, D6)

- [ ] 2.1 Size match before rename, check failures set aside as `.corrupt` through `setAside` with an explicit target, other failures unlinking the partial, and `fail()` reporting unchanged.
  - Verify: P2–P4 and K. Mutants M3 and M4 are killed by P2 and P4.
- [ ] 2.2 WAL path with `serialize()` inside one read transaction, keeping the three tries on "Out of memory". Other journal modes are refused.
  - Verify: P5, C5. Mutant M9 is killed by P5.

## 3. Freshness, single flight, and the lock budget (D2, D4)

- [ ] 3.1 The marker is read in step 1 and stored only in step 5a. The in-flight slot and `writing` are cleared in step 6.
  - Verify: F1–F6. Mutants M5, M6, and M7 are killed by F4, F3, and F2.
- [ ] 3.2 The lock budget (default 2,000 ms) as a timer over asynchronous chunk reads that issues `ROLLBACK` when it fires (D2 step 4). Also the prefetch, header validation, and the 4 GiB image cap.
  - Verify: C1–C4 and C6. Mutant M8, a missing budget or one checked only between synchronous reads, is killed by C3 and C6.

## 4. Lifecycle (D5)

- [ ] 4.1 The 15-minute deadline with SIGKILL, `stop()` killing the in-flight child, the child's parent-death poll, and a spawn failure as stage `spawn`.
  - Verify: L1–L4, with process-tree probes for the child pid.

## 5. Packaged build and regressions (D7–D9)

- [ ] 5.1 Add the slow-tier `src/server/__tests__/backupChildPackaged.integration.test.ts`, which compiles the binary from `release.yml`'s entrypoint list.
  - Verify: B1, B2, B3, with M10 killed by B1.
- [ ] 5.2 Drive timer tests through `start(intervalMs)`. Add the fixture-only `KAWAI_DB_BACKUP_FIXTURE_INTERVAL_MS` (D9) only if B3 needs it.
  - Verify: unit cases for `fixtureBackupIntervalMs`, covering the bounds, non-integers, and an unset variable. B3 records the compiled server reaching `db_backup_written` from the child.
- [ ] 5.3 Regressions on the synchronous paths.
  - Verify: S1–S3, and the existing `databaseBackups.test.ts` and `schemaMigrations.test.ts` cases pass, moved to the new path where they exercised the interval.

## 6. Documentation, matrix, measurement

- [ ] 6.1 Update `docs/architecture/database.md` (the database-safety bullet), `docs/operations/database-backups.md` (the interval process, the leftover `.partial` meaning, and the D9 fixture variable if it was added), and `docs/recovery-matrix.md` (the "Torn backup" row's citations, plus a new "Interval backup child hung or orphaned" row citing L1–L3).
  - Verify: `recoveryMatrix.test.ts` and the `@reads` guard pass.
- [ ] 6.2 Run the V2 lag measurement (design, "Large-database lag method") and record aggregates in the task result, with the 250 ms and 25 ms commit series reported separately.
  - Verify: base and candidate tables in the result, with the host, load, and Bun version.
- [ ] 6.3 Add `@covers` annotations for every scenario of this delta. Do not sync the main spec or archive the change here.
  - Verify: `openspec validate background-interval-backups --strict`, the `specCoverageGuard` test, and a clean pinned `bun run check`.
