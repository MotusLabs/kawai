# plan-execution Specification

## Purpose
Lets the owner start an approved plan revision and have Kawai deliver it. Kawai schedules each change by its dependencies and provisions its worktree. It dispatches the work as Kawai-owned tasks with recorded attempts and gates every result on the check floor, a clean review, and the plan's extra checks. A change that fails three consecutive fix rounds stops, independent work continues, and the plan completes when every change has landed.

## Requirements

### Requirement: Only the human starts an execution
The human SHALL be able to start an open plan's current approved revision, naming it and its content hash under a command id, and so SHALL its Lead role's sessions when that revision delegates `start`. A same-id, same-payload retry SHALL return the execution that command created, or for a pre-change Start the newest pre-change execution at its revision and hash; another payload or actor SHALL be refused naming the field. No other agent SHALL start, and no agent SHALL stop or retry.

#### Scenario: A lost Start result replays
- **WHEN** the human's Start succeeds after this change, its result is lost, and the dialog resends it under the same command id
- **THEN** the execution that Start created is returned and no second execution, task, or mail exists

#### Scenario: No agent can start
- **WHEN** an agent outside a delegating plan's Lead role calls `plan_start` or the service path directly, or any agent looks for a tool to stop or retry an execution
- **THEN** no stop or retry tool exists and the start call is refused with nothing written

#### Scenario: Lead Start replays
- **WHEN** the Lead's `plan_start` succeeds, its reply is lost, the human approves a revision without `start`, and the Lead resends it under the same command id and payload
- **THEN** the same execution is returned and nothing new is written

#### Scenario: Replay after a later Start
- **WHEN** a Start recorded after this change creates execution E1, its reply is lost, E1 is stopped, a second Start of the same revision under another command id creates E2, and the first command is resent
- **THEN** E1 is returned and nothing is written

#### Scenario: Replay of a Start recorded before the change
- **WHEN** E1 and then E2 were started from the same revision and hash before this change, and the command that created E1 is resent after it
- **THEN** E2 is returned, as before the change, and nothing is written

#### Scenario: Replay across the upgrade
- **WHEN** E1 was started before this change and stopped, E2 is started from the same revision and hash after it under another command id, and the command that created E1 is resent
- **THEN** E1 is returned, because an execution whose Start recorded a command id is never another command's replay, and nothing is written

#### Scenario: Another session reuses a Lead Start's id
- **WHEN** a second Lead session resends a Lead Start's command id with the same revision and hash
- **THEN** it is refused naming `actor`, and nothing is written

### Requirement: Start evaluates named preconditions
Start SHALL evaluate an ordered list of named preconditions: `plan-open`, `revision-current`, `validation-current`, `start-conditions-resolved`, `strategy-impact`, `one-execution`, `changes-unclaimed`, `changes-on-base`, `roles-routable`, `landing-ready`, and `landing-mode-supported`. Every entry SHALL run. Any failure SHALL refuse Start, naming every failing entry with its message, and SHALL write nothing. Later capabilities MAY append entries but SHALL NOT change shipped ones.

#### Scenario: Every failing precondition is named
- **WHEN** the human starts a revision whose report is out of date while another plan's running execution owns one of its changes
- **THEN** Start is refused naming both `validation-current` and `changes-unclaimed`, and no execution exists

#### Scenario: A superseded revision cannot start
- **WHEN** the human starts revision 2 after revision 3 was approved
- **THEN** Start is refused as `revision-current`, naming revision 3 as the current approved revision

#### Scenario: A stale strategy pin cannot start
- **WHEN** the revision's strategy impact gate is in the decision-required state
- **THEN** Start is refused as `strategy-impact`, naming that state

### Requirement: Start rests on a current validation report
Start SHALL read the file-held validation inputs just before its transaction. Inside it, Start SHALL compare the newest report's input hash with the inputs recomputed then, using the same comparison as plan approval. A missing, unready, or out-of-date report SHALL refuse Start, naming what changed or what still blocks. Every carried `start` condition SHALL be resolved. The execution SHALL record the report and input hash it rested on.

#### Scenario: A change edited after validation refuses Start (R06)
- **WHEN** a change's design is edited after its ready report and the human starts the revision
- **THEN** Start is refused as `validation-current`, naming that change's artifacts, until the revision is validated again

#### Scenario: A start condition must be resolved
- **WHEN** the effective alignment assessment carries an unresolved `start` condition
- **THEN** Start is refused as `start-conditions-resolved`, quoting the condition

### Requirement: Changes start from artifacts on the base branch
Start SHALL be refused as `changes-on-base` when an unlanded change's artifacts, or a base spec its deltas touch, differ between the validated files and the base branch's head on `origin`, naming the change and each differing file. Kawai SHALL NOT copy or commit artifacts into a change's worktree.

#### Scenario: A proposal that was never pushed
- **WHEN** a change's artifacts exist in the main checkout but not on the base branch on `origin`
- **THEN** Start is refused as `changes-on-base`, naming the change and its files

#### Scenario: The base branch changed after validation
- **WHEN** the change's design on `origin`'s base branch was edited after the report, while the main checkout still holds the validated copy
- **THEN** Start is refused as `changes-on-base`, naming that design file

### Requirement: An execution owns its changes exclusively
At most one execution of a plan SHALL be running, and two racing Starts SHALL leave exactly one. A running execution SHALL own the unlanded changes of its revision. Start SHALL be refused as `changes-unclaimed` while another plan's running execution owns one of the plan's unlanded changes, naming that change and plan.

#### Scenario: Racing Starts
- **WHEN** two Start commands with different command ids for the same revision commit at the same time
- **THEN** one execution is running and the other command is refused as `one-execution`

#### Scenario: Another plan's execution owns a change
- **WHEN** plan A's execution runs with change `x` unlanded and the human starts plan B, which also names `x`
- **THEN** B's Start is refused as `changes-unclaimed`, naming `x` and plan A

### Requirement: Roles must be routable at Start
Start SHALL be refused as `roles-routable`, naming the group or role, when a change's implementing group's current file sets `worktreeScoped: false`, or when a role names no profile that its group's current file allows. A review group MAY be unscoped.

#### Scenario: An unscoped implementing group
- **WHEN** a plan's change names an implementing group whose file sets `worktreeScoped: false`
- **THEN** Start is refused as `roles-routable`, naming the group

#### Scenario: A role with no allowed profile
- **WHEN** a role lists only profile `opus` for a group whose file allows `glm` and `sonnet`
- **THEN** Start is refused as `roles-routable`, naming the role, the group, and the profiles each allows

### Requirement: An execution records what it started from
An execution SHALL record at Start, never to change: the plan, revision, and content hash; the validation report and input hash; the base branch and commit; the floor checks, CI mapping, and floor version; the landing mode, parallel limit, and merge method; who started it, and when.

Start's revision, hash, report, and input hash SHALL stay the history's first entry; Apply SHALL only append entries and advance the current revision. Later settings edits SHALL apply only to later executions.

#### Scenario: Settings edited during an execution
- **WHEN** the operator changes the team's parallel limit while an execution runs
- **THEN** the running execution keeps the limit it recorded and the next execution uses the new one

#### Scenario: The base branch moves on
- **WHEN** the base branch advances after Start and a change is provisioned later
- **THEN** the execution's recorded base commit is unchanged, and the change records the base branch's commit at its provisioning as its baseline

#### Scenario: Start's record survives an Apply
- **WHEN** the owner applies revision 4 to an execution started on revision 3, then resends the original Start
- **THEN** the history's first entry still names revision 3 with its hash and report, the Start replays to the same execution, and its base, floor, landing, and limits are unchanged

### Requirement: Changes are scheduled once their dependencies have landed
The execution SHALL schedule a change, in plan order, only once each of its dependencies has a landing fact for the plan. At most the parallel limit (default 3) of its changes SHALL be in progress: scheduled and not yet landed, stopped, or cancelled. A change landed by an earlier execution of the plan SHALL count as landed and SHALL NOT run again. A stopped dependency SHALL keep its dependents waiting while independent changes proceed.

#### Scenario: A dependent waits for the landing
- **WHEN** change B depends on change A and A's review has passed but A has not yet merged
- **THEN** B stays waiting on A, and is scheduled after A's landing fact is recorded

#### Scenario: The parallel limit holds back ready changes
- **WHEN** four changes have no dependencies and the execution's parallel limit is 3
- **THEN** the first three in plan order are scheduled, and the fourth shows it waits for a free slot

#### Scenario: Landed work is not redone
- **WHEN** the owner starts a new execution of a plan whose earlier execution landed two of its five changes
- **THEN** those two changes show as landed and only the other three are scheduled

#### Scenario: Independent work continues past a stop
- **WHEN** change A stops after three failed fix rounds, B depends on A, and C depends on nothing
- **THEN** B keeps waiting on A and C runs to its landing

### Requirement: Provisioning is an explicit execution step
For a scheduled change, the execution SHALL create the worktree `.worktrees/<change>` in the main checkout on a new branch `<change>` from the base branch's commit at that moment, recorded as the change's baseline. It SHALL reuse a worktree and branch that an earlier execution of the plan created. Any other worktree or branch with that name, locally or on `origin`, SHALL stop the change as `name-taken`. No message SHALL cause a worktree to be created.

#### Scenario: A foreign branch is never taken over
- **WHEN** a branch named like the change exists that no execution of the plan created
- **THEN** the change stops as `name-taken`, naming the branch, and the branch is left untouched

#### Scenario: A later execution reuses the worktree
- **WHEN** the owner starts a new execution after an earlier one of the plan stopped with a change half done
- **THEN** that change reuses its worktree and branch at their current head, and its first attempt's manifest records that head as its starting commit

### Requirement: Kawai creates and dispatches one task per change
After provisioning, Kawai SHALL create one task for the change, linked to the plan change, in its worktree, naming the OpenSpec change, with its guidance and acceptance rules, and with revision 1 carrying the contract from its `design.md` at the baseline commit (none, journaled, if missing or unparseable). Kawai SHALL dispatch it to the implementing group, naming the change, branch, plan revision, and contract identity, asking for a committed result via the result tool, and saying Kawai pushes.

#### Scenario: The implementer receives Kawai's instruction
- **WHEN** a change is provisioned
- **THEN** its task exists with Kawai as creator and one assignment dispatched by Kawai, and a member of the implementing group in that worktree receives the instruction

#### Scenario: A later execution creates fresh tasks
- **WHEN** the owner starts a new execution after stopping one
- **THEN** each unlanded change gets a new task created by Kawai, and the stopped execution's cancelled tasks stay as they were

#### Scenario: The task carries the design's contract
- **WHEN** a change whose `design.md` at the baseline commit has a well-formed Implementation contract section is provisioned
- **THEN** its task's revision 1 carries that contract, and the instruction names its identity `r1#<hash>`

#### Scenario: A change without a contract section
- **WHEN** a change whose `design.md` at the baseline commit has no Implementation contract section is provisioned
- **THEN** its task is created and dispatched without a contract, and the task journal says the section was missing

### Requirement: A failed instruction stops the change
When an instruction Kawai dispatched for a change fails (its mail dead-lettered, cancelled, or discarded), or a service refuses to dispatch it, the change SHALL stop as `instruction-failed`, naming the instruction or stage and the reason. Kawai SHALL NOT dispatch a replacement on its own. An instruction Kawai itself superseded with a later stage SHALL NOT count as failed.

#### Scenario: The human cancels Kawai's instruction
- **WHEN** the human cancels a queued fix instruction in the Mailbox
- **THEN** the change stops as `instruction-failed`, naming that instruction and the cancellation, and no other instruction is dispatched for it

#### Scenario: Kawai supersedes a queued stage
- **WHEN** the human publishes a new task revision while the change's review handoff is still queued
- **THEN** Kawai's fix attempt supersedes the review handoff and its mail is cancelled, and the change does not stop

#### Scenario: The worktree disappears under queued mail
- **WHEN** the change's worktree is removed by hand while its fix instruction is queued
- **THEN** the mail is dead-lettered `worktree-missing` and the change stops as `instruction-failed`, naming that reason

#### Scenario: A refused dispatch is contained
- **WHEN** the task, assignment, or result service refuses a stage's dispatch, for example because the change's group file was removed after Start
- **THEN** the change stops as `instruction-failed`, naming the stage and the refusal, the server keeps running and its other executions keep advancing, and Retry dispatches that stage again

### Requirement: Every dispatch is an attempt with an immutable manifest
Each implementer dispatch SHALL record an attempt with its number, its kind (implement, fix, or update), and its assignment. It SHALL also record an immutable input manifest naming:
- the plan revision and hash, and the execution;
- the task revision;
- the report and input hash;
- the commit it starts from, and the change's artifact digests;
- for fix and update attempts, the result and findings it answers.

The manifest SHALL stay readable after the worktree is removed.

#### Scenario: A fix attempt names what it answers
- **WHEN** a round fails and a fix attempt is dispatched
- **THEN** the attempt's manifest names the failed result, the findings and failing checks it answers, and the branch head it continues from

#### Scenario: The manifest outlives the worktree
- **WHEN** a change lands and its worktree is removed
- **THEN** each of its attempts and manifests is still readable in plan detail and through `plan_get`

### Requirement: Each result is gated as one round
Each result an attempt produces SHALL be gated as one round: Kawai pushes its commit to the change's branch, opens or reuses the change's pull request, and waits for CI on that commit. The round SHALL pass only when CI passes, the review passes on that exact result, and every extra check is satisfied. A newer result or conflict eligible for a new update SHALL supersede the round, which then neither passes nor fails. A pass SHALL never transfer to another commit except through a clean base merge.

#### Scenario: Kawai pushes, not the implementer
- **WHEN** an implementer submits a result at commit C
- **THEN** Kawai pushes C to the change's branch on `origin`, opens the change's pull request if none is open, and the round names C and the pull request

#### Scenario: A newer result supersedes the round
- **WHEN** the implementer submits a result at commit B while the round for commit A awaits review
- **THEN** A's round shows as superseded, a verdict on A no longer counts, and B is gated as a new round with its own CI and review

#### Scenario: A confirmed pre-review conflict supersedes the round
- **WHEN** Kawai confirms a conflict eligible for a new update during CI before the round's review handoff
- **THEN** that round is superseded without a CI or review verdict, and the update attempt's result is gated as a new fix round with fresh CI and review

### Requirement: A pre-review conflict records one durable update attempt
For a still-current round eligible for a new update, Kawai SHALL supersede the round and record one update attempt in the same transaction, pinned to the round, result, base head and conflicting paths. The mint SHALL spend no failed fix round and take no landing slot. A hold or pause SHALL defer the handoff. The outstanding update SHALL survive a restart and its handoff SHALL be sent once when eligible.

#### Scenario: A newer result arrives during the conflict check
- **WHEN** a newer result is submitted before the conflict decision commits
- **THEN** Kawai discards the old proof and gates the newer result without issuing an update for the old round

#### Scenario: An update is owed under a hold
- **WHEN** a hold or pause covers the change when its conflict is confirmed
- **THEN** the old round is superseded and the conflict-bearing update is recorded, with its single handoff sent only after the gate opens

#### Scenario: Restart around the conflict decision or handoff
- **WHEN** Kawai restarts before the conflict decision commits or after it commits, with the conflict and the governing result still current
- **THEN** an uncommitted decision is evaluated again and a committed update resumes from its recorded pins, with one durable decision and one handoff across the restart

### Requirement: A proved re-conflict on an incomplete update counts as a failed fix round
When a still-current result answering a pre-review update or its correction omits the named base and has a proved pre-review conflict, Kawai SHALL fail that fix round once with pinned evidence, separate from CI. Its correction SHALL retain the named base and proof. At the existing fix-round limit Kawai SHALL open a diagnosis. A result containing the named base SHALL be eligible for a new update when it has a proved conflict against a strict descendant of that base.

#### Scenario: An update answer omits its named base
- **WHEN** an update answer still conflicts on the pinned PR and lacks the base named in the governing pre-review update
- **THEN** the fix round fails once, with the answering attempt, base and conflicting paths recorded separately from CI, and no free update is minted

#### Scenario: Repeated omissions reach the backstop
- **WHEN** corrections still omit the named base and re-conflict until the configured limit is reached
- **THEN** the existing backstop opens one diagnosis with no automatic correction, and replay or restart adds no charge or handoff

#### Scenario: An integrated base is followed by a newer base conflict
- **WHEN** the answer contains the named base and proves a conflict against its strict descendant on origin
- **THEN** Kawai supersedes the round and mints one ordinary update naming the newer base without spending a failed fix round

### Requirement: A new task revision returns the change for re-evaluation
When the human publishes a new revision of a running change's task before its merge starts, the current round SHALL be superseded, and, after any in-flight branch update settles, Kawai SHALL dispatch a fix attempt naming that revision. A change that was landing SHALL leave the landing slot, and the fix attempt's result SHALL be accepted and gated. A result pinned to an older task revision SHALL NOT pass a round.

#### Scenario: Direction changed during review
- **WHEN** the human publishes revision 3 of a change's task while the round for a result pinned to revision 2 awaits review
- **THEN** the round is superseded, a verdict on it no longer counts, and a fix attempt naming revision 3 is dispatched

#### Scenario: Direction changed while landing
- **WHEN** the human publishes a new task revision while the change holds the landing slot and waits for CI on its base merge
- **THEN** the round is superseded, the change leaves the landing slot, and the fix attempt's result is gated as a new round

#### Scenario: Direction changed while Kawai updates the branch
- **WHEN** the human publishes a new task revision while GitHub merges the base into the change's branch, and that update conflicts
- **THEN** once the update settles, one fix attempt is dispatched, naming the revision, the base head, and the conflicting files, and no update attempt is dispatched

#### Scenario: Direction changed while implementing
- **WHEN** the human publishes a new task revision while the implementer is still working and no round is gating
- **THEN** no attempt is dispatched, the implementer receives the revision notice, and its next result pins the new revision

### Requirement: CI passes only with every check green and the floor covered
CI for a round SHALL pass only when every check reported for the commit has passed, ended neutral, or been skipped, and each floor check run in CI (lint, typecheck, unit tests, and CI end-to-end) is covered by a reported check named in the team's mapping. A pending check SHALL keep the round waiting. Any other conclusion SHALL fail the round unless the flaky rule clears it.

#### Scenario: A docs-only change skips end-to-end
- **WHEN** the repository's workflow skips its mapped end-to-end check for a docs-only commit and every other check passes
- **THEN** CI passes and the skipped check is shown as skipped

#### Scenario: Every reported check counts
- **WHEN** every mapped floor check passes but another reported check fails, and fails again when rerun
- **THEN** the round fails, naming that check

### Requirement: A check that passes on its one rerun is flaky for that round
When a round's CI has failed checks, Kawai SHALL rerun the failed checks once on the same commit. Checks that then pass SHALL be recorded as flaky for that round, with both outcomes, and SHALL NOT fail the round. Flaky SHALL describe the round's evidence, not the check. A check that fails again SHALL fail the round. A round SHALL get at most one rerun.

#### Scenario: A flaky test does not cost a round
- **WHEN** the unit-test check fails, and passes when rerun on the same commit
- **THEN** the round continues to review, and the check is shown as flaky with both runs

#### Scenario: A second failure fails the round
- **WHEN** the end-to-end check fails, and fails again when rerun
- **THEN** the round fails with both runs of the check shown, and no further rerun is requested

### Requirement: The review follows green CI
Once a round's CI passes, Kawai SHALL hand the result to the change's review group as a review handoff. The handoff SHALL name the result, commit, pull request, acceptance rules, the extra checks to attest, the contract identity, and the findings still blocking, and SHALL ask for structured findings on that result through the findings tool. A text-only submission from the handoff's claimant SHALL be refused.

#### Scenario: The review names what to check
- **WHEN** a round's CI passes
- **THEN** the review group receives a handoff naming the result, its commit, the pull request, the acceptance rules, and the extra checks to attest

#### Scenario: Changes requested fail the round
- **WHEN** the review handoff's claimant submits findings whose derived verdict is `fail` on the result
- **THEN** the round fails and its blocking findings go into the fix attempt's instruction

#### Scenario: A verify review lists the open findings
- **WHEN** a fix round's CI passes and F2 and F3 are blocking
- **THEN** the review handoff names F2 and F3 with their clauses and asks for a disposition of each

#### Scenario: The claimant's text-only findings are refused
- **WHEN** the review handoff's claimant submits text with a `fail` verdict and no structured findings
- **THEN** the submission is refused naming the structured form, and the round still waits

### Requirement: Only an independent claimant's verdict counts
Only a `pass` verdict on the round's result from the review handoff's claimant SHALL satisfy the review, and only if the claimant authored none of the change's results in the execution. Other findings SHALL be recorded but SHALL NOT count. When the claimant, following forwards, is such an author, the change SHALL stop as `review-unavailable` as soon as the claim is known, before any findings, naming the claimant.

#### Scenario: The author cannot pass its own work
- **WHEN** a session that submitted one of the change's results, and is not the review handoff's claimant, submits a `pass` verdict on the round's result
- **THEN** the verdict is recorded and the round still waits for the review handoff's claimant

#### Scenario: An author claims the review
- **WHEN** a session that submitted one of the change's results claims the review handoff, before it submits any findings
- **THEN** the change stops as `review-unavailable`, naming that session, and Retry dispatches the review again

### Requirement: A worktree-scoped review group gets the worktree
When the change's review group is worktree-scoped, Kawai SHALL release the worktree's live spawned members before dispatching the review handoff. It SHALL use member release's readiness rules, never killing anyone, and SHALL wait while a member is not ready. Human-created sessions SHALL never be released, and an unscoped review group SHALL leave the implementer in place.

#### Scenario: A finished reviewer gives the worktree back
- **WHEN** a change is back with its implementer after a review, and a spawned member of its worktree-scoped review group is live in the worktree
- **THEN** that member is released once it is ready, so the implementer's instruction is not left waiting for the worktree, and nobody is killed

#### Scenario: Unscoped reviewers leave the implementer working
- **WHEN** a round's CI passes and the review group sets `worktreeScoped: false`
- **THEN** the review handoff is dispatched and the implementer stays live in its worktree

#### Scenario: A busy implementer delays the review
- **WHEN** a round's CI passes, the review group is worktree-scoped, and the implementer awaits an approval
- **THEN** the review handoff waits, the change shows it waits for that member's release with the reason, and nobody is killed

### Requirement: Extra checks are decided by CI or attested in review
An extra check whose name matches a check reported for the round's commit SHALL be decided by that check under the CI rules. Every other extra check SHALL be listed in the review handoff with its description and command, and SHALL be satisfied by the review's `pass`. It SHALL be shown as attested by the reviewer. Kawai SHALL NOT run extra-check commands itself.

#### Scenario: An extra check without a CI job
- **WHEN** a plan adds an extra check that no CI check reports, and the reviewer passes the result
- **THEN** the check is shown as attested by that reviewer, not as verified by CI

#### Scenario: An extra check with a CI job
- **WHEN** a plan's extra check `bundle-size` is reported by CI for the round's commit and passes
- **THEN** the check is shown as verified by CI and is not listed for the reviewer to attest

### Requirement: A failed round returns the change for fixes
When a round fails and no diagnosis opens on it, Kawai SHALL dispatch a fix attempt to the change's implementing group as a handoff. The handoff SHALL carry the failing checks with their links, the blocking findings by id with clause, evidence, and reproduction, the count of other findings, the fix-round count, and the branch head to continue from. A round whose attempt is a fix or update attempt SHALL be a fix round.

#### Scenario: The fix instruction carries the failure
- **WHEN** a round fails on the end-to-end check
- **THEN** the implementing group receives a fix handoff naming the check, its link, and the commit to continue from

#### Scenario: Failed CI skips the review
- **WHEN** a round's CI fails after its rerun
- **THEN** no review handoff is dispatched for that result, and the fix handoff goes to the implementing group

#### Scenario: Only blocking findings are listed
- **WHEN** a round fails with F1 accepted at P1, F2 advisory, and F3 out of contract
- **THEN** the fix handoff lists F1 with its clause, evidence, and reproduction, says two other findings are in `task_get`, and does not list F2 or F3

#### Scenario: A diagnosis holds the fix
- **WHEN** a round fails and a convergence signal fires on its review
- **THEN** no fix handoff is dispatched until the diagnosis card is decided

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

### Requirement: The owner retries a stopped change
The human SHALL be able to retry a stopped change of a running execution under a command id, which replays like Start's. Retry SHALL be refused while the change has a task and that task is closed. A retried change SHALL wait for a slot under the parallel limit.

#### Scenario: Retry needs an open task
- **WHEN** the human retries a change whose task they cancelled
- **THEN** Retry is refused naming the closed task, and once the task is reopened, Retry dispatches the stage's instruction again

#### Scenario: Retry before a task exists
- **WHEN** the human retries a change that stopped as `name-taken` after the foreign branch was removed
- **THEN** Retry is accepted, the names are checked again, and the change is provisioned

### Requirement: Retry runs again the stage the change stopped in
Retry SHALL run the stage of the change's stop reason:
- `diagnosis-escalated`, and a `round-limit` from before the backstop: a fix attempt, with a new fix-round count;
- `instruction-failed` and `task-closed`: that stage's instruction;
- `review-unavailable`: the review handoff;
- `name-taken`: the name check, then provisioning;
- `effect-failed` and `pr-closed`: the effect;
- `effect-unknown`: the effect's inspection first;
- `ci-missing` and `ci-timeout`: CI, with new timeouts.

#### Scenario: Retry after an escalated diagnosis
- **WHEN** the human retries a change stopped as `diagnosis-escalated`
- **THEN** a fix attempt is dispatched, its fix-round count starts again at one, and the retry is recorded with the owner as actor

#### Scenario: Retry after the round limit
- **WHEN** the human retries a change that stopped as `round-limit` before the backstop existed
- **THEN** a fix attempt is dispatched and its fix-round count starts again at one

#### Scenario: Retry after an unknown outcome
- **WHEN** the human retries a change stopped as `effect-unknown` on its merge
- **THEN** Kawai inspects the pull request first, and records the landing if the merge had completed instead of merging again

### Requirement: The owner stops an execution
The human SHALL be able to stop a running execution with a reason under a command id. Nothing more SHALL be scheduled or dispatched for it, and no new effect SHALL start; a running effect SHALL settle and be recorded. Kawai SHALL cancel the execution's unlanded tasks, withdrawing their undelivered instructions and releasing their spawned members. Worktrees, branches, pull requests, results, and landing facts SHALL be kept. Closing the plan SHALL stop its execution the same way.

#### Scenario: Stopping keeps the work
- **WHEN** the human stops an execution while one change is gating and another is waiting
- **THEN** both tasks are cancelled, the gating change's branch and pull request stay as they were, and nothing is merged

#### Scenario: Stop during a merge
- **WHEN** the human stops the execution while a change's merge is running
- **THEN** the merge's outcome is recorded, a completed merge as that change's landing fact with its task accepted, and no later effect starts

### Requirement: Closing an execution task by hand stops its change
When the human closes a task that an execution created, the execution SHALL stop that change as `task-closed`. It SHALL NOT create a replacement task. Retry SHALL resume the change once the human reopens the task.

#### Scenario: The owner cancels one change's task
- **WHEN** the human cancels the task of a running change
- **THEN** that change shows as stopped because its task was closed, and the execution's other changes continue

#### Scenario: Accepting by hand closes without landing
- **WHEN** a human accept of a change's result reaches the server before its review passed
- **THEN** the task is done, the change stops as `task-closed`, and nothing is merged

#### Scenario: The task view does not offer closing as done
- **WHEN** the human views a task a running execution owns
- **THEN** the view offers neither Accept result nor Mark done, says Kawai accepts the task when the change lands, and still offers Mark cancelled

#### Scenario: A hand close while the merge runs
- **WHEN** the human accepts or cancels a change's task while its merge runs
- **THEN** a merge that completes is recorded with its landing fact and the change lands, leaving the task as the human closed it; a merge that fails stops the change as `task-closed` with nothing merged

### Requirement: An execution completes when its changes have landed
When every change of the execution's revision has a landing fact, the execution SHALL finish as completed. If that revision is still the plan's current approved revision and the plan's work is delivered, Kawai SHALL complete the plan as the system, with an event naming the execution. A `direct` plan's work is delivered on landing; an `integration-branch` plan's, only once no landed candidate is unpromoted. Otherwise Kawai SHALL NOT complete the plan, and its lifecycle stays as it was.

#### Scenario: The last landing completes the plan
- **WHEN** the last change of an execution of a `direct` plan lands and its revision is still approved
- **THEN** the execution is completed, and the plan is completed by the system with an event naming the execution

#### Scenario: A newer approved revision keeps the plan open
- **WHEN** an execution's last change lands after the owner approved a later revision of the plan
- **THEN** the execution is completed and the plan stays open

#### Scenario: An integration plan's last landing leaves the plan open
- **WHEN** the last change of an execution of an `integration-branch` plan lands on the integration branch, its revision is still approved, and no promotion has carried it
- **THEN** the execution is completed, the plan stays open and shows Awaiting promotion, and no completion event is written

### Requirement: A running execution keeps its revision
Approving another revision of the plan SHALL NOT change a running execution. It SHALL keep its revision, manifests, tasks, and instructions until the owner applies a newer approved revision to it through Apply. Apply SHALL be the only way a running execution's revision changes, and only forward; manifests SHALL keep the revision current at their dispatch. Without Apply, a newer revision SHALL run only in a new execution that skips changes already landed.

#### Scenario: Approval during an execution
- **WHEN** the owner approves revision 4 while an execution of revision 3 runs
- **THEN** the execution continues on revision 3, and Start for revision 4 is refused as `one-execution` until it finishes or is stopped

#### Scenario: Later instructions keep the revision
- **WHEN** revision 4 is approved but not applied while a change of revision 3's execution awaits review, and the review fails
- **THEN** the fix attempt's instruction and manifest still name revision 3

#### Scenario: Apply moves the execution forward
- **WHEN** the owner applies revision 4 to the running execution of revision 3
- **THEN** the execution's current revision is 4, and its history lists revisions 3 and 4

### Requirement: Execution state survives restart
Executions, change states, attempts, rounds, effects, and landing facts SHALL be durable. After a restart, Kawai SHALL resume each running execution from its stored state. Before repeating any effect whose outcome was not recorded, it SHALL inspect that effect. No attempt SHALL be dispatched twice.

#### Scenario: Restart while CI runs
- **WHEN** the server restarts while a change waits for CI on its pushed commit
- **THEN** after the restart the change still waits for that commit's CI, with no new push, pull request, or dispatch

#### Scenario: Restart after a dispatch
- **WHEN** the server restarts right after a fix attempt was recorded
- **THEN** the attempt's instruction is delivered once, and no second attempt exists for that round

### Requirement: Progress of an executed plan reads landing facts
For a plan with any execution, a change with a landing fact SHALL show as landed. Any other change SHALL show its state in the newest execution: waiting (with what it waits on), provisioning, implementing, gating, landing, or stopped (with its reason). This replaces the linked-task proxy.

#### Scenario: Done tasks are not landed
- **WHEN** a change's task is done but the change has no landing fact
- **THEN** the change does not show as landed

#### Scenario: A stopped change shows its reason
- **WHEN** a change stopped because an effect's outcome could not be decided
- **THEN** plan progress shows it stopped as `effect-unknown`, naming that effect

### Requirement: The Plans view offers Start with its preconditions
Plan detail SHALL offer **Start execution** on the current approved revision while no execution of the plan runs. Its dialog SHALL show each precondition's standing, the landing mode and base branch, the floor checks with their CI mapping, the parallel limit, and each role's effective profiles. It SHALL mint one command id when it opens, and a refusal SHALL show inline with every failing precondition.

#### Scenario: Start refused in the dialog
- **WHEN** the human confirms Start and `landing-ready` fails because `gh` is not authenticated
- **THEN** the dialog shows the refusal naming `landing-ready` and its message, and no execution exists

#### Scenario: Start only on the current approved revision
- **WHEN** a plan has an approved revision and no running execution
- **THEN** **Start execution** is offered on that revision, and on no in-review, superseded, or withdrawn revision

### Requirement: The Plans view shows each change's execution state
For each execution, plan detail SHALL show its state, starter, revision, and start time, and one row per change. Each row SHALL show:
- the change's state and what it waits on;
- its task, branch, and pull request;
- the current instruction's state and holder;
- its attempt and fix-round counts;
- CI checks with flaky marks;
- the review verdict and reviewer;
- each extra check with how it was satisfied;
- the landing fact.

It SHALL update as the execution changes.

#### Scenario: Waiting is explained
- **WHEN** a change waits for its dependency to land
- **THEN** its row says it waits on that dependency, not that it is idle or stuck

#### Scenario: Flaky and attested evidence is labeled
- **WHEN** a round passed with a flaky unit-test check and a reviewer-attested extra check
- **THEN** the row marks the check flaky with both runs, and labels the extra check as attested by the named reviewer

### Requirement: The owner retries and stops from the Plans view
Plan detail SHALL offer **Retry** on each stopped change of a running execution, and **Stop execution**, which asks for a reason. Each command SHALL carry a command id minted when its dialog opens. Every control SHALL disable while disconnected, and refusals SHALL show inline.

#### Scenario: Disconnected controls
- **WHEN** the connection drops while plan detail shows a running execution
- **THEN** Retry and Stop execution are disabled until the connection returns

#### Scenario: Stop states what it cancels and keeps
- **WHEN** the human chooses **Stop execution**
- **THEN** the dialog lists the tasks it cancels and the worktrees, branches, and pull requests it keeps, and confirms only with a reason

### Requirement: Agents read executions but cannot control them
`plan_get` SHALL include the plan's executions with their change states, attempts, rounds, and landing facts. The system prompt's plan note SHALL explain how Kawai's execution tasks work:
- results go through `task_submit_result` and findings through `task_submit_findings`;
- Kawai pushes and merges, and agents do not push the change's branch;
- replies to Kawai's mail are refused.

#### Scenario: The Lead follows an execution
- **WHEN** the Lead calls `plan_get` for a plan with a running execution
- **THEN** the result lists each change's state, its current attempt, and the latest round's evidence

#### Scenario: Implementers are told how results land
- **WHEN** a member receives an instruction from Kawai
- **THEN** its plan note tells it to submit with `task_submit_result` and not to push the change's branch, and a reply to that mail is refused with the same guidance

### Requirement: Execution settings are user-level
Each team's `planExecution` settings SHALL live only in the user-level `~/.kawai/teams.json`, and project files SHALL NOT set them. They SHALL map each floor check run in CI to CI check names, and SHALL set the parallel limit (default 3), the merge method (default merge commit), and the backstop `maxFailedFixRounds` (an integer from 2 to 20, default 5). A malformed value SHALL be logged and its default used. A floor check without a mapping SHALL refuse Start as `landing-ready`.

#### Scenario: Missing end-to-end mapping
- **WHEN** the team's mapping names CI checks for lint, typecheck, and unit tests but none for CI end-to-end
- **THEN** Start is refused as `landing-ready`, naming the unmapped floor check

#### Scenario: A malformed value falls back to its default
- **WHEN** the team's `maxParallelChanges` is the string `"three"`
- **THEN** the problem is logged and the next Start records the default limit of 3

#### Scenario: An out-of-range backstop falls back
- **WHEN** the team's `maxFailedFixRounds` is 1
- **THEN** the problem is logged and the backstop reads 5

### Requirement: Artifact edits never change an execution task's contract
After its task is created, a change's contract SHALL change only when the human publishes a new task revision. Edits to the change's artifacts on its branch, on the base branch, or in any worktree SHALL NOT change the task's contract or its identity.

#### Scenario: Design edited on the change branch
- **WHEN** the implementer commits an edit to the Implementation contract section of the change's `design.md`
- **THEN** the task's contract and identity are unchanged

#### Scenario: Human publishes a new contract
- **WHEN** the human publishes a new revision of a running change's task with a replaced contract
- **THEN** the new revision carries that contract, and the change is returned for re-evaluation as for any new task revision

### Requirement: An undecided dispute holds the round
A round whose review leaves no blocking finding SHALL wait while a finding of the task is disputed. When every dispute is decided, the round SHALL pass if none was upheld, and otherwise fail with the upheld findings as its blocking findings. The change SHALL show what it waits for.

#### Scenario: The round waits for a dispute
- **WHEN** the review of R2 resolves F1 and F2, and F3 is disputed
- **THEN** the round waits and the change shows it waits on the dispute of F3

#### Scenario: An upheld dispute fails the waiting round
- **WHEN** a round waits only on the dispute of F3, and the dispute is upheld
- **THEN** the round fails, and the fix handoff lists F3

### Requirement: Rejected disputes re-gate a failed round's result
When a round that failed only on its review has every finding that blocked it rejected by a decision on its own dispute, its result is pinned to the task's current revision, and the change has no newer result, Kawai SHALL gate that result again as a new round, keeping its CI and the counted review, with the verdict derived from the ledger, and SHALL close the outstanding fix attempt as answered. It SHALL do so once, after a restart as well.

#### Scenario: A refuted review passes without a new commit
- **WHEN** R1's round failed on F1 alone, the developer disputes F1 without submitting a result, and the Lead rejects the dispute
- **THEN** a new round for R1 passes on its kept CI and review, the fix count resets, and the fix attempt reads answered

#### Scenario: A superseded finding is not a refutation
- **WHEN** R1's round failed on F1 and F2, the dispute of F1 is rejected, and a new task revision supersedes F2
- **THEN** no new round is created for R1, and the change waits for a result pinned to the new revision

#### Scenario: A restart between the decision and the re-gate
- **WHEN** Kawai restarts after the dispute's rejection is recorded and before the new round exists
- **THEN** exactly one new round for R1 is created after the restart

### Requirement: An accepted P0 alerts the Lead role
When a round's review accepts a P0 finding, Kawai SHALL send one message tagged `review-p0` to the plan's Lead role, or record a plan event the owner sees when the plan has none, naming the change, the finding, its clause, and its evidence. The alert SHALL NOT change the round or the fix attempt. An unsupported P0 SHALL send no alert.

#### Scenario: A security finding alerts the Lead
- **WHEN** the review of a change accepts F1 at P0
- **THEN** the Lead role receives one `review-p0` message naming the change, F1, its clause, and its evidence, and the fix attempt is dispatched as usual

#### Scenario: An unsupported P0 does not alert
- **WHEN** a review submits a P0 without evidence
- **THEN** no `review-p0` message is sent and the finding reads unsupported

### Requirement: Failed fix rounds count toward the backstop
Kawai SHALL count a change's consecutive failed fix rounds, and when the count reaches the team's backstop it SHALL open a diagnosis instead of stopping the change. The first implementation round SHALL NOT count as a fix round. A passing round and a closed diagnosis SHALL reset the count, flaky checks SHALL NOT fail a round, and the rest of the execution SHALL continue.

#### Scenario: The fifth failed fix round opens a diagnosis
- **WHEN** a change's implementation round fails, no signal fires, and its next five fix rounds also fail under the default backstop
- **THEN** the change waits on a diagnosis naming the backstop, with the last round's evidence, and no sixth fix is dispatched until the card is decided

#### Scenario: A passing round resets the count
- **WHEN** two fix rounds fail, the next round passes, and the landing's update attempt then fails its round
- **THEN** the change shows one failed fix round of five and gets another fix attempt

### Requirement: Branch updates can carry the team's trailers
A team's `planExecution` MAY list `updateMergeTrailers`, at most 8 one-line `Token: value` git trailers. A configured update SHALL persist the branch names, trailers, and head pin. A valid trailer command SHALL use the merges API after checking the open pull request's pinned head. Other commands SHALL use GitHub's update-branch. A malformed settings list SHALL be logged and ignored.

#### Scenario: Configured trailers
- **WHEN** the team's `updateMergeTrailers` is `["Model-Vendor: none"]` and a passed change's branch `feature` is behind `main`
- **THEN** Kawai merges `main` into `feature` with the message `Merge branch 'main' into feature`, a blank line, and `Model-Vendor: none`, and the change lands after the ordered-parent, ancestry, and predicted-tree proof
- **AND** direct landing pins the exact passed round's commit
- **AND** a promotion behind its target uses the team's setting with its promotion branch and target, pins the promotion branch head read for that update, and advances only after the same proof

#### Scenario: No trailers configured
- **WHEN** the team sets no `updateMergeTrailers`
- **THEN** the branch update goes through GitHub's update-branch, pinned to the reviewed head, with the command it had before

#### Scenario: Head moved before the merge
- **WHEN** a command carries valid trailers and the pull request's head differs from its pin at preflight, including after a push between a direct review pass and scheduling
- **THEN** the effect makes no merges call and settles as refused, as GitHub's update-branch refuses a moved head

#### Scenario: A malformed list is ignored
- **WHEN** the team's `updateMergeTrailers` is `["no colon here"]`
- **THEN** the problem is logged, and the branch update goes through GitHub's update-branch
- **AND** a persisted command missing either branch name or carrying an empty, partially invalid, or oversized trailer list uses GitHub's update-branch

#### Scenario: An observed update fails the clean-merge proof
- **WHEN** an observed merge for a valid trailer command does not have exactly two parents with the pin first, has a second parent outside the current base, or differs from the conflict-free predicted tree
- **THEN** direct landing follows the update-attempt path without carrying the prior review, and a promotion fails the update without advancing to CI

#### Scenario: A recovered trailer update keeps its authorization
- **WHEN** Kawai settles a valid persisted trailer command, including after restart or a settings change
- **THEN** the persisted command selects the ordered-parent, ancestry, and predicted-tree proof
- **AND** direct landing can carry the review only if the persisted pin equals the commit of the exact round that authorized the effect

### Requirement: A fix or update attempt prefers the failed result's author
When Kawai dispatches a fix or update attempt whose last dispatched attempt has a result, and no Restart followed that attempt, the handoff SHALL go to the change's implementing group and SHALL name as its preferred session the session that submitted that result. A result submitted by the human or by Kawai SHALL name none. The attempt, its manifest, and its request key SHALL be those of a dispatch without a preference.

#### Scenario: The writer of the failed result gets the fix
- **WHEN** a round whose result session `W` submitted fails its review, `W` is live, idle, and eligible when the fix is routed, and no rule of the implementing group decides
- **THEN** the fix handoff names `W` and `W` receives it

#### Scenario: An archived writer is named and not restored
- **WHEN** a round whose result session `W` submitted fails its review, `W` was archived before the review, and no rule of the implementing group decides
- **THEN** the fix handoff names `W`, `W` stays archived, the group routes the handoff as it does today, and the task journal says `W` was not used because it is archived

#### Scenario: A CI failure returns to its writer
- **WHEN** a round fails on a check with no review, the result's author is live and idle, and no rule of the implementing group decides
- **THEN** the fix handoff names that author and that author receives it

#### Scenario: A rule's pick wins over the preferred writer
- **WHEN** a round whose result idle session `W` submitted fails, and the implementing group's rule picks idle member `B`
- **THEN** the fix handoff names `W` as its preferred session and `B` receives it

#### Scenario: An update attempt returns to its writer
- **WHEN** a passed round's branch update conflicts with the base
- **THEN** the update attempt names the author of that round's result as its preferred session

#### Scenario: A re-pinned fix keeps its writer
- **WHEN** an owed fix for a failed round is replaced by a successor because the plan revision moved with the choice continue
- **THEN** the successor names the author of that round's result

#### Scenario: The manifest does not record the preference
- **WHEN** the same fix is dispatched once with a preferred session and once without
- **THEN** the two attempts have the same manifest hash and request key

### Requirement: An Adapt fix without a result prefers the current implementer
When a fix attempt follows a dispatched attempt that has no result, and Kawai's records show an Adapt decision (from Apply or from a pause) with no Restart since that dispatch, the handoff SHALL name the claimant of the implementer assignment that Adapt itself replaced, re-sends and forwards included, also after that assignment is superseded. It SHALL name none when the Adapt replaced no assignment of that attempt, or an unclaimed one. What Apply and a pause resolution commit SHALL be unchanged.

#### Scenario: The developer mid-work receives the Adapt fix
- **WHEN** the owner applies a revision choosing adapt for change `ui` while session `W` holds its implement attempt
- **THEN** the fix attempt naming the new revision names `W` as its preferred session

#### Scenario: A pause Adapt on the first plan revision
- **WHEN** the owner resolves a pause with adapt while session `W` holds the implement attempt and no revision was ever applied to the execution
- **THEN** the fix attempt names `W`, whether it is sent at once or after a hold is released

#### Scenario: A re-sent assignment names its current claimant
- **WHEN** the implement instruction was sent again and session `V` claimed the re-send, and the owner then chooses adapt
- **THEN** the fix attempt names `V`

#### Scenario: A forwarded instruction names its last holder
- **WHEN** session `W` forwarded the implement instruction, session `V` claimed the forward, and the owner then resolves a pause of it with adapt
- **THEN** the fix attempt names `V`

#### Scenario: The replaced assignment still names its holder
- **WHEN** the owner's adapt has superseded the implement assignment session `W` claimed, and the fix is sent after a hold is released
- **THEN** the fix attempt names `W`

#### Scenario: An assignment another decision replaced is not used
- **WHEN** the standing assignment the owner's adapt supersedes is the change's review handoff
- **THEN** the fix attempt does not name that handoff's claimant

#### Scenario: An unclaimed attempt names nobody
- **WHEN** the owner applies a revision choosing adapt for a change whose implement attempt no session has claimed
- **THEN** the fix attempt names no preferred session

#### Scenario: Adapt before the first assignment names nobody
- **WHEN** the owner applies a revision choosing adapt before the change's first implement dispatch has committed
- **THEN** the fix attempt names no preferred session

### Requirement: A re-review prefers the previous reviewer
When Kawai dispatches a review handoff for a change that already has a counted review in the execution, the handoff SHALL go to the review group and SHALL name the claimant of the newest counted review as its preferred session. A first review, and a review restarted by a pause decision, sent at once or owed, SHALL name none. An author of one of the change's results SHALL never be named for its review. A fix dispatched for a task revision after a review restart SHALL follow the fix rule.

#### Scenario: The reviewer of round 1 is named for round 2
- **WHEN** reviewer `R` failed round 1 and round 2's CI passes
- **THEN** round 2's review handoff names `R` as its preferred session

#### Scenario: A live previous reviewer reviews the next round
- **WHEN** reviewer `R` failed round 1, is live, idle, and eligible when round 2's review is routed, and no rule of the review group decides
- **THEN** `R` receives round 2's review handoff with the findings to dispose of

#### Scenario: An archived previous reviewer is not restored
- **WHEN** reviewer `R` failed round 1 and was archived for the fix, round 2's CI passes, and no rule of the review group decides
- **THEN** `R` stays archived and the review group routes the handoff as it does today

#### Scenario: A rule's pick wins over the preferred reviewer
- **WHEN** reviewer `R` failed round 1 and is idle, round 2's CI passes, and the review group's rule picks idle member `B`
- **THEN** round 2's review handoff names `R` as its preferred session and `B` receives it

#### Scenario: The first review has no preference
- **WHEN** a change's first round passes CI
- **THEN** the review handoff names no preferred session and is routed as before

#### Scenario: An author is never the preferred reviewer
- **WHEN** the claimant of the newest counted review later submitted a result of the change
- **THEN** the next review handoff names no preferred session

#### Scenario: A restarted review is fresh
- **WHEN** the owner resolves a pause of a review with restart, and the review handoff is sent at once or after a hold is released
- **THEN** the restarted review handoff names no preferred session

#### Scenario: A revision fix after a review restart returns to its writer
- **WHEN** the owner resolves a pause of a review with restart while the round waits for a task revision, and Kawai then dispatches that round's fix
- **THEN** no review handoff is sent for the restart, and the fix names the author of the round's result

### Requirement: Fresh and reassigned work carries no preference
A change's first implement attempt SHALL name no preferred session. An attempt that follows a Restart decision, from Apply or from a pause, SHALL name none until an attempt after that Restart has been dispatched, even when it is a fix that carries earlier answers. A Restart of a review is not a Restart of the change's attempts. After a diagnosis decided with `Reassign`, fix and update attempts of the change in that execution SHALL name none.

#### Scenario: Reassigned fixes do not return to the earlier writer
- **WHEN** a diagnosis is decided with `Reassign to senior-devs` and the fix is dispatched
- **THEN** the handoff goes to `senior-devs` with no preferred session

#### Scenario: An applied Restart is fresh work
- **WHEN** an applied plan revision restarts a change whose newest attempt is a claimed fix
- **THEN** the attempt it dispatches names no preferred session

#### Scenario: A pause Restart that carries answers is fresh work
- **WHEN** the owner resolves a pause of a fix with restart, and the replacement fix carries the earlier round's answers
- **THEN** the replacement names no preferred session, whether it is sent at once or after a hold is released

#### Scenario: A re-sent attempt restarted by a pause is fresh work
- **WHEN** a fix was sent again, the owner pauses it and resolves the pause with restart
- **THEN** the replacement names no preferred session

#### Scenario: A pause Restart then an applied Adapt, before any send
- **WHEN** session `W` holds a paused implement attempt, the owner resolves the pause with restart, and then applies a revision choosing adapt before the restarted attempt is sent
- **THEN** one fix handoff is dispatched and it names no preferred session

#### Scenario: An applied Adapt then the Restart of the open pause, before any send
- **WHEN** session `W` holds a paused implement attempt, the owner applies a revision choosing adapt while the pause is open, and then resolves that pause with restart
- **THEN** one handoff is dispatched and it names no preferred session

#### Scenario: Adapt after a dispatched Restart names the new holder
- **WHEN** a Restart's attempt was dispatched and claimed by session `V`, and the owner then chooses adapt before `V` submits a result
- **THEN** the fix attempt names `V`

#### Scenario: A re-pinned Restart stays fresh
- **WHEN** a Restart's owed attempt is replaced by a successor after the owner chose continue for a later revision
- **THEN** the successor names no preferred session

### Requirement: The preference changes no release and has one journaled outcome
Neither Kawai's execution nor routing SHALL restore, release, or hold back the release of a session because a handoff names it: the releases before a review and after one are unchanged. For each handoff that named a preferred session Kawai SHALL journal once on the task whether that session took it or was not used, with routing's reason, in the transaction that first claims the message or clears the preference. Later claims SHALL add no entry.

#### Scenario: A fix waits for the reviewer's release as before
- **WHEN** a round fails its review and the reviewer is still live in the change's worktree
- **THEN** the fix handoff waits for the worktree as it does today, the reviewer is released as today, and no session is restored for the handoff

#### Scenario: A context-exhausted writer is not preferred
- **WHEN** a round fails, its result's author is live and flagged context-exhausted, and no rule of the implementing group decides
- **THEN** the fix is routed as a handoff without a preference and the task journal says the preferred session was not used because it is context-exhausted

#### Scenario: A claim repeated after a restart adds no entry
- **WHEN** no rule decides, the preferred session's claim is committed and journaled, the server restarts before the message is pushed, and the message is claimed again
- **THEN** the task journal holds one entry for that handoff

#### Scenario: A rolled-back claim leaves no entry
- **WHEN** the claim's transaction fails before it commits
- **THEN** the task journal holds no entry for that handoff and the message still names its preferred session

#### Scenario: A requeued handoff keeps its one entry
- **WHEN** a member's claim of the handoff is committed and journaled, the message is pushed, the server restarts, the transcript has no receipt, and another member claims the requeued message
- **THEN** the task journal holds one entry for that handoff
