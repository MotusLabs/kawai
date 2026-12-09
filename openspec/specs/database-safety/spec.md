# database-safety Specification

## Purpose
Keeps Kawai's SQLite database recoverable. The schema carries a version, and later schema changes are numbered migrations that apply whole or not at all. Online backups are taken without ever failing a live commit, verified, and rotated beside the database, with a documented restore procedure.

## Requirements

### Requirement: The database records its schema version
Kawai SHALL keep a `schema_migrations` table with each applied version's number, name, time, build version, and pre-migration backup. Only when no version is recorded SHALL it run the existing schema steps unchanged and record version 1 as the baseline, extra tables included; later starts SHALL skip them. Every later schema change SHALL be a numbered migration.

#### Scenario: First start records the baseline
- **WHEN** this build starts on a database with no `schema_migrations` table
- **THEN** the existing tables and rows are unchanged, and version 1 `baseline` is recorded

#### Scenario: A later migration is not undone
- **WHEN** migration 8 dropped a baseline column and the server restarts
- **THEN** the baseline steps do not run and the column stays dropped

#### Scenario: A fresh database
- **WHEN** this build starts with no database file
- **THEN** the full schema exists and every known migration is recorded

### Requirement: Migrations apply whole after a backup
Before each pending migration Kawai SHALL take a pre-migration backup and SHALL start the migration only once that backup is in place and has passed its integrity check, then apply the migration and record its version in one transaction. A failed backup or a failed migration SHALL roll back, leave the database at its previous version, and refuse to start, naming the migration and the backup.

#### Scenario: A migration throws
- **WHEN** migration 8's statements fail midway
- **THEN** none of its changes remain, version 8 is not recorded, and the server exits naming migration 8 and its backup

#### Scenario: A corrupt pre-migration backup
- **WHEN** the `pre-migration-8` backup fails its integrity check
- **THEN** migration 8 does not start, and the server exits naming the backup

#### Scenario: Migrations apply in order
- **WHEN** the database is at version 1 and the build knows versions 2 and 3
- **THEN** a backup precedes each, and both are recorded in order

### Requirement: A database newer than the build refuses to start
When the database's highest version is greater than the build's newest migration, Kawai SHALL refuse to start before any write, the baseline included, naming both versions, the newest backup taken before that version, and the restore procedure. No override SHALL exist.

#### Scenario: Running an older build
- **WHEN** a build that knows version 2 starts on a database at version 3
- **THEN** the server exits with a message naming versions 3 and 2 and the `pre-migration-3` backup, and the database file is unchanged

#### Scenario: Equal versions start
- **WHEN** the database's version equals the build's newest
- **THEN** the server starts and applies nothing

### Requirement: Backups are online, verified, and never fail a live commit
Kawai SHALL take startup and pre-migration backups from its own connection outside any transaction, and interval backups in a separate process, never copying or checking on the server thread. Each copy SHALL be written to a temporary file and checked over a separate read-only connection. An interval copy SHALL get its backup name only after its check passes. A copy that fails the check SHALL be marked corrupt and kept out of rotation. A backup SHALL never cause a commit to fail.

#### Scenario: A backup during activity
- **WHEN** an interval backup runs while agents send mail
- **THEN** every mail commit succeeds, and the backup file passes its integrity check

#### Scenario: A failed check
- **WHEN** a backup file fails its integrity check
- **THEN** it is renamed as corrupt, the failure is logged and shown, and the previous good backups stay

#### Scenario: The interval copy and check run off the server thread
- **WHEN** an interval backup is taken
- **THEN** a separate process copies the database and checks the copy, and the server thread neither serializes the database nor runs the integrity check

#### Scenario: An interval copy is named only after its check
- **WHEN** an interval copy fails its integrity check, or is interrupted before the check finishes
- **THEN** no file with a backup name exists for it, only a temporary or corrupt file, and it is never shown or offered as a backup

#### Scenario: Committed WAL data is in the copy
- **WHEN** an interval backup is taken of a database in WAL mode whose last commits are only in the WAL
- **THEN** the backup holds those commits, restores on its own, and the live database files are unchanged


#### Scenario: The database file is replaced at its path
- **WHEN** the file at the database's path is not the file the server writes, before or during an interval copy
- **THEN** no file gets a backup name, and the failure is logged and shown

### Requirement: Backups run on a schedule and rotate
Kawai SHALL take a backup at startup, hourly while the database has changed, and before each migration, in `~/.agentboard/backups/`. It SHALL keep the newest 24 interval and 7 startup backups, every pre-migration backup of the newest 3 migrations, and the newest 3 corrupt copies and 3 leftover temporary files, deleting older ones. The newest backup per reason SHALL be shown read-only.

#### Scenario: An idle hour
- **WHEN** an hour passes with no database change since the last backup
- **THEN** no interval backup is taken

#### Scenario: Leftover files
- **WHEN** the server starts with five leftover temporary backup files and five corrupt copies
- **THEN** only the newest 3 of each remain

#### Scenario: Rotation
- **WHEN** a 25th interval backup is written
- **THEN** the oldest interval backup is deleted, and startup and pre-migration backups are untouched

### Requirement: Restore is documented and backups stay on the host
Kawai SHALL document how to restore a backup: stop the server, move the database and any journal aside together, copy the backup in, check integrity, and start. The procedure SHALL state what a restore does not recover, and that backups share the host's disk and copying them elsewhere is the owner's choice. Kawai SHALL never send a backup anywhere.

#### Scenario: Restoring before a migration
- **WHEN** the owner follows the procedure with the `pre-migration-3` backup and starts a build that knows version 2
- **THEN** the server starts at version 2 with the backup's rows

#### Scenario: Mail in flight at the snapshot
- **WHEN** the restored snapshot holds a message as claimed, and the message was delivered after the snapshot
- **THEN** startup reconciliation confirms it from the recipient's transcript or holds it as uncertain, and never silently re-sends it

### Requirement: Pruned space returns to the file
Kawai SHALL keep the database in incremental auto-vacuum mode and release free pages after each pruning pass. A database not yet in that mode SHALL be converted once at startup, after the startup backup and every pending migration and before serving, outside any transaction. A conversion that fails SHALL be logged, leave the database usable in its previous mode, and SHALL NOT prevent startup; the next start SHALL try again.

#### Scenario: First start after upgrade
- **WHEN** a 729 MB database in no-vacuum mode, half of it deleted by a migration, starts
- **THEN** after the migrations the database is converted to incremental mode, the file shrinks to its live pages, and the server then serves

#### Scenario: Pruning shrinks the file
- **WHEN** a pruning pass deletes expired observations on a converted database
- **THEN** the freed pages are released and the file and the next backup shrink accordingly

#### Scenario: Conversion fails
- **WHEN** the conversion fails for lack of disk space
- **THEN** the failure is logged, the database keeps its contents and previous mode, the server starts, and the next start retries the conversion

#### Scenario: Already converted
- **WHEN** a database already in incremental mode starts
- **THEN** no full compaction runs

### Requirement: Interval backup locks are released under the supported operating model
While its supervising process is scheduled and a stopped copier can exit, an interval backup SHALL release any read lock it holds soon enough that a commit waiting on it succeeds within its busy timeout. The supervisor's bound SHALL start before the copier's first database operation. Prolonged uninterruptible I/O or a frozen cgroup is a limit of this guarantee, not a release deadline. The model SHALL be documented.

#### Scenario: A lock held too long is released
- **WHEN** an interval copy of a rollback-journal database would hold the read lock past its budget
- **THEN** the copy releases the lock and fails visibly, and a commit that follows succeeds

#### Scenario: A stalled copy is stopped
- **WHEN** the process copying an interval backup stops making progress while it holds the read lock
- **THEN** a separate supervising process ends it within its bound, a commit waiting on the lock succeeds, and no file gets a backup name

#### Scenario: A stall right after the lock is taken
- **WHEN** the copier stalls after acquiring the read lock and before reporting that it holds it
- **THEN** the supervisor still ends it within its bound, and a commit waiting on the lock succeeds


### Requirement: Interval backups run one at a time, stay fresh, and end
Kawai SHALL run at most one interval backup at a time and skip a tick while one runs. The change count an interval backup stores SHALL be read before its copy starts and SHALL be stored only when the checked copy gets its backup name, so a change the copy may lack keeps the next tick eligible and a failure stores nothing. An interval backup SHALL end within a deadline, when the database closes, or when the server exits, without naming its copy.

#### Scenario: A tick during a running backup
- **WHEN** an hourly tick arrives while an interval backup is still running
- **THEN** no second backup starts, and the running one's temporary file is neither shown nor rotated away

#### Scenario: A change during the copy
- **WHEN** a commit lands after an interval backup has read the change count
- **THEN** the next tick takes a backup even if nothing else changes

#### Scenario: Cleanup that cannot be confirmed keeps the slot
- **WHEN** an interval backup's processes end without evidence that the copier was reaped
- **THEN** no further interval backup starts until the server restarts, and the status shows the unresolved cleanup

#### Scenario: A failure keeps the next tick eligible
- **WHEN** an interval backup fails
- **THEN** the failure is logged and shown, and the next tick takes a backup even with no further change

#### Scenario: The database is busy when an interval backup starts
- **WHEN** another writer holds the database for longer than the interval backup's short acquisition wait
- **THEN** that backup fails and the failure is shown, earlier backups and every commit are unaffected, and the next tick after the writer finishes takes the backup without a further change

#### Scenario: A backup that exceeds its deadline
- **WHEN** an interval backup runs past its deadline
- **THEN** it is stopped, the failure is logged and shown, and no file gets a backup name

#### Scenario: The server stops during a backup
- **WHEN** the server closes its database or exits while an interval backup runs
- **THEN** the backup ends without naming its copy, and the next start keeps its temporary file only as a leftover under the leftover rotation

#### Scenario: Startup and pre-migration backups still wait for their check
- **WHEN** the server starts or applies a migration
- **THEN** the startup or pre-migration backup is written and checked before the server continues, as before
