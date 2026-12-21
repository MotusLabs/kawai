# team-command-feedback Specification

## Purpose

How a Team page control shows a command between the click and the server's
answer, settles it on that command's own result, and keeps a settled success,
together with the correlated result frames and replay keys behind it.

## Requirements

### Requirement: A Team command control shows its request in flight
From the click until the command's correlated result or the loss of the connection, a Team control's command SHALL block every command on its target, and a second activation SHALL send nothing. The clicked control, while rendered, SHALL be disabled, carry `aria-busy="true"` and show its pending label. Every other control of the target that the current data still renders SHALL be disabled without that label.

#### Scenario: A click marks the control pending
- **WHEN** the human clicks Retry on a dead-lettered message in Conversations › Delivery
- **THEN** exactly one `team-mailbox-retry` frame is sent, the Retry button is disabled, has `aria-busy="true"` and reads "Retrying…", and Discard is disabled and not busy

#### Scenario: A second activation while pending sends nothing
- **WHEN** the Retry button is pending and its click handler runs again
- **THEN** no second frame is sent and the button stays pending

#### Scenario: A row that changes before the result keeps the guard
- **WHEN** a Retry for dead message M is pending and Threads applies a push showing M queued before the result
- **THEN** Threads shows M's Cancel disabled and not busy, and no Retry or Discard for M

#### Scenario: A result for another request leaves the control pending
- **WHEN** a pending control receives a result frame whose correlation id is not its own
- **THEN** the control stays disabled and pending and shows no refusal

### Requirement: A settled success holds until its target changes
On a successful result, each view SHALL release a message's controls at once if its data since the click shows the transition or no message, and otherwise hold every command on the message disabled, with the done label on the clicked action if offered, until its data for the message updates after the result. A chat request SHALL hold until it leaves the pending list. Results for a held or older id SHALL NOT be shown.

#### Scenario: Success holds the control
- **WHEN** a pending Approve once on Today receives `chat-request-result` with `ok: true` for its own `clientRequestId`
- **THEN** both Approve once and Deny are disabled, the item reads "Approved", and no refusal is shown

#### Scenario: A later refusal does not replace the success
- **WHEN** a success for message M is held and a refusal for M arrives for the held request's id or an older id
- **THEN** the controls still show the held success and no refusal, and after the release no alert appears for it

#### Scenario: A result before the data holds the old controls
- **WHEN** a Retry on dead message M in Delivery receives its `ok: true` result before any snapshot showing M changed
- **THEN** Retry is disabled and reads "Retried", Discard is disabled with its plain label, nothing is busy, and clicking either sends no frame and shows no alert

#### Scenario: The next snapshot releases the control
- **WHEN** a Retry success for M is held in Delivery and the next applied mailbox snapshot shows M queued
- **THEN** M shows an enabled Cancel with its plain label

#### Scenario: Data before the result releases at the result
- **WHEN** a Retry for M is pending, the view applies data showing M queued, and then the `ok: true` result arrives
- **THEN** M's Cancel is enabled at the result with no further frame, and a Retry handler captured before the change sends nothing

#### Scenario: A message dead again shows fresh controls
- **WHEN** a Retry success for dead message M is held in Delivery with no newer data, and the first applied snapshot after the result shows M dead again
- **THEN** Retry and Discard for M are enabled with their plain labels

#### Scenario: A message dead again in Threads shows fresh controls
- **WHEN** the human retries dead message M from Threads, its result arrives before any push for M, and a later applied push covering M shows M dead again
- **THEN** Threads shows enabled Retry and Discard for M, whether or not Delivery was ever opened, while a push for another row alone leaves them held

#### Scenario: A delivery item that returns to Today shows fresh controls
- **WHEN** the human retries uncertain M from Today, a full workspace frame drops M's item, and a later full frame shows M uncertain again
- **THEN** that item shows enabled Retry and Discard with their plain labels, and an attention-only frame alone changes nothing

#### Scenario: Another view's release does not unlock a stale view
- **WHEN** a Retry success for M is released in Threads and still held in Delivery, and the human starts a new command on M from Threads
- **THEN** Delivery keeps the old success held until its own data for M updates

### Requirement: Refusals come from the correlated result and show inline
A refused correlated result SHALL re-enable the control and show the result's `error` text inline under it as an alert. A correlated result SHALL settle and show only on the control that sent its id. An untagged `error` frame SHALL NOT be shown as the refusal of a control that sent a correlation id. The next click SHALL clear the shown refusal.

#### Scenario: A refusal shows inline
- **WHEN** a pending Cancel receives `team-mailbox-result` with `ok: false` and `error` E for its own `requestId`
- **THEN** Cancel is enabled again and an alert under it reads E

#### Scenario: An untagged error is not a refusal
- **WHEN** a Cancel that sent a `requestId` is pending and an untagged `error` frame arrives
- **THEN** Cancel stays pending and no refusal is shown

#### Scenario: A Rework refusal does not show on the composer
- **WHEN** the Threads composer has a send pending and a refused `team-message-send-result` for ReworkControl's request arrives
- **THEN** the composer stays pending and shows no error, and the refusal shows under ReworkControl's Send

#### Scenario: A new click clears the refusal
- **WHEN** a refusal is shown under Retry and the human clicks Retry again
- **THEN** the alert is gone and Retry is pending

### Requirement: A lost connection releases pending controls
When the connection drops or is replaced, every pending Team control SHALL return to its normal eligibility for the current data as soon as it is connected again, showing no refusal, because the result of its request can no longer arrive. A held success SHALL stay held until its view applies data for its target, and a refusal SHALL be kept.

#### Scenario: Reconnect releases a pending control
- **WHEN** Discard is pending and the connection is replaced before its result arrives
- **THEN** after the reconnect Discard is enabled, not busy, and shows no refusal

#### Scenario: Reconnect keeps a held success until the data
- **WHEN** a Retry success for M is held in Delivery and the connection is replaced
- **THEN** after the reconnect M's controls stay held until the re-open's snapshot is applied, and then show M's current controls

#### Scenario: Reconnect releases routing reload
- **WHEN** Reload routing rules is pending and the connection is replaced before its result arrives
- **THEN** after the reconnect the button is enabled and reads "Reload routing rules"

#### Scenario: Reconnect releases the composer
- **WHEN** the Threads composer's send is pending and the connection is replaced before its result arrives
- **THEN** after the reconnect the composer's fields are enabled and no error is shown, and Send is enabled once a new body is typed

#### Scenario: Reconnect releases Load more
- **WHEN** messages Load more is pending and the connection is replaced before its page arrives
- **THEN** after the reconnect Load more is enabled

### Requirement: Controls that already track a pending request show it
Each control whose store already tracks its request in flight SHALL render through the shared pending behaviour with the pending label design.md table P assigns: plan commands, task actions, strategy actions, metrics commands, the message composer's Send, Let it continue, and the audit and messages Load more buttons. The control that sent the request SHALL show the pending label.

#### Scenario: A plan command shows its pending label
- **WHEN** the human confirms a plan command dialog and its `team-plan-result` has not arrived
- **THEN** that dialog's confirm button is disabled, has `aria-busy="true"` and shows its table P pending label, and the other plan controls are disabled without it

#### Scenario: A task action shows its pending label
- **WHEN** the human clicks a task status button in the task detail and its `team-task-result` has not arrived
- **THEN** that button shows its table P pending label and is busy

#### Scenario: Let it continue shows its pending label
- **WHEN** the human clicks Let it continue and its `team-workspace-rework-ack-result` has not arrived
- **THEN** the button reads "Continuing…" and is busy

### Requirement: Mailbox commands answer with a correlated result
A `team-mailbox-cancel`, `team-mailbox-retry` or `team-mailbox-discard` that carries a `requestId` SHALL be answered to the sending connection with one `team-mailbox-result` carrying that `requestId`, the `messageId`, the action and `ok`, plus `error` when refused, for every outcome including an unknown team or a foreign message, and with no `error` frame. The client SHALL settle the control the same way whether this result arrives before or after the snapshot showing the change.

#### Scenario: A cancel succeeds
- **WHEN** the human cancels a queued message with `requestId` R
- **THEN** the sender receives `team-mailbox-result` with `requestId` R, `action: 'cancel'` and `ok: true`, and the next Delivery snapshot no longer lists the message

#### Scenario: A snapshot before the result keeps the control pending
- **WHEN** a Retry for message M is pending and a snapshot showing M queued arrives before its result
- **THEN** M shows a disabled Cancel that is not busy until the `ok: true` result, and at the result Cancel is enabled with no second snapshot and no refusal

#### Scenario: A retry is refused
- **WHEN** a retry with `requestId` R names a message that is no longer dead or uncertain
- **THEN** the sender receives `team-mailbox-result` with `requestId` R, `ok: false` and the refusal text, and no `error` frame

#### Scenario: A foreign message is refused
- **WHEN** a discard with `requestId` R names a message of another team
- **THEN** the sender receives `team-mailbox-result` with `requestId` R, `ok: false` and "Message does not belong to this team", and nothing changes

### Requirement: Hand off echoes its request and keeps an earlier success
A `team-mailbox-hand-off` that carries a `requestId` SHALL be answered with `team-mailbox-hand-off-result` echoing it for every outcome, with no `error` frame. The client SHALL keep hand-off results per message, show a success inline, and never let a refusal replace a success already shown for the same message.

#### Scenario: A hand-off success shows inline
- **WHEN** Hand off with `requestId` R succeeds
- **THEN** the sender receives `team-mailbox-hand-off-result` with `requestId` R, `ok: true` and `forwardedId`, and the form reads "Handed off"

#### Scenario: A later refusal keeps the success
- **WHEN** the view holds `ok: true` for message M and then applies `ok: false` for M
- **THEN** the form for M still reads "Handed off" and shows no refusal

#### Scenario: Results for different messages are independent
- **WHEN** the view applies `ok: true` for message M and then `ok: false` for message N
- **THEN** M reads "Handed off" and N shows its refusal

### Requirement: Chat request commands answer with a correlated result
A `chat-approval`, `chat-answer` or `chat-question-hold` that carries a `clientRequestId` SHALL be answered to the sending connection with one `chat-request-result` carrying the `sessionId`, the chat `requestId`, the `clientRequestId`, the action and `ok`, plus `error` when refused, and with no `error` frame. Approve once, Deny, Allow, Submit answers and Wait for me SHALL send one and show its pending and settled states.

#### Scenario: An approval succeeds
- **WHEN** the human clicks Approve once with `clientRequestId` C on a pending approval
- **THEN** the sender receives `chat-request-result` with `clientRequestId` C, `action: 'approval'` and `ok: true`

#### Scenario: An answer is refused
- **WHEN** Submit answers with `clientRequestId` C names a question that is no longer pending
- **THEN** the sender receives `chat-request-result` with `clientRequestId` C, `ok: false` and the refusal text, and the form shows it inline

#### Scenario: Wait for me shows its pending state
- **WHEN** the human clicks Wait for me and the result has not arrived
- **THEN** the button is disabled, busy and reads "Holding…"

#### Scenario: A hold does not block the answer
- **WHEN** Wait for me has succeeded and the human fills the answers
- **THEN** Submit answers is enabled and sends one `chat-answer`

#### Scenario: The held event before the hold result
- **WHEN** Wait for me is pending, the held event removes the deadline, and the hold result arrives after it
- **THEN** no Wait for me control remains and Submit answers stays usable

#### Scenario: A removed session answers with a result
- **WHEN** Approve once with `clientRequestId` C is sent for a session that no longer exists
- **THEN** the sender receives `chat-request-result` with `clientRequestId` C, `ok: false` and "Unknown chat session <id>", and no `error` frame

### Requirement: A keyed team message send replays
A `team-message-send` that carries a `commandId` SHALL be recorded under (team, `commandId`) in the same transaction as its message, and no subscriber SHALL see the message before that transaction commits. A resend with the same `commandId` and payload SHALL answer the recorded message with `replayed: true` and write nothing. A different payload SHALL be refused naming the first differing field. A refused send SHALL record nothing.

#### Scenario: A resend replays
- **WHEN** a send with `commandId` K succeeded as message M and the same send arrives again
- **THEN** the result carries message M and `replayed: true`, and no message, event or delivery is added

#### Scenario: A changed payload is refused
- **WHEN** `commandId` K was recorded with body B and a send with K and body B2 arrives
- **THEN** the result refuses with `field: 'body'` and nothing is written

#### Scenario: Two concurrent sends write one message
- **WHEN** two sends with `commandId` K and the same payload are handled concurrently
- **THEN** exactly one message is written and both results carry its id

#### Scenario: A failed announcement still answers the message
- **WHEN** a send with `commandId` K commits as message M and its announcement then fails
- **THEN** the result carries message M with no error, and a resend with K answers M with `replayed: true`

#### Scenario: A drifting concurrent send is refused
- **WHEN** two sends with `commandId` K and different bodies are handled concurrently
- **THEN** exactly one message is written and the other send is refused naming `body`

#### Scenario: A failed ledger write leaves no trace
- **WHEN** a send with `commandId` K fails while writing its ledger row
- **THEN** no message, event or ledger row exists, no open Threads view or dispatcher saw the message, and the sender receives an error

#### Scenario: A resend after a lost frame sends once
- **WHEN** a send with `commandId` K never reached the server and the same send arrives on a new connection
- **THEN** it is written as one message and answered without `replayed`

#### Scenario: A resend after a lost result replays
- **WHEN** a send with `commandId` K committed as message M, its result was lost with the connection, and the same send arrives on a new connection
- **THEN** it answers M with `replayed: true` and nothing is written

#### Scenario: A refused send records nothing
- **WHEN** a send with `commandId` K is refused for an unknown recipient and is resent after the recipient exists
- **THEN** the resend is evaluated afresh and sends one message

### Requirement: ReworkControl Send is keyed and shows its state
ReworkControl's Send SHALL carry a `commandId` that it reuses while the note, recipient and task are unchanged and no send of them has succeeded, SHALL be pending with "Sending…" until its result, and SHALL show "Note sent." on success.

#### Scenario: A double click sends one message
- **WHEN** the human double-clicks Send on a decision note
- **THEN** one `team-message-send` frame is sent and the team has one new message

#### Scenario: A resend after reconnect reuses the command id
- **WHEN** Send was pending, the connection was replaced, and the human clicks Send again with the same note
- **THEN** the frame carries the same `commandId`, and the team has exactly one message with that note whether or not the first frame was committed

#### Scenario: A send settles after the control remounts
- **WHEN** Send is pending, the Today item is collapsed, the result arrives, and the item is opened again
- **THEN** the control reads "Note sent." and Send is not pending

#### Scenario: A new note after success is a new command
- **WHEN** a note was sent and the human types and sends another note
- **THEN** the frame carries a new `commandId`

### Requirement: Withdraw and reference Add reuse one armed command id
A strategy Withdraw (revision or draft) SHALL mint one command id at its first click for its target and reuse it for every resend to that target until a correlated result settles it or the strategy detail shows the target withdrawn or gone. The plan workspace's Add reference form SHALL mint one command id when it opens, reuse it while the payload is unchanged, and mint a new one when the payload changes or the form reopens. Both SHALL show pending and refusal states.

#### Scenario: A committed Withdraw shows after reconnect
- **WHEN** Withdraw on revision N committed, its result was lost with the connection, and the reconnect's strategy detail arrives
- **THEN** N shows withdrawn and has no Withdraw button

#### Scenario: A Withdraw that never arrived is sent again with its id
- **WHEN** Withdraw on revision N was sent with command id K but never reached the server, and after the reconnect the human clicks Withdraw on N
- **THEN** the frame carries K and N is withdrawn once

#### Scenario: A same-key Withdraw replays at the server
- **WHEN** the server receives `strategy-withdraw` for revision N with command id K a second time after the first committed
- **THEN** it answers success with no error, and N has one withdrawal decision

#### Scenario: A settled Withdraw mints a new id
- **WHEN** a Withdraw on revision N was refused and the human clicks it again
- **THEN** the frame carries a new command id

#### Scenario: Add reference keeps its id for an unchanged payload
- **WHEN** Add was refused and the human clicks Add again without editing the form
- **THEN** the frame carries the same command id; after an edit it carries a new one

### Requirement: Plan workspace and audit controls show their pending state
The plan workspace's reference Add and Remove and role Bind, and the audit dialog's Acknowledge confirm, SHALL be disabled and busy with their table P pending label until their result arrives. Bind SHALL do so with no plan selected. A refused Add SHALL keep the form open with the refusal inline; a successful Add SHALL close it.

#### Scenario: Remove shows its pending label on its row
- **WHEN** the human clicks Remove on reference X and the result has not arrived
- **THEN** X's Remove reads "Removing…" and is busy, and other rows' Remove buttons do not read "Removing…"

#### Scenario: A refused Add keeps the form open
- **WHEN** Add is refused with error E
- **THEN** the form stays open with its fields and shows E inline

#### Scenario: Acknowledge shows its pending label
- **WHEN** the human confirms an audit acknowledgement and its result has not arrived
- **THEN** the confirm button reads "Acknowledging…" and is busy

#### Scenario: Bind shows its pending state with no plan selected
- **WHEN** the Plans list's conversation panel is open with no plan selected and the human picks a chat to bind
- **THEN** one bind frame is sent, the picker is disabled and busy with a "Binding…" status, and a refusal shows under the picker

### Requirement: Metrics Refresh answers with its own result
A `process-metrics-refresh` that carries a `requestId` SHALL be answered with exactly one `process-metrics-refresh-result` carrying it: `ok: true` after its snapshot, or `ok: false` with `error` when refused, failed, or superseded by a newer metrics request (`superseded: true`). Refresh SHALL read "Refreshing…" and be busy until that result. No other snapshot SHALL settle it.

#### Scenario: Refresh settles on its own result
- **WHEN** the human clicks Refresh and an unsolicited snapshot for the same window arrives before the refresh's result
- **THEN** Refresh still reads "Refreshing…" until its `process-metrics-refresh-result` arrives

#### Scenario: A refused refresh shows inline
- **WHEN** a refresh with `requestId` R names an unknown team
- **THEN** the sender receives `process-metrics-refresh-result` R with `ok: false`, no `error` frame, and Refresh shows the refusal

#### Scenario: A superseded refresh releases quietly
- **WHEN** a refresh is superseded by a newer metrics open before it is answered
- **THEN** it is answered with `superseded: true`, and Refresh is enabled with no refusal

### Requirement: A stale messages page is dropped
A `team-messages-open` with a `requestId` SHALL be answered by a `team-messages-snapshot` echoing it, or by an `error` echoing it when refused, never by a send result; a later open or close of the same view MAY replace it unanswered. The Threads view SHALL apply only the snapshot of the newest open it sent, so no reply to an earlier filter or page, even one arriving before the new open is sent, SHALL change the list or the filters. Leaving Threads SHALL end its open and page waits.

#### Scenario: An old page after a filter change
- **WHEN** Load more is pending, the human changes the filters, and the Load more page arrives
- **THEN** the list and the filters are those of the new choice and the old page is not shown

#### Scenario: An old page before the new open is sent
- **WHEN** the human changes the filters and the reply to the previous open arrives before the view has sent its new open
- **THEN** the reply is dropped: the filters stay the new choice and no old row is shown

#### Scenario: A keyed open is answered by a snapshot
- **WHEN** the server receives `team-messages-open` with `requestId` R for a known team and no later open or close of the same view replaces it
- **THEN** it answers `team-messages-snapshot` with `requestId` R and sends no `team-message-send-result`

#### Scenario: A superseded open ends its wait with the newer answer
- **WHEN** Load more is pending, the human changes the filters, and the server drops the Load more open because the newer open replaced it
- **THEN** the newer open's snapshot is applied, and Load more is enabled with no stale row

#### Scenario: A refused keyed open ends its wait
- **WHEN** a keyed open with `requestId` R names a team the server cannot resolve
- **THEN** the server answers an `error` carrying `requestId` R and no snapshot, and the view stops loading, enables Load more and shows the error

#### Scenario: Leaving Threads ends its paging wait
- **WHEN** Load more is pending and the human switches to Delivery and back to Threads on the same connection
- **THEN** the reopened list shows only the newly loaded first page, with no row appended from before, and Load more is enabled

### Requirement: Senders without the new ids keep today's answers
A mailbox, hand-off or chat request command without its correlation id, a metrics refresh or messages open without a `requestId`, and a `team-message-send` without a `commandId`, SHALL be answered exactly as before this change.

#### Scenario: A legacy mailbox refusal
- **WHEN** a `team-mailbox-retry` without `requestId` is refused
- **THEN** the sender receives an `error` frame with the refusal text and no `team-mailbox-result`

#### Scenario: A legacy approval success
- **WHEN** a `chat-approval` without `clientRequestId` succeeds
- **THEN** the sender receives no `chat-request-result`

#### Scenario: A legacy send is not deduplicated
- **WHEN** two `team-message-send` frames without `commandId` and with the same payload arrive
- **THEN** two messages are written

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

#### Scenario: A dropped form's create key is never sent again
- **WHEN** a create from a form the merge did not keep lost its result to a dropped connection, and the human creates the same task from the kept form
- **THEN** the create request carries the kept form's request key or a new one, never the dropped create's key, and nothing of the dropped form is resent after reconnecting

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
- **WHEN** a create is refused and the human presses Create again without changing the form
- **THEN** the create request carries the same request key and the same fields

#### Scenario: An unchanged retry after a refused assignment reuses the key
- **WHEN** a create-and-assign's assign leg is refused and the human presses Retry assignment without changing the target, worker or instruction
- **THEN** the retry carries the same request key and the same assignment

#### Scenario: A changed retry after a refused assignment takes a new key
- **WHEN** a create-and-assign's assign leg is refused and the human changes the worker or instruction, then presses Retry assignment
- **THEN** the retry carries a new request key with the changed assignment

#### Scenario: A lost assignment replays its own payload
- **WHEN** a create-and-assign's create committed from the mounted Tasks form, its flow stays the current flow of that form throughout, its assign request was sent, the human then changed the worker or instruction, and the assign result was lost to a dropped connection
- **THEN** after reconnecting no create request is sent, and one assign request carries the original request key, target, worker and instruction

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
