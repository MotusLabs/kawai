# Proposal

## Why

Every round of a plan change starts cold on both sides. One member may hold a worktree, so Kawai archives the implementer before the review and the reviewer before the fix, and every fix and review handoff targets the group. Routing then usually spawns a new member. The writer of round N+1 never saw the fix of round N, and its reviewer never saw the earlier counterexamples.

The cost shows in the review loop. In a sample of 25 tasks (2026-12-01 to 2026-12-08), tasks that kept one writer and one reviewer through their fix rounds finished in 0.8 to 6.7 hours from first result to pass. The plan-execution tasks, with a new pair each round, took 7 to 150 hours, with five to seven reviewer sessions per task. Those are also the largest changes, so this is a correlation, not a measured effect. Two mechanisms make it plausible: 8 of 12 new later-round findings were introduced by the previous fix, and the reviewer rule "after two unsuccessful correction rounds on the same defect class, recommend an architecture review" cannot work for a reviewer who saw neither round.

The per-round release was the simplest rule, not a choice for independence (owner, 2026-12-09).

## What Changes

- A fix or update attempt is offered first to the session that authored the failed round's result. A re-review handoff is offered first to the session whose review failed the previous round. An archived session that may take the work is restored by Kawai before the dispatch.
- The release rule stays: the worktree still holds one live member at a time, and members are still archived, never killed, between stages.
- Kawai falls back to the group dispatch of today when the preferred session cannot take the work: it is context-exhausted, gone, cooling on a limit, outside the role's allowed profiles, or (for a review) an author of the result. A fallback is journaled with its reason.
- A diagnosis decided with `Reassign` keeps its meaning: later fixes go to the named group, with no preference for the earlier writer.
- The first review of a change, and the first implement dispatch, are unchanged.
- Not in this change: a separate read-only review worktree that would let a reviewer stay live. It is larger and leaves the writer side cold.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `plan-execution`: new requirements for the preferred session of a fix or update attempt, of a re-review, its fallback, and the cases that carry none. The existing requirements keep their text: handoffs still target the group.
- `team-routing-rules`: a group message may carry a preferred session that Kawai's dispatches set; routing treats it as the message's task owner (prefer, bounded hold, or none), whatever the group's `affinity` setting.

## Impact

- `src/server/plans/execution/`: the round and attempt dispatches (`executionRounds.ts`, `attemptSend.ts`, `executionDispatch.ts`, the restart and adapt dispatches) and their recovery paths; the mailbox message row and the router's owner resolution (`src/server/team/`). Attempt manifests are unchanged.
- `docs/architecture/plan-execution.md`, `docs/agent-collaboration.md` ("Review protocol"), and the reviewer group files, which describe a fresh reviewer per round.
- Settled in design.md: handoffs keep their group target and carry a preferred session, reusing the router's task-owner affinity, so allowed profiles, cross-model tags, and the independent-claimant check apply unchanged.
- Risks carried into design:
  - context growth on long changes: a session carried across many rounds reaches exhaustion sooner, and a restored session resumes with a cold cache;
  - whether a reviewer who saw earlier rounds anchors on them. Model-family separation between writer and reviewer is kept; fresh eyes per round are not.
- Expected effect, to be read from `team_metrics` with at least 10 tasks on each side: fewer fix iterations on plan changes and a shorter time to first acceptance. Token use per round may rise.
- Independent of `fix-instruction-class-closure`.
