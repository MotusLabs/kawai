# Spec Delta

## ADDED Requirements

### Requirement: Held human messages go before waiting mail
A chat session that holds human messages SHALL NOT receive normal or urgent group mail: such mail SHALL wait as for a busy recipient until every held message has been handed to the agent and the session is idle again. An urgent direct message SHALL still interrupt and be delivered as the next turn; the held messages SHALL stay held and be released when that delivered turn ends. Mail waiting on held messages SHALL show the recipient as busy.

#### Scenario: Normal mail waits behind a held message
- **WHEN** a session holds "one", a normal direct message for it is queued, and its turn ends
- **THEN** "one" opens the next turn, and the normal message is delivered only after that turn ends with nothing held

#### Scenario: Group mail does not take a member with held messages
- **WHEN** the only idle-looking member of a group holds a human message because its release is still in progress, and group mail for that group is due
- **THEN** the group mail is not delivered to that member until it is idle with nothing held

#### Scenario: Urgent direct mail cuts in ahead of held messages
- **WHEN** a session is working, holds "one", and an urgent direct message for it arrives with no pending request
- **THEN** the turn is interrupted, the urgent message is delivered as the next turn, "one" stays held, and "one" opens the turn after the urgent message's turn ends

#### Scenario: Urgent direct mail reaches an idle session that holds messages
- **WHEN** a session is idle, holds "one" not yet handed to the agent, and an urgent direct message for it is due
- **THEN** the urgent message is delivered as the next turn, "one" stays held, and "one" opens the turn after the urgent message's turn ends

#### Scenario: The waiting row names the recipient busy
- **WHEN** a normal direct message waits because its recipient holds human messages
- **THEN** the mailbox shows the message waiting with the reason that the recipient is busy

#### Scenario: A member with held messages is not released
- **WHEN** a lead asks to release a member that is idle but holds a human message
- **THEN** the release is refused because the member is busy
