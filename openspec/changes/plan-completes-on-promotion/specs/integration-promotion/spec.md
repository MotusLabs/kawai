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
When a promotion finishes as merged and (a) the plan is open, (b) its last execution ran the current approved revision, (c) that execution completed, (d) no landed candidate on any of its integration branches is unpromoted, and (e) that execution's completion is not yet recorded, Kawai SHALL complete the plan as the system, with an event naming the execution after the finish event, in the finish's transaction. Otherwise Kawai SHALL NOT complete it, and its lifecycle stays as it was.

#### Scenario: The promotion completes the plan
- **WHEN** the plan is open, its last execution ran its current approved revision and completed, that execution's completion is not yet recorded, and a promotion that leaves no landed candidate unpromoted on any of its integration branches finishes as merged
- **THEN** the plan is completed by the system with an event naming the execution, written after the promotion's finish event

#### Scenario: A completion write error rolls the finish back
- **WHEN** the plan is open, its last execution ran its current approved revision and completed, that execution's completion is not yet recorded, a promotion that leaves no landed candidate unpromoted finishes as merged, and writing the completion fails once
- **THEN** neither the finish nor the completion is recorded, the promotion stays running at its finish step with its recorded merge unchanged, and Kawai's next pass, with the fault cleared, records the finish and the completion together

#### Scenario: A persistent completion write error
- **WHEN** the plan is open, its last execution ran its current approved revision and completed, that execution's completion is not yet recorded, a promotion that leaves no landed candidate unpromoted finishes as merged, and writing the completion fails on every attempt
- **THEN** each pass rolls the finish back and logs `promotion_step_failed`, the promotion stays running at its finish step, this plan's Promote and Start stay refused, and other plans keep landing

#### Scenario: A failed promotion keeps the plan open
- **WHEN** a plan awaiting promotion is promoted and the promotion fails as `ci-failed`
- **THEN** the plan stays open and shows Awaiting promotion, and Promote, Start, and revision approval stay available

#### Scenario: A newer approved revision keeps the plan open
- **WHEN** the owner approved a later revision of the plan before a promotion of the earlier execution's work merges
- **THEN** the promotion is recorded as merged and the plan stays open

#### Scenario: A restart before the merge is recorded
- **WHEN** the server stops after a promotion's merge was requested and before its outcome was recorded, the plan is open, its last execution ran its current approved revision and completed, that execution's completion is not yet recorded, and the restart's inspection finds the pull request merged with no landed candidate left unpromoted on any of its integration branches
- **THEN** the promotion finishes as merged and the plan completes in that same write, once, and a repeated finish writes nothing

#### Scenario: A recovered merge after a newer approval
- **WHEN** the owner approves a later revision after the promotion started and before its outcome was recorded, and the restart's inspection then finds the pull request merged
- **THEN** the promotion finishes as merged, and the plan stays open with no completion event

#### Scenario: A stopped execution's increment is promoted
- **WHEN** the owner stops the current execution of an open plan after one of its two changes landed, promotes that increment, and the restart's inspection finds the pull request merged
- **THEN** the promotion finishes as merged, and the plan stays open with no completion event, because its last execution did not complete

#### Scenario: A reopened plan's promotion merges
- **WHEN** the system completed the plan for its last execution, the owner reopened it, the plan is open, that execution ran its current approved revision and completed, and its promotion then finishes as merged leaving no landed candidate unpromoted on any of its integration branches
- **THEN** the promotion is recorded as merged, and the plan stays open with no new completion event, because that execution's completion is already recorded; the owner's Complete without a reason then completes the plan while every change of that revision is done, and is refused naming the changes not done otherwise

#### Scenario: The owner closed the plan during the promotion
- **WHEN** the owner cancels the plan while its promotion runs, and the promotion then finishes as merged
- **THEN** the promotion is recorded as merged, and the plan stays cancelled with no completion event
