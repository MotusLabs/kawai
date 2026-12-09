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
- `interval`: taken hourly, but only when the database changed since the last snapshot this server process took. If another process holds the database for more than half a second when the backup starts, that hour's backup is listed as a failure, the earlier backups stay, and the next hourly tick tries again.
- `pre-migration-<n>`: taken before schema migration `n` runs. The migration starts only after this backup is in place and has passed its integrity check.

A backup is written to `<name>.partial`, flushed to disk, and then renamed, so a file without a suffix is always complete. Each copy is then checked with `PRAGMA integrity_check` over a separate read-only connection. A copy that fails the check is renamed `<name>.corrupt` (or removed, if it cannot be renamed; if both the rename and the removal fail, the file stays, is remembered as known-bad, and is never offered as a restore target), logged as `db_backup_failed`, and never counted as a backup. When the server names a backup to restore, it checks that file again first. A `.partial` file left over means the server stopped while writing it. Both kinds are kept only for diagnosis.

Kawai only reads, rotates, or deletes files that match this naming. Any other file you put in `backups/` stays untouched.

## How a backup is taken

Backups are online. They run on the server's own database connection, outside any transaction, and copy the database with SQLite's `serialize()` under a shared lock held for a few milliseconds. A backup never makes a commit fail: the server's own writes cannot run during the copy, and another process waits within its busy timeout. The live file is never copied with `cp`, and nothing is attached to the live connection.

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
