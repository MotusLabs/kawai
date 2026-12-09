# Database backups and restore

Kawai keeps everything it owns (chat sessions, team mail, tasks, plans, product strategy, settings) in one SQLite file. This page covers how that file is versioned and backed up, and how to restore a backup.

The examples assume the default data directory, `~/.kawai/`. With `KAWAI_DB_PATH` set, read every path below relative to that file's directory instead. An install that still runs from `~/.agentboard/` (the move was skipped or refused) uses the same layout there, with `agentboard` in place of `kawai` in every file name.

## Layout

```
~/.kawai/
  kawai.db                  the live database
  kawai.db-journal          present only while a write is in progress, or after a crash
  backups/
    kawai-20261015T090000000Z-startup.db
    kawai-20261015T100000000Z-interval.db
    kawai-20261016T080000000Z-pre-migration-2.db
    kawai-20261015T110000000Z-interval.db.corrupt
    kawai-20261015T120000000Z-interval.db.partial
```

Each backup is named `kawai-<UTC time>-<reason>.db`. The time is the moment of the snapshot, to the millisecond. The reasons are:

- `startup`: taken at every server start, after the version check and before any schema step.
- `interval`: taken hourly in a separate process, but only when the database changed since the last interval or startup backup this server process took. If another process holds the database for more than half a second when the backup starts, that hour's backup is listed as a failure, the earlier backups stay, and the next hourly tick tries again.
- `pre-migration-<n>`: taken before schema migration `n` runs. The migration starts only after this backup is in place and has passed its integrity check.

A backup is written to `<name>.partial`, flushed to disk, and checked with `PRAGMA integrity_check` over a separate read-only connection. A file without a suffix is always complete: an interval backup gets its name only after its check passes, and a startup or pre-migration backup is renamed before its check and taken out of the good set if the check fails. A copy that fails the check is renamed `<name>.corrupt` (or removed, if it cannot be renamed; if both the rename and the removal fail, the file stays, is remembered as known-bad, and is never offered as a restore target), logged as `db_backup_failed`, and never counted as a backup. When the server names a backup to restore, it checks that file again first. A `.partial` file left over means the server stopped while writing it. Both kinds are kept only for diagnosis.

Kawai only reads, rotates, or deletes files that match this naming. Any other file you put in `backups/` stays untouched.

## How a backup is taken

Backups are online and never make a commit fail. The live file is never copied with `cp`, and nothing is attached to the live connection.

**Startup and pre-migration backups** run on the server's own database connection, outside any transaction, before the server goes on. They copy the database with SQLite's `serialize()` under a shared lock held for a few milliseconds, write, flush, rename, and check the copy, all before the server continues. The server's own writes cannot run during the copy, and another process waits within its busy timeout.

**Interval backups** run in two short-lived processes of the same Kawai executable, so the server keeps serving while the copy is made:

- The **copier** does all the database work. It creates `<name>.partial` (only a file it created itself), takes a read lock, reads the whole file into memory, releases the lock, writes and flushes the copy, and checks it with `PRAGMA integrity_check` over its own read-only connection. In WAL mode it reads inside one read transaction, which never blocks a commit, and writes the copy as a standalone file. It never writes the live database, its journal, or its WAL.
- The **supervisor** starts the copier, relays its report, and enforces the lock bound. It opens no database.

The server checks that the file at the database path is still the one it serves, then starts the supervisor. When the report says the copy passed its check, the server checks again that the file is the copier's own, unchanged, and renames it to its backup name. A copy that fails its check is renamed `.corrupt` as above. A copy that did not finish never gets a backup name.

**The operating model.** In a rollback-journal database (the default), the copier's read lock makes the server's commits wait. Three bounds keep that wait short:

- the copier waits at most half a second for the lock, and fails that hour's backup if another writer holds the database longer;
- the copier releases the lock after at most two seconds of reading, whatever happens to its reads;
- the supervisor kills the copier three seconds after the copier asks to lock, if it is still running.

A killed copier's lock is released by the operating system, so a commit that waited succeeds within its five-second busy timeout. This holds while the supervisor gets scheduled and a stopped process can exit. Prolonged uninterruptible disk I/O, or a frozen container, is outside this guarantee. When serving commits follow each other with no idle gap (each one can take tens of milliseconds on a slow disk), the copier cannot take its lock within half a second: the backup fails visibly at `acquire`, no commit is delayed, and the next hourly tick tries again.

The copy also writes and flushes a file as large as the database, which can slow the server's own commit flushes on a shared disk. On a 450 MB test database, the server thread's longest stall during a backup was usually under 100 ms; single runs with the server committing every 25 ms reached 123 ms with the file in the page cache and 289 ms when it had to be read from disk, while serving commits waited on the disk. Before this change, with the copy and check on the server thread, it was 640 to 1,300 ms.

**One backup at a time.** A tick that arrives while an interval backup runs is skipped. If the supervisor exits without reporting that the copier has ended, Kawai cannot tell whether the copier is still running, so it takes no further interval backup until the server restarts, and the backup status shows `cleanup unresolved`. An interval backup is stopped after 15 minutes, and when the server stops.

**A leftover `.partial`** means the server, or the backup's processes, stopped before the copy was named. Nothing reads it. Rotation keeps the newest three for diagnosis.

**Test fixtures only.** `KAWAI_DB_BACKUP_FIXTURE_INTERVAL_MS` (1,000 to 600,000) shortens the hourly interval for automated tests of a built binary. It is not an operator setting: leave it unset.

## Rotation

Kawai rotates by reason:

| Kind | Kept |
| --- | --- |
| `interval` | the newest 24 |
| `startup` | the newest 7 |
| `pre-migration-<n>` | every backup of the newest 3 migrations |
| `pre-rename` | every one (see [The rename to Kawai](#the-rename-to-kawai)) |
| `.corrupt` | the newest 3 |
| `.partial` | the newest 3, never counting the one being written |

Rotation runs at startup and after each snapshot. A new `interval` backup only removes older `interval` backups; startup and pre-migration backups are untouched by it.

## Schema versions

The database records its schema version in the `schema_migrations` table: one row per applied version, with its name, time, the build that applied it, and the path of its pre-migration backup. `PRAGMA user_version` mirrors the highest version for outside tools.

Version 1, `baseline`, is the schema as it stood before versions existed. It is recorded the first time a build with versions starts on an existing database, and every table and row stays as it was. Each later schema change is a numbered migration. It runs after its backup, in one transaction together with its version row. If a migration fails, it is rolled back: the database stays at the previous version, and the server refuses to start, naming the migration and its backup.

## When the server refuses to start

**The database is newer than the build.** This happens when you run an older build against a database that a newer build has already migrated. The server exits before writing anything to the database. The message names the database's version, the newest version this build knows, the newest `pre-migration-<n>` backup taken before the first version this build does not know, and this page. There is no override: an older build could write rows that break rules it does not know. To go back to the older build, restore that backup (below), or run a build that knows the database's version.

**A recorded migration name does not match the build's registry.** Each recorded version in `schema_migrations` carries the name of the migration that applied it; if a recorded version's name differs from what this build's registry says for that number, a different set of migrations wrote the database. The server exits before writing anything, naming the recorded and expected names and the newest `pre-migration-<n>` backup of that version. Restore that backup, or run the build whose migration carried the recorded name.

**A migration or its backup failed.** The message names the migration and the backup. The database is left at its previous version. Fix the cause the message reports (for example, disk space for the backup) and start again, or restore a backup.

## Restoring a backup

1. **Stop the server.** No Kawai process may have the database open.
2. **Move the database and any journal aside together.** Move `kawai.db` and, if it exists, `kawai.db-journal` into another directory as a pair. A leftover journal belongs to its database: keeping it beside a restored file would corrupt it.

   ```sh
   mkdir -p ~/kawai-aside
   mv ~/.kawai/kawai.db ~/kawai-aside/
   if [ -e ~/.kawai/kawai.db-journal ]; then mv ~/.kawai/kawai.db-journal ~/kawai-aside/; fi
   ```

3. **Copy the chosen backup in** as `kawai.db`. Copy it rather than moving it, so the backup itself stays in rotation.

   ```sh
   cp ~/.kawai/backups/kawai-20261016T080000000Z-pre-migration-2.db ~/.kawai/kawai.db
   ```

4. **Check its integrity.** Either command must report `ok` and nothing else:

   ```sh
   sqlite3 ~/.kawai/kawai.db 'PRAGMA integrity_check'
   bun -e "const { Database } = require('bun:sqlite'); for (const row of new Database(process.argv[1], { readonly: true }).query('PRAGMA integrity_check').all()) console.log(row.integrity_check)" ~/.kawai/kawai.db
   ```

5. **Start the server.** It opens at the backup's schema version, takes a `startup` backup, and applies any migrations the build knows beyond that version, each after its own backup.

To go back to an older build after a migration, restore the `pre-migration-<n>` backup of the first migration that build does not know. That file is the database as it stood just before the migration.

## What a restore does not bring back

- **Rows written after the snapshot.** Mail, tasks, journal notes, plan and strategy edits, and session records created or changed after the backup are absent from the restored database. The file you moved aside keeps them.
- **The sidecars beside the database:** `chat-wire/`, `chat-tasks/`, and `chat-workers/`. They are not part of the backup, and a restore neither rolls them back nor removes them.
- **The SDK transcripts** under the agents' own directories (for example `~/.claude/projects/`). These are never backed up by Kawai.

Mail that the restored snapshot holds as claimed or pushed is not re-sent blindly. On start, mailbox reconciliation re-derives each such message's delivery: it is confirmed from the recipient's transcript, or held as uncertain for you to retry or discard in the Mailbox tab.

## The rename to Kawai

With default paths, the first start of the renamed build moves `~/.agentboard/` to `~/.kawai/`. The steps, the repair of a refused start, and the rollback are in the README's [Upgrading from agentboard](../../README.md#upgrading-from-agentboard). For backups it means:

- **A `pre-rename` backup comes first.** Under an exclusive lock on the old database, the server writes `backups/agentboard-<UTC time>-pre-rename.db` the same way as every backup (`.partial`, flush, rename, integrity check). Nothing moves unless it passes. Rotation never removes a `pre-rename` backup.
- **Backups keep their series.** `backups/` moves to `~/.kawai/backups/`, and each `agentboard-*` backup in it is renamed `kawai-*`, so rotation counts old and new snapshots together. Files you put there keep their names.
- **The move has a record.** `~/.kawai/.data-home-migration.json` names every planned move, the `pre-rename` backup, and the database it moves. It exists only while the move runs. While it exists, the server never opens or creates a database that is missing: a start that finds it either finishes the move, puts the moved entries back, or refuses.
- **The journal stays with its database.** `agentboard.db-journal` moves together with the database and comes back with it. A restart serves the old database, or backs it up again, only when that journal is back beside it; otherwise it refuses, naming both of the journal's paths, so a half-written transaction is never read without it.
- **A refusal names a backup.** Each refusal names the record, both database paths and whether each exists, and the `pre-rename` backup (and the newest one found, when that differs). To start from that backup, follow [Restoring a backup](#restoring-a-backup) with the side you keep, then remove the record.

## Backups stay on the host

Backups are written to the same disk as the database. If you lose that disk, you lose both. Copying `~/.kawai/backups/` elsewhere, such as to another disk or another machine, is up to you. Kawai never sends a backup anywhere.
