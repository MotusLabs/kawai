# Spec Delta

## ADDED Requirements

### Requirement: A fix handoff asks for each listed finding to be closed as a class
A fix handoff that lists blocking findings SHALL limit the fix to the listed ids and SHALL ask, for each, that the fix names the violated invariant and commits the finding's reproduction together with variants and boundaries of the same class as tests. It SHALL keep the dispute route for a finding the implementer can refute. It SHALL NOT ask for minimal changes. A fix handoff without blocking findings SHALL carry none of this text.

#### Scenario: The handoff asks for the class, within the listed ids
- **WHEN** a round fails with F1 and F4 blocking
- **THEN** the fix handoff says to fix only the listed ids, to name the invariant each violates, and to commit each reproduction with variants and boundaries of its class as tests

#### Scenario: The handoff no longer asks for minimal changes
- **WHEN** a round fails with a blocking finding
- **THEN** the fix handoff does not contain the words "minimal changes"

#### Scenario: The dispute route stays
- **WHEN** a round fails with a blocking finding
- **THEN** the fix handoff says a finding the implementer can refute with evidence is disputed with `task_dispute_findings` instead of fixed

#### Scenario: A CI-only failure carries no findings text
- **WHEN** a round fails on a check and no finding blocks
- **THEN** the fix handoff names the check and carries neither the scope limit nor the class request
