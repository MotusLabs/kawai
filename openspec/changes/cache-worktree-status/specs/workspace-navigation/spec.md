# Spec Delta

## ADDED Requirements

### Requirement: Check worktree dirty state by refresh scope

Workspace discovery SHALL derive dirty flags from `git status --porcelain` and pass `--no-optional-locks`. It SHALL reuse successful flags only for current, unchanged worktree identities outside the scope of a warm refresh. It SHALL run fresh checks on the 30-second forced reconciliation, with or without filesystem watch events, and retain only bounded state for current worktrees.

#### Scenario: A warm scope has no worktree status inputs

- **WHEN** a warm refresh scope has no status inputs in the known repositories and worktree listings and seeds are unchanged
- **THEN** the snapshot keeps the previous dirty flags without starting a status command

#### Scenario: A warm scope affects one worktree

- **WHEN** a scoped refresh identifies one relevant worktree and the repository listing and worktree identities are unchanged
- **THEN** status runs for that worktree and discovery publishes its Git dirty answer while keeping other successful dirty flags

#### Scenario: Reconciliation recovers missed nested changes

- **WHEN** a nested tracked file is edited or an untracked file is added or removed and no watch event is delivered
- **THEN** the next forced reconciliation runs genuine status for every listed worktree and reports the current Git dirty flags

#### Scenario: A refresh needs a full repository check

- **WHEN** a repository is discovered cold, its seeds or listed worktrees change, shared Git metadata is in scope, or the worktree scope is ambiguous
- **THEN** discovery runs fresh status checks for the affected repository before publishing the new snapshot

#### Scenario: A status probe fails

- **WHEN** a worktree's status command fails
- **THEN** the navigator reports the clean fallback for that pass
- **AND** the failed answer cannot supply a reusable flag on a later repository rebuild

#### Scenario: A worktree disappears or returns at the same path

- **WHEN** Git lists a missing or prunable worktree
- **THEN** the navigator still lists it and reports the existing clean fallback for a missing directory
- **AND** a retired or replaced registration cannot supply the new worktree's dirty flag

#### Scenario: A refresh arrives during a pass

- **WHEN** scoped events arrive while a pass is in flight
- **THEN** a later pass considers the new events
- **AND** a forced request merged into those events takes precedence and checks all listed worktrees

### Requirement: Bound workspace dirty-check dispatch

Discovery SHALL dispatch selected Git status commands in a shared FIFO with at most four live children across repositories. The timeout starts when the child spawns. A started child holds its slot through exit, including after output read failure or timeout.

#### Scenario: Concurrent repository refresh keeps the live-child cap

- **WHEN** a pass selects more than four status commands across multiple repositories
- **THEN** no more than four children are live at once, each selected check runs, and discovery publishes the complete pass after the checks settle

#### Scenario: Output failure before exit retains the slot

- **WHEN** a status output read fails while its child is still live
- **THEN** the timeout remains active and a queued command cannot take that child's slot until it exits
- **AND** the failed status uses the clean fallback and is checked again on a later rebuild of its repository
