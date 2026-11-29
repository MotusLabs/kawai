## ADDED Requirements

### Requirement: Branch updates can carry the team's trailers
A team's `planExecution` settings MAY list `updateMergeTrailers`, at most 8 one-line `Token: value` git trailers. With a non-empty list, each merge that brings a branch up to date with its base SHALL have the message `Merge branch '<base>' into <branch>`, a blank line, and those trailers, and SHALL be refused like a moved head when the pull request's head is not the reviewed one. With no list, GitHub's update-branch SHALL make the merge. A malformed list SHALL be logged and ignored.

#### Scenario: Configured trailers
- **WHEN** the team's `updateMergeTrailers` is `["Model-Vendor: none"]` and a passed change's branch `feature` is behind `main`
- **THEN** Kawai merges `main` into `feature` with the message `Merge branch 'main' into feature`, a blank line, and `Model-Vendor: none`, and the change lands on the clean-merge check

#### Scenario: No trailers configured
- **WHEN** the team sets no `updateMergeTrailers`
- **THEN** the branch update goes through GitHub's update-branch, pinned to the reviewed head, with the command it had before

#### Scenario: Head moved before the merge
- **WHEN** trailers are set and the pull request's head is no longer the reviewed head when the update runs
- **THEN** no merge is made, and the update settles as refused, as GitHub's update-branch refuses a moved head

#### Scenario: A malformed list is ignored
- **WHEN** the team's `updateMergeTrailers` is `["no colon here"]`
- **THEN** the problem is logged, and the branch update goes through GitHub's update-branch
