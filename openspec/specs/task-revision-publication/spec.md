# task-revision-publication Specification

## Purpose
Makes a change of a task's direction deliberate and traceable. The human drafts direction privately, then publishes one immutable revision per intent, with its rationale, and can notify each assignment holder directly. Per-recipient publication detail keeps queued, delivered, and acknowledged apart, and agents acknowledge the revision they work from.

## Requirements

### Requirement: A draft never publishes
The human SHALL be able to save a draft of a task's direction, acceptance, contract, and rationale, based on a named published revision. A draft SHALL NOT change the task's current direction or revision, appear in delivered task context or in agent task tools, send or queue mail, interrupt any agent, or show acknowledgement state. Drafts SHALL persist across restart and SHALL be visible only to the human.

#### Scenario: Saving a draft publishes nothing
- **WHEN** the human saves a draft for a task at revision 1 while its developer is busy
- **THEN** the task stays at revision 1, no mail is queued, the developer's turn is not interrupted, and no acknowledgement state is shown for the draft

#### Scenario: Agents do not see drafts
- **WHEN** a draft exists and task mail is delivered or an agent reads the task with `task_get`
- **THEN** the delivered context and the tool result carry revision 1's direction and no draft text

#### Scenario: Draft survives restart
- **WHEN** the server restarts after the human saved a draft
- **THEN** the draft, its base revision, and its rationale are shown again in the task detail

#### Scenario: Draft contract survives restart unparsed
- **WHEN** the human saves a draft whose contract text does not yet parse, and the server restarts
- **THEN** the draft's contract text is shown again with the parser's problems, and nothing is published

### Requirement: Publication records one immutable revision per intent
Publishing SHALL record the next numbered revision with direction, acceptance, contract and its hash, rationale, author, and time, and SHALL discard the published draft. A publication with a contract that does not parse, or based on a revision older than the newest, SHALL be refused, keeping the draft. A publication SHALL carry a command key; replaying the same key and payload SHALL return the prior revision, and the same key with a different payload SHALL be refused.

#### Scenario: Revision increments once
- **WHEN** the human publishes and notifies a draft based on revision 1 and the request is resent after a reconnect with the same command key
- **THEN** exactly one revision 2 exists, the replay returns it, the claimed holder has exactly one notice for revision 2, and exactly one revision-published fact exists for revision 2

#### Scenario: Concurrent same-key publishes
- **WHEN** two requests with the same command key and payload are processed at the same time
- **THEN** exactly one revision, one notice per holder, and one revision-published fact are written, and both requests return that revision

#### Scenario: Reused key with a different payload is refused
- **WHEN** a publication arrives with the command key of an earlier publication but a different direction, acceptance, contract, rationale, notify choice, or base revision
- **THEN** it is refused naming the differing field, and no revision, notice, or revision-published fact is written

#### Scenario: Stale draft is refused
- **WHEN** the human publishes a draft based on revision 1 after another revision 2 was published
- **THEN** the publication is refused naming revision 2, nothing is published, and the draft remains

#### Scenario: Rationale is kept with the revision
- **WHEN** the human publishes revision 2 with a rationale
- **THEN** the revision history shows revision 2 with its rationale, author, and time, and revision 1 unchanged

#### Scenario: Malformed contract is refused
- **WHEN** the human publishes a draft whose contract has two clauses with id I2
- **THEN** the publication is refused naming I2, nothing is published, and the draft remains

#### Scenario: Contract-only revision notifies
- **WHEN** the human publishes and notifies a draft that changes only the contract
- **THEN** a new revision is published with the new contract identity, and the claimed holder receives one notice naming it

### Requirement: Publish and notify reaches each assignment holder directly
Publish and notify SHALL, in the same transaction as the revision, send a normal-priority direct revision notice to the claimed agent of the task's outstanding assignment, bound to that assignment and the published revision. A notice SHALL NOT be sent as group mail. An outstanding group assignment with no claimed agent SHALL receive no notice; its queued instruction carries the current revision when delivered. Plain publish SHALL send no notice.

#### Scenario: Busy developer is notified without interruption
- **WHEN** the human publishes and notifies while the assignment's claimed developer is mid-turn
- **THEN** one direct notice for revision 2 is queued to that developer, and it is delivered only after the developer's turn ends

#### Scenario: Unclaimed group assignment needs no notice
- **WHEN** the human publishes and notifies while the task's group assignment is still queued with no claimed agent
- **THEN** no notice is sent, and the instruction, once delivered, carries the latest revision

#### Scenario: Plain publish sends nothing
- **WHEN** the human uses **Publish revision** without notify
- **THEN** the revision is recorded and its recipients show Not notified

### Requirement: Notification failure is retried without a new revision
A failed or missing notice SHALL NOT undo or alter the published revision. **Notify** and **Retry notification** on a published revision SHALL send a notice to each assignment holder that has neither received that revision nor holds a pending notice for it, under a stable command key; a replay SHALL send nothing more. Notify and retry SHALL NOT create a revision.

#### Scenario: Failed notice retried
- **WHEN** a revision 2 notice is dead-lettered and the human chooses **Retry notification**
- **THEN** one new notice for revision 2 is queued to the holder, the task stays at revision 2, and the failed notice remains in history

#### Scenario: Retry replay sends one notice
- **WHEN** the retry request is resent with the same command key
- **THEN** no further notice is queued and the prior outcome is returned

#### Scenario: Notify later after plain publish
- **WHEN** the human chooses **Notify** on revision 2 that was published without notify
- **THEN** each holder that has not received revision 2 gets one notice, and no revision is created

### Requirement: Publication detail separates queued, delivered, and acknowledged
Each published revision SHALL show, per assignment holder: notice state (Not notified, Queued, Delivered, Failed with reason, Uncertain), the delivered revision — the highest task revision carried by task mail confirmed delivered to that session — and the acknowledged revision. Delivery SHALL NOT be shown as acknowledgement. The detail SHALL stay current as notices move and acknowledgements arrive. Checkpointed/Paused is Wave C's.

#### Scenario: Delivered but not acknowledged
- **WHEN** the revision 2 notice is confirmed delivered and the developer has not acknowledged
- **THEN** the recipient shows delivered revision 2 and acknowledged revision 1, or none

#### Scenario: Acknowledgement arrives later
- **WHEN** the developer then acknowledges revision 2
- **THEN** the recipient shows delivered revision 2 and acknowledged revision 2, and the view updates without reopening

### Requirement: Agents acknowledge the revision they work from
The `kawai-team` server SHALL offer `task_acknowledge(task_id, revision)`, allowed without approval cards, bound to the calling session. It SHALL refuse a task of another team and a revision that is not published. It SHALL record the session, revision, time, and the session's outstanding assignment for the task, if any; repeating it SHALL be a no-op. Notices and the task note SHALL tell agents to acknowledge.

#### Scenario: Developer acknowledges
- **WHEN** the claimed developer calls `task_acknowledge` with revision 2 after reading the notice
- **THEN** its assignment shows acknowledged revision 2

#### Scenario: Unpublished revision refused
- **WHEN** an agent acknowledges revision 3 of a task at revision 2
- **THEN** the tool returns an error and nothing is recorded

#### Scenario: Draft cannot be acknowledged
- **WHEN** a draft exists for revision 3 and an agent acknowledges revision 3
- **THEN** the tool refuses it because revision 3 is not published

### Requirement: Replacement sessions acknowledge current inputs
An assignment's acknowledged revision SHALL be the one acknowledged by its current claimed agent only. When the claimant changes — reassignment, requeue to another member, or work forwarded after a provider limit — the assignment SHALL show no acknowledged revision until the new claimant acknowledges, and an earlier claimant's acknowledgement SHALL remain in history.

#### Scenario: Reassigned work starts unacknowledged
- **WHEN** a task acknowledged at revision 2 by one developer is reassigned and claimed by another
- **THEN** the new assignment shows no acknowledged revision until the new developer acknowledges revision 2

#### Scenario: Forwarded work is re-acknowledged
- **WHEN** an assignment's work is forwarded to another session after a provider limit
- **THEN** the forwarded recipient must acknowledge before the assignment shows an acknowledged revision

### Requirement: Delivered rows keep the revision they carried
Publishing, notifying, and acknowledging SHALL NOT change the task revision recorded on any message already pushed or delivered, nor the task context in a delivered peer turn. A notice SHALL carry the task context current at its delivery and SHALL name the revision it announces.

#### Scenario: Earlier peer context unchanged
- **WHEN** revision 2 is published after an instruction carrying revision 1 was delivered
- **THEN** that instruction's peer row and thread row still show revision 1, while the task shows revision 2

#### Scenario: Notice carries the latest revision
- **WHEN** revision 3 is published while the revision 2 notice is still queued, and the notice is then delivered
- **THEN** the notice names revision 2 as announced and its task context carries revision 3

### Requirement: Publication emits a revision-published fact
Each publication SHALL produce a durable, ordered fact — task (and its team), new revision, previous revision, author, rationale, time — as its published revision record, with the task naming its current revision; consumers SHALL compare against these records. An in-process announcement after commit MAY be offered and SHALL NOT be required. A replayed publication, drafts, notices, retries, and acknowledgements SHALL NOT produce it. Consumers decide its effect on earlier results.

#### Scenario: One fact per publication
- **WHEN** revision 2 is published, the publication is replayed with the same command key, and its notice is retried twice
- **THEN** exactly one revision-published fact exists for revision 2

#### Scenario: Draft emits nothing
- **WHEN** the human saves a draft
- **THEN** no revision-published fact is produced

### Requirement: Agent creators publish without drafts
`task_amend` SHALL allow only the task owner, the human, and qualifying ordinary Lead amendments. An agent amendment SHALL publish the next revision immediately, with an optional contract and optional rationale except where Lead publication requires one. An invalid contract SHALL return the parser's problems and publish nothing. Agents SHALL have no draft tool. With `notify: true`, the amendment SHALL send revision notices as the publishing agent.

#### Scenario: Lead publishes and notifies
- **WHEN** the creating lead calls `task_amend` with a new direction, a rationale, and `notify` true
- **THEN** the next revision is published with that rationale and the assignment's claimed developer receives one notice from the lead

#### Scenario: Non-creator still refused
- **WHEN** a developer that did not create the task calls `task_amend`
- **THEN** the tool returns an error, no revision is published, and no notice is sent

#### Scenario: Lead replaces the contract
- **WHEN** the creating lead calls `task_amend` with a contract that adds excluded clause X2 and `notify` true
- **THEN** the next revision carries that contract, and the notice names the new contract identity

#### Scenario: Malformed agent contract
- **WHEN** the creating lead calls `task_amend` with a contract whose Verification part is empty
- **THEN** the tool returns an error naming the Verification part, and no revision or notice is written

### Requirement: An approved handoff publishes as the human with its original notices
A decision-bound publication SHALL use the existing prepared handoff publisher as the human. The revision SHALL be associated with the exact handoff and written in the same transaction as the decision, receipt, handoff disposition and applicable notice intents. The write SHALL preserve drafts and notify the existing holder through the normal revision notice path.

#### Scenario: Publication reaches the current holder and requester
- **WHEN** a reviewed handoff is approved, including after holder replacement or forwarding before commit
- **THEN** the associated revision records the prepared rationale and human author, the existing current holder gets one normal direct revision notice naming the published revision, the requester gets the existing publication wakeup when routable, and the draft is unchanged

#### Scenario: An unclaimed assignment needs no notice
- **WHEN** the owner publishes from a decision while the outstanding group assignment is unclaimed
- **THEN** the receipt has no holder notice, no group revision notice is sent, and the ordinary instruction carries the current revision when delivered

#### Scenario: Delivery and acknowledgement remain distinct
- **WHEN** a notice is delivered, fails, is uncertain, or is retried under the existing mailbox rules
- **THEN** the receipt, publication and earlier message and result pins are unchanged, and only a separate explicit acknowledgement for a published revision advances the holder's acknowledgement

### Requirement: A decision-bound publication preserves execution gates
A decision-bound publication SHALL defer to normal task revision re-evaluation and Kawai's stage ownership. An affected undecided pause, including a draining target, SHALL refuse a fresh combined action. New affected pause history SHALL stale the binding. The action SHALL leave unrelated pauses and ordinary holds in force, and SHALL never approve a plan, release a hold, resolve a pause, stop or retry an execution, or accept a result.

#### Scenario: A pause or Adapt wins independently
- **WHEN** a pause targets the reviewed task's change after binding, whether the target is still draining, fully paused or later resolved on the same base
- **THEN** fresh approval is refused, and a subsequent or already committed Adapt follows its existing publication behavior with no decision receipt for the bound card

#### Scenario: Unrelated pauses and holds preserve normal behavior
- **WHEN** the reviewed change is eligible and an unrelated pause or an ordinary hold exists
- **THEN** the exact approval can publish with the usual revision fact, while holds still prevent dispatch where they normally apply and all existing human-only gates and execution ownership remain in force

### Requirement: The plan's Lead role publishes Kawai's plan tasks
A session whose group is the Lead role of the plan's current approved revision SHALL be allowed to publish an ordinary revision with `task_amend` while the plan is open. The task SHALL be created by Kawai and either linked to a change of that plan or be its fix or correction task. The publication SHALL require a non-blank rationale. Every other agent publication on a task without an owner SHALL be refused as before.

#### Scenario: Lead publishes a change task's revision
- **WHEN** a member of `lead`, the Lead role of open plan `P`, calls `task_amend` on Kawai's task for change `api` of `P` with a new direction and a rationale
- **THEN** the next revision is published with that member as its author

#### Scenario: Lead publishes a fix task's revision
- **WHEN** a member of `lead` calls `task_amend` with a rationale on the forward-fix task Kawai created for an override on plan `P`
- **THEN** the next revision is published

#### Scenario: Rationale required
- **WHEN** a member of `lead` calls `task_amend` on Kawai's task for change `api` of `P` without a rationale
- **THEN** the tool refuses asking for a rationale, and nothing is published

#### Scenario: Group outside the Lead role
- **WHEN** a member of `senior-devs`, which is a role of `P` but not its Lead role, calls `task_amend` on Kawai's task for change `api` of `P`
- **THEN** the tool refuses naming the owner and the human, and nothing is published

#### Scenario: Plan without a Lead role
- **WHEN** plan `Q`'s current approved revision names no Lead role and a member of `lead` calls `task_amend` on Kawai's task for a change of `Q`
- **THEN** the tool refuses, and nothing is published

#### Scenario: Lead role of another plan
- **WHEN** a member of `lead`, the Lead role of plan `P` only, calls `task_amend` on Kawai's task for a change of plan `Q`, whose Lead role is `change-leads`
- **THEN** the tool refuses, and nothing is published

#### Scenario: Closed plan
- **WHEN** plan `P` is completed and a member of its Lead role calls `task_amend` on Kawai's task for a change of `P`
- **THEN** the tool refuses naming the plan's state, and nothing is published

#### Scenario: Lead role read at call time
- **WHEN** the human approves a revision of `P` whose Lead role is `change-leads` instead of `lead`, and a member of `lead` then calls `task_amend` on Kawai's task for change `api` of `P`
- **THEN** the tool refuses, and nothing is published

### Requirement: Lead publications stay within the Lead bounds
Compared with the revision it replaces, a Lead publication SHALL leave the task's acceptance criteria and the contract's Acceptance, Invariants, and Excluded parts identical, and SHALL keep every Verification clause id. It MAY change the direction, change Scope, add Verification clauses, and edit their text. A publication outside these bounds SHALL be refused naming every violation and pointing to `task_request_publication`, and SHALL publish and notify nothing.

#### Scenario: Scope widened
- **WHEN** the Lead's contract adds two Scope globs and keeps every other part identical
- **THEN** the revision is published with the new contract

#### Scenario: Verification clause edited
- **WHEN** the Lead's contract replaces the text of V4 and keeps its id, with every other part identical
- **THEN** the revision is published

#### Scenario: Verification clause added
- **WHEN** the Lead's contract adds clause V6 and keeps every other part identical
- **THEN** the revision is published

#### Scenario: Verification clause removed
- **WHEN** the Lead's contract drops clause V4
- **THEN** the tool refuses naming V4 as removed, points to `task_request_publication`, and nothing is published

#### Scenario: Acceptance clause edited
- **WHEN** the Lead's contract changes the text of A2
- **THEN** the tool refuses naming A2, and nothing is published

#### Scenario: Invariant added
- **WHEN** the Lead's contract adds invariant I4
- **THEN** the tool refuses naming I4, and nothing is published

#### Scenario: Excluded clause added or removed
- **WHEN** the Lead's contract adds X3, or drops X1
- **THEN** the tool refuses naming the clause, and nothing is published

#### Scenario: Task acceptance criteria changed
- **WHEN** the Lead's amendment supplies acceptance criteria that differ from the current revision's
- **THEN** the tool refuses naming the acceptance criteria, and nothing is published

#### Scenario: Every violation named
- **WHEN** the Lead's contract edits A1, drops V2, and adds X2
- **THEN** the refusal names A1, V2, and X2 together

#### Scenario: Contract added to a task without one
- **WHEN** the Lead supplies a contract for a fix task whose current revision has none
- **THEN** the tool refuses naming the Acceptance clauses it would add, and nothing is published

#### Scenario: Contract omitted
- **WHEN** the Lead's amendment changes only the direction
- **THEN** the revision is published carrying the current contract unchanged

#### Scenario: Notify with an in-bounds publication
- **WHEN** the Lead publishes a Scope change with `notify` true while a developer holds the task
- **THEN** the developer receives one revision notice from the Lead

### Requirement: A Lead publication pins its base revision
A Lead publication SHALL be checked against the task's current revision and SHALL be published only on that revision. If another revision is published in between, the Lead publication SHALL be refused as stale naming the newer revision, and SHALL write nothing.

#### Scenario: Human publishes first
- **WHEN** the Lead's publication is checked against revision 3, and the human publishes revision 4 changing A1 before the Lead's write
- **THEN** the Lead's publication is refused as stale naming revision 4, and revision 4's A1 stays

#### Scenario: Retry on the new base
- **WHEN** the Lead calls `task_amend` again after that refusal, with the same edit and A1 as revision 4 has it
- **THEN** the revision is published as revision 5
