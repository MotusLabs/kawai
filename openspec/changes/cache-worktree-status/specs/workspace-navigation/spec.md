# Spec Delta

## ADDED Requirements

### Requirement: Reuse validated worktree dirty results

Workspace discovery SHALL report dirty state according to `git status --porcelain` and SHALL run status with `--no-optional-locks`. A repository rebuild SHALL reuse a successful answer only for the same worktree with current evidence for its status inputs. Watches continue to trigger scoped refreshes and full reconciliation SHALL continue every 30 seconds, including when watches are silent. Discovery SHALL bound the work and state it spends on reuse.

#### Scenario: An unchanged repository rebuild starts no status checks

- **GIVEN** each worktree in a repository with ordinary linked worktrees has a successful dirty answer and its status inputs can be validated
- **WHEN** a scoped refresh or a forced reconciliation rebuilds the unchanged repository
- **THEN** the snapshot retains the clean and dirty answers without starting any `git status` process for those worktrees

#### Scenario: One worktree changes during normal editing

- **GIVEN** comparable worktrees with validated dirty answers
- **WHEN** a scoped refresh observes an edit confined to one worktree, or a forced reconciliation discovers it without a watch event
- **THEN** status runs for the edited worktree alone and discovery publishes its current Git dirty answer

#### Scenario: Reconciliation recovers missed nested changes

- **WHEN** a tracked file is edited in place or an untracked file is added or removed below the worktree root and no watch event is delivered
- **THEN** the next 30-second reconciliation observes the change and updates the dirty flag to match Git

#### Scenario: Git status inputs change or cannot be validated

- **WHEN** a rebuild finds a new index, checkout identity or shared Git input, or an input it cannot validate
- **THEN** affected worktrees receive a fresh read-only status check, and an uncertain probe cannot supply a reusable answer

#### Scenario: A status probe fails

- **WHEN** a worktree's status command fails
- **THEN** the navigator reports it as clean for that pass and the next rebuild checks it again even if its inputs still look unchanged

#### Scenario: A worktree disappears or returns at the same path

- **WHEN** Git lists a missing or prunable worktree or retires a worktree registration
- **THEN** discovery continues to show entries listed by Git and reports missing directories as clean, as before
- **AND** a replacement at the same path gets its own status check

#### Scenario: An input changes while status is running

- **WHEN** a status check succeeds but its input evidence changes or a relevant invalidation arrives while it is in flight
- **THEN** the successful answer cannot be reused on the next rebuild, which checks the affected worktree again even if no further watch event arrives
