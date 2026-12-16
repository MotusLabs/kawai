# Spec Delta

## MODIFIED Requirements

### Requirement: The human closes and reopens plans
The human SHALL complete, cancel, or reopen a plan. Cancelling SHALL require a reason. Completing SHALL require an approved revision, plus a reason when any of its changes is not done or while the plan awaits promotion. Closing SHALL leave linked tasks, revisions, and drafts untouched. Every lifecycle action SHALL be recorded as an append-only plan event with actor, reason, and command id.

#### Scenario: Completing with unfinished changes needs a reason
- **WHEN** the human completes a plan while one change's linked tasks are still active
- **THEN** completion is refused until a reason is given, and the reason is recorded in the plan event

#### Scenario: Completing an unpromoted plan needs a reason
- **WHEN** the human completes a plan that shows Awaiting promotion, without a reason
- **THEN** completion is refused naming the unpromoted work, and with a reason the plan completes and records it

#### Scenario: Cancel without a reason refused
- **WHEN** the human cancels a plan with an empty reason
- **THEN** the plan stays open and the refusal asks for a reason

#### Scenario: Reopen
- **WHEN** the human reopens a cancelled plan
- **THEN** the plan is open again, accepts submissions and approvals, and its history shows both events

#### Scenario: Close is idempotent by command id
- **WHEN** a close command is resent after its result was lost, and later the same command id is sent with the other outcome
- **THEN** the resend returns the recorded close without a second event, and the other outcome is refused naming `outcome`

### Requirement: Plan state is derived from lifecycle, approval, and links
While a plan is open, its displayed state SHALL be Draft without an approved revision, Awaiting promotion while its work awaits it, Ready with an approved revision and no linked tasks, and In progress with linked tasks; a closed plan shows Completed or Cancelled. Work awaits it when the last execution ran the current approved revision on an integration branch and completed, and a landed candidate is unpromoted. Only the lifecycle SHALL be stored; the displayed state SHALL be derived when read.

#### Scenario: Ready becomes In progress
- **WHEN** a task is linked to a change of a Ready plan
- **THEN** the plan shows In progress without any plan write

#### Scenario: Draft until approved
- **WHEN** an open plan has revisions in review but none approved
- **THEN** it shows Draft

#### Scenario: Landed but unpromoted
- **WHEN** an `integration-branch` plan's execution of its current approved revision completes and no promotion has carried its last landed candidate
- **THEN** the plan shows Awaiting promotion, with lifecycle `open`, without any plan write

#### Scenario: A direct revision after integration work merged outside Kawai
- **WHEN** revision 1 landed on an integration branch, its commit reached the default branch through a merge outside Kawai, and the owner approves and starts direct revision 2, whose last change lands
- **THEN** the system completes the plan on that landing as for any direct plan, and once the owner reopens it, it shows In progress, not Awaiting promotion

#### Scenario: A new revision leaves Awaiting promotion
- **WHEN** the owner approves a later revision of a plan that shows Awaiting promotion
- **THEN** the plan shows In progress, and Promote stays offered while its landed work is unpromoted

### Requirement: The Plans list hides closed plans by default
The Plans list SHALL show only open plans (displayed state Draft, Ready, In progress, or Awaiting promotion) by default. A Show closed plans toggle SHALL list every plan, and its label SHALL state how many closed plans it would reveal. The toggle SHALL apply to the list only; opening a plan by its id SHALL show its detail whatever its state. The toggle SHALL be kept per team for as long as the browser tab is open, never sent to the server.

#### Scenario: Closed plans hidden by default
- **WHEN** a team has plans in the states Draft, In progress, Completed, and Cancelled and the human opens the Plans list
- **THEN** only the Draft and In progress plans are listed, and the toggle reads Show closed plans (2)

#### Scenario: Toggle shows every plan
- **WHEN** the human turns Show closed plans on for that team
- **THEN** all four plans are listed in the server's order

#### Scenario: Closed plan opened by id
- **WHEN** the URL names a Completed plan while closed plans are hidden
- **THEN** that plan's detail opens, and **← All plans** returns to the list with the plan still hidden

#### Scenario: Toggle survives a visit to a plan
- **WHEN** the human turns the toggle on, opens a plan, and goes back to the list
- **THEN** the toggle is still on and the closed plans are still listed

#### Scenario: Only closed plans
- **WHEN** every plan of the team is closed and the toggle is off
- **THEN** the list says there are no open plans and offers the toggle, instead of saying the team has no plans

#### Scenario: A plan awaiting promotion stays listed
- **WHEN** a team has one plan that shows Awaiting promotion and one Completed plan, and the human opens the Plans list
- **THEN** the Awaiting promotion plan is listed, and the toggle reads Show closed plans (1)
