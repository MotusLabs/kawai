# Spec Delta

## MODIFIED Requirements

### Requirement: Agent creators publish without drafts
`task_amend` SHALL allow only the task owner, the human, and qualifying ordinary Lead amendments. An agent amendment SHALL publish the next revision immediately, with an optional contract and optional rationale except where Lead publication requires one. An invalid contract SHALL return the parser's problems and publish nothing. Agents SHALL have no draft tool. With `notify: true`, the amendment SHALL send revision notices as the publishing agent.

#### Scenario: Lead publishes and notifies
- **WHEN** the creating lead calls `task_amend` with a new direction, a rationale, and `notify` true
- **THEN** the next revision is published with that rationale and the assignment's claimed developer receives one notice from the lead

#### Scenario: Non-creator still refused
- **WHEN** a developer that did not create the task calls `task_amend`
- **THEN** the tool returns an error, no revision is published, and no notice is sent

#### Scenario: Lead replaces the contract
- **WHEN** the creating lead calls `task_amend` with a contract that adds excluded clause X2 and `notify` true
- **THEN** the next revision carries that contract, and the notice names the new contract identity

#### Scenario: Malformed agent contract
- **WHEN** the creating lead calls `task_amend` with a contract whose Verification part is empty
- **THEN** the tool returns an error naming the Verification part, and no revision or notice is written

## ADDED Requirements

### Requirement: The plan's Lead role publishes Kawai's plan tasks
A session whose group is the Lead role of the plan's current approved revision SHALL be allowed to publish an ordinary revision with `task_amend` while the plan is open. The task SHALL be created by Kawai and either linked to a change of that plan or be its fix or correction task. The publication SHALL require a non-blank rationale. Every other agent publication on a task without an owner SHALL be refused as before.

#### Scenario: Lead publishes a change task's revision
- **WHEN** a member of `lead`, the Lead role of open plan `P`, calls `task_amend` on Kawai's task for change `api` of `P` with a new direction and a rationale
- **THEN** the next revision is published with that member as its author

#### Scenario: Lead publishes a fix task's revision
- **WHEN** a member of `lead` calls `task_amend` with a rationale on the forward-fix task Kawai created for an override on plan `P`
- **THEN** the next revision is published

#### Scenario: Rationale required
- **WHEN** a member of `lead` calls `task_amend` on Kawai's task for change `api` of `P` without a rationale
- **THEN** the tool refuses asking for a rationale, and nothing is published

#### Scenario: Group outside the Lead role
- **WHEN** a member of `senior-devs`, which is a role of `P` but not its Lead role, calls `task_amend` on Kawai's task for change `api` of `P`
- **THEN** the tool refuses naming the owner and the human, and nothing is published

#### Scenario: Plan without a Lead role
- **WHEN** plan `Q`'s current approved revision names no Lead role and a member of `lead` calls `task_amend` on Kawai's task for a change of `Q`
- **THEN** the tool refuses, and nothing is published

#### Scenario: Lead role of another plan
- **WHEN** a member of `lead`, the Lead role of plan `P` only, calls `task_amend` on Kawai's task for a change of plan `Q`, whose Lead role is `change-leads`
- **THEN** the tool refuses, and nothing is published

#### Scenario: Closed plan
- **WHEN** plan `P` is completed and a member of its Lead role calls `task_amend` on Kawai's task for a change of `P`
- **THEN** the tool refuses naming the plan's state, and nothing is published

#### Scenario: Lead role read at call time
- **WHEN** the human approves a revision of `P` whose Lead role is `change-leads` instead of `lead`, and a member of `lead` then calls `task_amend` on Kawai's task for change `api` of `P`
- **THEN** the tool refuses, and nothing is published

### Requirement: Lead publications stay within the Lead bounds
Compared with the revision it replaces, a Lead publication SHALL leave the task's acceptance criteria and the contract's Acceptance, Invariants, and Excluded parts identical, and SHALL keep every Verification clause id. It MAY change the direction, change Scope, add Verification clauses, and edit their text. A publication outside these bounds SHALL be refused naming every violation and pointing to `task_request_publication`, and SHALL publish and notify nothing.

#### Scenario: Scope widened
- **WHEN** the Lead's contract adds two Scope globs and keeps every other part identical
- **THEN** the revision is published with the new contract

#### Scenario: Verification clause edited
- **WHEN** the Lead's contract replaces the text of V4 and keeps its id, with every other part identical
- **THEN** the revision is published

#### Scenario: Verification clause added
- **WHEN** the Lead's contract adds clause V6 and keeps every other part identical
- **THEN** the revision is published

#### Scenario: Verification clause removed
- **WHEN** the Lead's contract drops clause V4
- **THEN** the tool refuses naming V4 as removed, points to `task_request_publication`, and nothing is published

#### Scenario: Acceptance clause edited
- **WHEN** the Lead's contract changes the text of A2
- **THEN** the tool refuses naming A2, and nothing is published

#### Scenario: Invariant added
- **WHEN** the Lead's contract adds invariant I4
- **THEN** the tool refuses naming I4, and nothing is published

#### Scenario: Excluded clause added or removed
- **WHEN** the Lead's contract adds X3, or drops X1
- **THEN** the tool refuses naming the clause, and nothing is published

#### Scenario: Task acceptance criteria changed
- **WHEN** the Lead's amendment supplies acceptance criteria that differ from the current revision's
- **THEN** the tool refuses naming the acceptance criteria, and nothing is published

#### Scenario: Every violation named
- **WHEN** the Lead's contract edits A1, drops V2, and adds X2
- **THEN** the refusal names A1, V2, and X2 together

#### Scenario: Contract added to a task without one
- **WHEN** the Lead supplies a contract for a fix task whose current revision has none
- **THEN** the tool refuses naming the Acceptance clauses it would add, and nothing is published

#### Scenario: Contract omitted
- **WHEN** the Lead's amendment changes only the direction
- **THEN** the revision is published carrying the current contract unchanged

#### Scenario: Notify with an in-bounds publication
- **WHEN** the Lead publishes a Scope change with `notify` true while a developer holds the task
- **THEN** the developer receives one revision notice from the Lead

### Requirement: A Lead publication pins its base revision
A Lead publication SHALL be checked against the task's current revision and SHALL be published only on that revision. If another revision is published in between, the Lead publication SHALL be refused as stale naming the newer revision, and SHALL write nothing.

#### Scenario: Human publishes first
- **WHEN** the Lead's publication is checked against revision 3, and the human publishes revision 4 changing A1 before the Lead's write
- **THEN** the Lead's publication is refused as stale naming revision 4, and revision 4's A1 stays

#### Scenario: Retry on the new base
- **WHEN** the Lead calls `task_amend` again after that refusal, with the same edit and A1 as revision 4 has it
- **THEN** the revision is published as revision 5
