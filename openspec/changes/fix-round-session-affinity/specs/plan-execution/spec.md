# Spec Delta

## ADDED Requirements

### Requirement: A fix or update attempt prefers the failed result's author
When Kawai dispatches a fix or update attempt, the handoff SHALL go to the change's implementing group and SHALL name as its preferred session the session that submitted the round's result. When that session is archived and may take the work, Kawai SHALL restore it before the dispatch. The attempt, its manifest, and its request key SHALL be those of a dispatch without a preference.

#### Scenario: The writer of the failed result gets the fix
- **WHEN** a round whose result session `W` submitted fails its review, and `W` was archived before the review
- **THEN** `W` is restored and receives the fix handoff, and no new implementer is spawned

#### Scenario: A CI failure returns to its writer
- **WHEN** a round fails on a check with no review, and the result's author is live and idle
- **THEN** that author receives the fix handoff

#### Scenario: An update attempt returns to its writer
- **WHEN** a passed round's branch update conflicts with the base
- **THEN** the update attempt names the author of that round's result as its preferred session

### Requirement: A re-review prefers the previous reviewer
When Kawai dispatches a review handoff for a change that already has a counted review in the execution, the handoff SHALL go to the review group and SHALL name the claimant of the newest counted review as its preferred session, restoring it when it is archived and may take the work. A change's first review SHALL name none. A session that authored one of the change's results SHALL never be preferred for its review.

#### Scenario: The reviewer of round 1 reviews round 2
- **WHEN** reviewer `R` failed round 1, was archived for the fix, and round 2's CI passes
- **THEN** `R` is restored and receives round 2's review handoff with the findings to dispose of

#### Scenario: The first review has no preference
- **WHEN** a change's first round passes CI
- **THEN** the review handoff names no preferred session and is routed as before

#### Scenario: An author is never the preferred reviewer
- **WHEN** the claimant of the newest counted review later submitted a result of the change
- **THEN** the next review handoff names no preferred session

### Requirement: An unavailable preferred session falls back to the group
Kawai SHALL name no preferred session, and SHALL restore nobody, when the session is gone, flagged context-exhausted, outside the target group, outside the role's allowed profiles, or on a cooling profile, or when restoring it is refused. A handoff whose preferred session the router stops preferring before it claims SHALL lose its preference, and a session Kawai restored for it SHALL be released once ready. Each fallback SHALL be journaled on the task with its reason.

#### Scenario: A context-exhausted writer is not preferred
- **WHEN** a round fails and its result's author is flagged context-exhausted
- **THEN** the fix handoff names no preferred session, the implementing group routes it as before, and the task journal names the reason

#### Scenario: A cooling writer is not restored
- **WHEN** a round fails and the archived author's profile is cooling on a limit
- **THEN** the author stays archived and the group routes the fix handoff

#### Scenario: A restored session that cannot take the work gives the worktree back
- **WHEN** Kawai restored reviewer `R` for a review handoff and `R`'s profile starts cooling before `R` claims it
- **THEN** the handoff loses its preference, `R` is released once ready, and the review group routes the handoff

### Requirement: Fresh and reassigned work carries no preference
A change's first implement attempt and an attempt that restarts the change as fresh work SHALL name no preferred session. After a diagnosis decided with `Reassign`, fix and update attempts of the change in that execution SHALL name none.

#### Scenario: Reassigned fixes do not return to the earlier writer
- **WHEN** a diagnosis is decided with `Reassign to senior-devs` and the fix is dispatched
- **THEN** the handoff goes to `senior-devs` with no preferred session, and the earlier writer stays archived

#### Scenario: A restart is fresh work
- **WHEN** an applied plan revision restarts a change
- **THEN** its implement attempt names no preferred session
