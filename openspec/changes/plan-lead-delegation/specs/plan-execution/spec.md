# Spec Delta

## MODIFIED Requirements

### Requirement: Only the human starts an execution
The human SHALL be able to start an execution of an open plan's current approved revision, naming the revision and its content hash under a command id, and so SHALL a session of the plan's Lead role when that revision delegates `start`. A retry with the same command id and payload SHALL return the prior execution, and the same command id with a different payload SHALL be refused naming the differing field. No other agent SHALL start, and no agent SHALL stop or retry an execution.

#### Scenario: A lost Start result replays
- **WHEN** the human's Start succeeds, its result is lost, and the dialog resends it under the same command id
- **THEN** the same execution is returned and no second execution, task, or mail exists

#### Scenario: No agent can start
- **WHEN** an agent outside a delegating plan's Lead role calls `plan_start` or the service path directly, or any agent looks for a tool to stop or retry an execution
- **THEN** no stop or retry tool exists and the start call is refused with nothing written

#### Scenario: Lead Start replays
- **WHEN** the Lead's `plan_start` succeeds and is resent under the same command id and payload
- **THEN** the same execution is returned and nothing new is written
