## MODIFIED Requirements

### Requirement: Integration-branch plans land through their own mechanism
Kawai SHALL provide the landing mechanism for `integration-branch`, so Start no longer refuses such a plan as `landing-mode-supported`. For such a plan, the execution's base branch SHALL be the plan's integration branch: changes provision from it, their pull requests target it, and they land on it. Pre-review conflict checks SHALL use that base. The repository's default branch SHALL be the promotion target, and landing a change SHALL never write to it.

#### Scenario: An integration plan starts
- **WHEN** the human starts an approved plan with landing mode `integration-branch` and branch `wave-c/integration`, and every precondition passes
- **THEN** the execution records `integration-branch`, the base branch `wave-c/integration`, and the default branch as the promotion target

#### Scenario: Pull requests target the integration branch
- **WHEN** a change of an integration plan is gated
- **THEN** its pull request's base is the integration branch, and nothing is pushed to or merged into the default branch

#### Scenario: Pre-review conflict proof uses the integration head
- **WHEN** a pushed round has a conflict with the current integration head during CI before review and qualifies for a new update
- **THEN** its update names that integration head and its conflicting paths, with no landing slot, branch write or candidate created by the conflict decision
