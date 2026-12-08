# Proposal

## Why

The hourly interval backup (execution-safety-recovery D15) runs its copy and
its integrity check on the server thread. `DatabaseBackups.tick()` calls
`snapshot('interval')`, which calls `db.serialize()` on the server's own
connection, then runs `PRAGMA integrity_check` on the copy over a second
connection in the same thread. D15 measured both at about 5 ms on a 5.1 MB
database. The database is now hundreds of megabytes. On a sampled 459 MB
disposable copy the serialize took 1,711 ms cold and 285 ms warm, and the
check took 6,992 ms cold and 740 ms warm. While they run, the server
handles no WebSocket frame, no terminal output, and no HTTP request.

A synthetic 452 MB database on this host reproduces the stall. The current
interval path stops the event loop for 733–842 ms per backup with warm page
cache, with no other load (design, "Measurements").

The interval path also renames the copy into place before it checks it.
An interruption between the rename and the check leaves an unchecked file
under a good name. Today only the restore-naming path (`newestGood`)
re-checks before naming a file.

## What Changes

- The interval backup runs in two short-lived processes of the same Kawai
  executable, both started from `src/server/index.ts` by one environment
  variable. A copier does all the SQLite work. A supervisor, which never
  touches SQLite, watches the copier's lock window and kills it if the
  window outlives its bound. The server spawns the supervisor and waits
  without blocking. It never serializes, never checks, and never holds the
  image.
- In rollback-journal mode, which is the live database's mode, the copier
  takes SQLite's shared lock and proves that the locked file, its raw
  descriptor, and the server's own connection are one file (`stat` and
  `SQLITE_FCNTL_HAS_MOVED`). It then reads the file with asynchronous
  reads under a 2-second release timer. The supervisor arms its own bound
  before the copier's first SQLite call, and kills the copier 3 s after
  arming as a backstop. In WAL mode the copier uses `serialize()` in one read
  transaction, then normalizes the image to the rollback-journal format,
  so the copy restores alone.
- The copier writes and flushes `<name>.partial` and runs
  `PRAGMA integrity_check` on it. The server renames it to the good name
  only in one synchronous step that re-checks cancellation, the server
  file's identity, and the artifact's identity (the device and inode the
  copier created). Cleanup never touches a file the copier did not create.
- The single-flight slot clears only on the supervisor's evidence that it
  reaped the copier. Unresolved cleanup keeps the slot until restart. The
  marker is read before the spawn and stored only at publication. A
  failure leaves the next tick eligible.
- Startup, pre-migration, and pre-rename backups keep their synchronous,
  checked path on the server thread.
- The no-failed-commit guarantee holds under a documented operating model
  (Lead decision, option A): the supervisor is scheduled, and a killed
  copier can exit. Prolonged uninterruptible kernel I/O while the lock is
  held, or a frozen cgroup, is a limit of the proof, not a release
  deadline. WAL as the
  default journal and a short-step backup through a shipped SQLite library
  are named as separate owner options.
- database-safety's backup requirement is restated for the two paths. The
  D15 language in `docs/architecture/database.md`,
  `docs/operations/database-backups.md`, and `docs/recovery-matrix.md`
  follows.

## Capabilities

### Modified Capabilities

- `database-safety`: the online-backup requirement distinguishes the
  synchronous startup and pre-migration path from the interval path, which
  runs out of process and publishes only checked copies. A new requirement
  covers interval single flight, freshness, and the bounded processes.

## Impact

- `src/server/dbSafety/backups.ts`: the interval path spawns the supervisor,
  and publishes the owned artifact after it reports.
- New `src/server/dbSafety/backupCopier.ts`, `backupSupervisor.ts` (neither
  imports the logger or config), and `backupProtocol.ts` (requests, lines,
  parsing).
- `src/server/index.ts`: dispatches the two roles before the server module
  is imported.
- No schema migration, no client or wire change, no new dependency. The
  release build command is unchanged: both roles run from the main
  entrypoint, which the compiled binary already embeds.
- Tests under `src/server/__tests__/`, including one slow-tier test that
  compiles the binary with the release command and runs both roles and a
  scheduled server backup through it.
