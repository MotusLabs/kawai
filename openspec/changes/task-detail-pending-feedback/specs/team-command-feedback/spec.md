# Spec Delta

## Purpose

How a Team page control shows a command between the click and the server's
answer, settles it on that command's own result, and keeps a settled success,
together with the correlated result frames and replay keys behind it.

## ADDED Requirements

### Requirement: A team-key move keeps the task view's waits
When a task view moves to a key that has one, every request either view sent SHALL stay owed until its result or a dropped connection, which releases it mounted or not. A request key SHALL never be sent again for a request that succeeded under it. The view the Tasks area showed under the moved key, else the existing one, SHALL keep its selection and form; the other's create, assign and preview requests SHALL disable controls unlabelled, never writing that form.

#### Scenario: A moved request keeps the controls disabled
- **WHEN** a task request sent under the old key still waits and the view moves onto an existing view under the new key
- **THEN** the task controls stay disabled until that request's result arrives, and the result settles it

#### Scenario: A resend after the move replays the key
- **WHEN** a publish sent under the old key lost its result to a dropped connection, the view moved onto an existing view, and the human sends the same publish again
- **THEN** the resent request carries the original request key

#### Scenario: A changed payload after the move mints a new key
- **WHEN** after such a move the human publishes a different direction for the same task
- **THEN** the request carries a new request key

#### Scenario: A succeeded key is not replayed
- **WHEN** a Retry notification lost its result, its resend under the same key succeeded, and the notice fails again so the human presses Retry notification
- **THEN** the new request carries a new request key

#### Scenario: The Tasks area on screen keeps its form
- **WHEN** the Tasks area is shown under the old key with a typed create form and the view moves onto an existing view
- **THEN** the form keeps every typed field and the same selection under the new key

#### Scenario: A background create settles without touching the form
- **WHEN** a create sent from a form the merge did not keep succeeds
- **THEN** its wait ends and the kept form, its fields and the selection are unchanged

#### Scenario: A background refusal shows on the view
- **WHEN** a request sent from a form the merge did not keep is refused
- **THEN** the refusal shows as the task view's alert and the kept form is unchanged

#### Scenario: A detail assign from the other view leaves the create form
- **WHEN** a detail Assign sent under the old key succeeds or is refused after the move, while the kept view holds a typed create form
- **THEN** the create form, its request key and its retry state are unchanged

#### Scenario: A resend of a dropped create replays its key
- **WHEN** a create from a form the merge did not keep lost its result to a dropped connection, and the human creates the same task from the kept form
- **THEN** the create request carries the dropped create's request key

#### Scenario: A key with an unknown outcome replays with its sent payload
- **WHEN** a publish lost its result to a dropped connection and the human sends the same publish again
- **THEN** the request carries the original request key and the same payload

#### Scenario: A committed create hands its key to the first assign
- **WHEN** the create leg of a create-and-assign sent from the Tasks form on screen succeeds, and that form is still the current one
- **THEN** exactly one assign request is sent, carrying the create's request key

#### Scenario: A create from a form the merge dropped sends no assign
- **WHEN** a create-and-assign's create succeeds after the merge dropped its form, before any assign was sent
- **THEN** no assign request is sent, also after a reconnect, and the task is listed unassigned

#### Scenario: An unchanged Create after a refusal reuses its key
- **WHEN** a create is refused, no create of the same fields from a form the merge did not keep lost its result, and the human presses Create again without changing the form
- **THEN** the create request carries the same request key and the same fields

#### Scenario: A lost create's key wins over a refused one
- **WHEN** the kept form's create was refused, a create from a form the merge did not keep lost its result to a dropped connection, and the human presses Create on the kept form with the lost create's fields, changed or not
- **THEN** the create request carries the lost create's request key and no new key is minted

#### Scenario: An unchanged retry after a refused assignment reuses the key
- **WHEN** a create-and-assign's assign leg is refused and the human presses Retry assignment without changing the target, worker or instruction
- **THEN** the retry carries the same request key and the same assignment

#### Scenario: A changed retry after a refused assignment takes a new key
- **WHEN** a create-and-assign's assign leg is refused and the human changes the worker or instruction, then presses Retry assignment
- **THEN** the retry carries a new request key with the changed assignment

#### Scenario: A succeeded create is not replayed
- **WHEN** a create from a form the merge did not keep was resent under its key after a dropped connection, that resend succeeded, and the human creates the same task again from the kept form
- **THEN** the create request carries a new request key

#### Scenario: A lost assignment replays its own payload
- **WHEN** a create-and-assign's create committed, its assign result was lost to a dropped connection, the merge did not keep its form, and the human creates the same task from the kept form with a changed worker or instruction
- **THEN** no create request is sent, and one assign request carries the original request key, target, worker and instruction

#### Scenario: The kept view's own detail assign shows its result
- **WHEN** after a move the kept view's own detail Assign succeeds
- **THEN** the assignment result is shown and the dispatch preview is cleared, while the create form is unchanged

#### Scenario: A dropped connection releases an unmounted view's waits
- **WHEN** an Accept result was sent from Today, the item was collapsed, and the connection drops and returns
- **THEN** on expanding the item the task's controls are enabled with their plain labels

#### Scenario: No assign leg is sent while disconnected
- **WHEN** a create-and-assign form's create committed, its assign leg waits, and the connection drops
- **THEN** no assign request is sent until the connection returns, and then one is sent under the form's request key

### Requirement: Task detail sections show their own request in flight
In the task detail's Results, Findings, Release, Publications, publication handoff and direction editor sections, the control that sent a request SHALL read "Working…", disabled with `aria-busy="true"`, until that request's result, whenever it renders, including on Today. Other task controls SHALL disable without the label. Until that result, the input it sent SHALL not change, and its Cancel or Close SHALL stay disabled; the input SHALL survive a collapse.

#### Scenario: Accept result shows its pending label
- **WHEN** the human confirms Accept result on a result and the server has not answered
- **THEN** that confirm reads "Working…" with `aria-busy="true"`, and Recheck and the other task controls are disabled without the label

#### Scenario: One dispute decision reads pending
- **WHEN** the human chooses Uphold on a disputed finding and the server has not answered
- **THEN** that Uphold reads "Working…" while its Reject and every other finding's decisions are disabled without the label

#### Scenario: An equal finding id on another task does not read pending
- **WHEN** task A's Uphold F1 waits and the human selects task B, which has its own disputed F1
- **THEN** task B's Uphold F1 reads its plain label, disabled

#### Scenario: A collapsed section shows the label again
- **WHEN** a Notify request waits, the human collapses Publications and expands it again before the result
- **THEN** that Notify reads "Working…" again

#### Scenario: A confirmation keeps its reason across a collapse
- **WHEN** the human confirms Accept result with a reason, then collapses and expands Results, or Today's item, before the result
- **THEN** the confirmation is shown with the same reason and its confirm reads "Working…"

#### Scenario: A sent confirmation keeps its input through a team-key move
- **WHEN** Accept result was sent from Today with reason X and the item collapsed, the existing view under the new key holds an unsent Accept confirmation on the same result with another reason, the team key moves, and the item is expanded before the result
- **THEN** the confirmation shows reason X and its confirm reads "Working…"

#### Scenario: A sent reason cannot be edited while its request waits
- **WHEN** the human confirms Accept result with reason X and, before the result, tries to change the reason
- **THEN** the reason field is disabled and still shows X, and X is what the confirmation keeps, also after a team-key move

#### Scenario: A refusal re-enables editing the sent input
- **WHEN** the Accept result request is refused and the human changes the reason
- **THEN** the reason field accepts the change

#### Scenario: A reconnect re-enables editing the sent input
- **WHEN** Accept result was sent with reason X, its reply was lost to a dropped connection, and after reconnecting the result is still offered for acceptance
- **THEN** the Accept confirmation is enabled and the reason field accepts a change

#### Scenario: The result clears the label
- **WHEN** the result for the pending request arrives, accepted or refused
- **THEN** the control reads its plain label and the task controls are enabled again

#### Scenario: Cancel waits with its confirmation
- **WHEN** the release confirmation's request waits
- **THEN** its Cancel is disabled until the result
