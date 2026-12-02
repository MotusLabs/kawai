## MODIFIED Requirements

### Requirement: Kawai reads CI evidence for the round's commit
Kawai SHALL read the checks GitHub reports for the round's commit about once a minute, recording each check's name, conclusion, link, and run. A conclusive pre-review conflict disposition SHALL precede CI. The change SHALL stop as `ci-missing` when no check is reported 30 minutes after the push, or when every reported check has finished and a floor check is still uncovered. It SHALL stop as `ci-timeout` when a check is still pending 3 hours after the push. A CI stop SHALL cost no fix round.

#### Scenario: CI never starts
- **WHEN** no check is reported for the pushed commit 30 minutes after the push and no pre-review conflict disposition takes precedence
- **THEN** the change stops as `ci-missing`, and no fix round is counted

#### Scenario: A floor check never reports
- **WHEN** every reported check has finished but none covers the mapped unit-test check and no pre-review conflict disposition takes precedence
- **THEN** the change stops as `ci-missing`, naming the unit-test floor check

### Requirement: A conflicting base merge returns the change as an update attempt
When GitHub cannot merge the base into the change's branch during landing or a proved pre-review conflict qualifies for a new update, Kawai SHALL dispatch an update attempt to the implementing group, naming the base head to merge and the conflicting files. The update attempt's result SHALL be gated as a new fix round with its own CI and review. A verdict SHALL NOT carry over a merge the implementer resolved.

#### Scenario: A conflict with a landed change
- **WHEN** the base's new head conflicts with the change's branch
- **THEN** an update attempt is dispatched naming the base head, and the change shows it is implementing an update

#### Scenario: An update is reviewed again
- **WHEN** the update attempt's result is submitted
- **THEN** its round runs CI and requests a new review, and the earlier verdict does not count

#### Scenario: A conflicting PR has no checks before review
- **WHEN** a pre-review CI poll reports no checks and confirms a conflict eligible for a new update
- **THEN** Kawai returns the change as one update attempt naming the base head and conflicting files on that poll, without a `ci-missing` stop or owner Retry

## ADDED Requirements

### Requirement: A pre-review PR conflict is confirmed for the pinned round
Before a pushed round's review handoff, Kawai SHALL confirm a conflict only when GitHub reports `CONFLICTING` for its open PR at the exact round head and execution base, and Git identifies conflicting paths for that head and the current origin base. The PR, head and base pins SHALL still match after proof. Inconclusive evidence SHALL keep ordinary CI on the current round and its original deadline.

#### Scenario: A conflict indication cannot be proved
- **WHEN** GitHub reports `CONFLICTING` but the PR or refs move, the Git proof is unavailable, or the predicted merge has no conflicting paths
- **THEN** an otherwise current round follows ordinary CI with its original deadline and no update from that observation

#### Scenario: A PR has no confirmed conflict
- **WHEN** the PR is mergeable, its mergeability is unknown or unreadable, or its identity does not match the round
- **THEN** the round's checks follow the ordinary CI rules and their original deadlines

#### Scenario: An update answer's lineage cannot be proved
- **WHEN** a conflict is confirmed but the governing update or the required Git ancestry cannot be established
- **THEN** an otherwise current round follows ordinary CI with its original deadline
