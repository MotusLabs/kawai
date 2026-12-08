# Spec Delta

## ADDED Requirements

### Requirement: Messages sent during a turn are held until it ends
While a chat session's turn runs (status `working` or `permission`), a message the user sends with Enter or the Queue button SHALL be held by the server, not sent to the agent. Held messages SHALL form one ordered list per session. A message sent this way while the session is idle and holds nothing SHALL be sent at once, as today. While the list is not empty, a further such message SHALL be appended to it whatever the status.

#### Scenario: Enter during a working turn holds the message
- **WHEN** the agent is working and the user types "also check X" and presses Enter
- **THEN** the composer clears, "also check X" appears as a held entry above the composer, and the agent receives nothing

#### Scenario: Enter while an approval card is pending holds the message
- **WHEN** the session's status is `permission` and the user presses Enter on a message
- **THEN** the message is held and the approval card stays open

#### Scenario: Enter in an idle chat sends at once
- **WHEN** the session is idle with no held entries and the user presses Enter on a message
- **THEN** the message is sent as a new turn and no held entry appears

#### Scenario: Held entries keep their order
- **WHEN** the user holds "one", then "two", then "three" during one turn
- **THEN** the held list shows "one", "two", "three" in that order

#### Scenario: A message sent during a release joins the list
- **WHEN** the turn has ended and the held list is still being released and the user presses Enter on "four"
- **THEN** "four" is appended to the held list after the entries not yet released

### Requirement: Send now delivers into the running turn
Ctrl+Enter (Cmd+Enter on macOS) and the Send now button SHALL send the composer's message to the agent at once, through the same path a send used before this change: for Claude the CLI may take it into the running turn or run it as the next turn, and for Codex it joins the running turn. Send now SHALL NOT change the held list. In an idle chat Send now SHALL behave as Enter does.

#### Scenario: Send now during a working turn
- **WHEN** the agent is working, the held list holds "one", and the user presses Ctrl+Enter on "now"
- **THEN** "now" is sent to the agent at once and the held list still holds "one"

#### Scenario: Send now is reachable without a keyboard shortcut
- **WHEN** the agent is working on a touch device
- **THEN** the composer shows a Queue button and a Send now button, and Send now sends the message at once

#### Scenario: Older clients keep the old behaviour
- **WHEN** a client that predates this change sends a message while the agent is working
- **THEN** the message is sent at once, as before this change, and nothing is held

### Requirement: Held messages are released in order when the turn ends
When a session with held messages goes idle, the server SHALL send its held messages to the agent in order, removing each from the list as it is handed over: the first SHALL open the next turn and each later one SHALL be sent as Send now would send it. A held message whose send is refused SHALL be removed from the list and the refusal SHALL be shown in the chat with the message text, so the text is not lost.

#### Scenario: Two held messages release after the turn
- **WHEN** the held list holds "one" and "two" and the running turn completes
- **THEN** "one" opens the next turn, "two" is sent after it, and the held list is empty

#### Scenario: Release needs no open browser
- **WHEN** the user holds a message, closes every browser tab, and the turn later ends
- **THEN** the held message is sent to the agent when the turn ends

#### Scenario: A refused release keeps the text visible
- **WHEN** a held message's send is refused at release because its chat can no longer start an agent
- **THEN** the entry leaves the held list and the chat shows the refusal together with the message text

### Requirement: Users see, cancel, and edit held messages
Every client attached to a chat SHALL show its held list above the composer, in order, each entry with its text, a count of its images, a cancel control, and an Edit control. Cancel SHALL remove the entry without sending it. Edit SHALL remove the entry and append its text below the composer's draft in the client that chose Edit. A reconnecting client SHALL receive the current held list.

#### Scenario: Cancel removes one entry
- **WHEN** the held list holds "one" and "two" and the user cancels "one"
- **THEN** the held list holds only "two" in every attached client and "one" is never sent

#### Scenario: Edit takes an entry back into the composer
- **WHEN** the composer holds the draft "draft" and the user chooses Edit on the held entry "one"
- **THEN** the entry leaves the held list and the composer holds "draft" followed by a blank line and "one"

#### Scenario: A second tab sees the same list
- **WHEN** a chat is open in two tabs and the user holds a message in the first
- **THEN** the second tab shows the same held entry

#### Scenario: Reconnect restores the list
- **WHEN** the connection drops and reconnects while the held list holds "one"
- **THEN** the chat shows the held entry "one" after reconnect

### Requirement: Stop returns held messages to the composer
When the user activates Stop on a chat with held messages, the server SHALL remove every held entry without sending any of them and SHALL return them, in order, to the client that activated Stop. That client SHALL append their texts below its composer draft, separated by blank lines, and restore their images to the draft. Stop SHALL otherwise behave as it did before this change.

#### Scenario: Stop with two held messages
- **WHEN** the composer is empty, the held list holds "one" and "two", and the user activates Stop
- **THEN** the turn is interrupted, nothing is sent, the held list is empty, and the composer holds "one", a blank line, and "two"

#### Scenario: Stop keeps the existing draft first
- **WHEN** the composer holds "draft", the held list holds "one", and the user activates Stop
- **THEN** the composer holds "draft", a blank line, and "one"

#### Scenario: Stop with no held messages is unchanged
- **WHEN** the held list is empty and the user activates Stop during a working turn
- **THEN** the turn is interrupted exactly as before this change and the composer is unchanged

### Requirement: Held messages last only while the server holds the session
Held messages SHALL be kept in server memory only. Killing or archiving a chat SHALL discard its held messages without sending them, and a server restart SHALL lose every held message. Nothing SHALL resend a discarded or lost held message.

#### Scenario: Archive discards held messages
- **WHEN** a chat with held messages is archived and later restored
- **THEN** the restored chat has no held messages and none were sent

#### Scenario: Restart loses held messages
- **WHEN** the server restarts while a chat holds messages
- **THEN** after the restart the chat has no held messages and none were sent

### Requirement: Held messages carry their images
A held message SHALL keep the images its send carried. Images SHALL be uploaded when the message is held, and their references SHALL be checked then, with the same refusals a send gives; a refused hold SHALL hold nothing and SHALL leave the composer draft intact. Images returned to a composer by Edit or Stop SHALL be restored to its draft without a new upload.

#### Scenario: A held message with an image
- **WHEN** the user pastes an image, types "see this", and presses Enter while the agent works, and the turn then ends
- **THEN** the agent receives "see this" with the image

#### Scenario: A refused hold keeps the draft
- **WHEN** a held send names an image that is not in the chat's image store
- **THEN** nothing is held, the chat shows the refusal, and the composer keeps the text and images

#### Scenario: Edit restores the image to the draft
- **WHEN** the user chooses Edit on a held entry that carries one image
- **THEN** the composer's draft shows the entry's text and the image, and sending it does not upload the image again

### Requirement: Some messages are never held
A message that is a local reset command (`/clear`, `/reset`, or `/new`, optionally followed by a name), or that carries a plan-workspace context, SHALL be handled at once whatever the session's status, as before this change, and SHALL NOT be held. Other slash commands SHALL be held like any other message.

#### Scenario: /clear during a working turn
- **WHEN** the agent is working and the user presses Enter on `/clear`
- **THEN** the command runs at once as before this change and nothing is held

#### Scenario: /compact during a working turn is held
- **WHEN** the agent is working and the user presses Enter on `/compact`
- **THEN** `/compact` is held and is sent when the turn ends

#### Scenario: A message with a plan attachment is sent at once
- **WHEN** the agent of a plan conversation is working and the user presses Enter on a message carrying a captured plan attachment
- **THEN** the message is sent at once, as before this change, and nothing is held
