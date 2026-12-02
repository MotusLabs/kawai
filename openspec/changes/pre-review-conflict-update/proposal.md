# Proposal

## Why

On December 2, 2026, round 3 of `team-workspace-redesign` pushed `898ce8ba` to PR #474 at 05:06:59 UTC. The PR conflicted with `master` after both branches added migration 31, so GitHub did not start its pull request workflow. Kawai saw no checks and stopped the change as `ci-missing` at 05:37 UTC. Recovery required an owner Retry.

## What Changes

- During pre-review CI, use GitHub's conflict indication to check the exact round head against the current PR base and identify the conflicting paths.
- A first confirmed conflict supersedes the round and sends an update naming the base head and files. The update's result gets a new fix round. A proved re-conflict that omits its named base counts toward the existing failed-fix backstop. After the result contains that base, a conflict against a genuinely newer base can issue another ordinary update.
- Use the existing owed handoff when a hold or pause defers dispatch. Ordinary CI decisions keep their original timing when the conflict cannot be confirmed.

## Capabilities

### New Capabilities

This change extends the existing execution and landing capabilities.

### Modified Capabilities

- `plan-execution` gains a pre-review exit from gating and a durable update handoff for the superseded round.
- `plan-landing` defines the conflict proof and its precedence over the ordinary CI decision.
- `integration-landing` uses the execution's integration branch as the base for that proof.

## Impact

The round pipeline gains a bounded GitHub read and uses the Git conflict prediction already used during landing. The existing execution store, owed attempt path and update instruction carry the result. The architecture documentation describes the new edge. The owner Retry path continues to serve genuine CI stops.
