# Spec Delta

## MODIFIED Requirements

### Requirement: Only the creator or the human amends direction
The task owner and the human SHALL retain the right to amend direction and acceptance criteria. Unowned tasks SHALL keep existing human and Kawai rights and allow ordinary Lead amendments under `task-revision-publication`. A change SHALL become a new numbered revision only when published; the human's saved drafts are not revisions. Earlier revisions SHALL remain viewable. Other agents' attempts SHALL be refused with an error suggesting a journal note or a message to the owner.

#### Scenario: Creator amends
- **WHEN** the creating team lead amends the direction
- **THEN** the task shows the new direction as revision 2 and revision 1 remains viewable

#### Scenario: Contributor cannot amend
- **WHEN** a dev agent tries to amend a task it did not create
- **THEN** the tool returns an error and the direction is unchanged

#### Scenario: Human draft is not a revision
- **WHEN** the human saves a draft of a new direction without publishing it
- **THEN** the task still shows revision 1 as its direction

#### Scenario: New owner amends, former owner cannot
- **WHEN** ownership of `A`'s task moved to `B`, and then both try to amend it
- **THEN** `B`'s amendment becomes the next revision and `A`'s is refused naming `B` as the owner

#### Scenario: Lead role amends Kawai's plan task
- **WHEN** a member of plan `P`'s Lead role amends the direction of the task Kawai created for change `api` of `P`, with a rationale
- **THEN** the task shows the new direction as its next revision, authored by that member

#### Scenario: Lead role cannot amend the human's task
- **WHEN** a member of plan `P`'s Lead role amends a task the human created and linked to change `api` of `P`
- **THEN** the tool returns an error and the direction is unchanged
