# Spec Delta

## ADDED Requirements

### Requirement: A group message may carry a preferred session
A group message SHALL be able to carry one preferred session, set only by Kawai's own dispatches. At each routing decision that session SHALL stand as the message's task owner when it is a session of the message's team and target group, whether or not the group sets `affinity`, and in place of the affinity task's owner. An agent's or the human's send SHALL NOT set one.

#### Scenario: The preferred session is picked first
- **WHEN** a group without `affinity` has two idle members and a message naming the less idle one as its preferred session
- **THEN** the preferred session receives the message

#### Scenario: A busy preferred session holds the message for the wait
- **WHEN** a message's preferred session is working and the group's affinity wait has not run out
- **THEN** the message waits with the `owner-busy` reason naming that session, and is routed to the group when the wait ends

#### Scenario: A preferred session of another group is ignored
- **WHEN** a message to `reviewers-sol` names a `senior-devs` session as preferred
- **THEN** the message is routed as if it named none

#### Scenario: Senders cannot set a preference
- **WHEN** an agent sends group mail
- **THEN** the stored message carries no preferred session

### Requirement: A cleared preference routes as plain group mail
When Kawai clears a queued message's preferred session, the next routing decision SHALL treat the message as one that never carried it, and any hold for that session SHALL end.

#### Scenario: Clearing ends the hold
- **WHEN** a message is held for its busy preferred session and Kawai clears the preference
- **THEN** the next routing pass picks among the group's candidates without waiting
