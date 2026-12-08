# Spec Delta

## MODIFIED Requirements

### Requirement: Auto-approved activity is visible
While a chat session's policy is auto, its chat view header SHALL show a
clearly distinguishable auto-approve indicator. A tool use granted by the
policy SHALL be marked auto-approved inside its expanded entry, distinct
from a user's Allow, with no row of its own when the grant names its call,
exactly when the loaded history holds both the call and its grant. Each
policy change SHALL add a transcript notice. Grants are not stored across a
server restart.

#### Scenario: Header indicates auto
- **WHEN** a chat session's policy is auto
- **THEN** its chat view header shows the auto-approve indicator, and the indicator disappears when the policy returns to manual

#### Scenario: Transcript distinguishes who approved
- **WHEN** one tool use is allowed by the user and another is granted by the auto policy, the server has not restarted since the grant, and the client's loaded history holds both tool uses and both decisions
- **THEN** the second's expanded tool entry says it was auto-approved, and the first is marked as allowed by the user

#### Scenario: Policy change is recorded
- **WHEN** the user switches a session's policy
- **THEN** a notice stating the new policy appears in the transcript of every attached client and in the snapshot sent to clients that attach later

#### Scenario: A granted tool use adds no row
- **WHEN** the auto policy grants a tool use, the grant names its tool call, the server has not restarted since the grant, and the client's loaded history holds both the tool use and the grant
- **THEN** the transcript shows one row for that tool use, the collapsed row shows no approval note, and no separate auto-approved row appears

#### Scenario: A grant arriving before its call is still marked
- **WHEN** the policy grant is delivered to the client before the tool call it names, the server has not restarted since the grant, and the tool call is then loaded
- **THEN** no mark or row is shown while only the grant is loaded, and once both are loaded the tool entry carries the auto-approved mark in its expanded details

#### Scenario: A grant that names no tool call keeps its row
- **WHEN** a policy grant carries no tool call id, as in history stored before grants named their call
- **THEN** the transcript shows a separate auto-approved row naming the tool

#### Scenario: A reconnecting client sees the mark
- **WHEN** a client attaches after the auto policy granted a tool use, the server has not restarted since the grant, and the attach window holds both the tool use and its grant
- **THEN** that tool entry's expanded details carry the auto-approved mark

#### Scenario: Loading the missing half completes the mark
- **WHEN** the server has not restarted since the grant, the client's loaded history holds a granted tool use without its grant, or the grant without its tool use, and an earlier history page or a live update then delivers the missing one
- **THEN** no auto-approved mark or row is shown before it arrives, and afterwards the tool entry carries the mark in its expanded details

#### Scenario: An older granted tool use is marked once paged in
- **WHEN** a client attaches to a chat whose granted tool use and grant are both older than the attach window, the server has not restarted since the grant, and the client pages back until its loaded history holds both
- **THEN** no mark or row is shown for them before that, and afterwards the tool entry carries the auto-approved mark, whichever pages delivered the two

#### Scenario: A restart drops the mark
- **WHEN** a client attaches to a chat after a server restart, and its loaded history holds a tool use the auto policy granted before the restart, replayed from the transcript with no grant
- **THEN** the tool entry shows no auto-approved mark and no separate auto-approved row appears

#### Scenario: A background task or worker row carries the mark
- **WHEN** the auto policy grants a tool use that the transcript draws as a background-task or worker row, the grant names its tool call, the server has not restarted since the grant, and the client's loaded history holds both the tool use and the grant
- **THEN** that row's expanded details carry the auto-approved mark, its summary is unchanged, and no separate auto-approved row appears

### Requirement: Collapsed tool entries show a short handle
The chat view SHALL label each collapsed tool entry `<toolName>(<handle>)`,
where the handle is a one-line value derived from the tool's input. An entry
with no usable handle SHALL show the tool name alone. Long handles SHALL be
truncated visually with an ellipsis, with the full value on hover. A
collapsed plain tool entry SHALL show only the failure mark beside the
label: no payload size, no shortened note, and no approval note.
Background-task and worker rows SHALL keep their own summaries.

#### Scenario: Label shows the tool name and its handle
- **WHEN** a tool call has a usable handle
- **THEN** the collapsed entry reads `<toolName>(<handle>)`

#### Scenario: No usable handle keeps the bare name
- **WHEN** a call is to an unknown tool, or every part of a known tool's handle is unusable
- **THEN** the collapsed entry reads the tool name with no parentheses

#### Scenario: Multi-line value stays on one line
- **WHEN** a handle value contains line breaks, such as a multi-line Bash command
- **THEN** the collapsed label shows it on a single line, truncated with an ellipsis when too long, and hovering shows the full value

#### Scenario: A large payload adds nothing to the collapsed entry
- **WHEN** a tool use's input or output is over the delivery limit
- **THEN** the collapsed entry reads the same label as a small one, with no size and no shortened note

#### Scenario: A withheld input keeps its handle
- **WHEN** a `Write` call's input is over the delivery limit and is not delivered
- **THEN** the collapsed entry reads `Write(<path>)` with the path shown as it is for a small input, relative to the session's project path when inside it

#### Scenario: A tool name that matches a built-in property is unknown
- **WHEN** a tool call names a tool such as `constructor` or `toString`
- **THEN** the collapsed entry reads the tool name alone, and delivering or showing the call raises no error

### Requirement: Large tool outputs are elided from delivered events
Every tool result delivered to a client in a snapshot, a history page, or
live chat events whose output, serialized as a JSON string with its quotes,
exceeds 2,048 UTF-8 bytes SHALL be delivered with an empty output and
`outputElided` giving the full output's UTF-8 size. A smaller output SHALL
be delivered whole. The client SHALL fetch the full output over HTTP when
the entry is expanded, never over the WebSocket. Stored history, search, and the agent SHALL keep the full output.

#### Scenario: A large result is delivered without its output
- **WHEN** a client attaches to a chat whose window holds a tool result with 2 MB of output
- **THEN** the snapshot carries that result with an empty output and `outputElided` with its full size, and the collapsed entry shows no note about it

#### Scenario: An output at the limit is delivered whole
- **WHEN** a tool result's output serializes to exactly 2,048 bytes, quotes included
- **THEN** it is delivered whole with no `outputElided`

#### Scenario: Escaped characters count as sent
- **WHEN** a tool result's output is 400 control characters that JSON writes as six-byte escapes
- **THEN** it is delivered with an empty output and `outputElided` giving 400, because its serialized value is over 2,048 bytes

#### Scenario: A live result is elided like history
- **WHEN** an agent's tool call returns 2 MB of output while a client watches the chat
- **THEN** the live chat event carries the same empty output and `outputElided` that a later snapshot would

#### Scenario: A small result opens without a request
- **WHEN** the user expands a tool entry whose output was delivered whole
- **THEN** the output is shown at once and no HTTP request is made

#### Scenario: Search still finds elided text
- **WHEN** a user searches a chat for text that appears only in the output of an elided result
- **THEN** the search finds it, and revealing it opens the entry and loads the full output

### Requirement: Large tool call inputs are elided from delivered events
Every tool call delivered in a snapshot, a history page, or live chat events
whose input serializes to more than 2,048 UTF-8 bytes SHALL be delivered
without its input, with `inputElided` giving the full input's serialized
UTF-8 size and the handle derived from the full input, cut to at most 256
serialized bytes on a character boundary. The handle SHALL be the only part
of such an input that is delivered. A smaller input SHALL be delivered
whole. Approval requests SHALL never be elided. Stored history and the agent
SHALL keep the full input.

#### Scenario: A large input keeps its header
- **WHEN** a client attaches to a chat holding a tool call whose input has a 12-byte `command` and a 10,000-character `content`
- **THEN** the call carries no input, `inputElided` with the full input's size, and a handle, and the call's header reads the same as for the full input

#### Scenario: An input at the limit is delivered whole
- **WHEN** a tool call's input serializes to exactly 2,048 bytes
- **THEN** it is delivered whole with no `inputElided`

#### Scenario: An input of many short values is withheld
- **WHEN** a tool call's input has 300 keys of 20 bytes each and serializes to more than 2,048 bytes
- **THEN** it is delivered without its input and with `inputElided`

#### Scenario: A large input with no usable handle
- **WHEN** a call to an unknown tool has an input over the limit
- **THEN** it is delivered without its input and without a handle, and its header reads the tool name alone

#### Scenario: An approval shows its whole input
- **WHEN** a chat asks for approval of a tool call whose input is 2 MB
- **THEN** the approval request carries the whole input

#### Scenario: The full input on request
- **WHEN** the user expands an elided tool call
- **THEN** the client downloads the full input over HTTP and shows it once the whole body has arrived, never over the WebSocket

### Requirement: The full tool output is served byte for byte
At `GET /api/chat/sessions/{sessionId}/tool-output/{eventId}` the server
SHALL serve a tool result's full output as `text/plain; charset=utf-8` and a
tool call's full input as JSON, with `no-store` and the exact UTF-8 length,
without changing the chat, and 404 when the chat holds no such event. The
client SHALL show an elided payload only once its whole body has arrived
with the expected length, never a part, and SHALL discard a response for an
expansion that was collapsed, replaced, or left.

#### Scenario: The full output on request
- **WHEN** the user expands an elided tool result
- **THEN** the client downloads that output over HTTP and shows the full text the agent received, byte for byte, once the whole body has arrived

#### Scenario: Loading names the size
- **WHEN** the user expands an entry whose 10 KB output is elided and the download is pending
- **THEN** the expanded entry says it is loading 10 KB of output and shows no output text yet

#### Scenario: Text is preserved exactly
- **WHEN** the stored output begins with a byte order mark and holds multi-byte and control characters
- **THEN** the served body and the shown text keep every one of them, including the leading byte order mark

#### Scenario: The full output is unavailable
- **WHEN** a client requests the full output for an event id that is neither a tool result nor a tool call in the chat's history, after the server has loaded that history
- **THEN** the reply is 404, and the expanded entry says the output is unavailable and shows no output text

#### Scenario: A failed download offers Retry
- **WHEN** the download of an elided payload fails, or its body is shorter or longer than the expected length
- **THEN** the expanded entry shows no part of that body and offers Retry, and Retry starts a new download

#### Scenario: A result that arrives while expanded
- **WHEN** an entry is expanded before its result arrives, and the result then arrives elided
- **THEN** the entry loads that output without being collapsed and expanded again

#### Scenario: Another chat's result is not served
- **WHEN** a client requests the full output of a tool result that belongs to a different chat than the one in the path
- **THEN** the reply is 404 and no output is served

#### Scenario: Reading an archived chat changes nothing
- **WHEN** the full output of a result in a cold archived chat is requested after a server restart, and the transcript's last working directory differs from the chat's project path
- **THEN** the output is served, and the chat's project path, workspace refresh, loaded history and agent are all unchanged

#### Scenario: A collapsed expansion is not adopted
- **WHEN** the user collapses a result, switches chats, or leaves while its download is pending, and the download later completes
- **THEN** the download is aborted or its body discarded, and the view keeps what it showed after the collapse or switch

#### Scenario: A WebSocket reconnect does not restart the download
- **WHEN** the WebSocket drops and reconnects while a download for the same chat and result is pending
- **THEN** the download continues, no second request is made, and the full text is shown when it completes

#### Scenario: Expanding keeps the WebSocket free
- **WHEN** the user expands a 2 MB elided tool result
- **THEN** no snapshot, history page or live chat events message carries the full output, while the Debug view's raw frames keep their own contract

### Requirement: Live chat event batches are bounded in size
Each live chat events message SHALL be at most 262,144 UTF-8 bytes as sent, envelope included, except a single event that alone exceeds that size, which SHALL be sent alone. Splitting a batch SHALL deliver every event exactly once and in order, and SHALL keep the existing turn and 128-event boundaries.

#### Scenario: A burst of large results is split
- **WHEN** two hundred tool results whose outputs are each delivered whole at the delivery limit arrive in one turn before a flush
- **THEN** they are sent in messages each at most 262,144 bytes as sent, at least one message ends before 128 events because the next result would not fit, and every event is delivered once and in order

#### Scenario: A burst of elided results splits by count
- **WHEN** two hundred tool results with 2 MB outputs each arrive in one turn before a flush
- **THEN** each is delivered with an empty output and `outputElided`, in messages of 128 and 72 events, every event once and in order

#### Scenario: The envelope counts toward the size
- **WHEN** a batch's events array is 262,062 bytes and its complete message, envelope included, is 262,145 bytes
- **THEN** it is sent as two messages each within 262,144 bytes, and a batch whose complete message is exactly 262,144 bytes is sent whole

#### Scenario: A single oversized event is sent alone
- **WHEN** an assistant message event of 2 MB, which elision leaves whole, arrives between two small events of the same turn
- **THEN** it is sent as a message of its own, and the small events are delivered in order around it
