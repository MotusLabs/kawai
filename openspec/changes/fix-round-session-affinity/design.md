# Design

## Context

See proposal.md for the motivation. What the code does today, read on 2026-12-09:

- Every execution dispatch targets a group: the implement, fix, and update attempts (`executionDispatch.ts`, `attemptSend.ts` `fixHandoffWithin`), the review handoff (`executionRounds.ts`), and the restart and adapt dispatches.
- A worktree holds one live spawned member (`staffing.ts`). Before a review Kawai releases the worktree's live spawned members (plan-execution D11, step 1), and each tick `releaseFinishedReviewers` releases the review group's ready members once the change is back with its implementer. A release archives; it never kills. `ChatSessionManager.restore` un-archives a session.
- Group mail already has task-owner affinity (`group-mail-task-affinity`): a message records an affinity task, each pass resolves its owner (`taskOwnerResolver.ts`), and `ownerAffinity` in `routing/workerEligibility.ts` answers `prefer`, `hold(until)`, or `none`. `none` covers no owner, not a live member, parked, context-exhausted, unavailable, startup-failed, cooling, filtered, or the wait over. It applies only to groups that set `affinity: task-owner`; today only `lead` does.
- A review counts only from the handoff's claimant, who must not be an author of the change's results; review handoffs carry `author-profile` tags for the cross-model filter; role `allowedProfiles` narrow every execution dispatch.

Not verified by reading, and settled by the first task group's tests before the rest builds on them: that restoring a session counts it against the group's caps exactly as a live member, and that a group handoff for a task's worktree is delivered to an eligible live member already in that worktree without a spawn.

## Goals / Non-Goals

**Goals:**
- The writer of a failed result gets its fix or update; the reviewer of the previous round gets the re-review.
- Every existing guard keeps applying unchanged: caps, one member per worktree, allowed profiles, the cross-model filter, the independent claimant, limits, context exhaustion.
- A preferred session that cannot take the work never delays the handoff beyond the router's existing bounded hold.

**Non-Goals:**
- No session-targeted execution dispatch, and no second dispatch as a fallback.
- No change to release rules, attempt manifests, request keys, or the verdict rules.
- No separate review worktree. No preference for the first implement attempt or the first review.
- No new group setting.

## Decisions

### D1. Preference rides on the group handoff

The handoff keeps its group target and gains one optional fact, a preferred session, stored on the mailbox message (`team_messages.preferred_session`, nullable, its own additive migration in the style of `taskAffinityMigration.ts`). Only a system caller's dispatch can set it; `send_message`, `task_handoff`, and the human's dispatch cannot.

Alternative considered: target the session directly and dispatch to the group when that fails. Rejected: an execution dispatch commits one assignment under one request key in one transaction, and a second dispatch for the same step would need a second key and a supersession, with new crash windows. Direct mail also bypasses the role and cross-model checks that group routing applies.

Alternative considered: record the preferred session in the attempt manifest. Rejected: the manifest is immutable and names what the work is, not who does it; a fallback would then contradict it.

### D2. The router's owner affinity decides

The owner resolver returns the message's preferred session when it is set and is a session of the message's team and target group; otherwise the affinity task's owner as today. For a message with a preferred session the affinity derivation runs whether or not the group sets `affinity`, with the group's `affinityWait` (default 30 minutes). `ownerAffinity` itself is unchanged, so `prefer`, the bounded `hold` with the `owner-busy` waiting reason, and `none` mean what they mean today, and rules see the session as `message.taskOwner`.

Alternative considered: a parallel preference path beside owner affinity. Rejected: two derivations of "who should take this" would disagree; one derivation is the existing rule (`workerEligibility.ts` header).

### D3. Who is preferred

- Fix or update attempt: the session that submitted the round's result. A result submitted by the human or by Kawai names nobody.
- Review handoff: the claimant of the change's newest counted review in this execution, unless that session is an author of any result of the change. A change with no counted review names nobody.
- Implement attempts, restarts and adapt-restarts (fresh work), and every fix or update after a `Reassign` decision or under a change's group override: nobody.

The preference is derived inside the dispatching transaction from rows read there (invariant AL2); nothing derived before an await is written.

### D4. Kawai restores only a session that can take the work

Before the dispatch, the executor evaluates the preferred session against Table P. Only when every check passes and the session is archived does it call restore; a refusal from restore is a fallback. The release before a review runs first, so the restored reviewer is the worktree's only live spawned member. The evaluation reads the same sources the router reads (the context-exhausted flag, the limit store's cooldown for the profile, the role's allowed profiles, the session's group), through the functions the router uses, not copies.

Restore and dispatch are not one transaction: the session record patch commits first. A crash between them leaves a live preferred session and no mail; the replayed step finds it live, evaluates row P11, and dispatches once under the same request key.

### D5. A preference that stops holding is cleared

Each tick, for a queued execution handoff that still carries a preferred session and has no claimant: when the router's affinity for it is `none`, the executor clears the message's preferred session, releases the session if Kawai restored it for this handoff and it is ready, and journals the fallback with the router's cause. `prefer` and `hold` leave it alone. Which sessions Kawai restored is read from the journal row D4 writes at restore, keyed by the handoff's request key, not from memory.

Alternative considered: let the router ignore the session and leave it live. Rejected: a live spawned member in the worktree blocks the spawn the group routing then needs, so the handoff would wait on a session that cannot take it.

### D6. Journal lines

One task journal entry per event, written as Kawai: `restored <session> for <kind> (round <n>)`, `no preferred session for <kind>: <reason>`, and `preference cleared for <kind>: <reason>`. Reasons are the fixed set of Table P and Table F. No session transcript text and no error text enters a line.

### Acceptance oracles

Hazards consulted in `docs/oracle-hazards.md`: M1 (an oracle behind a hand-built harness: the tables run through the real execution composition and the real router, not a re-built dispatch), "A scope wrapper tested only by direct calls" (the system-caller-only write is tested through the mail tools), and "Several readers disagreeing on derived state" (D4 calls the router's own predicates).

**Table P: preference at dispatch.** Inputs: handoff kind; preferred session per D3; its state. Outputs: restore called; preferred session on the message; journal reason. First matching row wins, top to bottom.

| id | kind | D3 names | session state | restore | preferred | journal |
|---|---|---|---|---|---|---|
| P1 | implement, restart, adapt-restart | * | * | no | none | none |
| P2 | fix, update | * (Reassign decided or group override set) | * | no | none | `reassigned` |
| P3 | review | nobody (no counted review) | * | no | none | none |
| P4 | fix, update | nobody (human or Kawai result) | * | no | none | `no-author` |
| P5 | review | an author of a result of the change | * | no | none | `author` |
| P6 | fix, update, review | a session | no record, or killed | no | none | `gone` |
| P7 | fix, update, review | a session | flagged context-exhausted | no | none | `context-exhausted` |
| P8 | fix, update, review | a session | group is not the handoff's target group | no | none | `other-group` |
| P9 | fix, update, review | a session | profile outside the role's allowed profiles | no | none | `outside-role` |
| P10 | fix, update, review | a session | profile cooling | no | none | `cooling` |
| P11 | fix, update, review | a session | live | no | that session | none |
| P12 | fix, update, review | a session | archived, restore succeeds | yes | that session | `restored` |
| P13 | fix, update, review | a session | archived, restore refused | yes (refused) | none | `restore-refused` |

Unreachable: a review whose D3 session is the result's own author with a counted review by it (the claim stops the change as `review-unavailable` before any findings count, so no counted review names an author at claim time; P5 covers a later authorship).

Completeness claim: every combination of kind, D3 outcome, and session state matches exactly one row by first match, or the unreachable claim.

**Table F: an unclaimed handoff with a preference, per tick.**

| id | router affinity | restored by Kawai for this handoff | session ready for release | preference | release | journal |
|---|---|---|---|---|---|---|
| F1 | prefer | * | * | kept | no | none |
| F2 | hold | * | * | kept | no | none |
| F3 | none | no | * | cleared | no | `preference cleared: <cause>` |
| F4 | none | yes | yes | cleared | yes | `preference cleared: <cause>` |
| F5 | none | yes | no | cleared | on a later tick, once ready | `preference cleared: <cause>` |

**Properties.**

- PA1 (one dispatch): for any sequence of ticks, restarts, and replays of a dispatch step, the step has exactly one assignment and one message, and the message's preferred session is the row Table P gives for the state at the committing transaction. Generator: seeded sequences over the session states of Table P with a crash after restore and before dispatch, after dispatch, and after a clear; seams: the real executor composition with fixture adapters and the real router; seed `0x46525341`, 200 cases.
- PA2 (guards unchanged): for any handoff with a preferred session, the member that claims it satisfies every predicate a handoff without one must satisfy (caps, worktree occupancy, allowed profiles, cross-model filter, not cooling, not context-exhausted). Generator: seeded groups, caps, profiles, and member states; seams: `evaluateEligibility` and the dispatcher's claim; seed `0x46525342`, 200 cases.
- PA3 (no starvation): a handoff with a preferred session is claimed by some eligible candidate no later than a handoff without one would be, plus at most the group's affinity wait. Same generator as PA2 with a clock; seed `0x46525343`, 200 cases.

## Risks / Trade-offs

- [A session carried across rounds exhausts its context sooner] → P7 falls back, and the existing context-exhaustion flow applies mid-round. Auto-compaction settings are unchanged.
- [A restored session resumes with a cold prompt cache, so tokens per round may rise] → Read from `tokens_per_task` against `fix_iterations`; the change is reverted by clearing the preference derivation (D3 returns nobody), with no data migration.
- [A reviewer who saw earlier rounds anchors on them and misses new defects] → The cross-model filter and independent claimant stay. The reviewer group files keep "exercise variants and boundaries beyond the original reproduction". The effect is read from the reopen rate and post-acceptance rework.
- [The preferred session is busy with a background task and holds the handoff] → Bounded by `affinityWait`, shown as `owner-busy`, and cleared by F3–F5 when the wait ends.
- [A limit hits the restored session after it claims] → Unchanged from today: the limit flow forwards or parks the claimed mail.
- [Groups without `affinity` now hold mail for up to 30 minutes] → Only messages Kawai dispatched with a preferred session; all other group mail routes as before.

## Migration Plan

One additive nullable column; older rows read as no preference. Rollback is the code revert: the column stays unread. No backfill. Handoffs queued at upgrade carry no preference and route as before.

## Open Questions

- Whether the reviewer and dev group files should tell a restored session to re-read the task and ledger before acting. It changes no code path and can follow the first observed rounds.

## Implementation contract

### Acceptance
- A1: A fix or update attempt's handoff carries the preferred session Table P gives (P2, P4, P6–P13), and the session of row P11 or P12 claims it when the router prefers it.
- A2: A review handoff carries the preferred session Table P gives (P3, P5, P6–P13); the first review carries none.
- A3: Implement, restart, and adapt-restart dispatches, and fixes after `Reassign`, carry none (P1, P2).
- A4: An archived preferred session is restored only on row P12, after the release before a review, and a refused restore dispatches with no preference (P13).
- A5: An unclaimed handoff whose router affinity is `none` loses its preference, and a session Kawai restored for it is released once ready (F3–F5); `prefer` and `hold` change nothing (F1, F2).
- A6: A group message's preferred session stands as its task owner for routing in a group with or without `affinity`, only when it is a session of the team and the target group; no agent or human send stores one.
- A7: Each restore, each fallback at dispatch, and each cleared preference writes one task journal entry with a reason from the tables.

### Invariants
- I1: A dispatch step has exactly one assignment and one message under its request key across replays and crashes (PA1).
- I2: No member claims a handoff it could not claim without the preference (PA2).
- I3: A handoff with a preference is delayed by at most the group's affinity wait relative to one without (PA3).
- I4: Attempt manifests, manifest hashes, and request keys are byte-identical to those of the same dispatch without a preference.
- I5: No session is killed, and no human-created session is released or restored by this path.

### Scope
- `src/server/plans/execution/**`
- `src/server/team/**`
- `src/server/chat/ChatSessionManager.ts`
- `src/shared/routing.ts`
- `src/shared/team.ts`
- `src/server/__tests__/**`
- `docs/architecture/plan-execution.md`
- `docs/architecture/routing.md`
- `docs/architecture/mailbox.md`
- `docs/agent-collaboration.md`
- `docs/recovery-matrix.md`
- `docs/oracle-hazards.md`
- `AGENTS.md`

### Verification
- V1: Table P and Table F are committed verbatim as table-driven tests through the real execution composition and the real router; each row's test names its oracle id.
- V2: PA1–PA3 run as seeded property tests with the seeds and case counts above, through `propertyCases`.
- V3: Every scenario of both delta specs has a test with a `// @covers` annotation.
- V4: The mutants named in tasks.md are killed by the tests named there.
- V5: `bun run check --full-properties` passes on the clean committed head.

### Excluded
- X1: Session-targeted execution dispatch and a separate review worktree.
- X2: Changes to release readiness rules, verdict rules, convergence signals, or the fix instruction text.
- X3: The user-level group and routing files under `~/.kawai/`.
