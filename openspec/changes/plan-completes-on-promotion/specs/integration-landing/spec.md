# Spec Delta

## REMOVED Requirements

### Requirement: Landing on the integration branch is acceptance
**Reason**: It completed the plan when its last change landed on the integration branch, before any promotion, so a Completed plan could hold work that never reached the default branch.
**Migration**: Replaced by "Landing on the integration branch is acceptance, not delivery", which keeps the landing fact, acceptance, and scheduling unchanged and leaves the plan open, awaiting promotion. Plans already completed this way stay completed; the owner can promote them or reopen them.

## ADDED Requirements

### Requirement: Landing on the integration branch is acceptance, not delivery
Each landed candidate SHALL give its change a landing fact with mechanism `integration-branch`, recording the pull request, the integration head it extended, and the landed commit. Kawai SHALL accept the result, close the task, and make dependents schedulable, as in direct landing. Once every change of the execution's revision has landed, the plan SHALL stay open, awaiting promotion while that revision is its current approved one, until a promotion carries every landed candidate.

#### Scenario: Landing closes the task
- **WHEN** a change's candidate lands on the integration branch
- **THEN** its landing fact names the integration branch and the landed commit, and its task is done with Kawai's acceptance

#### Scenario: The plan awaits promotion
- **WHEN** the last change of the revision lands on the integration branch, and that revision is still the plan's current approved revision
- **THEN** the plan stays open and shows Awaiting promotion, and its view shows the branch as not yet promoted

#### Scenario: A newer approval during the run
- **WHEN** the owner approves a later revision while the execution runs, and then its last change lands on the integration branch
- **THEN** the execution is completed, and the plan stays open and shows In progress, not Awaiting promotion, with no completion event
