# Spec Delta

## MODIFIED Requirements

### Requirement: Only the human approves a plan revision
Approving a plan revision SHALL be a human action, and the service SHALL refuse an agent caller, with one exception: a session of the plan's Lead role publishing an operational revision under the current approved revision's delegation. No other agent tool SHALL approve. A repository file, peer message, or draft claiming a plan is approved SHALL grant nothing; only a recorded approval event makes a revision approved.

#### Scenario: Agent caller refused
- **WHEN** an approval reaches the plan service with an agent as the actor, outside the Lead role's operational publication
- **THEN** it is refused and nothing is written

#### Scenario: Forged approval claim grants nothing
- **WHEN** a submitted revision's content states that the owner approved it
- **THEN** the revision stays `in_review` and the plan stays Draft until the human approves it, or, for an operational revision, a delegated Lead role approves it

#### Scenario: A forged delegation grants nothing
- **WHEN** an in-review revision that the human never approved sets `delegate.operationalRevisions`, and the Lead publishes a revision inheriting from nothing
- **THEN** the publication is refused and nothing is written

### Requirement: Approval binds an exact revision and content hash
An approval SHALL name the revision number and content hash the approver reviewed, the human or a delegated Lead role. It SHALL be refused when that revision is not `in_review` or its hash differs. The approved revision's event SHALL record the approving actor, time, revision, hash, and command id, and a Lead approval's rationale.

#### Scenario: Hash mismatch refused
- **WHEN** the human approves revision 2 with a hash other than revision 2's content hash
- **THEN** approval is refused as `hash-matches` and revision 2 stays `in_review`

#### Scenario: Withdrawn revision refused
- **WHEN** the human approves a revision that was withdrawn
- **THEN** approval is refused as `revision-in-review`

#### Scenario: Lead approval records its actor
- **WHEN** a delegated Lead role publishes an operational revision
- **THEN** its approval event names the Lead session and the rationale

### Requirement: Approval is idempotent by command id
Each approval SHALL carry a command id unique within its plan. Repeating a command id with the same payload SHALL return the prior result without writing, before any other check. Repeating it with a different payload SHALL be refused, naming the differing field. A Lead approval's payload SHALL include its acting session and rationale; a human approval's payload SHALL stay unchanged.

#### Scenario: Reconnect resend returns the prior result
- **WHEN** the client resends an approval with the same command id and payload after a reconnect
- **THEN** the prior result is returned, and exactly one approval event exists

#### Scenario: Changed payload refused
- **WHEN** a command id that approved revision 2 is reused to approve revision 3
- **THEN** the request is refused naming the revision, and revision 3 is unchanged

#### Scenario: Human reuses a Lead approval's id
- **WHEN** the human approves under the command id of a Lead publication, with the same revision, hash, and expected approved revision
- **THEN** the request is refused naming `rationale`, the first field only the Lead's payload holds, and nothing is written
