# Design

## Context

See proposal.md for the motivation. This is the live-only first slice the owner chose on 2026-12-09: a handoff may name a preferred session, and built-in routing uses it when that session is live and eligible. Restoring an archived preferred session, and everything that would make such a restore safe, is deferred to task-e3617606 and is not part of this change. The lineage (D2), the rule precedence (D3), the one journaled outcome (D4), and the migration were reviewed in the full design (findings-b1501247, findings-8885c261, findings-eb781bee) and are carried over unchanged in substance.

What the code does today, read at 868ca055; the paths named here are unchanged at 094851f0:

- Every execution dispatch targets a group: implement, fix, and update attempts (`executionDispatch.ts`, `attemptSend.ts`), the review handoff (`executionRounds.ts`), and the restart and adapt dispatches.
- A worktree holds one live spawned member, so the execution archives the implementer before a review and the reviewer before a fix. An archived session is not a routing candidate, and routing never restores a session for group mail.
- `route()` builds candidates, awaits the group's configured rule, whose pick or hold wins, then applies the task owner's hold, then the built-in pick with the owner first (`routing/router.ts`). The rule's context carries `message.taskOwner` and the candidate list. The owner's hold lasts until the message's due time (`deliverAt`, else `createdAt`) plus the group's affinity wait, with the reason `owner-busy`.
- The dispatcher routes a message up to three times in a pass: a pick whose claim is refused because it went stale (busy, gone, parked, moved) is routed again in that pass when the message is still queued and an attempt remains (`dispatcher.ts` `routeOne`). The dispatcher awaits the refused push before it calls the router again, and each `route()` call reads the clock anew (`router.ts`).
- A claim is one IMMEDIATE transaction (`mailboxStore.ts` `claimWhen`) that runs after the awaited `prepare`. `markPushed` is a later transaction and precedes `deliver` (`dispatcher.ts` `push`). At startup an unpushed claim is queued again; a pushed claim is marked delivered when the claimant's transcript has the receipt, queued again when it is definitely absent, and held uncertain otherwise (`receipt.ts` `reconcileMailbox`).
- The mailbox store and the task store share one SQLite handle (`sessionMailbox.ts`), so a task journal entry can be written inside a mailbox transaction.
- Attempts are minted by five callers, each inserting the next number in its own transaction: `attemptSend.ts` (the ordinary implement, fix, and update), `applyWrites.ts` (Apply's Adapt and Restart), `pauseResolve.ts` (a pause's Adapt), `pauseRestart.ts` (a pause's Restart, which copies the newest attempt's kind and answers), and `owedSuccessor.ts` (a re-pin of a stale owed row). An attempt's `assignment_id` keeps its first assignment; a re-send creates a `:retry:` assignment and supersedes its predecessor (`executionDispatch.ts` `redispatchStage`). Supersession is first-writer-wins and keeps the row's claimant (`assignmentStore.ts` `supersede`). `attemptStatus` (`attemptStatus.ts`) says whether an attempt is owed, out, or answered.
- Durable decision records: Apply writes one history row per applied revision and one publication row per change with its choice (`plan_execution_revisions`, `plan_execution_publication_changes`); an Adapt publishes the task's next revision under the request key `apply:<command>:<change>` or `pause:<command>`; a pause target records the newest attempt's id, the held assignment's id, its stage, and the decision with its command (`plan_pause_targets`). Apply's Adapt and Restart supersede the task's standing assignment with `apply:<commandId>` (`applyWrites.ts` `supersedeStanding`); a pause's Adapt and Restart supersede the target's recorded assignment with the pause id (`pauseResolve.ts` `supersedeHeldAssignment`). A review Restart on a round that waits for a task revision dispatches no review: the planner's `revision` stage then mints an ordinary fix for that round (`pauseRestart.ts`, `executionPlanner.ts`, `revisionAttempt.ts`).
- A build whose migration registry is older than the database refuses to start (`dbSafety/migrations.ts`). The supported way back is restoring the pre-migration backup (`docs/operations/database-backups.md`).

## Goals / Non-Goals

**Goals:**
- A fix or update handoff names the writer of the failed result; a re-review names the previous reviewer; an Adapt fix names the developer mid-work. When that session is live and eligible, built-in routing gives it the handoff.
- A configured rule decides exactly as it does today.
- Each handoff that named a session has one journaled outcome.

**Non-Goals:**
- No restore of an archived preferred session, by routing or by the executor. No release, reservation, ownership record, or message event for such a restore. No change to `ChatSessionManager`, to staffing, or to member release. All of that is task-e3617606.
- No change to when the execution archives a member. Most fix and re-review handoffs of a plan round therefore find their preferred session archived and are routed as today; see "Risks".
- No session-targeted execution dispatch. No separate review worktree. No new group setting.
- No change to what a rule sees or to the outcome of a rule's pick or hold.
- No retry of a preference: once spent or cleared it is not offered again for that message.
- No bound on the total time to a claim (owner decision): only the preference's own hold is bounded.
- No same-database rollback path.

## Decisions

### D1. Preference rides on the group handoff, in one column

The handoff keeps its group target and gains one optional fact, a preferred session, stored on the mailbox message (`team_messages.preferred_session`, nullable). The column is added by a numbered migration registered in `MIGRATIONS`. It is the change's only schema addition. Only Kawai's execution handoffs to a group can set it; `send_message`, `task_handoff`, and the human's dispatch cannot. It is set once at enqueue and set to NULL once (D4); it is never set again.

Alternatives considered: targeting the session directly with a second dispatch as fallback (rejected: one assignment per step under one request key, and direct mail bypasses role and cross-model checks); recording the session in the attempt manifest (rejected: the manifest is immutable and names the work, not the worker).

### D2. Who is named: Restarts cut the lineage, then the holder (Table N)

The session is derived inside the sending transaction from rows read there. It never reads an attempt's kind, a timestamp, or "the newest choice", and it does not read carried answers.

For a fix or update attempt `A`, let `D` be the newest earlier attempt of the same execution and change incarnation whose `attemptStatus` is not `owed`, and let the run be the attempts numbered after `D` up to `A` (every attempt up to `A` when there is no `D`). Every attempt of the run before `A` was never sent, because only the newest owed row is ever sent. So `D` is the last work anyone did.

Two kinds of decision are read from the run, from existing records, before any claimant or result is looked at. Their order inside one run is never needed and never derived:

- A Restart is in the run when one of its attempts is the lowest-numbered attempt of the change carrying its plan revision and Apply's publication row for that revision and change has the choice `restart`; or when a pause target of the change with stage `attempt` decided `restart` records `D` or an attempt of the run as its attempt.
- An Adapt is in the run when one of its attempts is the lowest-numbered attempt of the change carrying its task revision and that task revision's request key is `apply:<command>:<change>` with that command's publication choice `adapt`, or `pause:<command>` with a pause target of the change decided `adapt` under that command. The Adapt's own key is `apply:<command>` or that pause's id.
- A re-pin is neither: the lowest-numbered attempt of a plan revision whose choice for the change is `continue`, and any successor that changes no revision, change nothing about the Restarts and Adapts of the run.

Then, first match:

- With a Restart in the run, `A` is fresh work and names nobody: a committed Restart that minted a replacement nobody was sent cuts off the older dispatched assignment's holder. This holds in both mixed histories (a pause Restart followed by an Apply Adapt, and an Apply Adapt followed by the Restart of the still-open pause, which keeps `D` as its target) and for an owed Restart that a later `continue` only re-pinned.
- Otherwise, when `D` is answered by a round with a result, `A` continues that work: the result's author is named, and nobody for a human or Kawai result. This covers the ordinary fix and update, a delayed Adapt, and any re-pin.
- Otherwise, with an Adapt in the run, the holder the Adapt replaced is named. `D`'s lineage is the assignments whose request key is `D`'s own key or one of its `:retry:` keys. The endpoint `E` is the assignment of that lineage whose `superseded_by` is the key of an Adapt in the run; for a pause Adapt `E` is also the target's recorded assignment. Supersession is first-writer-wins, so `E` exists only when an Adapt was the first decision to replace the holder after `D`. The named session is `E`'s claimant, read after the supersession and followed through forwards (`forwardEnd`). Without such an `E` nobody is named: the Adapt superseded nothing, a review handoff, or an assignment outside the lineage; or `E` is unclaimed.
- Otherwise (no `D`, or neither in the run), nobody is named.

Once a Restart's attempt is dispatched it becomes `D`: the old pause target then names an attempt before `D`, so no Restart is in the new run, and a later no-result Adapt names the claimant of the restarted attempt through its own supersession. No record says which of two unsent decisions came last, and none is added: both orders dispatch once and name nobody.

Review handoffs: the claimant of the change's newest counted review in this execution, unless that session authored any result of the change; nobody for a first review and for a review restarted by a pause decision, which both the inline path and the owed `review-restart` step send through the one restarted-review helper (`dispatchRestartedReviewWithin`). One exception is not a review at all: a review Restart on a round that waits for a task revision dispatches no review, and the fix the planner's `revision` stage mints for that round is an ordinary fix. Its `D` is answered by that round, the pause target has stage `review`, so no Restart is in its run, and it names the result's author.

Implement dispatches, and any fix or update after a `Reassign` decision or under a group override, name nobody.

Apply's and the pause's writes, the manifests, their hashes, and the request keys are not touched, and nothing under `revisionControl` is written: every record above is read through existing accessors (`ExecutionRevisionStore`, `PauseStore`, the assignment list), plus one narrow read of a task revision's request key in `src/server/team/taskStore.ts`.

### D3. The rule is untouched; the preference is a built-in step for a live session (Table P)

`message.taskOwner` stays the ordinary task owner, and the rule's candidate list is unchanged. A rule's valid pick or hold is the outcome, exactly as without a preference (PA3).

When the group has no rule, or the rule returns nothing, fails, or picks an unknown candidate, built-in routing considers the preferred session before the ordinary owner hold, whether or not the group sets `affinity`:

- live and eligible for the message: it is picked;
- live with busy or a pending card as its only causes, and nothing else, before the message's due time plus the group's `affinityWait` (default 30 minutes): the message is held until that deadline, with the reason `owner-busy` naming it. The deadline is the one the existing owner hold uses, measured from the due time, never from now;
- transient, the preference stays: the session is live and its profile is cooling, alone or together with busy or a pending card, with no permanent cause, before the deadline and after it. Nothing is held for it: routing continues as ordinary routing on this pass, so an idle member receives the message now and that member's claim spends the preference;
- permanent, the preference is cleared with its one outcome (D4): the session has no record, is of another team or group, is archived, is context-exhausted, is unavailable, is in another worktree, has a profile outside the group's workers or the message's filters; or, with no such cause and no cooling profile, has only busy or a pending card at or after the deadline. The causes are judged in that order: a permanent cause wins over cooling, and cooling wins over the end of the wait. Routing continues as ordinary routing in the same call.

An archived preferred session is never restored: it is a permanent cause, and the group routes the message as it does today, by an idle member or a spawn.

Ordinary routing is today's: the task owner's hold and the built-in pick with the owner first. A preference that produces no decision therefore falls back to the actual task owner.

A pick that goes stale before its claim uses the existing retry, which is a transition and not a row of Table P. The claim's guards are unchanged. The dispatcher makes attempts 0, 1, and 2 in a pass, and the router selects a configured rule only on attempts below 2, so the last attempt is built-in only, exactly as without a preference. A refused claim with the message still queued returns to `route()` in the same pass only while an attempt remains. Whenever that path reaches the built-in decision, Table P is applied to the session's state and to the clock that `route()` call reads. The refused claim supplies only the refusal; its time decides nothing. So after a preferred pick on attempt 0 or 1 with the message still queued, a human turn that started inside the awaited `prepare`, with nothing else stopping the session, gives a hold through the deadline when the next routing decision reads a clock before the deadline (P6), and one `wait-over` clear with ordinary routing when that decision reads the deadline or later (P7). A claim refused 1 ms before the deadline therefore holds when the retry also reads a time before the deadline, and clears when the clock reaches the deadline between the refusal and the retry. A refusal on attempt 2 ends the pass: there is no fourth attempt, the refusal itself spends nothing and journals nothing, the message stays queued with its preference, and the existing later dispatch trigger starts a pass that reads the state and the clock afresh.

A routing decision and a claim are separate observations. A decision by P5 leaves the column set; what happens next is ordinary routing's own decision for that state, which may pick an idle member, admit a spawn, hold for the task owner, or leave the message queued. The preference is then spent only by the first committed claim (D4), by a live member or by the member a spawn supplies, or by a later decision that finds a permanent cause or the wait over.

Every outcome in this section, the hold and its deadline included, exists only when no valid rule decision exists. With a valid pick the picked member receives the message while the preferred session is busy, idle, or archived, and the preference stays until that member's claim spends it. With a valid hold the message stays held as the rule decided, past the affinity deadline too, and the preference stays.

### D4. One outcome per message, written where the preference is spent

`preferred_session` is its own durable check. The transaction that sets it to NULL writes the task journal entry in the same commit: `preferred session <id> took <kind>`, or `preferred session <id> not used for <kind>: <reason>`, the reason from a fixed set (the member causes, `archived`, `filtered`, `wait-over`, `rule`, `other-member`). That transaction is the first committed claim of the message, by any session, or an earlier permanent clear (D3). A claim by the preferred session writes `took`; a claim by another member, live or supplied by a spawn, writes `not used` with `rule` when a rule picked that member and `other-member` otherwise. A refused claim writes nothing. A later claim finds NULL and writes nothing, so a claim repeated after a requeue or a restart adds no entry, and a rolled-back claim leaves the column set and no entry. After the first claim the message routes as ordinary mail. No transcript or error text enters a line.

### D5. What the reviews of the full design settled, and what left with the restore

- Kept, closed in review: the migration and its backup downgrade (F6), the one atomic outcome and its replay (F5), the rule's unchanged context (F3, first part).
- Kept, corrected in the last round and carried over: every built-in outcome is conditioned on no valid rule decision, in both delta specs (F3); the lineage of D2 with both mixed Restart and Adapt histories, the dispatched-Restart control, the exact superseded endpoint, re-sends, forwards, re-pins, and the review-restart exception (F4).
- Out of this slice with the restore: restore admission (F1), settlement and release of a restored session (F2), and the reservation's ownership (F7). Nothing here restores, reserves, or releases, so none of their oracles is claimed.

### Acceptance oracles

Hazards consulted in `docs/oracle-hazards.md`: M1 (an oracle behind a hand-built harness: every table runs through the real execution composition, the real Apply and pause entry points, the real router and dispatcher), "A scope wrapper tested only by direct calls" (the system-caller-only write is tested through the mail tools), and "An idempotence oracle observing only the uniquely constrained row" (PA1 and PA5 compare the message, the assignment, the journal, and the session records).

**Table N: the preferred session named at dispatch.** First matching row wins. `D`, the run, its Restarts and Adapts, and `E` are defined in D2.

| id | dispatch | state | named |
|---|---|---|---|
| N1 | implement | * | none |
| N2 | fix, update | `Reassign` decided, or a group override set | none |
| N3 | fix, update | no `D` | none |
| N4 | fix, update | a pause target of stage `attempt` decided `restart` records `D` or an attempt of the run | none |
| N5 | fix, update | Apply's choice for the change is `restart` at a plan revision after `D`'s, through the dispatched attempt's (each first attempt of a revision in the run is pinned to one of these; a Restart whose own row is missing still counts) | none |
| N6 | fix, update | `D` is answered by a round whose result a session submitted | that session |
| N7 | fix, update | `D` is answered by a round whose result the human or Kawai submitted | none |
| N8 | fix | `D` is out; an Adapt is in the run; `E` exists and is claimed | `E`'s claimant, through forwards |
| N9 | fix | `D` is out; an Adapt is in the run; no assignment of `D`'s lineage carries an Adapt's key, or `E` is unclaimed | none |
| N10 | fix, update | otherwise | none |
| N11 | review | restarted by a pause decision, inline or owed | none |
| N12 | review | the change has no counted review in this execution | none |
| N13 | review | the newest counted review's claimant authored a result of the change | none |
| N14 | review | otherwise | that claimant |

A fix minted by the planner's `revision` stage after a review Restart on a revision-pending round is a fix: it matches N6 or N7, never N4 or N11.

**Table P: built-in routing of a message with a preferred session `X`, entered only when no rule decides.** First matching row wins.

| id | X | outcome | preference |
|---|---|---|---|
| P1 | no record, or not of the message's team and target group | ordinary routing | cleared, `not used` |
| P2 | archived | ordinary routing; X stays archived | cleared, `archived` |
| P3 | live and eligible | X picked | kept until the first claim |
| P4 | live, a cause other than busy, pending card, and profile cooling | ordinary routing | cleared, that cause |
| P5 | live, profile cooling, with or without busy or pending card, before or after the deadline | ordinary routing, no hold | kept |
| P6 | live, only busy or pending card, before due time plus the wait | held to that deadline, `owner-busy` | kept |
| P7 | live, only busy or pending card, at or after that deadline | ordinary routing | cleared, `wait-over` |

Retry (not a state row): when X was picked by P3 on attempt 0 or 1, its claim is refused, and the message is still queued, the existing retry calls `route()` again in the same pass on the base's decision path (a configured rule on attempts below 2, built-in only on attempt 2), and the rows above, or P8 and P9 where a rule is selected and decides, apply to the state and the clock that call reads, not to the time of the refusal. A refusal on attempt 2 makes no further attempt, changes no preference, and leaves the message queued for the next pass.

With a valid rule decision no row above applies:

| id | rule | X | outcome | preference |
|---|---|---|---|---|
| P8 | picks member B | any state, busy within the wait included | B receives the message now | kept until B's claim spends it |
| P9 | holds, with or without a retry time | any state | held as the rule decided, past the affinity deadline too | kept |

Completeness claim: every fix, update, and review dispatch matches exactly one row of Table N; every state of a preferred session matches exactly one row of Table P, P8 or P9 when a valid rule decision exists and P1–P7 otherwise.

**Properties.**

- PA1 (one dispatch, and the preference adds nothing to staffing): for any seeded sequence of ticks, routing passes, releases, spawns, stale picks, human-created chats above a cap, human restores into an occupied worktree, and restarts before and after `markPushed`, on the one actual trajectory: each dispatch step has exactly one assignment and one message across replays, and a decision that picks or holds for the preferred session writes no `team_spawns` row, spawns nobody, and changes no session's archived state. For every decision that does not pick or hold for the preferred session, the property forks the immediate pre-decision state (the idle pool and its order, the actual task owner, the clock, the rule's state, and the staffing and cap inputs), removes the current message's preference in the fork, isolates the fork's writes, and requires the same ordinary decision and the same admission effects (which reservation or spawn, for which profile and worktree). The fork starts from the actual run's own state, because earlier preferred picks legitimately change the trajectory; no parallel history without preferences is compared. The property asserts no absolute cap or occupancy bound. Seams: the real executor composition with fixture adapters, the real router and staffing. Seed `0x46525341`, 200 cases.
- PA2 (the built-in hold is bounded): for any state and message with no rule decision, the decision with a preferred session is that session picked, a hold ending no later than the message's due time plus the group's affinity wait, or the decision of the same state without the preference. States with a valid rule decision belong to PA3 and are bounded by nothing here. Generator with a clock. Seed `0x46525343`, 200 cases.
- PA3 (a rule decides as before): for any state, message, and rule that picks or holds, the rule's context and the route decision are equal with the preferred session set and unset, with that session idle, busy before and after the affinity deadline, and archived. Seed `0x46525345`, 200 cases.
- PA4 (lineage): for any seeded history of ordinary fixes, re-sends, Apply and pause Adapts and Restarts, re-pins, and forwards, built through the real entry points, Table N names a session only when the last dispatched attempt's work continues, and that session is the author of its result or the claimant of the lineage assignment an Adapt of the run superseded under its own key; it never names the claimant of a review handoff or of an assignment another decision superseded; and after any Restart with no later dispatch it names nobody, in either order of a Restart and an Adapt. Seed `0x46525346`, 200 cases.
- PA5 (one outcome): for any seeded sequence of claims, rolled-back claims, requeues, restarts before and after `markPushed`, and clears, a message that named a preferred session has at most one affinity journal entry, exactly one once its column is NULL, and none while it is set. Seed `0x46525347`, 200 cases.

## Risks / Trade-offs

- [The execution archives the implementer before a review and the reviewer before a fix, so the preferred session of most fix and re-review handoffs in a plan round is archived and the handoff is routed as today] → Stated in the proposal. This slice helps the handoffs whose preferred session is still live: a fix after a failed check with no review, an Adapt mid-work, and any round where the member was not archived. The journal's `archived` outcomes count the rest and size the deferred restore work.
- [Lineage names nobody where a human would say the same developer should continue, for example an Adapt after a Restart that was never sent] → Chosen for exactness; the group routes it.
- [A session carried across rounds exhausts its context sooner] → Table P falls back; read from `tokens_per_task` against `fix_iterations`.
- [A reviewer who saw earlier rounds anchors on them] → The cross-model filter and independent claimant stay; read from the reopen rate.
- [A preferred session that is busy and cooling is not waited for, and an idle member takes its handoff] → Chosen so that one state has one outcome; a hold needs busy or a pending card as the only causes.
- [Groups without `affinity` hold a Kawai handoff up to 30 minutes for a busy live session] → Only messages with a preferred session; shown as `owner-busy`.
- [A preference cleared because its session was archived is not offered again if the human restores that session later] → One rule, no retry state; the session can still be picked as an ordinary idle member.

## Migration Plan

One numbered migration adds the nullable column and is registered in `MIGRATIONS`. Handoffs queued at upgrade carry no preference.

Going back to a build without this migration is the documented downgrade: that build refuses the migrated database, and the operator restores the checked `pre-migration-<n>` backup taken before this migration, by the steps in `docs/operations/database-backups.md`. The data point restored is the database as it stood just before the migration ran; every later write is lost, including messages and journal entries. No same-database rollback is proposed. A forward fix build that keeps the migration registered needs no data step.

The upgrade test runs on a file-backed database (backups are disabled for `:memory:`): it seeds a database at the previous version with a marker message, starts through the real runner, and checks that the migration's `schema_migrations` row names a backup file that exists, opens at the previous version, holds the marker, and lacks the column.

## Open Questions

- Whether automatic restore (task-e3617606) is worth its recovery surface is to be read from the share of `archived` outcomes once this slice has run.

## Implementation contract

### Acceptance
- A1: Fix, update, review, and implement dispatches name the preferred session Table N gives (N1–N14), derived in the sending transaction; a Restart in the owed run names nobody in either order with an Adapt.
- A2: With no valid rule decision a message's preferred session routes as Table P gives (P1–P7), a refused claim of a preferred pick is routed again, while the message is queued and an attempt of the pass remains, from the state and the clock the next routing decision reads, and a refusal on the last attempt leaves the message queued with its preference and no outcome; with a rule's valid pick or hold the outcome and the rule's context are those without a preference (P8, P9).
- A3: Routing restores no session, and no execution step restores, releases, or holds a session for a preference; the releases before and after a review behave as on the base.
- A4: No agent or human send stores a preferred session.
- A5: The transaction that first claims a message naming a preferred session, or clears the preference, sets the column to NULL and writes the one journal entry; no other transaction writes one.
- A6: A file database at the previous schema version gains the column through the registered migration, with a usable pre-migration backup holding the earlier data; the change adds no other column, table, index, or message event kind.

### Invariants
- I1: A dispatch step has exactly one assignment and one message under its request key across replays and crashes (PA1).
- I2: The preference adds nothing to staffing: picking or holding for a preferred live session writes no reservation, spawns nobody, and changes no session's archived state, and every other decision is the one ordinary routing makes from the same immediate pre-decision state with the message's preference removed, with the same reservation or spawn, also on a roster that is already above a cap or has an occupied worktree (PA1).
- I3: With no rule decision the router's decision is the preferred session, a hold within the wait, or the decision without it (PA2); with a rule decision it is the rule's (PA3).
- I4: Attempt manifests, manifest hashes, and request keys are byte-identical to those of the same dispatch without a preference.
- I5: What Apply and a pause resolution commit is unchanged.
- I6: A message that named a preferred session has at most one affinity journal entry (PA5).
- I7: The claim's guards, `ChatSessionManager`, staffing, and member release behave as on the base.

### Scope
- `src/server/plans/execution/**`
- `src/server/team/**`
- `src/server/dbSafety/migrations.ts`
- `src/shared/routing.ts`
- `src/shared/team.ts`
- `src/server/__tests__/**`
- `docs/architecture/plan-execution.md`
- `docs/architecture/routing.md`
- `docs/architecture/mailbox.md`
- `docs/agent-collaboration.md`
- `docs/oracle-hazards.md`
- `AGENTS.md`

### Verification
- V1: Tables N and P are committed verbatim as table-driven tests through the seams named under "Acceptance oracles"; each row's test names its oracle id.
- V2: PA1–PA5 run as seeded property tests with the seeds and case counts above, through `propertyCases`.
- V3: Every scenario of both delta specs has a test with a `// @covers` annotation.
- V4: The mutants named in tasks.md are killed by the tests named there.
- V5: `bun run check --full-properties` passes on the clean committed head.

### Excluded
- X1: Restoring an archived preferred session, and any reservation, ownership record, message event, release, or recovery for such a restore (task-e3617606).
- X2: Session-targeted execution dispatch and a separate review worktree.
- X3: Changes to `src/server/chat/ChatSessionManager.ts`, to staffing's admission or reconciliation, to member release, to release readiness rules, verdict rules, convergence signals, the rule context or rule precedence, the uncertain-mail rules, the fix instruction text, or the dispatcher's claim-time checks.
- X4: The user-level group and routing files under `~/.kawai/`.
- X5: Any write under `src/server/plans/revisionControl/**` and any same-database rollback.
