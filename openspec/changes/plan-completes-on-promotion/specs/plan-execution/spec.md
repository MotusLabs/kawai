# Spec Delta

## MODIFIED Requirements

### Requirement: An execution completes when its changes have landed
When every change of the execution's revision has a landing fact, the execution SHALL finish as completed. If that revision is still the plan's current approved revision and the plan's work is delivered, Kawai SHALL complete the plan as the system, with an event naming the execution. A `direct` plan's work is delivered on landing; an `integration-branch` plan's, only once no landed candidate is unpromoted. Otherwise Kawai SHALL NOT complete the plan, and its lifecycle stays as it was.

#### Scenario: The last landing completes the plan
- **WHEN** the last change of an execution of a `direct` plan lands and its revision is still approved
- **THEN** the execution is completed, and the plan is completed by the system with an event naming the execution

#### Scenario: A newer approved revision keeps the plan open
- **WHEN** an execution's last change lands after the owner approved a later revision of the plan
- **THEN** the execution is completed and the plan stays open

#### Scenario: An integration plan's last landing leaves the plan open
- **WHEN** the last change of an execution of an `integration-branch` plan lands on the integration branch, its revision is still approved, and no promotion has carried it
- **THEN** the execution is completed, the plan stays open and shows Awaiting promotion, and no completion event is written
