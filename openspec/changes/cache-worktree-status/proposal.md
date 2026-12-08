# Proposal

## Why

Workspace discovery starts `git status` for every listed worktree on each repository rebuild, even when the dirty flags have already been established. In one 30-second sample, 52 of 140 observed child processes were Git status calls, with process creation coinciding with main-thread pauses under suite load.

## What Changes

- Reuse a worktree's last successful dirty result when the inputs to that result are still current. A change confined to one eligible worktree reruns status for that worktree.
- Keep the existing watches and 30-second reconciliation. A tick detects nested tracked edits and untracked additions or removals even when no watch fires.
- Use the current read-only Git status path whenever evidence is missing, unsupported, or invalidated. Retire cached results with their worktrees and keep the navigator's existing failure behavior.

## Capabilities

### New Capabilities

### Modified Capabilities

- `workspace-navigation` gains bounded reuse of Git dirty checks within automatic workspace discovery.

## Impact

The workspace coordinator and Git snapshot builder share an in-memory cache for dirty checks. Git porcelain remains the source of dirty results. Verification uses generated linked worktrees and counts real status invocations on the coordinator's default discovery path.
