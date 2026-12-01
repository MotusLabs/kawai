## ADDED Requirements

### Requirement: Branch updates can carry the team's trailers
A team's `planExecution` MAY list `updateMergeTrailers`, at most 8 one-line `Token: value` git trailers. A configured update SHALL persist the branch names, trailers, and head pin. A valid trailer command SHALL use the merges API after checking the open pull request's pinned head. Other commands SHALL use GitHub's update-branch. A malformed settings list SHALL be logged and ignored.

#### Scenario: Configured trailers
- **WHEN** the team's `updateMergeTrailers` is `["Model-Vendor: none"]` and a passed change's branch `feature` is behind `main`
- **THEN** Kawai merges `main` into `feature` with the message `Merge branch 'main' into feature`, a blank line, and `Model-Vendor: none`, and the change lands after the ordered-parent, ancestry, and predicted-tree proof
- **AND** direct landing pins the exact passed round's commit
- **AND** a promotion behind its target uses the team's setting with its promotion branch and target, pins the promotion branch head read for that update, and advances only after the same proof

#### Scenario: No trailers configured
- **WHEN** the team sets no `updateMergeTrailers`
- **THEN** the branch update goes through GitHub's update-branch, pinned to the reviewed head, with the command it had before

#### Scenario: Head moved before the merge
- **WHEN** a command carries valid trailers and the pull request's head differs from its pin at preflight, including after a push between a direct review pass and scheduling
- **THEN** the effect makes no merges call and settles as refused, as GitHub's update-branch refuses a moved head

#### Scenario: A malformed list is ignored
- **WHEN** the team's `updateMergeTrailers` is `["no colon here"]`
- **THEN** the problem is logged, and the branch update goes through GitHub's update-branch
- **AND** a persisted command missing either branch name or carrying an empty, partially invalid, or oversized trailer list uses GitHub's update-branch

#### Scenario: An observed update fails the clean-merge proof
- **WHEN** an observed merge for a valid trailer command does not have exactly two parents with the pin first, has a second parent outside the current base, or differs from the conflict-free predicted tree
- **THEN** direct landing follows the update-attempt path without carrying the prior review, and a promotion fails the update without advancing to CI

#### Scenario: A recovered trailer update keeps its authorization
- **WHEN** Kawai settles a valid persisted trailer command, including after restart or a settings change
- **THEN** the persisted command selects the ordered-parent, ancestry, and predicted-tree proof
- **AND** direct landing can carry the review only if the persisted pin equals the commit of the exact round that authorized the effect
