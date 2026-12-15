# Spec Delta

## MODIFIED Requirements

### Requirement: Promotion works whatever the plan's state
Promote SHALL NOT require the plan to be open, so the owner can promote a plan that awaits promotion, and one that the owner completed or cancelled. Promotion SHALL NOT change a closed plan's state, nor any plan's revisions or tasks. A promotion of a cancelled plan SHALL carry only the changes that landed before the cancellation.

#### Scenario: Promoting a completed plan
- **WHEN** every change of a plan has landed on its integration branch, the owner completed the plan by hand with a reason, and the owner promotes
- **THEN** the promotion runs, and the plan stays completed

#### Scenario: Promoting part of a cancelled plan
- **WHEN** the owner cancelled a plan after two of its changes landed on the integration branch, then promotes it
- **THEN** the promotion carries those two changes, and the plan stays cancelled

## ADDED Requirements

### Requirement: A merged promotion completes a delivered plan
When a promotion of an open plan finishes as merged, Kawai SHALL complete the plan as the system if its last execution ran the current approved revision and completed, and no landed candidate is left unpromoted. Its event SHALL name that execution and commit in one transaction with the finish, after the finish event. A failed or cancelled promotion SHALL leave the plan open. A completion that cannot apply SHALL leave the finish intact; an error in its write SHALL roll the finish back.

#### Scenario: The promotion completes the plan
- **WHEN** an open plan's execution of its current approved revision has completed, and a promotion carrying its last landed candidate finishes as merged
- **THEN** the plan is completed by the system with an event naming the execution, written after the promotion's finish event

#### Scenario: A failed promotion keeps the plan open
- **WHEN** a plan awaiting promotion is promoted and the promotion fails as `ci-failed`
- **THEN** the plan stays open and shows Awaiting promotion, and Promote, Start, and revision approval stay available

#### Scenario: A newer approved revision keeps the plan open
- **WHEN** the owner approved a later revision of the plan before a promotion of the earlier execution's work merges
- **THEN** the promotion is recorded as merged and the plan stays open

#### Scenario: A restart before the merge is recorded
- **WHEN** the server stops after a promotion's merge was requested and before its outcome was recorded, the plan's last execution ran its current approved revision, and the restart's inspection finds the pull request merged with no landed candidate left unpromoted
- **THEN** the promotion finishes as merged and the plan completes in that same write, once, and a repeated finish writes nothing

#### Scenario: A recovered merge after a newer approval
- **WHEN** the owner approves a later revision after the promotion started and before its outcome was recorded, and the restart's inspection then finds the pull request merged
- **THEN** the promotion finishes as merged, and the plan stays open with no completion event

#### Scenario: The owner closed the plan during the promotion
- **WHEN** the owner cancels the plan while its promotion runs, and the promotion then finishes as merged
- **THEN** the promotion is recorded as merged, and the plan stays cancelled with no completion event
