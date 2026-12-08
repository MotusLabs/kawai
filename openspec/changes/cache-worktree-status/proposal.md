# Proposal

## Why

Each workspace discovery rebuild starts Git status for every listed worktree, even when the watch event affects one checkout. In one 30-second sample Git status accounted for 52 of 140 observed child processes, with process creation coinciding with main-thread pauses under suite load.

## What Changes

- Keep the existing repository, branch and worktree listings. On a warm scoped rebuild, check status only for worktrees the path can affect and carry successful dirty flags for the other unchanged identities.
- Run genuine status for every listed worktree on the forced 30-second tick. Also check the affected repository on cold discovery, shared Git changes, ambiguous scopes, and seed or worktree listing changes.
- Limit discovery to four live Git status children across repositories, with queued work advancing after a child exits.
- Preserve the existing dirty and stale navigator behavior on failures. Compare scoped and forced launch costs separately on generated worktrees.

## Capabilities

### New Capabilities

### Modified Capabilities

- `workspace-navigation` gains scoped selection of worktree dirty checks and retains full reconciliation.

## Impact

The existing workspace coordinator and Git snapshot builder use refresh scopes and retain successful dirty observations in server memory. Verification counts genuine Git starts and measures the event-loop impact of each trigger.
