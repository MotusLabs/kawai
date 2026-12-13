# Spec Delta

## MODIFIED Requirements

### Requirement: The input hash covers every input the checks read
A report's input hash SHALL cover the revision and its content hash, the strategy impact state, each change's resolution status, artifact digests, root OpenSpec config, and touched base specs, the named groups' definitions, the known profile ids, other open plans' claims on its changes and branch, the OpenSpec adapter version and capabilities, the checks version, and the assessment and decision ids it reads, inherited ones included. Baseline commits and change locations SHALL be evidence only.

#### Scenario: An artifact edit changes the hash
- **WHEN** a change's `design.md` is edited after a report
- **THEN** the inputs recomputed now differ from that report's in that change's artifacts

#### Scenario: An unrelated merge leaves the report current
- **WHEN** a merge to the main checkout touches no artifact or base spec the report read
- **THEN** the report's input hash still equals the current inputs

#### Scenario: A moved proposal with unchanged content stays current
- **WHEN** a change's canonical copy moves from its convention worktree to the main checkout with identical content
- **THEN** the report stays current and the new location appears only as evidence in the next report

#### Scenario: A decision on an inherited revision
- **WHEN** revision 4 inherits from approved revision 3, revision 4's report is current, and the owner then records a decision on revision 3
- **THEN** revision 4's report is out of date, naming assessments or decisions

### Requirement: Agents raise questions and findings; only the owner answers or accepts
Any team agent SHALL be able to add mandatory or optional questions and warning findings to an `in_review` or `approved` revision, each with a domain, `product` or `delivery`; a missing domain SHALL read as `product`. Only the human SHALL answer questions and accept warnings, except a delegated Lead role on delivery items, each with a rationale. Records and decisions SHALL be append-only; a later decision on a target SHALL supersede the earlier under owner precedence, and both stay readable.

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
Each decision SHALL carry a command id and record its actor kind and session. A resend with the same id and payload SHALL return the recorded decision, and the same id with a different payload or actor SHALL be refused naming the first differing field. A decision SHALL target a question, a warning the newest report raised, a condition, or an assessment, of the same revision or one it inherits from; a `revoke` SHALL target a decided target. Text over its limit SHALL be refused, never cut.

#### Scenario: Resend replays
- **WHEN** the owner's accept-warning command is resent with the same command id and payload
- **THEN** the recorded decision is returned and no second decision is written

#### Scenario: Same id, different payload
- **WHEN** the same command id arrives with a different rationale
- **THEN** it is refused naming `text`

#### Scenario: Same id, another actor
- **WHEN** the Lead sends a decision under the command id of an owner decision, with the owner's payload
- **THEN** it is refused naming `actor` and nothing is written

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
A report SHALL be ready exactly when it has no errors, every mandatory question is answered, every warning is accepted, and its alignment passes or is unassessed. A target SHALL count as decided only when its effective decision (the newest owner decision, else the newest Lead one) is not a `revoke`. Readiness SHALL be a pure function of the report's records, inherited ones included. An assessment or decision recorded after a report SHALL make that report out of date and never change it.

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

#### Scenario: A Lead decision after an owner revoke
- **WHEN** the owner revoked a target and a newer Lead decision on it is read from an inherited revision
- **THEN** the target counts as not decided

### Requirement: Dry runs validate a draft without storing anything
An agent SHALL be able to validate a draft of its team's plan as a dry run. A dry run SHALL compute the checks as if the draft were submitted, reading the records validating that submission would read: a deduplicated standing revision's own and inherited records, or else the predicted base's. It SHALL be returned only, never stored, and SHALL satisfy no gate.

#### Scenario: Draft dry run
- **WHEN** an agent validates its draft
- **THEN** it receives the findings and relations, marked as a dry run, and no report is stored

#### Scenario: Dry run does not satisfy approval
- **WHEN** a draft's dry run is clean and the human approves the revision submitted from it without validating it
- **THEN** approval is refused as `validation-current`

#### Scenario: Dry run of an operational draft
- **WHEN** approved revision 3 delegates `operationalRevisions` and has an `aligned` assessment, and an agent dry-runs a draft that changes only role profiles under the same pin
- **THEN** the dry run's alignment passes, as the validation of the revision submitted from that draft does, and no revision, report, or event is stored

#### Scenario: Dry run of a deduplicated draft
- **WHEN** a draft's hash equals a standing revision that carries an unanswered mandatory question
- **THEN** the dry run is not ready and names that question, as validating that revision does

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

### Requirement: The owner resolves conditions of every gate from the view
With or without a report, the Validation section SHALL list the effective assessment's `start` and `acceptance` conditions (the newest alignment assessment if aligned-with-conditions), offering Resolve condition on each unresolved one with a required rationale, and showing a resolved one's rationale. In the report's alignment list, `ready` conditions keep their control, and an uncarried `start` or `acceptance` condition SHALL say why, show any recorded rationale, and offer no control.

#### Scenario: Two start conditions on an approved revision
- **WHEN** an approved revision has a Ready report and its effective assessment carries two unresolved `start` conditions
- **THEN** the Validation section offers Resolve condition on each, and the Start dialog lists `start-conditions-resolved` quoting both, with Start disabled

#### Scenario: Resolving one start condition
- **WHEN** the owner resolves one of the two `start` conditions with a rationale and reloads the page
- **THEN** that condition shows resolved with the rationale and a Validate again hint, the standing is Out of date naming assessments or decisions, the other condition still offers Resolve condition, and the Start dialog lists `validation-current` and `start-conditions-resolved` still quoting both, with Start disabled

#### Scenario: Start after revalidation
- **WHEN** the owner validates again after resolving one of two `start` conditions
- **THEN** the Start dialog no longer lists `validation-current` and lists `start-conditions-resolved` quoting only the other condition

#### Scenario: Every start condition resolved
- **WHEN** the owner resolves the second `start` condition and validates again
- **THEN** the Start dialog lists neither `validation-current` nor `start-conditions-resolved`

#### Scenario: A start condition resolved before any report
- **WHEN** a standing revision has no report and the owner resolves a `start` condition of its effective assessment
- **THEN** the Validation section shows that condition resolved with the rationale and a Validate before Start hint

#### Scenario: Acceptance condition releases a held change
- **WHEN** a running change waits on an unresolved `acceptance` condition and the owner resolves it from the Validation section
- **THEN** the change no longer names a condition wait and its Resolve condition attention item clears, with no new report

#### Scenario: An older assessment's conditions are not carried
- **WHEN** the revision has a report, an older alignment assessment carries a `start` or `acceptance` condition, and a newer alignment assessment exists
- **THEN** in the report's alignment list that older condition offers no Resolve condition control and says a newer assessment replaces it, showing its rationale if it was resolved, while its unresolved `ready` conditions still offer the control

#### Scenario: A newest assessment that carries no conditions
- **WHEN** the revision has a report and the newest alignment assessment is `aligned` and holds a `start` condition
- **THEN** in the report's alignment list that condition offers no Resolve condition control and says an `aligned` assessment carries no conditions, never that a newer assessment replaces it, showing its rationale if it was resolved

#### Scenario: A resolved condition becomes historical
- **WHEN** the revision has a report, the owner has resolved a carried `start` condition, and a newer alignment assessment is then recorded
- **THEN** the condition leaves the Start and acceptance conditions list, and its row in the report's alignment list says a newer assessment replaces it and still shows the owner's rationale, with no control and no hint

#### Scenario: Agents cannot resolve a start or acceptance condition
- **WHEN** an agent caller other than a delegating plan's Lead role resolving a delivery condition records a `resolve-condition` decision on a `start` condition, or on an `acceptance` condition
- **THEN** each is refused as owner-only and no decision is recorded

#### Scenario: A delegated Lead resolves a delivery start condition
- **WHEN** the current approved revision delegates `deliveryDecisions` and a session of its Lead role resolves a reviewer's delivery `start` condition with a rationale
- **THEN** the decision is recorded with the Lead session as its actor, and the condition shows resolved with the Lead session as its decider
