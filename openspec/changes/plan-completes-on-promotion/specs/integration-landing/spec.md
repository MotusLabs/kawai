# Spec Delta

## REMOVED Requirements

### Requirement: Landing on the integration branch is acceptance
**Reason**: It completed the plan when its last change landed on the integration branch, before any promotion, so a Completed plan could hold work that never reached the default branch.
**Migration**: Replaced by "Landing on the integration branch is acceptance, not delivery", which keeps the landing fact, acceptance, and scheduling unchanged and leaves the plan open, awaiting promotion. Plans already completed this way stay completed; the owner can promote them or reopen them.

## ADDED Requirements

### Requirement: Landing on the integration branch is acceptance, not delivery
Each landed candidate SHALL give its change a landing fact with mechanism `integration-branch`, recording the pull request, the integration head it extended, and the landed commit. Kawai SHALL then accept the result and close the task, as in direct landing. Dependents SHALL become schedulable. When every change has landed on the integration branch, the plan SHALL stay open and await promotion. It completes only once a promotion has carried every landed candidate.

#### Scenario: Landing closes the task
- **WHEN** a change's candidate lands on the integration branch
- **THEN** its landing fact names the integration branch and the landed commit, and its task is done with Kawai's acceptance

#### Scenario: The plan awaits promotion
- **WHEN** the last change of the revision lands on the integration branch
- **THEN** the plan stays open and shows Awaiting promotion, and its view shows the branch as not yet promoted
