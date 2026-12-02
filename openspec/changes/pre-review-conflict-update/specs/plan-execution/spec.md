## MODIFIED Requirements

### Requirement: Each result is gated as one round
Each result an attempt produces SHALL be gated as one round: Kawai pushes its commit to the change's branch, opens or reuses the change's pull request, and waits for CI on that commit. The round SHALL pass only when CI passes, the review passes on that exact result, and every extra check is satisfied. A newer result or confirmed pre-review PR conflict SHALL supersede the round, which then neither passes nor fails. A pass SHALL never transfer to another commit except through a clean base merge.

#### Scenario: Kawai pushes, not the implementer
- **WHEN** an implementer submits a result at commit C
- **THEN** Kawai pushes C to the change's branch on `origin`, opens the change's pull request if none is open, and the round names C and the pull request

#### Scenario: A newer result supersedes the round
- **WHEN** the implementer submits a result at commit B while the round for commit A awaits review
- **THEN** A's round shows as superseded, a verdict on A no longer counts, and B is gated as a new round with its own CI and review

#### Scenario: A confirmed pre-review conflict supersedes the round
- **WHEN** Kawai confirms a conflict during CI before the round's review handoff
- **THEN** that round is superseded without a CI or review verdict, and the update attempt's result is gated as a new fix round with fresh CI and review

## ADDED Requirements

### Requirement: A pre-review conflict records one durable update attempt
For a still-current round and result, Kawai SHALL supersede the round and record one update attempt in the same transaction, pinned to that round, result, base head and conflicting paths. The change SHALL spend no failed fix round and take no landing slot. A hold or pause SHALL defer the handoff. The outstanding update SHALL survive a restart and its handoff SHALL be sent once when eligible.

#### Scenario: A newer result arrives during the conflict check
- **WHEN** a newer result is submitted before the conflict decision commits
- **THEN** Kawai discards the old proof and gates the newer result without issuing an update for the old round

#### Scenario: An update is owed under a hold
- **WHEN** a hold or pause covers the change when its conflict is confirmed
- **THEN** the old round is superseded and the conflict-bearing update is recorded, with its single handoff sent only after the gate opens

#### Scenario: Restart around the conflict decision or handoff
- **WHEN** Kawai restarts before the conflict decision commits or after it commits, with the conflict and the governing result still current
- **THEN** an uncommitted decision is evaluated again and a committed update resumes from its recorded pins, with one durable decision and one handoff across the restart
