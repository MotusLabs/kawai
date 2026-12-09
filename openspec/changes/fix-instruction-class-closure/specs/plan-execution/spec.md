# Spec Delta

## ADDED Requirements

### Requirement: A fix handoff asks for each listed finding to be closed as a class
A fix handoff with blocking findings SHALL limit the fix to the listed ids and SHALL ask, for each, that the fix names the violated invariant and commits a reproducer as a test — the finding's reproduction when carried, else one derived from its evidence — with variants and boundaries of the same class. It SHALL keep the dispute route. Its generated sentences SHALL NOT ask for minimal changes. A fix handoff without blocking findings SHALL carry none of this text.

#### Scenario: The handoff asks for the class, within the listed ids
- **WHEN** a round fails with F1 and F4 blocking
- **THEN** the fix handoff says to fix only the listed ids, to name the invariant each violates, and to commit each finding's reproducer as a test — the reviewer's reproduction when the finding carries one, else one derived from its evidence — with variants and boundaries of its class

#### Scenario: The handoff no longer asks for minimal changes
- **WHEN** a round fails with a blocking finding
- **THEN** the sentences the handoff generates do not contain the words "minimal changes", and the rendered findings keep their existing content

#### Scenario: Evidence quoting the dropped words still renders
- **WHEN** a blocking finding's evidence says "The minimal changes in this commit leave the other path broken."
- **THEN** the findings block renders that evidence verbatim while the handoff's generated sentences still contain no "minimal changes"

#### Scenario: The dispute route stays
- **WHEN** a round fails with a blocking finding
- **THEN** the fix handoff says a finding the implementer can refute with evidence is disputed with `task_dispute_findings` instead of fixed

#### Scenario: A finding without a reproduction asks for a derived reproducer
- **WHEN** a blocking finding carries evidence and impact but no reproduction field
- **THEN** the fix handoff asks the writer to derive a reproducer from the finding's evidence, and the findings block renders the finding without a repro entry, as before

#### Scenario: A CI-only failure carries no findings text
- **WHEN** a round fails on a check and no finding blocks
- **THEN** the fix handoff names the check and carries neither the scope limit nor the class request
