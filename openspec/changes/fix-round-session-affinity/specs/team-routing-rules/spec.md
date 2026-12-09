# Spec Delta

## ADDED Requirements

### Requirement: A group message may carry a preferred session
A group message SHALL be able to carry one preferred session, set only by Kawai. A rule SHALL see the same context as without it, and its valid pick or hold SHALL be the outcome. Only when no rule decides, built-in routing SHALL consider that session before the task owner, whatever the group's `affinity`, when it is a live member of the target group: pick it when eligible, and hold until the message's due time plus the affinity wait while a turn or a pending card is all that stops it.

#### Scenario: The preferred session is picked first
- **WHEN** a group without `affinity` and without a rule has two idle members and a message naming the less idle one as its preferred session
- **THEN** the preferred session receives the message

#### Scenario: A busy preferred session holds the message for the wait
- **WHEN** no rule decides, a message's preferred session is working, nothing else stops it from taking the message, and the message's due time plus the group's affinity wait has not passed
- **THEN** the message waits with the `owner-busy` reason naming that session until that deadline at the latest

#### Scenario: A rule's pick is unchanged by the preference
- **WHEN** a group's rule picks member `B` when the task owner is `O` and `C` otherwise, the task owner is `O`, and the message names idle member `A` as preferred
- **THEN** the rule sees `O` as the task owner and `B` receives the message

#### Scenario: A rule's hold is unchanged by the preference
- **WHEN** a group's rule holds a message with no retry time and the message names an idle preferred session
- **THEN** the message stays held as the rule decided

#### Scenario: A rule's pick wins while the preferred session is busy
- **WHEN** a message's preferred session is working within the affinity wait and the group's rule picks idle member `B`
- **THEN** `B` receives the message at once and the message is not held for the preferred session

#### Scenario: A rule's hold outlasts the affinity wait
- **WHEN** a group's rule holds a message with no retry time, its preferred session is working, and the message's due time plus the affinity wait passes
- **THEN** the message stays held as the rule decided and keeps its preferred session

#### Scenario: A rule that defers leaves the preference to built-in routing
- **WHEN** a group's rule returns no decision for a message whose preferred session is idle and eligible
- **THEN** the preferred session receives the message

#### Scenario: A preferred session of another group is ignored
- **WHEN** no rule decides and a message to `reviewers-sol` names a `senior-devs` session as preferred
- **THEN** the message is routed as if it named none

#### Scenario: Senders cannot set a preference
- **WHEN** an agent sends group mail or hands a task off
- **THEN** the stored message carries no preferred session

### Requirement: An unusable preference returns the message to ordinary routing
When no rule decides and the preferred session is neither picked nor held for, routing SHALL continue as for a message without one, adding no reservation or spawn. Causes SHALL be judged in this order. A cause other than a turn, a pending card, or a cooling profile, an archived session included, SHALL clear the preference for good; none is restored. Else a cooling profile SHALL keep it, before and after the wait. Else the end of the wait SHALL clear it.

#### Scenario: An archived preferred session is not restored
- **WHEN** no rule decides and a queued message names an archived session as preferred
- **THEN** that session stays archived, the message loses its preferred session, and the group routes it as a message without one

#### Scenario: The wait ends
- **WHEN** no rule decides, the preferred session is still busy at the message's due time plus the affinity wait, and nothing else stops it
- **THEN** the message loses its preferred session and is routed ordinarily

#### Scenario: The ordinary task owner takes over
- **WHEN** no rule decides, a message's preferred session `X` is context-exhausted, and the message's task owner `O` is an idle member of the group
- **THEN** `O` receives the message

#### Scenario: A cooling profile keeps the preference while nobody claims
- **WHEN** no rule decides, the live preferred session's profile is cooling, nothing but a turn or a pending card also stops it, no other member is eligible for the message, and no spawn is admissible
- **THEN** the message stays queued naming its preferred session and no outcome is journaled

#### Scenario: The preferred session is picked once its cooldown ended
- **WHEN** that message is still queued on a later pass, the cooldown has ended, the preferred session is idle and eligible, and no rule decides on that pass
- **THEN** the preferred session receives the message

#### Scenario: Cooling at the end of the wait is not cleared by the routing decision
- **WHEN** no rule decides, and at the message's due time plus the affinity wait the preferred session is working, its profile is cooling, and nothing else stops it
- **THEN** that routing decision leaves the message naming its preferred session, adds no hold for it, and is the decision ordinary routing makes for that state

#### Scenario: A permanent cause wins over cooling and a running turn
- **WHEN** no rule decides, and at the message's due time plus the affinity wait the live preferred session is context-exhausted, working, and its profile is cooling
- **THEN** the message loses its preferred session with one journaled outcome and is routed ordinarily

#### Scenario: An idle member's claim spends a cooling session's preference
- **WHEN** no rule decides, a message's preferred session is working and its profile is cooling before the affinity deadline with nothing else stopping it, member `B` is idle and eligible for the message, and the message has no task owner that ordinary routing would hold for
- **THEN** `B` receives the message now, and `B`'s claim clears the preferred session with one journaled outcome

#### Scenario: A spawned member's claim spends a cooling session's preference
- **WHEN** no rule decides, the preferred session's profile is cooling with nothing but a turn also stopping it, no member is idle, and ordinary routing admits a spawn for the message
- **THEN** the spawned member receives the message as today, and its claim clears the preferred session with one journaled outcome

#### Scenario: A stale pick is held when its retry reads a time before the deadline
- **WHEN** no rule decides, built-in routing picks the idle preferred session on the first attempt of a pass, a human turn starts in that session before the claim, nothing else stops it, the claim is refused with the message still queued, and the next attempt's routing decision reads a time before the message's due time plus the affinity wait
- **THEN** that attempt holds the message for that session until that deadline, with no outcome journaled

#### Scenario: A stale pick is routed ordinarily when its retry reads the deadline
- **WHEN** no rule decides, built-in routing picks the idle preferred session on the first attempt of a pass, a human turn starts in that session before the claim, nothing else stops it, the claim is refused 1 ms before the message's due time plus the affinity wait with the message still queued, and the next attempt's routing decision reads exactly that deadline
- **THEN** that attempt clears the preferred session once, journaled as the wait being over, and routes the message ordinarily

#### Scenario: A refusal on the last attempt waits for a later pass
- **WHEN** a rule's valid picks on the first two attempts of a pass each become busy and fail to claim, the last attempt, which consults no rule, picks the idle preferred session, and a human turn starts in it before the claim
- **THEN** no further attempt is made in that pass, the message stays queued naming its preferred session with no outcome journaled, and the next pass decides from the state and the clock it reads then

#### Scenario: A roster above a cap is handled as without a preference
- **WHEN** a profile's cap is one, the human has created a second chat on that profile so two are live, and a message naming one of them as preferred is routed with no rule deciding
- **THEN** the idle preferred session receives the message with no reservation and no spawn, and when it cannot take it the group decides as it would for the same message without a preference
