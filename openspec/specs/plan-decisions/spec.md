# plan-decisions Specification

## Purpose
Records the questions agents raise while executing a plan and the decisions that settle them, so the owner can review every Lead decision beside the work it affected and override it, with Kawai turning each override into a forward fix that runs through the plan's normal checks.

## Requirements

### Requirement: A plan may name its Lead role
Plan content SHALL accept an optional `leadGroup`, which SHALL be one of the plan's roles. Saving SHALL refuse a lead group missing from the roles. Content without a lead group SHALL normalize and hash exactly as it did before this field existed. When the current approved revision names no lead group, questions and fixes SHALL go to the owner.

#### Scenario: Lead group outside the roles refused
- **WHEN** a draft sets `leadGroup` to `lead` and its roles list only `middle-devs` and `reviewers`
- **THEN** saving is refused naming `lead` as missing from the roles

#### Scenario: Earlier revisions keep their hash
- **WHEN** a revision approved before this change is read again
- **THEN** its content has no lead group and its content hash is unchanged

### Requirement: Agents on plan work ask with decision cards
An agent SHALL be able to ask a question with `decision_ask`, giving the question, the options considered, and context, when its task is linked to a plan, is a plan's fix or correction task, or when it is a member of the plan's Lead role naming the plan. Kawai SHALL record a decision card naming the asker's session, group, and profile, the plan, revision, change, and task, and return the card id. Other callers SHALL be refused naming the rule.

#### Scenario: A dev asks about its change
- **WHEN** the dev holding the task for change `api` asks whether to keep the v1 endpoint, with two options
- **THEN** a card is recorded with the question, both options, the dev's session, group, and profile, the plan, its revision, `api`, and the task, and the tool returns the card id

#### Scenario: An agent without plan work is refused
- **WHEN** an agent whose task is linked to no plan, and that names no plan whose Lead role it belongs to, calls `decision_ask`
- **THEN** the call is refused naming the rule, and no card or mail is written

#### Scenario: Another team's plan is not found
- **WHEN** a Lead-role member names a plan id of another team
- **THEN** the tool answers not found and writes nothing

### Requirement: Questions go to the Lead role, else to the owner
An ordinary card asked by an agent outside the plan's Lead role SHALL be sent as group mail from the asker to the Lead role's group, tagged `decision-question` and naming the card. A card asked by a Lead-role member, or on a plan with no Lead role, SHALL be addressed to the owner as an attention item, and no mail SHALL be sent. An ask that names a publication handoff SHALL be refused when this routing would address it to the Lead.

#### Scenario: A dev's question reaches the Lead
- **WHEN** a dev asks on a plan whose Lead role is `lead`
- **THEN** one message from the dev to group `lead`, tagged `decision-question`, names the card, its question, and its options

#### Scenario: The Lead's question reaches the owner
- **WHEN** a member of `lead` asks on its plan
- **THEN** the card is addressed to the owner, shows in the attention queue as needing the human, and no mail is sent

#### Scenario: No Lead role
- **WHEN** a dev asks on a plan whose approved revision names no lead group
- **THEN** the card is addressed to the owner and no mail is sent

#### Scenario: A handoff ask cannot redirect a Lead question
- **WHEN** a requester supplies a handoff id whose target plan currently names a Lead group different from the requester's group
- **THEN** the ask is refused and no card, binding or question mail is recorded

### Requirement: The Lead decides cards with a recorded rationale
A member of the group a card is addressed to SHALL decide it with `decision_record`, giving a choice (one of the options, or new text), a required rationale, and optionally the affected tasks. Kawai SHALL record the decision with the decider's session, group, and profile, and deliver it as the decider's reply in the question's thread.

#### Scenario: The Lead answers a dev
- **WHEN** a member of `lead` records option 2 for the dev's card, with a rationale
- **THEN** the card shows the decision with that member's session, group, and profile, and the dev receives the answer as a reply in the question's thread

#### Scenario: A decision without a rationale is refused
- **WHEN** a member of `lead` records a choice with an empty rationale
- **THEN** the call is refused asking for a rationale, and nothing is written

#### Scenario: A member of another group cannot decide
- **WHEN** a reviewer calls `decision_record` on a card addressed to `lead`
- **THEN** the call is refused naming the addressed group, and nothing is written

### Requirement: A card takes one first decision
A card SHALL take only one first decision, from the Lead or the owner. A repeat `decision_record` by the same caller with the same choice SHALL return the recorded decision. Any other attempt to decide a decided card SHALL be refused naming its decider, and only an owner override SHALL replace a decision.

#### Scenario: Retry after a lost result
- **WHEN** the Lead records a decision, loses the tool result, and records the same choice again
- **THEN** the second call returns the first decision, and one decision and one reply exist

#### Scenario: The owner answered first
- **WHEN** the Lead records a decision on a card the owner has already answered
- **THEN** the call is refused naming the owner's decision, and no reply is sent

### Requirement: The Lead records its own calls
A Lead-role member SHALL record a decision it made without a question by calling `decision_record` with the plan, the question it settled, the options considered, the choice, and the rationale. Kawai SHALL record a decided card with that member as both asker and decider. A caller outside the Lead role SHALL be refused.

#### Scenario: An own call becomes a card
- **WHEN** a member of `lead` records that change `ui` keeps the legacy theme, with two options considered and a rationale
- **THEN** the plan shows a decided card for that call with the member as asker and decider

#### Scenario: A dev cannot record an own call
- **WHEN** a dev outside `lead` calls `decision_record` without a card
- **THEN** the call is refused naming the Lead role, and nothing is written

### Requirement: The owner answers open cards
The human SHALL answer any open card from the Plans view under a command id, with a choice and an optional rationale. Kawai SHALL send the answer to the asker as direct mail from the human, on the card's task (task-less for a bound publication card), tagged `decision-answer`, and SHALL cancel the question mail while it is still queued or awaiting a request. A replay with the same payload SHALL return the recorded answer, and a different payload SHALL be refused naming the field.

#### Scenario: The owner answers before the Lead
- **WHEN** the owner answers a card whose question mail is still queued for `lead`
- **THEN** the question mail is cancelled, the asker receives the owner's answer, and the card shows the owner as decider

#### Scenario: Answer replayed
- **WHEN** an answer is resent with the same command id and payload after its result was lost
- **THEN** the recorded answer is returned, and no second decision or mail exists

#### Scenario: No agent answers for the owner
- **WHEN** an agent lists its `kawai-team` tools
- **THEN** none answers a card as the owner or overrides a decision

#### Scenario: Answering a bound card publishes nothing
- **WHEN** the human answers a bound card with ordinary choice text, including `Approve and publish`, or answers one whose handoff became stale
- **THEN** an answer is recorded and its answer mail carries no task attachment, the handoff disposition and task revision do not change, and further fresh approval of the card returns `state` because it is already decided

### Requirement: The owner overrides a decision
The human SHALL override a card's current decision under a command id, giving another option or new text and a required rationale, and naming the decision being replaced. Kawai SHALL record the override as the card's next decision, superseding the previous one, and keep every earlier decision readable. An override naming a decision that is no longer current SHALL be refused naming the current one. An open card SHALL be answered, not overridden.

#### Scenario: Override supersedes the Lead's decision
- **WHEN** the owner overrides the Lead's option 2 with option 1 and a rationale
- **THEN** the card shows option 1 as current, decided by the owner, and option 2 as superseded with its rationale

#### Scenario: Stale override refused
- **WHEN** the owner overrides a decision that another override has already replaced
- **THEN** the override is refused naming the current decision, and nothing is written

#### Scenario: Override without a rationale refused
- **WHEN** the owner submits an override with an empty rationale
- **THEN** it is refused asking for a rationale

### Requirement: An override creates a forward-fix task
In the override's transaction, Kawai SHALL create a fix task naming the card, the superseded and the new decision, and the affected tasks, changes, and commits, and dispatch it to the plan's Lead role under that role's profiles. With no Lead role, the fix task SHALL stay unassigned for the owner. A newer override of the card SHALL cancel an earlier fix task that is still open.

#### Scenario: Fix task for the Lead
- **WHEN** the owner overrides a decision on a plan whose Lead role is `lead`
- **THEN** a fix task created by Kawai names the card, both decisions, and the affected work, and its instruction is dispatched to `lead`

#### Scenario: No Lead role
- **WHEN** the owner overrides a decision on a plan with no Lead role
- **THEN** the fix task is created unassigned, and the attention queue asks the owner to assign it

#### Scenario: A second override replaces the fix
- **WHEN** the owner overrides a card again while its first fix task is still open
- **THEN** the first fix task is cancelled with a note naming the newer override, and a new fix task is created

### Requirement: An override reopens a completed plan
An override on a completed plan SHALL reopen it in the same transaction, recorded as a plan event by the human naming the override, so the fix can be approved as a new revision. An override on a cancelled plan SHALL be refused until the owner reopens the plan.

#### Scenario: Completed plan reopened
- **WHEN** the owner overrides a decision on a plan Kawai completed
- **THEN** the plan is open again, its history shows a reopen event naming the override, and it accepts new revisions

#### Scenario: Cancelled plan refused
- **WHEN** the owner overrides a decision on a cancelled plan
- **THEN** the override is refused asking to reopen the plan first, and nothing is written

### Requirement: A forward fix runs as a plan change
The fix task's instruction SHALL ask for an OpenSpec change, landed on the base branch and added to a plan revision as a change whose `fixes` names the fix task, so it passes the plan's approval, validation, Start, and gate. Plan content SHALL accept `fixes` on a change as a list of fix or correction task ids, checked for format and uniqueness at save. An id naming no fix or correction task of the plan SHALL show as a warning and complete nothing.

#### Scenario: Fix change names the fix task
- **WHEN** the Lead adds change `api-v1-restore` with `fixes` naming the fix task and submits the revision
- **THEN** the revision shows `api-v1-restore` as the forward fix of that override, awaiting the owner's approval

#### Scenario: Unknown reference warns
- **WHEN** a change's `fixes` names an id that is not a fix or correction task of the plan
- **THEN** the plan shows a warning naming the id, and no fix status changes

### Requirement: Kawai closes a forward fix once its changes land
Kawai SHALL mark a fix task done once a change naming it in `fixes` has landed and no change of the current approved revision naming it is unlanded. Each landed change SHALL be judged by the revision it landed under. A fix that needs no change SHALL end when the owner accepts the Lead's result saying so. A superseded fix SHALL never be completed by later landings.

#### Scenario: Fix lands
- **WHEN** the only change naming the fix task lands
- **THEN** Kawai marks the fix task done, journaled as Kawai with the landing

#### Scenario: A later revision drops the landed fix change
- **WHEN** the fix change lands from revision 5's execution after revision 6, which no longer names it, was approved
- **THEN** Kawai marks the fix task done, naming that landing

#### Scenario: No change needed
- **WHEN** the Lead submits a result explaining that the code already matches the override, and the owner accepts it
- **THEN** the fix task is done and the override's fix status reads no change

### Requirement: Each override shows its fix status
Each override SHALL show a fix status derived when read: planning, in review, approved (naming a running execution it waits for), running, landed (with the time from the override to the last landing), no change, superseded, or cancelled. Landings whose merged tree was not verified SHALL be flagged.

#### Scenario: Approved while another execution runs
- **WHEN** the owner approves the revision holding the fix change while an execution of the earlier revision still runs
- **THEN** the fix status reads approved and names that execution as what it waits for

#### Scenario: Landed with its duration
- **WHEN** the fix change lands 26 hours after the override
- **THEN** the fix status reads landed, with 26 hours from override to landing

### Requirement: A failed promotion gets a correction task
For a promotion that fails as `promotion-conflict` or `ci-failed`, Kawai SHALL create one correction task naming the promotion, its failure, and its evidence, dispatched to the plan's Lead role, or unassigned for the owner without one. Changes SHALL answer it through `fixes` as for a fix task, and it SHALL close as a fix task does, or when a later promotion of the plan merges. Other failures SHALL create no task.

#### Scenario: Conflict gets a correction
- **WHEN** a promotion fails as `promotion-conflict` on two files
- **THEN** one correction task created by Kawai names the promotion and both files, and is dispatched to `lead`

#### Scenario: The correction's change lands
- **WHEN** the change naming the correction task lands on the integration branch
- **THEN** Kawai marks the correction task done, and the owner is asked to promote again

#### Scenario: A later promotion closes it
- **WHEN** the plan's next promotion merges
- **THEN** Kawai marks the correction task done, journaled with the merged promotion

#### Scenario: A moved target gets no task
- **WHEN** a promotion fails as `target-moved`
- **THEN** no correction task is created, and the owner is asked to promote again

### Requirement: Decision cards show beside their change
The Plans view SHALL show each card beside its change, and cards without a change in a Decisions list. A card SHALL show its question, options, choice, rationale, who asked and who decided (session, group, and profile), the affected tasks, their commits since the decision, its decision history, and the fix status, with **Answer** or **Override**. Controls SHALL disable while disconnected, and refusals SHALL show inline.

#### Scenario: Card beside its change
- **WHEN** the owner opens a plan whose change `api` has a decided card
- **THEN** the card sits beside `api` with its question, options, choice, rationale, asker and decider with their profiles, affected tasks, and their commits

#### Scenario: Override history
- **WHEN** a card has been overridden once
- **THEN** it shows the owner's decision as current and the Lead's as superseded, each with its rationale, and the fix status

#### Scenario: Disconnected
- **WHEN** the connection drops while a card is open
- **THEN** Answer and Override are disabled until it returns

### Requirement: Agents read decisions and are pointed to cards
`plan_get` SHALL include the plan's cards and decisions. No agent tool SHALL answer a card as the owner or override a decision. The system prompt's plan note SHALL tell agents on plan work to ask with `decision_ask` rather than a question to the human, and tell Lead-role members to decide with `decision_record`.

#### Scenario: Cards in plan_get
- **WHEN** an agent reads a plan with one open and one overridden card
- **THEN** `plan_get` lists both cards with their decisions, states, and fix status

#### Scenario: Plan note
- **WHEN** an agent of a team with plans starts
- **THEN** its plan note names `decision_ask` for questions on plan work and `decision_record` for the Lead role

### Requirement: Kawai raises a card for each disputed finding
When a finding of a plan change's task is disputed, Kawai SHALL raise one decision card for it, asked on the disputing session's behalf and addressed like its own questions. The card SHALL name the finding, its level, clause, evidence, and the counter-evidence, with the options `Uphold F<n>` and `Reject F<n>`. The card's decision SHALL decide the dispute, and a later decision on the card by the owner SHALL replace it.

#### Scenario: The Lead decides a dispute
- **WHEN** the developer of a plan change disputes F3, and the plan names a Lead role
- **THEN** the Lead role receives one card for F3 with the options `Uphold F3` and `Reject F3`, and recording `Reject F3` makes F3 read rejected

#### Scenario: No Lead role
- **WHEN** the developer disputes F3 on a plan with no Lead role
- **THEN** the card is addressed to the owner

#### Scenario: The owner overrides a rejection
- **WHEN** the Lead rejected the dispute of F3, and the owner overrides the card with `Uphold F3`
- **THEN** F3 reads as it was before the dispute, the override is journaled, and the override creates its forward-fix task as for any card

#### Scenario: A superseded finding's card
- **WHEN** F3's card is still open and a new task revision supersedes F3
- **THEN** a later decision on the card is journaled and leaves F3 superseded

### Requirement: Kawai raises a diagnosis card in its own name
When a diagnosis opens, Kawai SHALL raise one decision card for it, asked by Kawai and scoped to the change's task. It SHALL go as Kawai's mail to the plan's Lead role, tagged `decision-question` and `plan-stall`, or to the owner when the plan has no Lead role. The card SHALL name the signals or the backstop, the findings involved with their clauses, and the open blocking count after each review of the window.

#### Scenario: The Lead receives a diagnosis
- **WHEN** a change of a plan whose Lead role is `lead` opens a diagnosis on S2
- **THEN** group `lead` receives one message from Kawai, tagged `decision-question` and `plan-stall`, naming the card, S2's clause and findings, the counts by review, and the options

#### Scenario: No Lead role
- **WHEN** a change of a plan with no Lead role opens a diagnosis
- **THEN** the card is addressed to the owner, shows in the attention queue as needing the human, and no mail is sent

### Requirement: A diagnosis card offers the outcomes that apply
A diagnosis card SHALL offer, in order: `Fix round`; `Reject` with the blocking findings the signals name, at most ten, when there are any; `Amend the contract`; `Reassign to <group>` for each other group the execution's plan revision names for a change, at most four; and `Escalate`. A decision SHALL choose one of them, and Kawai SHALL send no answer mail; the outcome is the reply.

#### Scenario: Options of a stagnating change
- **WHEN** the change `api`, implemented by `middle-devs`, opens a diagnosis on S4 with F3 and F4 blocking, and the plan names `senior-devs` for another change
- **THEN** the card offers `Fix round`, `Reject F3, F4`, `Amend the contract`, `Reassign to senior-devs`, and `Escalate`

#### Scenario: Scope pressure names nothing to reject
- **WHEN** a diagnosis opens on S5 alone, whose findings are out of contract and do not block
- **THEN** the card offers no `Reject` option

#### Scenario: A free-text choice is refused
- **WHEN** the Lead records a decision on a diagnosis card with the choice "try harder"
- **THEN** the decision is refused naming the options, and nothing is recorded

### Requirement: A publication question binds one prepared handoff
`decision_ask` SHALL accept an optional `publication_handoff_id`. It SHALL derive scope from the handoff's persisted task, plan and change in the caller's team, regardless of session task focus. The original requester SHALL qualify for the plan's current owner route. A nonblank `plan_id` SHALL match the target plan. A new binding SHALL require a current, open handoff prepared with notification, record the card and immutable link together, and publish nothing.

#### Scenario: A requester binds a handoff for review
- **GIVEN** an eligible handoff created with `task_request_publication` and readable with `task_get`, and a readable current routing revision, including one with no configured Lead
- **WHEN** its eligible requester supplies the handoff id in `decision_ask`, including after task mail moves the requester's focus to an unrelated task
- **THEN** the tool returns the owner card id, task id, handoff id, base revision and full prepared hash, and no revision, notice or question mail is written

#### Scenario: Foreign, borrowed and malformed bindings are refused
- **WHEN** a requester supplies an unknown, foreign or malformed handoff id, a group peer's handoff or a differing nonblank `plan_id`, tries to newly bind a nonnotifying handoff, names a handoff whose same-team task lacks persisted plan/change scope, or lacks readable current owner-route authorization before bind or replay
- **THEN** the tool refuses with no card, binding or fallback ordinary question
- **AND** missing and foreign resolved records get the same not-found result, malformed ids are invalid, and borrowed handoffs, missing task scope, differing plans and current routing failures are forbidden
- **AND** a differing `plan_id` is refused without looking up the supplied plan, and fresh eligibility failures give their base, context or handoff reason after authorization

#### Scenario: A retry recovers the same binding
- **WHEN** the original requester still qualifies for the target plan's current owner route and retries the same binding and normalized question, options and context for the resolved plan, including after unrelated task mail moves the session's focus, the handoff ends or other freshness facts change
- **THEN** the same card and link are returned as a replay, and a mismatch against the stored question, options, context, resolved plan or original asker after authorization is refused naming the differing field

### Requirement: The human reviews the exact bound edit
The Plans view SHALL let the human read the named handoff and exact published base from its card. It SHALL show the task, base, complete before/after direction, acceptance and contract, prepared rationale, notification choice and available evidence. The owner SHALL confirm with an explicit **Approve and publish** action using the review's identity. Ordinary plan detail and `plan_get` SHALL expose the binding and any receipt without expanding the prepared text.

#### Scenario: Review is scoped to the card and base
- **WHEN** the human opens a bound card's review, including after a newer handoff or a team switch
- **THEN** only the selected card's exact handoff and base are shown, stale contents are identified as stale, and disconnected, unavailable or in-flight reviews cannot be confirmed

#### Scenario: Ordinary cards remain decision only
- **WHEN** a card has no typed handoff binding, including a diagnosis, dispute, old card or a question containing a handoff id in its text
- **THEN** the card retains its existing controls and behavior, and a fresh approval returns `state` with a missing binding error and zero writes

### Requirement: Fresh approval publishes only the reviewed handoff
**Approve and publish** SHALL be human-only and resolve the plan, task, card and handoff from trusted same-team records. A fresh approval SHALL require an open card, exact reviewed link and current task base, plan and execution context. It SHALL atomically record the first decision and publish only the stored prepared edit. A refusal SHALL leave both unchanged. An observable write rollback SHALL return `state` with the key unused and retry guidance for a transient failure.

#### Scenario: The owner approves the prepared revision
- **WHEN** the human confirms a current exact handoff review
- **THEN** the human is recorded as decider and revision author, the exact prepared edit becomes the next task revision with the prepared rationale, and the response and plan history identify the decision, handoff and revision together

#### Scenario: A moved base or scope refuses approval
- **WHEN** a fresh approval of an open bound card echoes a well-formed review identity that differs, the handoff ends, the task base moves even with an unchanged contract, or the approved plan, execution pin, ownership, change generation or attempt changes before publication
- **THEN** approval returns `stale` with the reason and no decision, receipt, revision, disposition change, notice or wakeup is written by that command

#### Scenario: An unauthorized or malformed approval writes nothing
- **WHEN** an agent attempts the human action, an owner action names another team's plan or card, or it supplies replacement content or invalid addressing or review fields, including malformed echoes
- **THEN** a malformed request returns `invalid`, an agent attempt is forbidden, and another team's plan or card returns not found, with zero writes and no foreign receipt or review content

### Requirement: One approval intent has one durable receipt
The combined action SHALL bind a stable plan command id to the action, card, reviewed handoff, binding identity and normalized owner rationale. An exact replay SHALL return its original decision and complete receipt before fresh eligibility. A different action or payload under that key SHALL be refused, and inconsistent receipt evidence SHALL return `state`. The receipt SHALL identify the associated task revision and original notice and wakeup ids independently of later delivery and task state.

#### Scenario: Competing actions have only their own effects
- **WHEN** two approvals compete with the same or different keys, or an approval competes with an answer, standalone prepared publication, edited draft publication or intervening ordinary revision
- **THEN** only the eligible winner's effects commit, matching approvals return the same receipt, and no task-only publication or decision-only answer can be replayed as an approval

#### Scenario: Reuse of a command id compares the action and input
- **WHEN** a previously committed command id is used with a changed card, handoff id, binding identity, owner rationale or action, including reuse of an approval key by Answer or Override
- **THEN** the command refuses naming the mismatch, the earlier record stands and no additional effects are written

#### Scenario: Restart distinguishes uncommitted and committed intent
- **WHEN** the service stops before commit or loses the response after commit for a binding or approval
- **THEN** reopen shows no partial uncommitted effects, committed intent is readable and exactly replayable, and boot creates no approval, revision or duplicate notice

#### Scenario: Later decisions preserve the original receipt
- **WHEN** the owner overrides the decision, or its task or execution moves after publication
- **THEN** the receipt remains readable with the first decision and an exact retry returns it without publishing or notifying again
