# Spec Delta

## MODIFIED Requirements

### Requirement: Only the human starts an execution
The human SHALL be able to start an open plan's current approved revision, naming it and its content hash under a command id, and so SHALL its Lead role's sessions when that revision delegates `start`. A same-id, same-payload retry SHALL return the execution that command created, or for a pre-change Start the newest pre-change execution at its revision and hash; another payload or actor SHALL be refused naming the field. No other agent SHALL start, and no agent SHALL stop or retry.

#### Scenario: A lost Start result replays
- **WHEN** the human's Start succeeds after this change, its result is lost, and the dialog resends it under the same command id
- **THEN** the execution that Start created is returned and no second execution, task, or mail exists

#### Scenario: No agent can start
- **WHEN** an agent outside a delegating plan's Lead role calls `plan_start` or the service path directly, or any agent looks for a tool to stop or retry an execution
- **THEN** no stop or retry tool exists and the start call is refused with nothing written

#### Scenario: Lead Start replays
- **WHEN** the Lead's `plan_start` succeeds, its reply is lost, the human approves a revision without `start`, and the Lead resends it under the same command id and payload
- **THEN** the same execution is returned and nothing new is written

#### Scenario: Replay after a later Start
- **WHEN** a Start recorded after this change creates execution E1, its reply is lost, E1 is stopped, a second Start of the same revision under another command id creates E2, and the first command is resent
- **THEN** E1 is returned and nothing is written

#### Scenario: Replay of a Start recorded before the change
- **WHEN** E1 and then E2 were started from the same revision and hash before this change, and the command that created E1 is resent after it
- **THEN** E2 is returned, as before the change, and nothing is written

#### Scenario: Replay across the upgrade
- **WHEN** E1 was started before this change and stopped, E2 is started from the same revision and hash after it under another command id, and the command that created E1 is resent
- **THEN** E1 is returned, because an execution whose Start recorded a command id is never another command's replay, and nothing is written

#### Scenario: Another session reuses a Lead Start's id
- **WHEN** a second Lead session resends a Lead Start's command id with the same revision and hash
- **THEN** it is refused naming `actor`, and nothing is written
