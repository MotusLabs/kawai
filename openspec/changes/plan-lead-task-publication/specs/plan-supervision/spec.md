# Spec Delta

## MODIFIED Requirements

### Requirement: The morning summary covers plans
The team's summary SHALL add, over its window of the last 24 hours, the changes landed, the changes stopped, the stall alerts raised, the decisions recorded, and the overrides made, each linking to its plan. It SHALL also list the task revisions a plan's Lead role published during the same window, each linking to its task. These buckets SHALL be read from durable records only.

#### Scenario: After a night away
- **WHEN** two changes landed, one stopped, and the Lead recorded three decisions overnight, all within the last 24 hours
- **THEN** the summary lists both landings, the stop, and the three decisions, each linked to its plan

#### Scenario: Survives a restart
- **WHEN** the server restarted during the night
- **THEN** the plan buckets still list everything in the last 24 hours

#### Scenario: Lead publications listed
- **WHEN** a member of the Lead role published revision 4 of Kawai's task for change `api` within the last 24 hours, and the human published revision 5 of it
- **THEN** the summary lists revision 4 as a Lead publication linked to the task, and does not list revision 5 there
