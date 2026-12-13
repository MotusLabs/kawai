# Spec Delta

## Purpose
Lets the owner delegate a plan's delivery work to its Lead role: deciding delivery validation items, publishing operational revisions, and starting the approved revision, while product scope stays with the owner.

## ADDED Requirements

### Requirement: Plan content may delegate to the Lead role
Plan content SHALL accept an optional `delegate` with the switches `deliveryDecisions`, `operationalRevisions`, and `start`. Saving SHALL refuse a `delegate` without a `leadGroup`. A delegation SHALL be read only from the plan's current approved revision, at each call. Content without a delegation, or with every switch off, SHALL normalize and hash exactly as before.

#### Scenario: Delegation without a Lead role refused
- **WHEN** a draft sets `delegate.start` and names no `leadGroup`
- **THEN** saving is refused naming the missing Lead role, and nothing is written

#### Scenario: Earlier revisions keep their hash
- **WHEN** a revision approved before this change is read again
- **THEN** its content has no delegation and its content hash is unchanged

#### Scenario: An in-review delegation grants nothing
- **WHEN** revision 2 sets `delegate.start` and is in review while approved revision 1 has no delegation
- **THEN** the Lead role cannot start, decide, or publish under it until the human approves revision 2

### Requirement: The Lead role decides delivery validation items
When the current approved revision delegates `deliveryDecisions`, a session of its Lead role SHALL be able to answer a delivery question, accept a delivery warning, and resolve a delivery condition of any gate on an `in_review` revision or the current approved revision of an open plan, each with a rationale. The item's author SHALL NOT be a session of the Lead group, and the target SHALL carry no owner decision. Every other call SHALL be refused, writing nothing.

#### Scenario: Lead resolves a factual start condition
- **WHEN** a reviewer's assessment carries the delivery start condition "the base contains the Plan 07 artifacts", and the Lead resolves it citing the base commit
- **THEN** the decision is recorded with the Lead session as its actor, and the next report counts the condition as resolved

#### Scenario: Product item refused
- **WHEN** the Lead answers a mandatory question whose domain is `product`
- **THEN** the call is refused naming the domain, and the question stays unanswered

#### Scenario: Own item refused
- **WHEN** the Lead accepts a delivery warning finding that a session of the Lead group wrote
- **THEN** the call is refused naming the author rule, and nothing is written

#### Scenario: No delegation
- **WHEN** a session of the Lead role decides a delivery item while the current approved revision does not delegate `deliveryDecisions`
- **THEN** the call is refused naming the missing delegation

#### Scenario: Owner kinds stay with the owner
- **WHEN** the Lead records an alignment exception, an exploration authorization, or a revoke
- **THEN** the call is refused, and nothing is written

### Requirement: A delegated Lead role does not assess alignment
While the current approved revision delegates `deliveryDecisions`, an alignment assessment from a session of its Lead group SHALL be refused, writing nothing, so the decider cannot replace the assessment whose conditions it resolves. Questions and warning findings from the Lead group SHALL stay allowed.

#### Scenario: Lead cannot erase a condition
- **WHEN** a reviewer's newest assessment carries a product start condition and the Lead records an `aligned` assessment
- **THEN** the assessment is refused, and the condition stays carried and unresolved

#### Scenario: Lead still raises questions
- **WHEN** the Lead adds a mandatory product question to a delegating plan's revision
- **THEN** the question is recorded and blocks readiness until the owner answers it

### Requirement: Operational revisions inherit the approved revision's judgements
A submitted revision SHALL inherit from the plan's current approved revision when that revision delegates `operationalRevisions`, their strategy pins are equal, and their content differs only in operational fields: roles and profiles, implementing and review groups, change guidance, added `dependsOn` edges, and added extra checks. Inheritance SHALL be recorded at submission. The revision's readiness SHALL read its own assessments and decisions together with every inherited revision's.

#### Scenario: Roles fix inherits
- **WHEN** revision 4 differs from approved revision 3 only in its roles' profiles, under the same pin, and revision 3 delegates `operationalRevisions`
- **THEN** revision 4 records that it inherits from revision 3, and its report counts revision 3's alignment assessment and decisions

#### Scenario: A goal edit does not inherit
- **WHEN** revision 4 also edits the goal
- **THEN** revision 4 inherits nothing and needs its own assessments

#### Scenario: A removed check does not inherit
- **WHEN** revision 4 removes an extra check that revision 3 has
- **THEN** revision 4 inherits nothing

### Requirement: The Lead role publishes operational revisions
When the current approved revision delegates `operationalRevisions`, a session of its Lead role SHALL be able to approve an `in_review` revision that inherits from it, naming the revision, its content hash, a rationale, and a command id, under every approval precondition. The approval event SHALL record the agent actor and the rationale. Any other revision SHALL be refused, naming why.

#### Scenario: Lead publishes a roles fix
- **WHEN** the Lead publishes revision 4, which inherits from approved revision 3, and revision 4's report is current and ready
- **THEN** revision 4 is approved, revision 3 is superseded, and the event names the Lead session and the rationale

#### Scenario: Non-operational revision refused
- **WHEN** the Lead publishes a revision that inherits nothing
- **THEN** the call is refused, naming each non-operational field, and the revision stays `in_review`

#### Scenario: Preconditions still apply
- **WHEN** the Lead publishes an inheriting revision whose report is out of date
- **THEN** the call is refused as `validation-current`, and nothing is written

### Requirement: The Lead role starts the approved revision
When the current approved revision delegates `start`, a session of its Lead role SHALL be able to start that revision with the human's Start inputs and replay rule, under every Start precondition. The `execution-started` event SHALL record the agent actor. Stop, Retry, Apply, holds, pause, and promotion SHALL stay human-only.

#### Scenario: Lead starts
- **WHEN** the Lead starts approved revision 4 of a plan that delegates `start`, and every precondition passes
- **THEN** an execution exists and its started event names the Lead session

#### Scenario: Refusal names every precondition
- **WHEN** the Lead starts while `roles-routable` and `validation-current` fail
- **THEN** the call is refused naming both, and no execution exists

#### Scenario: Another group cannot start
- **WHEN** a session of `senior-devs` starts a plan whose Lead role is `lead`
- **THEN** the call is refused, and no execution exists

### Requirement: The owner sees and revokes what the Lead did
Lead decisions, Lead publications, and Lead Starts SHALL name the acting session wherever they are shown. The morning summary SHALL list the Lead's plan actions in its window, each linked to its plan. The Plans view SHALL offer the owner **Revoke** on any current decision.

#### Scenario: Lead action in the summary
- **WHEN** the Lead resolved a condition and started the plan within the summary window
- **THEN** the morning summary lists both, naming the Lead session and linking to the plan

#### Scenario: Owner revokes a Lead resolution
- **WHEN** the owner revokes the Lead's resolution of an acceptance condition
- **THEN** the condition reads unresolved again, and a change waiting on it stays held

### Requirement: The Lead asks the owner about product scope
The system prompt's plan note SHALL tell the Lead role what its delegation allows. It SHALL tell agents to tag each question, finding, and condition `product` or `delivery` honestly. It SHALL tell the Lead to ask product questions that block its plan with `decision_ask`, which reaches the owner.

#### Scenario: Plan note states the delegation
- **WHEN** a session of a delegating plan's Lead role reads its plan note
- **THEN** the note names its decide, publish, and start rights and says product items go to the owner
