# Spec Delta

## Purpose

How a Team page control shows a command between the click and the server's
answer, settles it on that command's own result, and keeps a settled success,
together with the correlated result frames and replay keys behind it.

## ADDED Requirements

### Requirement: A Team command control shows its request in flight
A Team control that sends a command SHALL, from the click until that command's correlated result or the loss of the connection, be disabled, carry `aria-busy="true"`, and show its pending label instead of its label. While it is pending, a second activation SHALL send nothing. Other controls of the same view that the view disables today SHALL stay disabled, without the pending label.

#### Scenario: A click marks the control pending
- **WHEN** the human clicks Retry on a dead-lettered message in Conversations › Delivery
- **THEN** exactly one `team-mailbox-retry` frame is sent, and the Retry button is disabled, has `aria-busy="true"` and reads "Retrying…"

#### Scenario: A second activation while pending sends nothing
- **WHEN** the Retry button is pending and its click handler runs again
- **THEN** no second frame is sent and the button stays pending

#### Scenario: A result for another request leaves the control pending
- **WHEN** a pending control receives a result frame whose correlation id is not its own
- **THEN** the control stays disabled and pending and shows no refusal

### Requirement: A settled success holds until its target changes
On a successful correlated result the control SHALL stay disabled and show its done label until the target it acted on changes: the message's state changes, or the chat request is no longer pending. A refusal that arrives for the same target meanwhile SHALL NOT be shown and SHALL NOT replace the success.

#### Scenario: Success holds the control
- **WHEN** a pending Approve once on Today receives `chat-request-result` with `ok: true` for its own `clientRequestId`
- **THEN** both Approve once and Deny are disabled, the item reads "Approved", and no refusal is shown

#### Scenario: A later refusal does not replace the success
- **WHEN** a control holding a success for message M receives a refusal result for M from a later request
- **THEN** the control still shows the success and no refusal

#### Scenario: A changed target releases the control
- **WHEN** a Retry success for message M is held and the next mailbox snapshot shows M in another state
- **THEN** the controls for M are those of its new state, enabled while connected, with no done label

### Requirement: Refusals come from the correlated result and show inline
A refused correlated result SHALL re-enable the control and show the result's `error` text inline under it as an alert. An untagged `error` frame SHALL NOT be shown as the refusal of a control that sent a correlation id. The next click SHALL clear the shown refusal.

#### Scenario: A refusal shows inline
- **WHEN** a pending Cancel receives `team-mailbox-result` with `ok: false` and `error` E for its own `requestId`
- **THEN** Cancel is enabled again and an alert under it reads E

#### Scenario: An untagged error is not a refusal
- **WHEN** a Cancel that sent a `requestId` is pending and an untagged `error` frame arrives
- **THEN** Cancel stays pending and no refusal is shown

#### Scenario: A new click clears the refusal
- **WHEN** a refusal is shown under Retry and the human clicks Retry again
- **THEN** the alert is gone and Retry is pending

### Requirement: A lost connection releases pending controls
When the connection drops or is replaced, every pending Team control SHALL return to its enabled state as soon as it is connected again, showing no refusal, because the result of its request can no longer arrive. A settled success or refusal SHALL be kept.

#### Scenario: Reconnect releases a pending control
- **WHEN** Discard is pending and the connection is replaced before its result arrives
- **THEN** after the reconnect Discard is enabled, not busy, and shows no refusal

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
- **THEN** the sender receives `team-mailbox-result` with `requestId` R, `action: 'cancel'` and `ok: true`, and a snapshot showing the message cancelled

#### Scenario: A result after the changed snapshot leaves the new controls alone
- **WHEN** a Retry for message M is pending, a snapshot shows M queued, and then its `ok: true` result arrives
- **THEN** M shows an enabled Cancel with no done label and no refusal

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

### Requirement: A keyed team message send replays
A `team-message-send` that carries a `commandId` SHALL be recorded under (team, `commandId`) in the same transaction as its message. A resend with the same `commandId` and payload SHALL answer the recorded message with `replayed: true` and write nothing. A different payload SHALL be refused naming the first differing field. A refused send SHALL record nothing.

#### Scenario: A resend replays
- **WHEN** a send with `commandId` K succeeded as message M and the same send arrives again
- **THEN** the result carries message M and `replayed: true`, and no message, event or delivery is added

#### Scenario: A changed payload is refused
- **WHEN** `commandId` K was recorded with body B and a send with K and body B2 arrives
- **THEN** the result refuses with `field: 'body'` and nothing is written

#### Scenario: Two concurrent sends write one message
- **WHEN** two sends with `commandId` K and the same payload are handled concurrently
- **THEN** exactly one message is written and both results carry its id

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
- **THEN** the frame carries the same `commandId` and the server replays the first message

### Requirement: Withdraw and reference Add reuse one armed command id
A strategy Withdraw (revision or draft) SHALL mint one command id at its first click for its target and reuse it for every resend to that target until a correlated result settles it. The plan workspace's Add reference form SHALL mint one command id when it opens, reuse it while the payload is unchanged, and mint a new one when the payload changes or the form reopens. Both SHALL show pending and refusal states.

#### Scenario: A Withdraw resend after reconnect replays
- **WHEN** Withdraw on revision N was sent with command id K, the connection was replaced, and the human clicks Withdraw on N again
- **THEN** the frame carries K and the result reports success, not "already withdrawn"

#### Scenario: A settled Withdraw mints a new id
- **WHEN** a Withdraw on revision N was refused and the human clicks it again
- **THEN** the frame carries a new command id

#### Scenario: Add reference keeps its id for an unchanged payload
- **WHEN** Add was refused and the human clicks Add again without editing the form
- **THEN** the frame carries the same command id; after an edit it carries a new one

### Requirement: Plan workspace, audit and metrics controls show their pending state
The plan workspace's reference Add and Remove and role Bind, the audit dialog's Acknowledge confirm, and Metrics Refresh SHALL be disabled and busy with their table P pending label until their result arrives. A refused Add SHALL keep the form open with the refusal inline; a successful Add SHALL close it.

#### Scenario: Remove shows its pending label on its row
- **WHEN** the human clicks Remove on reference X and the result has not arrived
- **THEN** X's Remove reads "Removing…" and is busy, and other rows' Remove buttons do not read "Removing…"

#### Scenario: A refused Add keeps the form open
- **WHEN** Add is refused with error E
- **THEN** the form stays open with its fields and shows E inline

#### Scenario: Acknowledge shows its pending label
- **WHEN** the human confirms an audit acknowledgement and its result has not arrived
- **THEN** the confirm button reads "Acknowledging…" and is busy

#### Scenario: Metrics Refresh shows its pending label
- **WHEN** the human clicks Refresh and the snapshot for the requested window and slice has not arrived
- **THEN** Refresh reads "Refreshing…" and is busy

### Requirement: Senders without the new ids keep today's answers
A mailbox, hand-off or chat request command without its correlation id, and a `team-message-send` without a `commandId`, SHALL be answered exactly as before this change.

#### Scenario: A legacy mailbox refusal
- **WHEN** a `team-mailbox-retry` without `requestId` is refused
- **THEN** the sender receives an `error` frame with the refusal text and no `team-mailbox-result`

#### Scenario: A legacy approval success
- **WHEN** a `chat-approval` without `clientRequestId` succeeds
- **THEN** the sender receives no `chat-request-result`

#### Scenario: A legacy send is not deduplicated
- **WHEN** two `team-message-send` frames without `commandId` and with the same payload arrive
- **THEN** two messages are written
