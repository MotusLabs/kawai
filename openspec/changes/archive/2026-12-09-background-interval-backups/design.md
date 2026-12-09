# Design

Revision 2. This revision follows the independent design challenge
(note-d9b649e7, REVISE on 1e0a64ed) and the Lead's direction r2. The
feasibility evidence below comes from probes on generated databases with
the pinned Bun 1.4.5. The probes live outside the repository, in
`~/.cache/kawai-bgbackup-probe/f`.

## Context

`DatabaseBackups` (`src/server/dbSafety/backups.ts`, execution-safety-recovery
D15) takes four kinds of backup. `startup` and `pre-migration-<n>` are taken
by `migrateSchema` through `snapshotSync`, and `pre-rename` by the data-home
migration through `writeSnapshotFileSync`. All three are synchronous on
purpose: nothing else runs yet, and a migration must wait for a checked
backup. The fourth, `interval`, is started by `bootstrap.ts`
(`db.backups?.start()`). An hourly timer calls `tick()`, which skips the tick
while a snapshot is in flight or while `total_changes()` equals the value
stored by the last good snapshot of this process. Otherwise it calls
`snapshot('interval')`:

1. `take()`: refuse inside a transaction, create `backups/` as 0700, read
   `total_changes()`, call `db.serialize()` on the server's own connection
   (retried up to 3 times on bun's spurious "Out of memory"), and pick a
   strictly increasing stamp. This step is synchronous.
2. Write the bytes to `<name>.partial` asynchronously, fsync, and rename to
   `<name>`. The image stays in the server heap until then.
3. `finish()`: `integrityCheck(<name>)` over a separate read-only
   connection, synchronous on the server thread. A failure is set aside as
   `.corrupt`. Success stores the marker, rotates, and logs
   `db_backup_written`.

Facts that shape the design. Each was verified on generated data.

- **The live database uses the rollback journal, not WAL.** `initDatabase`
  (`src/server/db.ts`, the comment above `busy_timeout`) keeps the default
  journal on purpose. In this mode a reader's shared lock blocks every
  commit. The writer waits in its busy handler on the server thread for up
  to `busy_timeout = 5000` ms, then fails with `SQLITE_BUSY`. The challenge
  reproduced the failure at 5,004 ms against a reader that held its lock
  for 6.5 s. Busy retries step finely: a commit that waited on a lock held
  for 50–2,050 ms finished 23–101 ms after the release (probe `busygran`).
- **A raw descriptor and a SQLite connection opened by path can refer to
  different files.** The challenge copied row 1 through the raw descriptor
  while SQLite's lock covered a replacement file holding row 2. The
  integrity check of the wrong copy passed.
- **`SQLITE_FCNTL_HAS_MOVED` works through Bun.** `db.fileControl(20, buf)`
  needs an `Int32Array(2)`; with a 4-byte array Bun throws. It reports 1
  once the connection's file has been replaced at its path, and 0 again if
  the same inode is put back.
- **Bun 1.4.5 has no backup API, and no FFI route to one inside the
  release.** The `Database` prototype has `serialize` and `fileControl`
  only. The Bun executable exports no `sqlite3_*` symbols, and
  `dlopen(process.execPath)` is refused ("cannot dynamically load
  executable"). This host has a system `libsqlite3.so.0` (3.40.1), but the
  release targets are not guaranteed one.
- **Bun's SQLite has no `sqlite_dbpage`**, so a chunked copy through SQLite
  itself is not possible.
- **A compiled binary resolves Workers only from build entrypoints**
  (`.github/workflows/release.yml`). A top-level `await import()` with a
  literal specifier from the entry is bundled, and the branch that is not
  taken is never evaluated.
- **A read-only connection never recovers a hot journal.** With a journal
  left by a killed writer, `BEGIN` plus a read fails with
  `SQLITE_READONLY_ROLLBACK`, and both files stay byte-identical.
- **A connection's `PRAGMA journal_mode` does not reveal another writer's
  mode.** The challenge found that a writer in MEMORY, OFF, or PERSIST
  appears as DELETE to a second connection. The serving connection must
  report its own mode.
- **Large writes on the same filesystem delay the server's commit fsync.**
  On ext4 (data=ordered), a 450 MB write plus fsync of an unrelated file in
  another process delayed 25 ms-cadence commits by up to 314–1,981 ms. The
  same write without the fsync delayed them by 68–106 ms. Chunked and paced
  flushing were inconclusive at load 7: 67–1,163 ms. Today's interval path
  writes and fsyncs the same 450 MB, so it has the same exposure. It is a
  disk effect, not a lock, and it delays commits rather than failing them.

## Measurements

### Lock window and supervision (probe `drive`, 452 MB, warm)

A copier process takes SQLite's shared lock and reads the file with
asynchronous parallel 8 MiB reads, under the release mechanisms of D2. A
driver process plays the server: one serving connection with
`busy_timeout = 5000`. On the copier's `locked` line, a second connection
with `busy_timeout = 0` tries an insert. Then the serving connection
commits.

| Scenario | Proof that the lock was held | Lock released by | Serving commit |
| --- | --- | --- | --- |
| Normal copy | `SQLITE_BUSY` at `busy_timeout = 0` | `COMMIT` 57 ms after the lock | succeeded |
| Last read never completes | `SQLITE_BUSY` | copier timer `ROLLBACK` at 2,005 ms | succeeded |
| Copier stops itself (`SIGSTOP`) right after the lock | `SQLITE_BUSY` | supervisor `SIGKILL` at 2,516 ms | succeeded |
| A writer holds EXCLUSIVE for 3 s | (copier never locks) | acquisition fails with `database is locked` at 1,006 ms, holding nothing | holder committed |
| The path is replaced between the raw open and the lock | n/a | identity check, `ROLLBACK` at 34 ms | n/a: the serving connection itself reported `SQLITE_READONLY_DBMOVED` |

Serving-commit waits in this table include a fixture artifact. Each run
began with a fresh `cp` of the 452 MB file, and the first commit's fsync
flushed that dirty copy. A plain reader that held the lock for 2,000 ms on
such a copy delayed the first commit 3,169 ms, then the next two only
2,049–2,052 ms. V2 syncs its copies before measuring.

### WAL (probe `walprobe`)

The live database was in WAL mode with `wal_autocheckpoint = 0`, and one
row lived only in the WAL. A read-only connection ran `serialize()` inside
one read transaction. The image's header bytes 18–19 read 2/2 (WAL format)
and were set to 1/1 before the image was written. Results:

- the copy passed `integrity_check` with the WAL-only row;
- checking it created no `-wal` or `-shm` file;
- a copy restored alone, into an empty directory, held the row and opened
  in `delete` mode;
- the live database and the live `-wal` were byte-identical before and
  after.

### Prototype lag series (revision 1, synchronous reads)

On a warm 452 MB file, today's path stalled the server thread 733–842 ms per
backup, with or without commits. Revision 1's prototype stalled it 1–3 ms
with no commits, 23–77 ms with a commit every 250 ms, and 179–190 ms with a
commit every 25 ms. These are observations, not bounds. Revision 2 halves
the lock window again (asynchronous parallel reads: 57 ms in the normal
probe). V2 re-measures everything on the real scheduled path.

## Goals / Non-Goals

Goals:

- The interval tick performs no serialization, no integrity check, and no
  whole-image handling on the server thread.
- The copy is taken through the file the serving connection writes, proved
  by identity checks, and is SQLite-consistent in both journal families.
- An interval copy gets its good name only after its check passes, and the
  copy that passed is the copy that is named.
- A stated release bound for every lock the copy holds, with the
  operating conditions under which it holds. Timeouts that only reject a
  copy are kept apart from mechanisms that release a lock.
- Freshness: the marker never claims a change the published copy lacks.
- The mechanism runs from the compiled binary's normal entry, with no change
  to the release build command.

Non-goals:

- Changing the default journal mode, the restore procedure, or the release
  packaging. Each is a separate owner decision (Options W and S).
- Changing the startup, pre-migration, or pre-rename paths, the file layout,
  the rotation, or the status shape.
- Backup uploads, schema changes, deployment, or measurement on live data
  (contract X1).

## Decisions

### D1 — Two processes of the same executable: a supervisor and a copier

For each interval backup the server spawns a supervisor, and the
supervisor spawns a copier. Both are the Kawai executable started with
`KAWAI_DB_BACKUP_CHILD=supervisor` or `=copier`. `src/server/index.ts`
dispatches on the variable with a literal top-level `await import()`
(D7). The command is `[process.execPath]` in a compiled binary and
`[process.execPath, <abs src/server/index.ts>]` from source.

- The **copier** does all SQLite work (D2): it takes the lock, copies,
  writes, flushes, and checks.
- The **supervisor** never opens SQLite and never does synchronous I/O
  beyond small pipe writes. Its event loop stays free, so it can enforce
  the lock bound (D3) whatever the copier is doing in user space. It relays
  the copier's progress lines to the server, and owns killing the copier.
- The **server** keeps names, the marker, rotation, status, and the
  publication point (D4). It never waits on either process synchronously.

The supervisor exists because no timer on the server thread can enforce
the bound: while a server commit waits in SQLite's busy handler, the
server's event loop does not run. The copier's own timer cannot enforce it
either, while the copier is inside synchronous SQLite work (the challenge
delayed a 300 ms timer to 5,041 ms behind a lock wait) or is not being
scheduled.

Alternatives:

- **A. Worker thread.** Rejected. It needs a new `release.yml` entrypoint,
  which is outside scope. Its timer shares a process whose POSIX locks a
  descriptor close can drop. `terminate()` is unreliable in compiled
  binaries (BUN-118B, avoided by `logMatchWorkerClient`).
- **B. `VACUUM INTO` in a child.** Rejected. In rollback mode it holds the
  shared lock for the whole rebuild.
- **C. `serialize()` in a child for rollback mode.** Rejected. One
  uninterruptible synchronous call holds the lock for the whole read
  (203–296 ms warm, 1,711 ms cold on the sampled copy). Only an outside
  `SIGKILL` could release it, so every rollback copy would rely on the
  last-resort path. It stays the WAL path (D2), where a reader does not
  block commits.
- **D. Short-step `sqlite3_backup` (Option S).** Not available in scope:
  there is no Bun API and no exported or shipped SQLite library (Context).
  It would need FFI and a library shipped on every release target, which is
  a packaging change. Within one step the lock is still held across
  synchronous I/O. In rollback mode every commit from the serving process
  (another connection) restarts the backup, so at dense cadence it may
  never finish. Kept as a separately named option for the owner.
- **E. WAL as the default journal (Option W).** The only route under which
  no copy ever holds a lock that a live commit needs. It changes `db.ts`,
  the restore procedure, and the data-home move. Kept as a separate owner
  decision. Existing WAL databases are supported now (D2).

### D2 — How the copier copies

Request (D6) fields used here: `src`, `partial`, `expect` (`{ dev, ino }`
from the server, D5), `mode` (the serving connection's journal mode, D5),
`lockBudgetMs` (default 2,000), `acquireBusyMs` (default 500), and
`stagingMaxBytes` (D8).

1. Create `partial` with `O_CREAT | O_EXCL | O_NOFOLLOW | O_WRONLY`, mode
   0600. `O_CREAT | O_EXCL` already refuses an existing name, a symbolic
   link included. Report `{ ev: 'created', dev, ino }` from `fstat`.
   `EEXIST` fails with stage `write`, and the copier never touches a file it
   did not create.
2. `stat(src)` must equal `expect`, and its size must be at most
   `stagingMaxBytes`; otherwise fail before any read. Then prefetch: read
   `src` once sequentially into an 8 MiB buffer and discard the bytes, up
   to the size this `stat` approved and no further. No lock is held, and a
   file that grows meanwhile adds no prefetch reads.
3. Rollback modes (`delete`, `truncate`, `persist`):
   1. Open the raw descriptor `fd` on `src`. It stays open until after the
      SQLite connection closes, because closing any descriptor on a file
      releases this process's POSIX locks on it.
   2. Arm the supervisor. Report `{ ev: 'acquiring' }`, then wait for the
      supervisor to write `armed` on the copier's stdin; give up after 5 s
      with stage `supervisor`. The supervisor arms its kill bound (D3)
      before it writes `armed`. So the bound is running before the copier's
      first SQLite operation, including opening the connection.
   3. Open `new Database(src, { readonly: true })`, set
      `busy_timeout = acquireBusyMs`, then acquire: `BEGIN`, then
      `PRAGMA schema_version`, which reads page 1 only. If this fails (busy,
      or a hot journal refused), fail with stage `acquire`. Nothing is held
      while SQLite waits: a blocked acquisition holds no lock (probe: holder
      committed, copier failed at 1,006 ms). From the successful
      acquisition until `released`, the copy holds the shared lock.
   4. Report `{ ev: 'locked' }`. It starts the copier's own read timer
      (step 3.7). The supervisor's bound does not depend on it.
   5. Identity, under the lock: `stat(src)`, then `HAS_MOVED` on the
      copier's connection, then `stat(src)` again. Both stats must equal
      `fstat(fd)` and `expect`, and `HAS_MOVED` must be 0. Then the
      serving file, the copier's SQLite file (whose lock is held), and the
      raw descriptor are one inode. Otherwise `ROLLBACK` and fail with
      stage `identity`.
   6. Header bytes 18–19 from `fd` must be 1/1. A WAL-format file here
      fails with stage `identity` ("journal mode changed").
   7. `fstat(fd).size` of the identity-checked descriptor is the locked
      image's size; the preflight `stat` is not, since the file may have
      grown before the lock. Larger than `stagingMaxBytes`: `ROLLBACK` and
      fail with stage `copy` ("database larger than staging bound") before
      any buffer for it exists (D8).
      Read that many bytes into one buffer with parallel
      asynchronous 8 MiB reads on `fd`. Arm a `lockBudgetMs` timer at
      `locked`. The window ends with the first of:
      - all reads complete: `COMMIT`;
      - the timer fires: `ROLLBACK` at once, then fail with stage `copy`
        ("read lock budget exceeded"). Pending reads finish into a buffer
        that is never used.
   8. Report `{ ev: 'released' }`. Close the connection, then `fd`.
4. WAL mode: arm the supervisor as in step 3.2, open read-only, acquire as
   in step 3.3, and report `locked`.
   Check identity as in step 3.5, with no raw descriptor: both stats must
   equal `expect`, and `HAS_MOVED` must be 0. In the same read
   transaction, `PRAGMA page_count` × `PRAGMA page_size` is the snapshot's
   logical size, WAL frames included. Larger than `stagingMaxBytes`: fail
   as in step 3.7 before `serialize()`. Then `serialize()` (the same
   three tries on "Out of memory"), `COMMIT`, report `released`, close, and
   set header bytes 18–19 to 1/1. A WAL reader never blocks commits. The
   supervisor's bound (D3) still applies, so a long serialize is killed as
   a precaution. The serving connection's checkpoint is passive and is not
   blocked.
5. Validate the image: the 16-byte magic, the page size from bytes 16–17,
   a length that is a multiple of the page size, and, when bytes 92–95
   equal bytes 24–27, an in-header page count that matches. Failure is
   stage `copy`.
6. Write the image to `partial` in 8 MiB chunks with `fdatasync` after
   each, then `fsync` and close. This keeps dirty data small, given the
   commit-fsync interaction (Context). V2 measures whether it helps.
7. `integrityCheck(partial)` (`snapshotWrite.ts`). It runs on a read-only
   connection over the normalized file, which creates no sidecars. Take an
   `lstat` of `partial` (no link following) just before and just after the
   check. Both must be a regular file with the `created` device and inode
   and one link, so the file checked is the file the copier wrote.
   Otherwise fail with stage `check`.
8. Report `{ ev: 'report', ok, bytes, holdMs, checkMs, retries, mode }`,
   or `{ ev: 'fail', stage, error }`, and exit 0.

Consistency: in rollback mode, while the shared lock is held, no writer
can change the file. Commits and cache spills both need the exclusive
lock. Step 3.5 proves the bytes read are that locked file. The copy is
therefore exactly one committed state. In WAL mode, `serialize()` inside
one read transaction returns one committed state with its WAL frames. The
copier never writes the live database, its journal, or its WAL. A
read-only connection does not checkpoint, and does not delete a WAL when
it closes.

### D3 — Lock release: what releases, what only rejects

The shared lock can be held from the successful acquisition in step 3.3
until `released`, or until the copier dies. The supervisor's bound starts
earlier, at `armed`, before any SQLite operation. Phases:

| Phase | Synchronous in the copier? | Released by |
| --- | --- | --- |
| Step 3.3, waiting to acquire (holds nothing) | yes | nothing to release. Ends at `acquireBusyMs`, or by supervisor `SIGKILL` |
| Step 3.3, page 1 read after acquisition, before `locked` is written | yes | supervisor `SIGKILL` (bound armed at `armed`) |
| Steps 3.5–3.6, identity stats and the header read | yes (small syscalls) | supervisor `SIGKILL` |
| Step 3.7, parallel asynchronous reads (last read included) | no | copier timer `ROLLBACK` at `lockBudgetMs`; supervisor `SIGKILL` as backstop |
| Step 3.7, `COMMIT` or `ROLLBACK` | yes (an unlock) | supervisor `SIGKILL` |
| Step 4, WAL `serialize()` | yes | supervisor `SIGKILL` (no live commit waits on it) |

**Releasing mechanisms** end the lock:

- The copier's timer issues `ROLLBACK`, which drops the lock. Probe: the
  never-completing last read was released at 2,005 ms.
- The supervisor kills the copier with `SIGKILL` when
  `acquireBusyMs + lockBudgetMs + 500` ms (3,000 ms by default) have passed
  since it armed, if `released` has not arrived. It armed before writing
  `armed`, and the copier makes no SQLite call before reading `armed`. So
  the kill time bounds every lock the copier can hold, acquisition and
  page 1 included. The kernel drops the copier's POSIX locks when the
  process exits. Probe (revision 2, bound armed at `locked`): after
  `SIGSTOP`, the lock was released at 2,516 ms. Revision 3 adds a control
  for a stall between acquisition and `locked` (L8).

**Rejecting timeouts** end the attempt without being a lock bound:

- `acquireBusyMs`: the copier holds nothing while it waits. A busy
  database fails the attempt at stage `acquire` (r4, note-db467a36). The
  failure appears in the status, earlier good backups and the marker stay
  unchanged, and the copier is reaped as usual. Because the marker stays,
  the next tick after the contention clears takes the owed backup without
  another write. Nothing promises progress under sustained contention: the
  budget is not extended and the watchdog is never re-armed.
- Identity, mode, header, and size failures.
- The server deadline (D5).

The supported operating model (Lead decision, note-22df3d62). A serving
commit that meets the lock waits at most the supervisor's kill time
(3,000 ms from `armed`, so at most 3,000 ms of held lock), plus the
copier's exit time, plus one busy step (≤ 100 ms). That keeps the commit
inside its 5 s busy timeout, and the tests show such commits succeeding,
when:

1. the supervisor is scheduled;
2. a `SIGKILL`ed copier finishes exiting within about 1.9 s.

Both hold on a local filesystem whose reads complete. Outside the model:

- the copier is in uninterruptible kernel I/O while it holds the lock,
  for long enough to pass the busy timeout (a hung disk or network mount);
- the cgroup is frozen.

That is a limit of the proof, not a release deadline and not an
unconditional latency guarantee. There, `SIGKILL` cannot complete, and a
serving commit can wait out its 5 s busy timeout and fail. The same hung
disk would also stall the server's own commits. No in-scope mechanism
removes this case. Option W (WAL as the default) is the separate scope
decision that would. The spec delta and the operations page state this
model.

Outside writers keep D15's position: they wait within their own busy
timeout. A writer with a zero or short timeout can see `SQLITE_BUSY`
during the window, as it can during today's main-thread serialize.

### D4 — Publication: the owned artifact and the point of no return

The server holds per attempt: `final`, `partial`, `created` (from the
`created` line), `changes`, the supervisor and copier pids, and a
`cancelled` flag that `stop()` and the deadline set.

1. Wait for the supervisor to exit, and require its `copier-exit` line (D5)
   as evidence that the copier has been reaped.
2. Accept only exit code 0 with exactly one final `report` line that has
   `ok: true` (D6).
3. Publication block, synchronous and in one event-loop turn:
   1. if `cancelled`, go to failure;
   2. `HAS_MOVED` on the serving connection must be 0, and `stat(src)`
      must still equal `expect`;
   3. `lstatSync(partial)` (no link following) must be a regular file,
      not a symbolic link, with the `created` device and inode, one link,
      mode 0600, and the reported `bytes`;
   4. `renameSync(partial, final)`: **publication**, the point of no
      return;
   5. set the marker to `changes`, rotate, and log `db_backup_written`
      with the copier pid, `holdMs`, and `checkMs`.
4. After the block, an asynchronous directory fsync of `backups/`. A
   failure logs `db_backup_dir_fsync_failed`, but the backup stays
   published. Durability across power loss is claimed only after a
   successful directory fsync.

No await separates the cancellation check from the rename, so `stop()`
cannot interleave. A `stop()` after the rename finds a published backup.
The marker advances only in step 3.5, after the checked artifact has been
renamed into place. `backups/` is 0700 and owned by the server's user, so
only that user could swap the entry between the `lstat` and the rename,
and they are both in one synchronous turn.

Failure paths. The marker is never advanced.

- A `check` failure: rename `partial` to `final + '.corrupt'` only if
  `partial` still matches `created`. If that fails, unlink, else remember
  it as known-bad (the existing `setAside` policy).
- Any other failure: unlink `partial` only if it matches `created`. A file
  that does not match, or that has no `created` line (for example an
  `EEXIST` collision), is never touched. Rotation treats it as a leftover.
- Every failure records `{ reason, path, error, at }` in the process-local
  status list and logs `db_backup_failed`, as today.

Crashes:

- Before the rename: a leftover `.partial`, never a good name.
- After the rename, before the marker: a good, checked backup. The marker
  is in memory, and the next start's `startup` backup sets a new one.

Restart classification comes from names alone: good, `.partial`, or
`.corrupt`. The failure list does not survive a restart (D15). Earlier good
backups are never touched except by the existing per-reason rotation.

### D5 — Lifecycle, identity before spawn, single flight, and freshness

Before spawning, the server:

- returns null if an attempt is in flight, or if `total_changes()` equals
  the marker;
- fails if `db.inTransaction`;
- reads `PRAGMA journal_mode` on the serving connection, which must be
  `delete`, `truncate`, `persist`, or `wal`. Otherwise it fails with stage
  `mode`;
- requires serving `HAS_MOVED` to be 0. Otherwise it fails with stage
  `identity`, and logs `db_backup_source_moved` (the server would be
  writing an unlinked file);
- sets `expect = stat(src)` (dev, ino);
- reads `changes = total_changes()`, creates `backups/`, and picks the
  stamp;
- sets `writing = basename(partial)`.

Cancellation and reaping:

- **Deadline.** The server sends `SIGTERM` to the supervisor 15 minutes
  after the spawn and sets `cancelled`. The supervisor kills the copier
  with `SIGKILL`, awaits the copier's exit (it is the copier's parent, so
  this reaps it), writes `copier-exit { code, signal }`, and exits. If the
  supervisor has not exited 5 s later, the server kills it with `SIGKILL`.
- **`stop()`**, which `SessionDatabase.close()` calls, does the same
  without waiting. Its pending promise resolves to a failure, `stopped`,
  once the supervisor has exited.
- **Parent death.** The supervisor polls `process.ppid` every 500 ms. When
  the parent changes, it kills the copier and exits. The copier also polls
  its own ppid, because the supervisor itself might be killed.
- **Single flight** clears only on exit evidence. The server must have
  awaited the supervisor's exit (`await proc.exited`), and the supervisor
  must either have written `copier-exit` or have exited without ever
  writing `spawned`. A stage timeout or a pid liveness query is not
  evidence. When the evidence is missing (for example, the supervisor had
  to be killed with `SIGKILL` before it reaped the copier), cleanup is
  unresolved. The server keeps the slot, so every later tick skips. It
  records the failure `cleanup unresolved` in the status, logs
  `db_backup_cleanup_unresolved` with both pids, and takes no interval
  backup until the next server start. The copier's own ppid poll still
  ends an orphaned copier, and its lock remains bounded only by the
  copier's own timer.

Freshness:

- The marker is read before the spawn on the serving connection, outside
  any transaction, and stored only at publication.
- A serving commit after the marker read keeps the next tick eligible.
- A failure keeps the marker unchanged.
- Outside writes do not move the marker (unchanged from D15).

### D6 — Protocol

Each process gets one JSON request on stdin, with a strict field set and
`v: 1`. Each writes JSON lines on stdout. The server caps the total at
64 KiB and kills the attempt beyond it. Lines:

- `spawned { copierPid }`, `copier-exit { code, signal }` (supervisor);
- `created { dev, ino }`, `acquiring`, `locked`, `released` (copier);
- `armed` (supervisor to copier, on the copier's stdin);
- exactly one of `report { ok: true, bytes, holdMs, checkMs, retries, mode }`
  or `fail { stage, error }`;
- `supervisor-killed { phase }`.

Any other shape, order, or exit fails the attempt with stage `report`.
That includes a second final line, `report` without `released`, an unknown
`stage`, a non-integer `bytes`, `v` other than 1, or a final line from an
unknown sender. This also covers version skew after an update replaces the
binary. stderr is kept up to 4 KiB for the failure text.

### D7 — Dispatch and environment

```ts
const role = process.env.KAWAI_DB_BACKUP_CHILD
if (role === 'supervisor') await import('./dbSafety/backupSupervisor')
else if (role === 'copier') await import('./dbSafety/backupCopier')
else (await import('./bootstrap')).startServer()
```

The supervisor and the copier import only `node:*`, `bun:sqlite` (the
copier only), and `snapshotWrite.ts`. They load no logger, no config, and
nothing under `HOME`. Each child gets the environment
`{ KAWAI_DB_BACKUP_CHILD: <role> }` and nothing else. Any other value of
the variable starts the server as before. A role with no valid request on
stdin prints a `request` failure and exits non-zero.

### D8 — Memory bound

Before the prefetch and before any allocation, the server sets
`stagingMaxBytes` to half the available memory. Available memory is the
cgroup's `memory.max − memory.current` when those files are readable, else
`os.freemem()`. The copier refuses a larger file with stage `copy`
("database larger than staging bound"), which is visible in the status.
The bound is checked three times: on the preflight `stat` before any read,
on the locked descriptor's size (rollback) before allocating, and on the
snapshot's page count times page size (WAL) before `serialize()`. The
prefetch never reads past the preflight's size. A refusal under the lock
releases it as any other copy failure does: `ROLLBACK`, `released`, the
`fail` line, and the owned partial is removed with the last-good marker and
earlier backups unchanged. At
459 MB this is far inside the 12 GiB cgroup. Today's path holds the same
image in the server heap with no bound. The WAL path uses the same bound.

### D9 — Timer seam and the fixture cadence

Unchanged from the Lead's decision (note-48fcfe2d):

- tests from source use `start(intervalMs)`;
- the compiled full-server witness (B3) may use the fixture-only
  `KAWAI_DB_BACKUP_FIXTURE_INTERVAL_MS` (1,000–600,000, else ignored), read
  by a pure `fixtureBackupIntervalMs(env)` and passed by `bootstrap.ts`;
- there is no operator setting.

### D10 — D15 restated

D15's same-connection rule now covers the synchronous backups only. The
interval backup runs in a supervised copier (D1–D3). It is bound to the
serving file by identity (D2, D5) and publishes only the owned, checked
artifact (D4). The spec delta restates the requirement.
`docs/architecture/database.md`, the operations page, and the recovery
matrix follow. The matrix's "Torn backup" row moves to the new tests, and
two rows are added: "Interval copier stalled while holding the read lock"
(D3) and "Database file replaced at its path" (D2, D5).

## Decisions taken and remaining trade-offs

1. **The operating model (decided: option A, note-22df3d62).** The design
   uses the supervised copier under the model in D3. The residual case,
   prolonged uninterruptible I/O or a frozen cgroup, is a limit of the
   proof. Option W (WAL default) and Option S (a shipped short-step
   library) are separate scope decisions and are not part of this change.
2. **The disk-flush interaction (decided: unpaced, r5).** The backup's
   write and fsync can delay the server's commit fsyncs on a shared volume
   (Context: 314–1,981 ms observed on the base path). D2 step 6 flushes in
   8 MiB chunks with no pacing. A matched comparison on the 452,673,536 B
   fixture (dense profile, five rounds per temperature, task journal
   note-107dc058) measured a paced variant (1 MiB chunks, `fdatasync` each,
   then a 10 ms pause; experiment commit a5d9bd84, kept as evidence and not
   delivered) against this path and a no-backup control:

   | Arm | Lag max, warm: median (max) | Lag max, cold: median (max) | Attempt |
   | --- | --- | --- | --- |
   | Unpaced (delivered) | 74 (80) ms | 88 (209) ms | 1.4–2.2 s |
   | Paced | 87 (148) ms | 109 (115) ms | 7.7–8.7 s |
   | No backup | 27 (153) ms | 27 (73) ms | — |

   All 20 backups completed and passed their checks, with no failed serving
   commit among 5,647. Pacing lengthened the attempt four to five times and
   the write window about twelve times, did not lower the maxima, and added
   slow commits (8 over 100 ms against 3). The interval path stays unpaced.
3. **The residual dense tail, as measured.** The server thread no longer
   copies or checks, so the remaining stalls are serving commits that wait:
   for the lock window (43–49 ms holds at 452 MB), or for the disk while
   the copier writes, flushes, or prefetches. With serving commits every
   25 ms the warm maximum stayed within the ~100 ms goal in the comparison
   run, and the cold maximum reached 209 ms (136 ms in an earlier run). The
   no-backup control itself reached 153 ms once, so part of the tail is host
   variance. No general 100 ms bound is claimed. The final V2 on the
   corrected runtime (cb62080a, with the locked-image staging checks,
   against base 094851f0, five runs per cell, 14:43–14:48Z on 2026-12-09,
   load 2.2–4.9, all 60 backups valid, 0 of 1,308 serving commits failed,
   1,004 of them on the candidate) gave, median (max) over the runs, in ms:

   | Profile | Temp | Lag p99 | Lag max | Commit p99 | Commit max | Base lag max | Label |
   | --- | --- | --- | --- | --- | --- | --- | --- |
   | No writes | warm | 1 (1) | 1 (4) | — | — | 639 (664) | met |
   | Every 250 ms | warm | 17 (19) | 32 (80) | 35 (81) | 35 (81) | 636 (805) | met |
   | Every 25 ms | warm | 28 (87) | 78 (123) | 83 (123) | 83 (123) | 653 (1,020) | unmet |
   | No writes | cold | 1 (10) | 1 (79) | — | — | 647 (667) | met |
   | Every 250 ms | cold | 19 (21) | 37 (99) | 38 (99) | 38 (99) | 669 (700) | met |
   | Every 25 ms | cold | 68 (79) | 97 (289) | 73 (100) | 101 (294) | 1,265 (1,316) | unmet |

   The unmet maxima are three single runs whose serving commits waited on
   the disk (commit max 123, 102 and 294 ms); the previous final V2 on
   d6e673db had warm dense at 73 ms and cold sparse at 151 ms, so the
   labels of the dense and sparse cells move with host variance. A run's
   commit p99 equals its maximum when it has under 100 commits. Any serving
   commit that fails because of a
   backup fails the contract.
4. **Continuous serving writes starve the acquisition.** The copier yields
   to writers: when commits follow each other with no idle gap for 500 ms
   (on the development host a fully synced commit on a 52 MB rollback file
   takes about 24 ms, so a writer every 10 ms never leaves the file idle),
   the attempt fails at `acquire`, visibly, and the next tick tries again.
   No serving commit is delayed by it (C1, C2, C8).

## Migration Plan

One implementation pull request carries the code and this active change,
delta included. The main-spec sync and the dated archive move are a later
mechanical task with its own scope (note-48fcfe2d). There is no data
migration. Leftover `.partial` and `.corrupt` files from older builds go
through the existing rotation. Good-named interval files from older builds
are still re-checked by `newestGood` before they are named. Rollback is a
revert.

## Acceptance oracles

Rows run through the real `DatabaseBackups` and the real supervisor and
copier, spawned from source by the production command builder, unless a
row says otherwise. Databases are generated in a temporary directory and
synced before use. Spies for serialize and for integrity SQL wrap
`Database.prototype` `serialize`, `prepare`, `query`, `exec`, and `run`.
They are armed only after startup, and the copy is verified after they are
disarmed.

### P — publication

| Id | Setup | Expected |
| --- | --- | --- |
| P1 | Rollback database, a known commit through the serving connection, one tick | `ok`. The good file holds the commit, passes `integrityCheck` alone, and has mode 0600. No `.partial` is left. The copier pid differs from `process.pid` and from the supervisor's. Spies record zero `serialize` calls and zero integrity statements on the server. |
| P2 | Generated database with a corrupted index page | `integrity check failed`. `<final>.corrupt` exists, and no good name exists for that stamp. The marker is unchanged. Status shows the failure. Earlier good files are byte-identical. |
| P3 | P2 with the `.corrupt` rename failing (`fileOps`) | Unlinked, or kept as known-bad if unlink also fails. Never in `status().newest`, never returned by `newestGood`. |
| P4 | The `.partial` is replaced by another file with the same size after `created` (test hook between the report and publication) | Failure at publication (identity). No rename. The replacement file is untouched. Marker unchanged. |
| P5 | A pre-existing `.partial` at the computed name (stamp pinned by `now`) | Copier `write` failure (`EEXIST`). The pre-existing file is byte-identical afterwards. |
| P6 | WAL database with rows only in the WAL (`wal_autocheckpoint = 0`) | The copy holds those rows, restores alone in an empty directory, and checking it creates no sidecars. The live database and `-wal` are byte-identical before and after. |
| P7 | A 25th interval backup | The oldest interval is deleted. Startup and pre-migration backups are untouched. |
| P8 | `stop()` delivered in the same turn as an `ok` report, before the publication block | No rename, and the failure is `stopped`. A `stop()` after the rename leaves the backup published and the marker advanced. |
| P9 | After the `ok` report, `partial` is replaced by a symbolic link to a valid copy with the same size (test hook before publication) | Failure at publication (not a regular file). No rename. The link and its target are untouched. Marker unchanged. |
| P10 | WAL database through the real `start()` timer, rows only in the WAL, serving commits every 10 ms, and the copier holding its read transaction open after `locked` (test-only `stall: 'hold-after-lock'`) | Every serving commit succeeds, including those that finish between `locked` and `released`. The copy passes its check alone with no sidecar, has rollback header bytes, holds every WAL-only row, and holds a gap-free prefix of the rows written meanwhile that excludes every row committed during the hold. |

### F — freshness and single flight

| Id | Sequence | Expected |
| --- | --- | --- |
| F1 | Tick, then tick with no change | The second returns null. One supervisor was spawned in total. |
| F2 | Tick with the copier paused before acquisition (test-only `stall: 'before-acquire'`, which holds no lock), then tick again. | The second returns null. During flight, `files()` shows the `partial` as `writing`, `status().newest` gains nothing, and `rotate()` keeps it. |
| F3 | On `locked`, commit row R through the serving connection. The commit waits for the release, so it falls after the snapshot. Then tick again. | The first artifact lacks R. The second tick spawns with no further write, and its artifact holds R. |
| F4 | A failure (P2), then a tick with no change | It spawns and succeeds with the same change count. |
| F5 | Marker null (no snapshot yet), tick | Spawns. |
| F6 | `db.inTransaction`, tick | Failure, no spawn. |
| F7 | Only an outside process writes, then tick | Returns null (D15 unchanged). |

### C — consistency, identity, and live commits

| Id | Setup | Expected |
| --- | --- | --- |
| C1 | An outside process inserts `k0…k99` under `busy_timeout = 5000` while attempts loop | Every insert succeeds. Every published copy passes its check and holds a gap-free prefix. An attempt may fail only at `acquire` (the 500 ms busy bound): the failure is in the status, the earlier good backups and the marker are unchanged, and nothing is left behind. After the writer ends, the next attempt holds all 100 rows. |
| C2 | The serving connection inserts every 10 ms during ticks on a database of at least 50 MB, with commits short enough to leave idle gaps (`synchronous = OFF` on the test connection; fully synced commits take longer than 10 ms on the development host, the case in trade-off 4) | Every insert succeeds. An attempt may fail only at `acquire`, visibly; the published copy is a gap-free prefix. |
| C3 | Path replaced before the spawn: the serving connection stays on the old inode | Pre-spawn failure, stage `identity`. No copier runs. |
| C4 | Path replaced after `created` and before the lock (test hook in the copier) | Copier failure, stage `identity`. No good file. |
| C5 | A hot journal beside the live file (a writer killed mid-commit in a child) | Failure, stage `acquire`. Both files are byte-identical before and after. |
| C6 | The serving connection's `journal_mode` is `memory` or `off` | Pre-spawn failure, stage `mode`. |
| C7 | A database larger than `stagingMaxBytes` (test bound) | Failure, stage `copy`, before any prefetch read (read counter at 0). |
| C9 | WAL: the main file fits `stagingMaxBytes` but the snapshot, with its WAL-only frames, does not | Failure, stage `copy`, in the read transaction before `serialize()`; marker and earlier backups unchanged, the serving commit succeeds. A fitting WAL snapshot publishes a checked copy. |
| C10 | Rollback: the file fits at the preflight `stat` and grows past `stagingMaxBytes` before the lock (pause after `armed`) | Failure, stage `copy`, under the lock before allocation; the lock is released and the serving commit succeeds. Growth that still fits publishes a checked copy. |
| C8 | A serving commit, then an outside process holds `EXCLUSIVE` across scheduled ticks of the real `start(intervalMs)` timer, then commits and exits | Each tick during the hold fails at `acquire`, shown in the status. No `.partial` is left, earlier good backups are byte-identical, and no good name appears. With no further serving write, the next scheduled tick after the release publishes a checked copy holding the serving row and the holder's row. |

### L — lock release and lifecycle

The `stall` hooks are test-only request fields. The server never sets
them: the request builder has no parameter for them, and a test asserts
that.

| Id | Setup | Expected |
| --- | --- | --- |
| L1 | The last chunk read never resolves; `acquireBusyMs: 200`, `lockBudgetMs: 500`; the serving connection commits on `locked` | Released by the copier timer: `released` comes before any `supervisor-killed`, and there is no kill. The serving commit succeeds within 500 + 250 ms. Failure stage `copy`. |
| L2 | The copier stops itself (`SIGSTOP`) after `locked`; `acquireBusyMs: 200`, `lockBudgetMs: 500`; the serving connection commits on `locked` | `supervisor-killed` within 200 + 500 + 500 ms of `armed`. The serving commit succeeds within that plus 400 ms. `copier-exit` reports `SIGKILL`. Failure stage `report`, no rename. |
| L3 | A writer holds EXCLUSIVE for 3 s; `acquireBusyMs: 300` | Failure, stage `acquire`, at about 300 ms. The holder's commit succeeds, and a second writer is never blocked by the copier. |
| L4 | Deadline of 300 ms (option seam), copier paused as in F2 | Failure: the deadline was exceeded. The slot clears only after `copier-exit` and the supervisor's exit. The next tick spawns. |
| L5 | `stop()` with an attempt in flight | Failure `stopped`, settled only after `copier-exit` and the supervisor's exit. No rename ever happens. |
| L6 | The server process (a parent script) is killed with `SIGKILL` mid-flight | The supervisor reports and exits on its ppid poll, and the copier exits. Both are confirmed gone within 2 s by the test's process-tree probe; this probe is test evidence only, never production reaping. Only a `.partial` remains. A new `DatabaseBackups` lists it as a leftover, and rotation keeps the newest 3. |
| L7 | A spawn of a missing executable (command seam) | Failure stage `spawn`, marker unchanged. |
| L8 | The copier stalls after acquiring the shared lock and before writing `locked` (test-only `stall: 'after-acquire'`, a synchronous sleep). Small test budgets: `acquireBusyMs: 200`, `lockBudgetMs: 500`. The test polls with a `busy_timeout = 0` connection until it sees `SQLITE_BUSY`, then commits through the serving connection. A second run makes no serving commit and keeps the test thread idle, so the receipt times of the supervisor's lines measure its clock: a synchronous serving commit blocks the thread that stamps them. | Held-lock run: no `locked` line, the serving commit succeeds, `supervisor-killed` (phase `lock`) and then `copier-exit` with `SIGKILL`, no rename. Idle run: no `locked` line, and `supervisor-killed` arrives within 200 + 500 + 500 ms of `armed` plus 100 ms. |
| L9 | The supervisor is killed with `SIGKILL` (test hook) before it writes `copier-exit` | Single flight is kept: later ticks return null, and the status shows `cleanup unresolved`. A new `DatabaseBackups` (a restart) runs ticks again. |
| L10 | The copier never receives `armed` (supervisor test hook withholds it) | Failure stage `supervisor` after 5 s. The copier opened no SQLite connection (no `locked`, and a `busy_timeout = 0` writer is never refused). |

### K — protocol parser (pure, table-driven)

Accepted: the valid line sequences for success and for each failure stage.
Rejected with stage `report`: `report` without `released`, two final
lines, non-JSON, `v: 2`, an unknown stage, `bytes: 1.5` or `-1`, a missing
`checkMs`, a non-zero exit with `ok: true`, an empty stream with exit 0,
and a stream over 64 KiB.

### R — requests (pure)

The copier and the supervisor each refuse a missing field, an extra field,
a wrong type, `v: 2`, or a `partial` outside `<dir of src>/backups/`. An
empty stdin prints a `request` failure and exits non-zero. Another value
of `KAWAI_DB_BACKUP_CHILD` starts the server (a source-mode probe sees
`startServer` called).

### S — synchronous paths (regressions)

- S1. `initDatabase` takes a checked `startup` backup before returning and
  spawns no process. Given a live database with a corrupted index page, the
  startup copy fails its check before `initDatabase` returns: the failure
  is logged with reason `startup`, the copy is set aside as `.corrupt`, and
  no good `startup` name exists.
- S2. The pre-migration cases in `schemaMigrations.test.ts` pass unchanged.
- S3. An in-memory database has no `DatabaseBackups`.

### B — packaged binary (slow tier)

The test compiles with the entrypoint list read from `release.yml`
(`// @reads: .github/workflows/release.yml`) into `<tmp>/bin/kawai`:

- B1. The copier role through the binary: a valid request on rollback and
  WAL databases reports `ok`, and the copy restores alone with the rows.
  The temporary `HOME` stays empty.
- B2. The supervisor role through the binary: it relays and kills (L2's
  stop hook).
- B3. The compiled server boots normally in the installed layout, with a
  disposable data home and `HOME`, an isolated tmux socket, a spare port,
  and `KAWAI_DB_BACKUP_FIXTURE_INTERVAL_MS=2000`. After a known persisted
  mutation, its log shows `db_backup_written` with supervisor and copier
  pids that are positive integers, distinct from each other and from the
  server's, and the artifact restores alone with the mutation.

### Controls (mutants each oracle must kill)

| Mutant | Killed by |
| --- | --- |
| M1: interval routed back through `take()` / `serialize()` on the server | the production witness, P1, B3 |
| M2: the server runs `integrityCheck` on the copy | the production witness, P1 |
| M3: the copier skips the check | P2 |
| M4: publication ignores `created` (size-only check), or follows links | P4, P9 |
| M5: cleanup unlinks a `.partial` it did not create | P5 |
| M6: the marker set at spawn, or read after the copy | F4, F3 |
| M7: single flight clears before the copier is reaped, or on a liveness probe | L4, L5, L9 |
| M15: the supervisor's bound armed at `locked` instead of before the first SQLite call | L8 |
| M8: no copier timer (the budget is checked between reads only) | L1 (the kill would arrive first) |
| M9: no supervisor kill | L2 |
| M10: no identity bracket | C4 |
| M11: no serving `HAS_MOVED` or journal-mode guard | C3, C6 |
| M12: the WAL header is not normalized | P6 (sidecars appear) |
| M13: the cancellation check is not in the publication turn | P8 |
| M14: the dispatch in `index.ts` is removed | B1, B3 |
| M16: the staging bound checked on the preflight `stat` only (no locked rollback size, no WAL page count) | C10, C9 |
| M17: the startup copy's check skipped | S1 |
| M18: L8's stall moved after `locked` | L8 (a `locked` line appears) |
| M19: the WAL copy taken from the main file, or not normalized | P10, P6 |

## Production witness

This is pinned at the first implementation checkpoint, before any
expansion:

1. `initDatabase` on generated rollback data.
2. A known commit through the serving handle after startup.
3. The real `db.backups.start(intervalMs)` with a short interval, then a
   wait for the first scheduled interval artifact.

It asserts P1's outcome: the content, standalone integrity, no leftover
`.partial`, and a real, distinct copier pid. The spies are armed only
after startup.

Discriminating failures, each through the same witness:

- M1 (the real interval routed back to `take()` / `serialize()`) fails the
  spy and pid assertions;
- M2 (the real interval's integrity check run on the server) fails the
  statement spy;
- a corrupt-database control (P2) on the scheduled path must produce no
  good name.

Direct ticks and direct child runs are supporting evidence only.

## Large-database lag method (V2)

Out-of-repository harness:

- A generated database of at least 450 MB. A fresh copy for each run,
  synced with `fsync` before use.
- The base checkout (8954d095) and the candidate head, each driven through
  its own real `DatabaseBackups.start(intervalMs)` timer.
- Profiles: serving commits never, every 250 ms, and every 25 ms.
- Five alternating runs per profile and side, warm, and a cold variant
  using `posix_fadvise(DONTNEED)` on the database file.
- A common sample window from the tick to 500 ms after the attempt
  settles. It covers the copy, the `.partial` write and its flushes, the
  integrity check, the publication rename, and the directory fsync, for
  both base and candidate. Per run:
  - peak and p99 of a 5 ms server-thread sampler;
  - serving commits attempted and failed, and commit latency p99 and max,
    with the sparse (250 ms) and dense (25 ms) series reported separately;
  - the copier's lock duration (`holdMs`), check time, and whether the
    copy completed;
  - copier peak RSS;
  - host CPUs, cgroup limits, and load before and after.
- Controls in the same harness:
  - the L1, L2, and L8 stall hooks: the writer succeeds, and release comes
    by timer, by kill, and by kill respectively;
  - M1 and M2 applied: loop lag returns to the base level.
- The ~100 ms claim uses the observed representative profile. Any other
  profile is labelled met or unmet. A missed goal or any failed serving
  commit is reported at the production checkpoint with the narrow
  mitigation or scope choice, before expansion.
- The compiled server's debug `event_loop_lag` monitor during a B3 tick
  gives a production-path reading.
- Public artifacts carry aggregates and synthetic paths only.

## Implementation contract

### Acceptance

- A1: A real hourly interval tick produces a consistent SQLite backup, including committed WAL data, through off-thread or out-of-process copy and integrity work. The server thread performs neither synchronous serialization nor integrity checking for that tick and receives no whole backup image.
- A2: The interval path writes and flushes a private .partial, checks the copy, and uses atomic rename for the good backup. An unfinished or invalid copy cannot count as good, including across an interruption. Preserve failure reporting, corrupt and partial handling, retention, and previous good backups.
- A3: The interval respects unchanged skips and one in-flight backup. Concurrent commits succeed. A change not covered by the verified snapshot remains eligible for the next tick. A failure cannot advance the last-good marker.
- A4: Startup and pre-migration backups still finish their integrity check before callers proceed. The compiled server runs the interval worker or child through its normal installed entry point.

### Invariants

- I1: Only SQLite-consistent snapshots are published. Backup work never modifies the live database or causes a live commit to fail. Keep files host-local with existing access protections and restore behavior.
- I2: Interval work has a bounded lifecycle with safe cleanup or recovery of in-progress files. The scheduler, status and rotation agree on which backup is in flight and which is good. In-memory databases still produce no backups.

### Scope

- `openspec/changes/background-interval-backups/**`
- `src/server/dbSafety/**`
- `src/server/bootstrap.ts`
- `src/server/index.ts`
- `src/server/__tests__/**`
- `docs/architecture/database.md`
- `docs/operations/database-backups.md`
- `docs/recovery-matrix.md`

### Verification

- V1: Exercise the scheduled production path with generated WAL databases and concurrent commits. Verify valid restore contents, unchanged skip, single flight, writes during capture, failure and restart visibility, rotation and startup/pre-migration guards. Check boot or dispatch through the packaged build.
- V2: Compare base and candidate event-loop gaps during interval snapshots of a disposable database of at least 400 MB. Record host/load, timing and lag with a comparable baseline, aiming for about 100 ms peak lag under comparable conditions. Include production-path controls that detect a return to main-thread copy or verification and publication of an unchecked copy.
- V3: Strictly validate the change, cite the oracle tests and clean exact pinned Bun check, and require one counted independent cross-model review and green required PR checks at the reviewed head.

### Excluded

- X1: Schema migration changes, restore workflow redesign, backup uploads, deployment or verification on live data.

## Oracle crosswalk

The contract above is task contract r1#ae2c733be1a7, verbatim. Revision r2
leaves it unchanged. This section maps each clause to the decisions and
oracles that carry it.

| Clause | Decisions | Oracles and controls |
| --- | --- | --- |
| A1 | D1, D2, D7 | the production witness, P1, P6, C1, C2, B1, B3; M1, M2, M14 |
| A2 | D2 steps 1, 6–7; D4 | P1–P5, P8, P9, L5, L6; M3, M4, M5, M13 |
| A3 | D4, D5 | F1–F7, C1, C2, C8; M6, M7 |
| A4 | D7, D8, D9 | S1–S3, B1–B3; M14 |
| I1 | D2, D3, D5 | C1–C7, P6, L1–L3, L8, L10; M8–M12, M15 (under the operating model in D3) |
| I2 | D4, D5 | F2, L4–L7, L9, S3; M7 |
| V1 | all | P, F, C, L, S, B, and the production witness |
| V2 | — | Large-database lag method, with the M1, M2, L1, L2, and L8 controls |
| V3 | — | Strict validation, the pinned check, review, PR checks |
| X1 | — | No schema, restore, upload, or deployment change |

The main-spec sync and the archive move are outside this scope and belong
to a later scoped task (note-48fcfe2d). Every file this design touches is
inside contract scope. That includes the new
`src/server/dbSafety/backupSupervisor.ts`, `backupCopier.ts`, and
`backupProtocol.ts`.
