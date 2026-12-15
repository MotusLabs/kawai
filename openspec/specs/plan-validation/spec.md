# plan-validation Specification

## Purpose
Makes validating a plan revision produce an immutable report over pinned inputs: technical checks, typed relations from spec deltas, questions, warnings, and readiness. Plan approval requires a current, ready report. Only the owner answers, accepts, or decides, and validation writes nothing beyond its own records.

## Requirements

### Requirement: Validating a plan revision produces an immutable report
The human and any team agent SHALL be able to validate an `in_review` or `approved` revision of an open plan of their team. Validation SHALL store an immutable report with its inputs, input hash, findings, relations, alignment state, the ids of the assessments and decisions it read, and its readiness. Validating unchanged inputs again SHALL return the newest report and write nothing. Concurrent requests for one revision SHALL share one run.

#### Scenario: Unchanged inputs write nothing
- **WHEN** a revision is validated twice and nothing it reads changed in between
- **THEN** the second request returns the first report and no report row is added

#### Scenario: Superseded revision refused
- **WHEN** validation is requested for a revision that is `superseded` or `withdrawn`
- **THEN** it is refused naming the revision's status and nothing is written

#### Scenario: Concurrent requests share one run
- **WHEN** the human and an agent request validation of the same revision at the same time
- **THEN** one run executes and both receive its report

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

### Requirement: Missing adapter operations block their checks
Validation SHALL check that the OpenSpec CLI is available at a supported version with the operations validation uses. When it is not, every check that needs the CLI SHALL report an error and SHALL never report success. A CLI call that fails, times out, or returns an unknown shape SHALL be an error for that change.

#### Scenario: CLI missing
- **WHEN** the OpenSpec CLI cannot be found
- **THEN** `adapter-available`, `openspec-valid`, and `relations` each report an error and the report is not ready

#### Scenario: CLI call times out
- **WHEN** strict validation of one change exceeds its timeout
- **THEN** that change has an `openspec-valid` error and the other changes are still checked

### Requirement: Every named change is registered and strictly valid
Each change of the plan SHALL be registered in the main worktree's OpenSpec root and unarchived. A missing change, an archived one, or one present only in another worktree SHALL be an error naming where it was found. Each registered change SHALL pass `openspec validate --strict` in its canonical root, and the CLI's issues SHALL be attached to the error.

#### Scenario: Proposal only in a worktree
- **WHEN** a plan names a change that exists only in a proposal worktree
- **THEN** `change-registered` reports an error naming that worktree

#### Scenario: Strict validation fails
- **WHEN** a registered change fails `openspec validate --strict`
- **THEN** `openspec-valid` reports an error carrying the CLI's issues for that change

#### Scenario: Archived change
- **WHEN** a plan names a change that was archived
- **THEN** `change-registered` reports an error naming the archive directory

### Requirement: Conflicting changes prevent Ready unless ordered
Validation SHALL derive typed relations from the changes' spec deltas. Two changes touching the same requirement of a capability SHALL be a conflict error unless `dependsOn` orders one before the other, transitively. Unordered pairs of changes touching one capability without a shared requirement SHALL raise one overlap warning for that capability, naming every change in such a pair. Ordered pairs SHALL be recorded as serialized. This SHALL hold without any dependency cycle.

#### Scenario: Acyclic plan with conflicting schema changes
- **WHEN** two changes with no `dependsOn` path between them both modify the same requirement
- **THEN** the report has a conflict error naming both changes and the requirement, and it is not ready

#### Scenario: Agreed serialization resolves the conflict
- **WHEN** a resubmitted revision adds a `dependsOn` edge between those two changes and is validated
- **THEN** the pair is recorded as serialized with its order and no conflict error remains

#### Scenario: Same capability, different requirements
- **WHEN** two unordered changes touch different requirements of one capability
- **THEN** the report has an overlap warning that must be accepted before the report is ready

#### Scenario: Many changes on one capability
- **WHEN** four unordered changes touch different requirements of one capability
- **THEN** the report has one overlap warning for that capability naming all four changes, and one acceptance clears it

#### Scenario: The overlapping set grows
- **WHEN** the owner has accepted a capability's overlap warning and an edit makes another change of the revision touch that capability
- **THEN** the next report raises a new overlap warning naming every overlapping change, which must be accepted before the report is ready

### Requirement: Environment checks cover groups, profiles, branches, and claims
Validation SHALL report an error for a role, change, or review group missing from the team's catalog; a role profile that is not a known profile; and an integration branch that another open plan's `in_review` or `approved` revision lands on. It SHALL warn when a role profile is outside its group's declared profiles and when another open plan names the same change. Capacity SHALL be evidence only and never block.

#### Scenario: Unknown group
- **WHEN** a plan's role names a group the team does not define
- **THEN** `groups-known` reports an error naming the group

#### Scenario: Branch claimed by another plan
- **WHEN** another open plan's approved revision lands on the same integration branch
- **THEN** `branch-free` reports an error naming that plan

#### Scenario: Busy team is not a blocker
- **WHEN** every member of a role group is busy and its profile is cooling
- **THEN** the report records caps, live members, and the cooldown end as evidence and stays ready if nothing else blocks

### Requirement: The strategy impact gate is a validation check
Validation SHALL include the revision's strategy impact gate as a check. A revision whose gate does not pass SHALL have an error naming the gate state, and the strategy impact state SHALL be part of the input identity.

#### Scenario: Decision required
- **WHEN** a revision is pinned to a superseded strategy revision and no disposition is recorded
- **THEN** `strategy-impact` reports an error naming `decision-required`

#### Scenario: Owner continues the plan
- **WHEN** the owner then records `continue` for the plan in the current impact review
- **THEN** the earlier report is out of date and a new validation passes `strategy-impact`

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

### Requirement: Approval requires a current, ready validation report
Plan approval SHALL add the precondition `validation-current`: the revision's newest report exists, is ready, and its input hash equals the inputs recomputed at approval. File-held inputs SHALL be read before the approval transaction and record-held inputs inside it. A refusal SHALL name what is missing, what still blocks, or which inputs changed. Approval SHALL write nothing for validation.

#### Scenario: Not validated
- **WHEN** the human approves a revision that has no report
- **THEN** approval is refused as `validation-current` with "not validated"

#### Scenario: Stale input hash after a ready report
- **WHEN** a change's artifacts are edited after a ready report and the human then approves
- **THEN** approval is refused as `validation-current`, naming that change's artifacts, until a new validation is ready

#### Scenario: Current and ready
- **WHEN** the newest report is ready and its inputs are unchanged
- **THEN** `validation-current` passes and approval proceeds under the other preconditions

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

### Requirement: Validation writes only its own records
Validating, assessing, and deciding SHALL write only validation reports, assessments, and decisions. They SHALL send no mail, create no task, change no plan, revision, or strategy status, and interrupt no agent.

#### Scenario: Validating sends nothing
- **WHEN** a validation stores a blocked report
- **THEN** no team message, task, or plan event is written

#### Scenario: Deciding changes no plan state
- **WHEN** the owner records an exception
- **THEN** the plan's lifecycle and revision statuses are unchanged

### Requirement: The Plans view shows validation standing and controls
For each `in_review` or `approved` revision, the Plans view SHALL show its validation standing (Not validated, Blocked with counts, Ready, or Out of date naming the changed inputs), a Validate control, the report grouped as Product alignment, Intent and implementation strategy, Scope and relations, and Readiness, and the owner's decision and assessment controls. Every control SHALL disable while disconnected.

#### Scenario: Out of date names the change
- **WHEN** a change's tasks file is edited after the newest report
- **THEN** the revision shows Out of date naming that change's artifacts beside Validate

#### Scenario: Approve dialog shows the standing
- **WHEN** the human opens Approve for a revision whose report is blocked
- **THEN** the dialog shows the blocking counts and Validate, and a refusal renders inline

### Requirement: Every named change carries an implementation contract
For each registered, unarchived change of the plan, validation SHALL parse the `## Implementation contract` section of the change's `design.md` and report under Intent and implementation strategy. A missing `design.md`, a missing section, or a section that does not parse SHALL be an error of the `implementation-contract` check naming the change and carrying every parser problem with its line. A change that parses SHALL record its contract hash as evidence.

#### Scenario: Missing section
- **WHEN** a plan names a change whose `design.md` has no Implementation contract section
- **THEN** `implementation-contract` reports an error naming that change, and the revision is not Ready

#### Scenario: Malformed section
- **WHEN** a change's Implementation contract section has a scope glob `/etc/**` and no Verification heading
- **THEN** `implementation-contract` reports one error naming the change and both problems with their lines

#### Scenario: Well-formed section
- **WHEN** every change of the plan has a well-formed Implementation contract section
- **THEN** `implementation-contract` reports no error, and each change's contract hash appears as evidence

#### Scenario: Unregistered change is skipped
- **WHEN** a plan names a change that is not registered
- **THEN** `change-registered` reports its error, and `implementation-contract` reports nothing for that change

### Requirement: Reports from earlier checks are out of date
Adding the `implementation-contract` check SHALL raise the checks version, so a report produced before it SHALL read as Out of date and SHALL NOT satisfy approval or Start until the revision is validated again.

#### Scenario: Earlier report after the upgrade
- **WHEN** an approved revision's newest report was produced before the upgrade
- **THEN** the Plans view shows it Out of date naming the checks version, and Start is refused until a new report is Ready

#### Scenario: A running execution is unaffected
- **WHEN** an execution started before the upgrade provisions a change whose `design.md` has no Implementation contract section
- **THEN** the execution keeps running, and the change's task is created without a contract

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
