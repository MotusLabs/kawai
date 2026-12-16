# plan-delegation Specification

## Purpose
Lets the owner delegate a plan's delivery work to its Lead role: deciding delivery validation items, publishing operational revisions, and starting the approved revision, while product scope stays with the owner.

## Requirements

### Requirement: Plan content may delegate to the Lead role
Plan content SHALL accept an optional `delegate` with the switches `deliveryDecisions`, `operationalRevisions`, and `start`. Saving SHALL refuse a `delegate` without a `leadGroup`. A grant SHALL come only from approved revision content and SHALL count only while that revision is the plan's current approved revision when the Lead action commits. Content without a delegation, or with every switch off, SHALL normalize and hash exactly as before.

#### Scenario: Delegation without a Lead role refused
- **WHEN** a draft sets `delegate.start` and names no `leadGroup`
- **THEN** saving is refused naming the missing Lead role, and nothing is written

#### Scenario: Earlier revisions keep their hash
- **WHEN** a revision approved before this change is read again
- **THEN** its content has no delegation and its content hash is unchanged

#### Scenario: An in-review delegation grants nothing
- **WHEN** revision 2 sets `delegate.start` and is in review while approved revision 1 has no delegation
- **THEN** the Lead role cannot start, decide, or publish under it until the human approves revision 2

### Requirement: Owner decisions take precedence over the Lead's
For each revision and target, the effective decision SHALL be the newest owner decision on the target among the revision's own and inherited records, or, when there is none, the newest Lead decision. A target SHALL count as decided when its effective decision exists and is not a `revoke`. No Lead decision SHALL outrank an owner decision, whatever its recency.

#### Scenario: A newer Lead row does not outrank the owner
- **WHEN** revision 4 inherits from revision 3, the owner revoked a condition's resolution on revision 4, and a later Lead resolution of the same condition exists on revision 3
- **THEN** revision 4 reads the condition as unresolved

#### Scenario: Lead decisions supersede each other
- **WHEN** one Lead session resolves a delivery condition and another Lead session later resolves it again, with no owner decision
- **THEN** the later Lead decision is effective

### Requirement: The Lead role decides delivery validation items
When the current approved revision delegates `deliveryDecisions`, a session of its Lead role SHALL be able to answer a delivery question, accept a delivery warning, and resolve a delivery condition of any gate on an `in_review` or the current approved revision of an open plan, each with a rationale. The item's author SHALL NOT be a Lead-group session, and no owner decision on the target SHALL exist on that revision or any revision inheriting from it or inherited by it.

#### Scenario: Lead resolves a factual start condition
- **WHEN** a reviewer's assessment carries the delivery start condition "the base contains the Plan 07 artifacts", and the Lead resolves it citing the base commit
- **THEN** the decision is recorded with the Lead session as its actor, and the next report counts the condition as resolved

#### Scenario: Product item refused
- **WHEN** the Lead answers a mandatory question whose domain is `product`
- **THEN** the call is refused naming the domain, and the question stays unanswered

#### Scenario: Own item refused
- **WHEN** the Lead accepts a delivery warning finding that a session of the Lead group wrote
- **THEN** the call is refused naming the author rule, and nothing is written

#### Scenario: Owner decision on an inheriting revision
- **WHEN** revision 4 inherits from approved revision 3, the Lead resolved a condition on revision 3, the owner revoked it on revision 4, and the Lead resolves it again on revision 3 under a new command id
- **THEN** the call is refused naming the owner's decision, nothing is written, and revision 4 still reads the condition as unresolved

#### Scenario: No delegation
- **WHEN** a session of the Lead role decides a delivery item while the current approved revision does not delegate `deliveryDecisions`
- **THEN** the call is refused naming the missing delegation

#### Scenario: Delegation withdrawn before commit
- **WHEN** the human approves a revision without `deliveryDecisions` after a Lead decision call began and before it commits
- **THEN** the call is refused naming the missing delegation, and nothing is written

#### Scenario: Owner kinds stay with the owner
- **WHEN** the Lead records an alignment exception, an exploration authorization, or a revoke
- **THEN** the call is refused, and nothing is written

### Requirement: Lead commands replay by command id
Each Lead decision, publication, and Start SHALL carry a command id, and its compared payload SHALL include the acting session and, for a publication, the rationale. A resend with the same id and payload SHALL return the recorded outcome, writing nothing, before any authority or state check. The same id with another payload, or from another actor, SHALL be refused naming the first differing field.

#### Scenario: A lost decision reply after the owner revoked
- **WHEN** the Lead's decision succeeds, its reply is lost, the owner revokes it, and the Lead resends it unchanged
- **THEN** the recorded decision is returned, no row is written, and the target reads as revoked

#### Scenario: Another session reuses the id
- **WHEN** a second Lead session resends a Lead decision's command id with the same payload
- **THEN** it is refused naming `actor`, and nothing is written

### Requirement: A delegating plan's Lead group does not assess alignment
While the current approved revision carries any `delegate` switch, an alignment assessment from a session of its Lead group SHALL be refused, writing nothing, so no grant lets the Lead replace the assessment whose conditions it acts on. Questions and warning findings from the Lead group SHALL stay allowed.

#### Scenario: Lead cannot erase a condition
- **WHEN** a reviewer's newest assessment carries a product start condition and the Lead records an `aligned` assessment
- **THEN** the assessment is refused, and the condition stays carried and unresolved

#### Scenario: Start delegated alone
- **WHEN** the approved revision delegates only `start`, a reviewer's start condition is unresolved, and the Lead records an `aligned` assessment and then starts
- **THEN** the assessment is refused, and Start is refused as `start-conditions-resolved`

#### Scenario: Operational publication delegated alone
- **WHEN** the approved revision delegates only `operationalRevisions` and the Lead records an `aligned` assessment on an inheriting revision
- **THEN** the assessment is refused, and the inheriting revision's report keeps the inherited condition

#### Scenario: Lead still raises questions
- **WHEN** the Lead adds a mandatory product question to a delegating plan's revision
- **THEN** the question is recorded and blocks readiness until the owner answers it

### Requirement: Operational revisions inherit the approved revision's judgements
A submitted revision SHALL inherit from the current approved revision when that revision delegates `operationalRevisions`, the strategy pins are equal, and the content differs only in roles and profiles, implementing and review groups, change guidance, added `dependsOn` edges, and added extra checks. Inheritance SHALL be recorded at submission. Readiness SHALL read the revision's and every inherited revision's records as one list ordered by creation time, then insertion.

#### Scenario: Roles fix inherits
- **WHEN** revision 4 differs from approved revision 3 only in its roles' profiles, under the same pin, and revision 3 delegates `operationalRevisions`
- **THEN** revision 4 records that it inherits from revision 3, and its report counts revision 3's alignment assessment and decisions

#### Scenario: A goal edit does not inherit
- **WHEN** revision 4 also edits the goal
- **THEN** revision 4 inherits nothing and needs its own assessments

#### Scenario: A removed check does not inherit
- **WHEN** revision 4 removes an extra check that revision 3 has
- **THEN** revision 4 inherits nothing

#### Scenario: Equal timestamps across the chain
- **WHEN** revision 3's assessment and a later-inserted assessment on revision 4 share one creation time
- **THEN** validation, the validation detail, and the live carried conditions all treat revision 4's assessment as effective

#### Scenario: Inherited acceptance condition holds landing
- **WHEN** an execution of revision 4 runs and an unresolved acceptance condition of revision 3's effective assessment is inherited
- **THEN** landing and supervision hold the change on that condition until it is resolved

### Requirement: The Lead role publishes operational revisions
When the current approved revision delegates `operationalRevisions`, a session of its Lead role SHALL be able to approve an `in_review` revision that inherits from it, naming the revision, its content hash, a rationale, and a command id, under every approval precondition. The grant SHALL come from the revision it inherits from, which SHALL be current at commit. The event SHALL record the agent actor and the rationale. Any other revision SHALL be refused, naming why.

#### Scenario: Lead publishes a roles fix
- **WHEN** the Lead publishes revision 4, which inherits from approved revision 3, and revision 4's report is current and ready
- **THEN** revision 4 is approved, revision 3 is superseded, and the event names the Lead session and the rationale

#### Scenario: Non-operational revision refused
- **WHEN** the Lead publishes a revision that inherits nothing
- **THEN** the call is refused, naming each non-operational field, and the revision stays `in_review`

#### Scenario: Preconditions still apply
- **WHEN** the Lead publishes an inheriting revision whose report is out of date
- **THEN** the call is refused as `validation-current`, and nothing is written

#### Scenario: A lost publication reply replays
- **WHEN** the Lead's publication of revision 4 succeeds, its reply is lost, and the Lead resends it unchanged while revision 4 is current
- **THEN** the recorded approval event is returned and no second event exists

#### Scenario: Base superseded before commit
- **WHEN** the human approves another revision after the Lead's publication began and before it commits
- **THEN** the publication is refused as `approved-revision-unchanged`, and nothing is written

### Requirement: The Lead role starts the approved revision
When the current approved revision delegates `start`, a session of its Lead role SHALL be able to start that revision with the human's Start inputs, under every Start precondition. The grant SHALL be read from the requested revision, which SHALL be current at commit. The `execution-started` event SHALL record the agent actor. Stop, Retry, Apply, holds, pause, and promotion SHALL stay human-only.

#### Scenario: Lead starts
- **WHEN** the Lead starts approved revision 4 of a plan that delegates `start`, and every precondition passes
- **THEN** an execution exists and its started event names the Lead session

#### Scenario: Refusal names every precondition
- **WHEN** the Lead starts while `roles-routable` and `validation-current` fail
- **THEN** the call is refused naming both, and no execution exists

#### Scenario: Another group cannot start
- **WHEN** a session of `senior-devs` starts a plan whose Lead role is `lead`
- **THEN** the call is refused, and no execution exists

#### Scenario: Grant bound to the started revision
- **WHEN** approved revision 3 delegates `start`, revision 4 does not, and the Lead starts revision 4 while the human approves it during the call
- **THEN** the call is refused naming the missing delegation, and no execution or event exists

### Requirement: The owner sees and revokes what the Lead did
Lead decisions, Lead publications, and Lead Starts SHALL name the acting session wherever they are shown. The morning summary SHALL list the Lead's plan actions in its window, each linked to its plan. The Plans view SHALL offer the owner **Revoke** on any effective decision that is not a revoke. The owner SHALL be able to decide on a superseded revision a running execution reads when its content delegates or its view holds a Lead decision.

#### Scenario: Lead action in the summary
- **WHEN** the Lead resolved a condition and started the plan within the summary window
- **THEN** the morning summary lists both, naming the Lead session and linking to the plan

#### Scenario: Owner revokes a Lead resolution
- **WHEN** the owner revokes the Lead's resolution of an acceptance condition
- **THEN** the condition reads unresolved again, and a change waiting on it stays held

#### Scenario: Revoke on a running revision the Lead superseded
- **WHEN** an execution of revision 3 runs, the Lead resolved its acceptance condition on revision 3 and then published inheriting revision 4, and the owner revokes that resolution on revision 3
- **THEN** the revoke is recorded, and revision 3's change is held on the condition without Apply

#### Scenario: A plan that never delegated keeps the standing guard
- **WHEN** no revision delegates, an execution of revision 3 runs with an unresolved acceptance condition, the human approves revision 4, and the owner resolves that condition on revision 3
- **THEN** the decision is refused, nothing is written, and revision 3's change stays held

### Requirement: The Lead asks the owner about product scope
The system prompt's plan note SHALL tell the Lead role what its delegation allows. It SHALL tell agents to tag each question, finding, and condition `product` or `delivery` honestly. It SHALL tell the Lead to ask product questions that block its plan with `decision_ask`, which reaches the owner.

#### Scenario: Plan note states the delegation
- **WHEN** a session of a delegating plan's Lead role reads its plan note
- **THEN** the note names its decide, publish, and start rights and says product items go to the owner
