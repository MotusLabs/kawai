# Proposal

## Why

SmartFactory, a team that Kawai runs, requires every commit to end with a `Model-Vendor:` trailer naming the vendor of the model that wrote it, and `Model-Vendor: none` on commits no model writes. Its review routing reads these trailers. Before landing a passed change, Kawai brings the change's branch up to date through GitHub's update-branch API. GitHub then writes the commit "Merge branch 'main' into <change>", and that endpoint takes no commit message, so the merge can't carry a trailer. On SmartFactory's plan "Teams in use" (2026-11-28 and 11-29), all five of Kawai's update merges lacked the trailer. Its owner decided that Kawai should write `Model-Vendor: none` on them.

## What Changes

- A new optional setting, `planExecution.updateMergeTrailers` in `~/.kawai/teams.json`, at the top level and per team. It holds at most 8 one-line `Token: value` git trailers. A malformed list is logged and ignored.
- With trailers set, the update-branch effect merges through `gh api -X POST repos/<repo>/merges`. The message is GitHub's own subject, `Merge branch '<base>' into <branch>`, then a blank line and the trailers. Direct updates pin the exact passed round's commit. Promotion updates pin the promotion head recorded in the command. The effect checks that the pull request is open and at the pin. A preflight refusal or a 409 conflict settles the way update-branch's 422 does.
- Direct landing can carry the review and promotion can advance only when the observed trailer merge has the pin as its first parent, its second parent is contained in the base, and its tree matches the predicted merge. If a persisted direct trailer command pins a different commit from its round, the update fails the carry check.
- Commands without valid trailer fields use GitHub's update-branch and the existing proof. Both production paths read user-level settings when scheduling and use the persisted command when settling or recovering an update.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `plan-execution`: adds the requirement "Branch updates can carry the team's trailers".

## Impact

- Code: see the design's Scope.
- Docs: `docs/architecture/plan-execution.md` and the header of `src/server/team/teamCaps.ts`.
- The existing effect kinds, inspectors, migrations, and landing merge (`mergeMethod`) still apply. A moved head settles the inspection so the same proof can check it. An unmoved head makes the adapter due again.
