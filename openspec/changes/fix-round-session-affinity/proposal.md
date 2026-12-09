# Proposal

## Why

Every round of a plan change starts cold on both sides. One member may hold a worktree, so Kawai archives the implementer before the review and the reviewer before the fix, and every fix and review handoff targets the group. Routing then usually spawns a new member. The writer of round N+1 never saw the fix of round N, and its reviewer never saw the earlier counterexamples.

The cost shows in the review loop. In a sample of 25 tasks (2026-12-01 to 2026-12-08), tasks that kept one writer and one reviewer through their fix rounds finished in 0.8 to 6.7 hours from first result to pass. The plan-execution tasks, with a new pair each round, took 7 to 150 hours, with five to seven reviewer sessions per task. Those are also the largest changes, so this is a correlation, not a measured effect. Two mechanisms make it plausible: 8 of 12 new later-round findings were introduced by the previous fix, and the reviewer rule "after two unsuccessful correction rounds on the same defect class, recommend an architecture review" cannot work for a reviewer who saw neither round.

The per-round release was the simplest rule, not a choice for independence (owner, 2026-12-09).

This change is the first slice, chosen by the owner on 2026-12-09: affinity for sessions that are still live. Because Kawai archives the implementer before a review and the reviewer before a fix, the preferred session of most fix and re-review handoffs in a plan round is archived when the handoff is routed. This slice does not restore it. It helps only the handoffs whose preferred session is live and eligible, and it records how often that is not the case. Restoring an archived preferred session is deferred to task-e3617606.

## What Changes

- A fix or update handoff names the session that authored the failed round's result as its preferred session. A re-review handoff names the session whose review failed the previous round. An Adapt fix dispatched while the developer still implements names the session that held the assignment the Adapt itself replaced.
- When no routing rule decides and the preferred session is live and eligible, built-in routing gives it the handoff; when it is busy, the handoff waits for it until the message's due time plus the group's affinity wait.
- When the preferred session cannot take the work, the group routes the handoff as today, including the task owner's ordinary affinity. An archived preferred session is not restored: that handoff is routed exactly as it is now.
- A configured routing rule sees and decides exactly what it does today; its pick or hold wins over the preference.
- Each handoff that named a preferred session gets one task journal entry saying whether that session took it, and why not.
- A Restart, including one that reissues a fix carrying earlier answers, stays fresh work with no preference, in either order with an Adapt that was never sent. A diagnosis decided with `Reassign` keeps its meaning. The first review of a change and the first implement dispatch are unchanged.
- The release rule stays: the worktree still holds one live member at a time, and members are still archived, never killed, between stages.
- Not in this change: restoring an archived preferred session and the recovery it needs (task-e3617606); a separate read-only review worktree that would let a reviewer stay live.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `plan-execution`: new requirements for the preferred session of a fix or update attempt, of an Adapt fix, of a re-review, the cases that carry none, and the one journaled outcome. The existing requirements keep their text: handoffs still target the group, and releases are unchanged.
- `team-routing-rules`: a group message may carry a preferred session that Kawai's dispatches set; built-in routing considers a live one before the task owner (pick, bounded hold, or ordinary routing), whatever the group's `affinity` setting, and never restores an archived one. Existing requirements keep their text, and a rule's context and decision are unchanged.

## Impact

- `src/server/plans/execution/`: the round and attempt dispatches (`executionRounds.ts`, `attemptSend.ts`, `executionDispatch.ts`, the restart and adapt dispatches) and their owed paths; the mailbox message row, the claim's one-outcome write, the router's built-in step, and one read of a task revision's request key (`src/server/team/`); the migration registry (`src/server/dbSafety/migrations.ts`). Attempt manifests are unchanged. `ChatSessionManager`, staffing, and member release are not touched.
- `docs/architecture/plan-execution.md`, `docs/architecture/routing.md`, `docs/architecture/mailbox.md`, and `docs/agent-collaboration.md` ("Review protocol").
- Settled in design.md. Owner decisions of 2026-12-09: the migration registry is in scope; the delay guarantee covers the affinity hold only; a routing rule wins over the preference; an Adapt fix without a result prefers the current implementer; live sessions first, automatic restore deferred. The lineage, the rule precedence, the one journaled outcome, and the migration were reviewed in the full design on the unpublished branch `docs/session-affinity-proposal` (findings-b1501247, findings-8885c261, findings-eb781bee) and are carried over; the restore, its settlement, and its reservation handling stayed there.
- Going back to a build without this change's migration means restoring the pre-migration backup by the documented steps; writes made after the migration are lost.
- Risks carried into design:
  - limited reach: with the current release rule most fix and re-review handoffs find their preferred session archived, so the measured effect of this slice alone may be small;
  - context growth: a session carried across rounds reaches exhaustion sooner;
  - whether a reviewer who saw earlier rounds anchors on them. Model-family separation between writer and reviewer is kept.
- Expected effect, to be read from the journaled outcomes and `team_metrics` with at least 10 tasks on each side: fewer fix iterations on the handoffs a live preferred session took, and a count of the handoffs an archived one could not take. No claim is made for handoffs whose preferred session is archived.
- Independent of `fix-instruction-class-closure`.
