# Spec Delta

## ADDED Requirements

### Requirement: A fix or update attempt prefers the failed result's author
When Kawai dispatches a fix or update attempt whose last dispatched attempt has a result, and no Restart followed that attempt, the handoff SHALL go to the change's implementing group and SHALL name as its preferred session the session that submitted that result. A result submitted by the human or by Kawai SHALL name none. The attempt, its manifest, and its request key SHALL be those of a dispatch without a preference.

#### Scenario: The writer of the failed result gets the fix
- **WHEN** a round whose result session `W` submitted fails its review, `W` is live, idle, and eligible when the fix is routed, and no rule of the implementing group decides
- **THEN** the fix handoff names `W` and `W` receives it

#### Scenario: An archived writer is named and not restored
- **WHEN** a round whose result session `W` submitted fails its review, `W` was archived before the review, and no rule of the implementing group decides
- **THEN** the fix handoff names `W`, `W` stays archived, the group routes the handoff as it does today, and the task journal says `W` was not used because it is archived

#### Scenario: A CI failure returns to its writer
- **WHEN** a round fails on a check with no review, the result's author is live and idle, and no rule of the implementing group decides
- **THEN** the fix handoff names that author and that author receives it

#### Scenario: A rule's pick wins over the preferred writer
- **WHEN** a round whose result idle session `W` submitted fails, and the implementing group's rule picks idle member `B`
- **THEN** the fix handoff names `W` as its preferred session and `B` receives it

#### Scenario: An update attempt returns to its writer
- **WHEN** a passed round's branch update conflicts with the base
- **THEN** the update attempt names the author of that round's result as its preferred session

#### Scenario: A re-pinned fix keeps its writer
- **WHEN** an owed fix for a failed round is replaced by a successor because the plan revision moved with the choice continue
- **THEN** the successor names the author of that round's result

#### Scenario: The manifest does not record the preference
- **WHEN** the same fix is dispatched once with a preferred session and once without
- **THEN** the two attempts have the same manifest hash and request key

### Requirement: An Adapt fix without a result prefers the current implementer
When a fix attempt follows a dispatched attempt that has no result, and Kawai's records show an Adapt decision (from Apply or from a pause) with no Restart since that dispatch, the handoff SHALL name the claimant of the implementer assignment that Adapt itself replaced, re-sends and forwards included, also after that assignment is superseded. It SHALL name none when the Adapt replaced no assignment of that attempt, or an unclaimed one. What Apply and a pause resolution commit SHALL be unchanged.

#### Scenario: The developer mid-work receives the Adapt fix
- **WHEN** the owner applies a revision choosing adapt for change `ui` while session `W` holds its implement attempt
- **THEN** the fix attempt naming the new revision names `W` as its preferred session

#### Scenario: A pause Adapt on the first plan revision
- **WHEN** the owner resolves a pause with adapt while session `W` holds the implement attempt and no revision was ever applied to the execution
- **THEN** the fix attempt names `W`, whether it is sent at once or after a hold is released

#### Scenario: A re-sent assignment names its current claimant
- **WHEN** the implement instruction was sent again and session `V` claimed the re-send, and the owner then chooses adapt
- **THEN** the fix attempt names `V`

#### Scenario: A forwarded instruction names its last holder
- **WHEN** session `W` forwarded the implement instruction, session `V` claimed the forward, and the owner then resolves a pause of it with adapt
- **THEN** the fix attempt names `V`

#### Scenario: The replaced assignment still names its holder
- **WHEN** the owner's adapt has superseded the implement assignment session `W` claimed, and the fix is sent after a hold is released
- **THEN** the fix attempt names `W`

#### Scenario: An assignment another decision replaced is not used
- **WHEN** the standing assignment the owner's adapt supersedes is the change's review handoff
- **THEN** the fix attempt does not name that handoff's claimant

#### Scenario: An unclaimed attempt names nobody
- **WHEN** the owner applies a revision choosing adapt for a change whose implement attempt no session has claimed
- **THEN** the fix attempt names no preferred session

#### Scenario: Adapt before the first assignment names nobody
- **WHEN** the owner applies a revision choosing adapt before the change's first implement dispatch has committed
- **THEN** the fix attempt names no preferred session

### Requirement: A re-review prefers the previous reviewer
When Kawai dispatches a review handoff for a change that already has a counted review in the execution, the handoff SHALL go to the review group and SHALL name the claimant of the newest counted review as its preferred session. A first review, and a review restarted by a pause decision, sent at once or owed, SHALL name none. An author of one of the change's results SHALL never be named for its review. A fix dispatched for a task revision after a review restart SHALL follow the fix rule.

#### Scenario: The reviewer of round 1 is named for round 2
- **WHEN** reviewer `R` failed round 1 and round 2's CI passes
- **THEN** round 2's review handoff names `R` as its preferred session

#### Scenario: A live previous reviewer reviews the next round
- **WHEN** reviewer `R` failed round 1, is live, idle, and eligible when round 2's review is routed, and no rule of the review group decides
- **THEN** `R` receives round 2's review handoff with the findings to dispose of

#### Scenario: An archived previous reviewer is not restored
- **WHEN** reviewer `R` failed round 1 and was archived for the fix, round 2's CI passes, and no rule of the review group decides
- **THEN** `R` stays archived and the review group routes the handoff as it does today

#### Scenario: A rule's pick wins over the preferred reviewer
- **WHEN** reviewer `R` failed round 1 and is idle, round 2's CI passes, and the review group's rule picks idle member `B`
- **THEN** round 2's review handoff names `R` as its preferred session and `B` receives it

#### Scenario: The first review has no preference
- **WHEN** a change's first round passes CI
- **THEN** the review handoff names no preferred session and is routed as before

#### Scenario: An author is never the preferred reviewer
- **WHEN** the claimant of the newest counted review later submitted a result of the change
- **THEN** the next review handoff names no preferred session

#### Scenario: A restarted review is fresh
- **WHEN** the owner resolves a pause of a review with restart, and the review handoff is sent at once or after a hold is released
- **THEN** the restarted review handoff names no preferred session

#### Scenario: A revision fix after a review restart returns to its writer
- **WHEN** the owner resolves a pause of a review with restart while the round waits for a task revision, and Kawai then dispatches that round's fix
- **THEN** no review handoff is sent for the restart, and the fix names the author of the round's result

### Requirement: Fresh and reassigned work carries no preference
A change's first implement attempt SHALL name no preferred session. An attempt that follows a Restart decision, from Apply or from a pause, SHALL name none until an attempt after that Restart has been dispatched, even when it is a fix that carries earlier answers. A Restart of a review is not a Restart of the change's attempts. After a diagnosis decided with `Reassign`, fix and update attempts of the change in that execution SHALL name none.

#### Scenario: Reassigned fixes do not return to the earlier writer
- **WHEN** a diagnosis is decided with `Reassign to senior-devs` and the fix is dispatched
- **THEN** the handoff goes to `senior-devs` with no preferred session

#### Scenario: An applied Restart is fresh work
- **WHEN** an applied plan revision restarts a change whose newest attempt is a claimed fix
- **THEN** the attempt it dispatches names no preferred session

#### Scenario: A pause Restart that carries answers is fresh work
- **WHEN** the owner resolves a pause of a fix with restart, and the replacement fix carries the earlier round's answers
- **THEN** the replacement names no preferred session, whether it is sent at once or after a hold is released

#### Scenario: A re-sent attempt restarted by a pause is fresh work
- **WHEN** a fix was sent again, the owner pauses it and resolves the pause with restart
- **THEN** the replacement names no preferred session

#### Scenario: A pause Restart then an applied Adapt, before any send
- **WHEN** session `W` holds a paused implement attempt, the owner resolves the pause with restart, and then applies a revision choosing adapt before the restarted attempt is sent
- **THEN** one fix handoff is dispatched and it names no preferred session

#### Scenario: An applied Adapt then the Restart of the open pause, before any send
- **WHEN** session `W` holds a paused implement attempt, the owner applies a revision choosing adapt while the pause is open, and then resolves that pause with restart
- **THEN** one handoff is dispatched and it names no preferred session

#### Scenario: Adapt after a dispatched Restart names the new holder
- **WHEN** a Restart's attempt was dispatched and claimed by session `V`, and the owner then chooses adapt before `V` submits a result
- **THEN** the fix attempt names `V`

#### Scenario: A re-pinned Restart stays fresh
- **WHEN** a Restart's owed attempt is replaced by a successor after the owner chose continue for a later revision
- **THEN** the successor names no preferred session

### Requirement: The preference changes no release and has one journaled outcome
Neither Kawai's execution nor routing SHALL restore, release, or hold back the release of a session because a handoff names it: the releases before a review and after one are unchanged. For each handoff that named a preferred session Kawai SHALL journal once on the task whether that session took it or was not used, with routing's reason, in the transaction that first claims the message or clears the preference. Later claims SHALL add no entry.

#### Scenario: A fix waits for the reviewer's release as before
- **WHEN** a round fails its review and the reviewer is still live in the change's worktree
- **THEN** the fix handoff waits for the worktree as it does today, the reviewer is released as today, and no session is restored for the handoff

#### Scenario: A context-exhausted writer is not preferred
- **WHEN** a round fails, its result's author is live and flagged context-exhausted, and no rule of the implementing group decides
- **THEN** the fix is routed as a handoff without a preference and the task journal says the preferred session was not used because it is context-exhausted

#### Scenario: A claim repeated after a restart adds no entry
- **WHEN** no rule decides, the preferred session's claim is committed and journaled, the server restarts before the message is pushed, and the message is claimed again
- **THEN** the task journal holds one entry for that handoff

#### Scenario: A rolled-back claim leaves no entry
- **WHEN** the claim's transaction fails before it commits
- **THEN** the task journal holds no entry for that handoff and the message still names its preferred session

#### Scenario: A requeued handoff keeps its one entry
- **WHEN** a member's claim of the handoff is committed and journaled, the message is pushed, the server restarts, the transcript has no receipt, and another member claims the requeued message
- **THEN** the task journal holds one entry for that handoff
