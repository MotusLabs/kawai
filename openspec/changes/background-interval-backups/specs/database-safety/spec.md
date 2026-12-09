## MODIFIED Requirements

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

## ADDED Requirements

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
