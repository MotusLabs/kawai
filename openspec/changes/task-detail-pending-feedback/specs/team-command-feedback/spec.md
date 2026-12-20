# Spec Delta

## Purpose

How a Team page control shows a command between the click and the server's
answer, settles it on that command's own result, and keeps a settled success,
together with the correlated result frames and replay keys behind it.

## ADDED Requirements

### Requirement: A team-key move keeps the task view's waits
When a team's task view moves to a key that already has one, every request either view sent SHALL stay owed until its own result or a dropped connection, and a command whose outcome is unknown SHALL keep its replay key for a resend of the same payload. The Tasks area shown under the moved key SHALL keep that view's selection and create form; otherwise the existing view's stay. A request from a form not kept SHALL disable the controls without a label and change no form.

#### Scenario: A moved request keeps the controls disabled
- **WHEN** a task request sent under the old key still waits and the view moves onto an existing view under the new key
- **THEN** the task controls stay disabled until that request's result arrives, and the result settles it

#### Scenario: A resend after the move replays the key
- **WHEN** a publish sent under the old key lost its result to a dropped connection, the view moved onto an existing view, and the human sends the same publish again
- **THEN** the resent request carries the original request key

#### Scenario: A changed payload after the move mints a new key
- **WHEN** after such a move the human publishes a different direction for the same task
- **THEN** the request carries a new request key

#### Scenario: The Tasks area on screen keeps its form
- **WHEN** the Tasks area is shown under the old key with a typed create form and the view moves onto an existing view
- **THEN** the form keeps every typed field and the same selection under the new key

#### Scenario: A background create settles without touching the form
- **WHEN** a create sent from a form the merge did not keep succeeds
- **THEN** its wait ends and the kept form, its fields and the selection are unchanged

#### Scenario: A background refusal shows on the view
- **WHEN** a request sent from a form the merge did not keep is refused
- **THEN** the refusal shows as the task view's alert and the kept form is unchanged

### Requirement: Task detail sections show their own request in flight
In the task detail's Results, Findings, Release, Publications, publication handoff and direction editor sections, the control that sent a request SHALL read "Working…", disabled and with `aria-busy="true"`, until that request's result, whenever it renders, including on Today. Other task controls SHALL disable without the label, and a confirmation's Cancel or Close SHALL stay disabled while its own request waits.

#### Scenario: Accept result shows its pending label
- **WHEN** the human confirms Accept result on a result and the server has not answered
- **THEN** that confirm reads "Working…" with `aria-busy="true"`, and Recheck and the other task controls are disabled without the label

#### Scenario: One dispute decision reads pending
- **WHEN** the human chooses Uphold on a disputed finding and the server has not answered
- **THEN** that Uphold reads "Working…" while its Reject and every other finding's decisions are disabled without the label

#### Scenario: A collapsed section shows the label again
- **WHEN** a Notify request waits, the human collapses Publications and expands it again before the result
- **THEN** that Notify reads "Working…" again

#### Scenario: The result clears the label
- **WHEN** the result for the pending request arrives, accepted or refused
- **THEN** the control reads its plain label and the task controls are enabled again

#### Scenario: Cancel waits with its confirmation
- **WHEN** the release confirmation's request waits
- **THEN** its Cancel is disabled until the result
