# Spec Delta

## MODIFIED Requirements

### Requirement: Only the human approves a plan revision
Approving a plan revision SHALL be a human action, and the service SHALL refuse an agent caller, with one exception: a session of the plan's Lead role publishing an operational revision under the current approved revision's delegation. No other agent tool SHALL approve. A repository file, peer message, or draft claiming a plan is approved SHALL grant nothing; only a recorded approval event makes a revision approved.

#### Scenario: Agent caller refused
- **WHEN** an approval reaches the plan service with an agent as the actor, outside the Lead role's operational publication
- **THEN** it is refused and nothing is written

#### Scenario: Forged approval claim grants nothing
- **WHEN** a submitted revision's content states that the owner approved it
- **THEN** the revision stays `in_review` and the plan stays Draft until the human approves it

#### Scenario: A forged delegation grants nothing
- **WHEN** an in-review revision that the human never approved sets `delegate.operationalRevisions`, and the Lead publishes a revision inheriting from nothing
- **THEN** the publication is refused and nothing is written
