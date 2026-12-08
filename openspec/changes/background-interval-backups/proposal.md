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

- The interval backup runs in a short-lived child process: the same Kawai
  executable, started with one environment variable that makes
  `src/server/index.ts` run the backup child instead of the server. The
  child copies the database over its own read-only connection, writes and
  fsyncs `<name>.partial`, runs `PRAGMA integrity_check` on it, and reports
  one small JSON line. The server thread spawns it and waits for it without
  blocking. It never serializes, never checks, and never holds the image.
- In rollback-journal mode, which is the live database's mode, the child
  takes SQLite's shared lock through its read-only connection and reads
  the file into its own memory within a 2-second lock budget, then
  releases the lock before it writes or checks. In WAL mode the child uses
  `serialize()` inside one read transaction, which does not block writers.
- The server renames `<name>.partial` to the good name only after the
  child reports a passing check. An unfinished, unchecked, or failing copy
  never carries a good name, so an interruption leaves only a leftover
  `.partial`.
- The single-flight slot, the `total_changes()` skip, and the last-good
  marker keep their meaning. The marker is the value read before the child
  starts, and it advances only when a checked copy is renamed into place.
  A failure leaves the next tick eligible.
- The child has a bounded lifecycle: a 15-minute deadline after which the
  server kills it, a kill when the database closes, and self-exit when its
  parent dies. Each of these is reported as a failure and never publishes.
- Startup, pre-migration, and pre-rename backups keep their synchronous,
  checked path on the server thread.
- database-safety's backup requirement is restated for the two paths. The
  D15 language in `docs/architecture/database.md`,
  `docs/operations/database-backups.md`, and `docs/recovery-matrix.md`
  follows.

## Capabilities

### Modified Capabilities

- `database-safety`: the online-backup requirement distinguishes the
  synchronous startup and pre-migration path from the interval path, which
  runs out of process and publishes only checked copies. A new requirement
  covers interval single flight, freshness, and the bounded child.

## Impact

- `src/server/dbSafety/backups.ts`: the interval path spawns the child, and
  publishes after it reports.
- New `src/server/dbSafety/backupChild.ts` (the child's work, with no logger
  or config import) and `backupChildProcess.ts` (spawn, deadline, protocol
  parsing).
- `src/server/index.ts`: dispatches to the backup child before the server
  module is imported.
- No schema migration, no client or wire change, no new dependency. The
  release build command is unchanged: the child runs from the main
  entrypoint, which the compiled binary already embeds.
- Tests under `src/server/__tests__/`, including one slow-tier test that
  compiles the binary with the release command and runs the child through
  it.
