# Spec Delta

## MODIFIED Requirements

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
