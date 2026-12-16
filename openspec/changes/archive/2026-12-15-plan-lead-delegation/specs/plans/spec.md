# Spec Delta

## MODIFIED Requirements

### Requirement: A plan is a durable, team-scoped record
A plan SHALL be a kawai-owned record of one team holding its title, creator, lifecycle (`open`, `completed`, or `cancelled`), and current approved revision; the human is every plan's owner and approver, and a delegating plan's Lead role may also approve operational revisions. Plans, revisions, drafts, and events SHALL persist across restart and SHALL remain when the sessions that created or drafted them are archived or killed. A repository file describing a plan SHALL NOT be read as the record.

#### Scenario: Creator killed
- **WHEN** the agent session that created a plan is killed
- **THEN** the plan, its revisions, drafts, and events remain, and the human can still approve and close it

#### Scenario: Restart keeps the plan
- **WHEN** the server restarts with an open plan holding an approved revision and a draft
- **THEN** the same plan, revision numbers, hashes, draft, and events are read back

#### Scenario: Repository file is not the record
- **WHEN** the repository contains a file describing a plan
- **THEN** the Plans view and agent tools read only the kawai-owned record, and the file changes neither

### Requirement: Agents read and propose plans
Every team agent SHALL be able to list and read its team's plans and to save and submit drafts. Creating a plan SHALL require the agent's group file to set `canCreatePlans: true`, a strict boolean that defaults to false; an invalid value rejects the file. No agent tool SHALL withdraw, complete, cancel, or reopen a plan, and only `plan_publish_operational` SHALL approve, for a delegating plan's Lead role. The system prompt's plan note SHALL state these rights.

#### Scenario: Group without the right cannot create
- **WHEN** an agent whose group file does not set `canCreatePlans: true` calls `plan_create`
- **THEN** the call is refused naming the missing right, and no plan is created

#### Scenario: No approving tool exists
- **WHEN** an agent lists its `kawai-team` tools
- **THEN** it finds plan list, read, create, save-draft, submit, and operational-publication tools, and none that withdraws or closes a plan or approves any other revision

#### Scenario: Other team's plan is not found
- **WHEN** an agent reads a plan id that belongs to another team
- **THEN** the tool answers not found and reveals nothing about that plan
