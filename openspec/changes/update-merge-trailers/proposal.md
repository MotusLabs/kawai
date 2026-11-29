# Proposal

## Why

SmartFactory, a team that Kawai runs, requires every commit to end with a `Model-Vendor:` trailer naming the vendor of the model that wrote it, and `Model-Vendor: none` on commits no model writes. Its review routing reads these trailers. Before landing a passed change, Kawai brings the change's branch up to date through GitHub's update-branch API. GitHub then writes the commit "Merge branch 'main' into <change>", and that endpoint takes no commit message, so the merge can't carry a trailer. On SmartFactory's plan "Teams in use" (2026-11-28 and 11-29), all five of Kawai's update merges lacked the trailer. Its owner decided that Kawai should write `Model-Vendor: none` on them.

## What Changes

- A new optional setting, `planExecution.updateMergeTrailers` in `~/.kawai/teams.json`, at the top level and per team. It holds at most 8 one-line `Token: value` git trailers. A malformed list is logged and ignored.
- With trailers set, the update-branch effect merges through `gh api -X POST repos/<repo>/merges`. The message is GitHub's own subject, `Merge branch '<base>' into <branch>`, then a blank line and the trailers. First, the effect checks that the pull request is open and that its head is the pinned one. A moved head, a closed pull request and a 409 conflict all settle the way update-branch's 422 does.
- Without trailers nothing changes: the command and the gh call stay the same.
- A promotion's branch update works the same way.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `plan-execution`: adds the requirement "Branch updates can carry the team's trailers".

## Impact

- Code: see the design's Scope.
- Docs: `docs/architecture/plan-execution.md` and the header of `src/server/team/teamCaps.ts`.
- Unchanged: the effect kinds, the effect inspectors, the clean-merge check, the migrations, and the landing merge itself (`mergeMethod`). The inspectors still treat a moved head as done and still run again when the head hasn't moved.
