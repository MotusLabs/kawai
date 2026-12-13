# Spec Delta

## MODIFIED Requirements

### Requirement: Agents raise questions and findings; only the owner answers or accepts
Any team agent SHALL be able to add mandatory or optional questions and warning findings to an `in_review` or `approved` revision, each with a domain, `product` or `delivery`; a missing domain SHALL read as `product`. Only the human SHALL answer questions and accept warnings, except a Lead role deciding delivery items under delegation, each with a rationale. Records and decisions SHALL be append-only; a later decision on the same target SHALL supersede the earlier, and both SHALL stay readable.

#### Scenario: Mandatory question blocks Ready
- **WHEN** an agent adds a mandatory question about an ambiguous migration strategy across ten changes
- **THEN** reports of that revision are not ready until the owner answers it, and the answer is retained with the revision

#### Scenario: Agents cannot decide
- **WHEN** an agent outside a delegating plan's Lead role calls the decision tool
- **THEN** it is refused, and no agent tool records an exception, an exploration authorization, or a revoke

#### Scenario: Acceptance needs a rationale
- **WHEN** the owner accepts a warning with an empty rationale
- **THEN** the decision is refused and nothing is written

#### Scenario: Missing domain reads as product
- **WHEN** an agent adds a question without a domain
- **THEN** the question is stored and shown as a `product` question

### Requirement: Owner decisions are idempotent and targeted
Each decision SHALL carry a command id and record its actor kind and session. A resend with the same id and payload SHALL return the recorded decision, and the same id with a different payload SHALL be refused naming the first differing field. A decision SHALL target a question, a warning the newest report raised, a condition, an assessment, or for `revoke` any decided target, of the same revision or a revision it inherits from. Text over its limit SHALL be refused, never cut.

#### Scenario: Resend replays
- **WHEN** the owner's accept-warning command is resent with the same command id and payload
- **THEN** the recorded decision is returned and no second decision is written

#### Scenario: Same id, different payload
- **WHEN** the same command id arrives with a different rationale
- **THEN** it is refused naming `text`

#### Scenario: Unknown warning
- **WHEN** the owner accepts a warning key that the revision's newest report does not raise
- **THEN** the decision is refused and nothing is written

#### Scenario: Inherited target
- **WHEN** revision 4 inherits from revision 3 and the owner resolves, on revision 4, a condition of revision 3's assessment
- **THEN** the decision is recorded on revision 4 and counts for revision 4's readiness

#### Scenario: Revoke needs a decided target
- **WHEN** the owner revokes a target that has no current decision
- **THEN** the revoke is refused and nothing is written

### Requirement: Readiness is derived from the report
A report SHALL be ready exactly when it has no errors, every mandatory question is answered, every warning is accepted, and its alignment passes or is unassessed. A target SHALL count as decided only when its newest decision is not a `revoke`. Readiness SHALL be a pure function of what the report holds, including inherited records. An assessment or decision recorded after a report SHALL make that report out of date and never change it.

#### Scenario: Everything resolved
- **WHEN** a report has no errors, its mandatory questions are answered, its warnings are accepted, and its alignment passes
- **THEN** the report is ready

#### Scenario: Decision after the report
- **WHEN** the owner accepts the last open warning after a report was stored
- **THEN** that report stays unchanged and out of date, and the next validation produces a ready report

#### Scenario: Revoked acceptance
- **WHEN** the owner revokes the acceptance of a warning and the revision is validated again
- **THEN** the new report lists that warning as unaccepted and is not ready

#### Scenario: A decision after a revoke counts again
- **WHEN** the owner revokes an answer and later answers the question again
- **THEN** the question counts as answered

### Requirement: Agent validation tools
The `kawai-team` server SHALL add `plan_validate`, `plan_validation_get`, `plan_assess`, and `plan_validation_decide`, allowed without approval cards and bound to the calling session's identity. Another team's plans SHALL read as not found. The system prompt's plan note SHALL state that validation never approves and that only the owner decides, apart from a Lead role's delegated delivery decisions.

#### Scenario: Another team's plan
- **WHEN** an agent validates a plan id of another team
- **THEN** it is refused as not found and nothing is written

#### Scenario: Validation is not approval
- **WHEN** an agent's validation returns a ready report
- **THEN** the revision stays `in_review` until the human approves it, or the Lead role publishes it as an operational revision

#### Scenario: Decision tool on another team's plan
- **WHEN** an agent calls `plan_validation_decide` with another team's plan id
- **THEN** it is refused as not found and nothing is written
