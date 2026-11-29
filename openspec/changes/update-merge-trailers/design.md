# Design

## Context

Direct landing (plan-execution D13) and promotions (integration-candidates D10) bring a pull request's branch up to date through the `update-branch` effect. Its adapter calls `PUT repos/<repo>/pulls/<n>/update-branch` with `expected_head_sha` set to the reviewed head. GitHub merges the base into the branch and refuses a moved head with 422. Afterwards, the outcome handler polls the head and runs the clean-merge check: parents [H, B'], the base contains B', and the tree equals merge-tree H B'. On restart, the inspector treats a moved head as done and runs the effect again while the head is unmoved.

The endpoint takes no commit message. A team whose commits must carry a trailer therefore gets update merges without one.

## Goals / Non-Goals

**Goals**

- Let a team list trailers for its branch-update merges.
- Check the pinned head before sending a trailer merge and protect the carried review if the head moves during the request.
- Leave teams without trailers byte-for-byte unchanged.

**Non-Goals**

- Landing merges (`mergeMethod`), squash and rebase are unaffected.
- Rewriting merges that were already made.
- Any project-file setting: as with every `planExecution` value, only the user-level `teams.json` sets trailers.

## Decisions

### D1. A user-level list of trailer lines

`planExecution.updateMergeTrailers` is a list of at most 8 strings. Each string matches `^[A-Za-z0-9][A-Za-z0-9-]*: \S[^\r\n]*$` and has at most 200 characters: one `Token: value` line, the form `git interpret-trailers` reads. So a setting can't add a second paragraph, a header, or an empty value. The team's list overrides the top level's, and an empty team list means none. A malformed list is logged and left unset, so the top level's list applies, as for every other field. The settings carry the list only when it is non-empty.

*Alternative:* a repository file. Rejected: `planExecution` settings are user-level only (plan-execution D16, "Execution settings are user-level").

### D2. The command carries the trailers, read when the update is scheduled

When Kawai inserts an update-branch effect, it reads the team's settings live through the same composition for direct landing and promotion. With a non-empty list, it adds `{ branch, baseBranch, trailers }` and records the pin in the existing `head` field. The direct pin is the commit of the exact passed round referenced by the effect, even if origin now reports a different head. The promotion pin is the promotion branch head read for that move. A team without trailers keeps its existing command and pin. Effects keep their existing keys and persisted commands. Changing `teams.json` affects future commands. The message is `Merge branch '<baseBranch>' into <branch>`, a blank line, and the trailers joined by newlines.

*Alternative:* recording the list at Start, like the merge method. Rejected for now: that needs a migration for a value that never changes what lands.

### D3. The trailer path: check the pin, merge with the message, let the clean-merge check decide

A persisted command selects the trailer path when it has both nonempty branch names and a list of 1–8 entries that all satisfy D1. Missing or malformed trailer fields select update-branch and its existing proof. For a valid trailer command, the adapter reads `gh pr view` first:
- If the pull request isn't open, or its head isn't the pinned head, the update settles as `{ requested: false, conflict: true }` and no merge is made. This is what update-branch's 422 produces, and the follow-on handles it the same way.
- Otherwise the adapter calls `POST repos/<repo>/merges` with `base=<branch>`, `head=<baseBranch>` and the message. On 201 or 204 the update is requested. A 409 settles as a conflict. Any other error is the effect's error, and the runner retries or classifies it as before.

After the request, direct landing first checks that the persisted pin equals the commit of the effect's round. The direct and promotion proof then requires exactly two parents in order, `[H, B′]`, where `H` is the pin. It also requires that the current base contains `B′` and that the observed tree equals a conflict-free `merge-tree H B′`. A bad proof uses the existing direct update-attempt or promotion `effect-failed` path. The remote merge can already exist in this case.

Recovery uses the same persisted fields and proof, regardless of current settings. The inspector still treats a moved head as done for settlement. While the head is unmoved, the adapter runs again and re-reads the pin first.

### Acceptance oracles

**O — the update-branch adapter.** "Present" means the command has two nonempty branch names and 1–8 valid trailers. O1 covers a missing or empty list, a list with an invalid entry (including a mixed list), a nine-entry list, and either missing branch name. O5 also applies at eight valid entries. No row is unreachable.

| id | trailer fields | `gh pr view` | state | head = pin | merges API | outcome | gh calls |
|----|----|----|----|----|----|----|----|
| O1 | absent | * | * | * | * | update-branch's answer, as before | update-branch only |
| O2 | present | error | — | — | — | effect error | pr view |
| O3 | present | ok | not OPEN | * | — | refused (`conflict: true`), the state named | pr view |
| O4 | present | ok | OPEN | no | — | refused, both heads named | pr view |
| O5 | present | ok | OPEN | yes | ok (201/204) | `requested: true`, the pinned head | pr view, merges with the D2 message |
| O6 | present | ok | OPEN | yes | 409 | refused, GitHub's message | pr view, merges |
| O7 | present | ok | OPEN | yes | other error | effect error | pr view, merges |

**S — the setting** (team level × top level):

| id | team | top level | settings' `updateMergeTrailers` | logged |
|----|----|----|----|----|
| S1 | unset | unset | absent | no |
| S2 | `["Model-Vendor: none"]` | unset | `["Model-Vendor: none"]` | no |
| S3 | unset | `["A: b"]` | `["A: b"]` | no |
| S4 | `[]` | `["A: b"]` | absent | no |
| S5 | `["no colon here"]` | unset | absent | yes |
| S6 | `["A: b\nC: d"]` | `["A: b"]` | `["A: b"]` | yes |
| S7 | nine valid trailers | unset | absent | yes |
| S8 | `"A: b"` (not a list) | unset | absent | yes |

**T — one trailer line:**
- T1 `Model-Vendor: none` and T2 `Signed-off-by: A <a@example.test>` are valid.
- These are invalid: T3 `no colon here`, T4 `Model-Vendor:none`, T5 ` Model-Vendor: none`, T6 `Model-Vendor: `, T7 `A: b\nC: d`, T8 a valid shape longer than 200 characters, and T9 a number.

**C — the command:**
- C1: direct, no trailers: exactly `{ repo, pr, head }`.
- C2: direct, trailers: those fields plus `branch`, `baseBranch` and `trailers`. `head` is the passed round's SHA even after an intervening push.
- C3: promotion, trailers: `head` is the observed promotion branch SHA for this move. `branch` is the promotion branch and `baseBranch` the target.
- C4: promotion, none: exactly `{ repo, pr, head }`.

**M — the message:**
- M1: `('main', 'feature', ['Model-Vendor: none'])` gives `Merge branch 'main' into feature`, a blank line, then `Model-Vendor: none`.
- M2: with no trailers, the message is the subject alone.

**E1 — end to end.** With private `teams.json` settings through `composePlanServices`, over a bare origin, a team with `["Model-Vendor: none"]` and a change behind its base:
- the change lands;
- GitHub's update-branch is never called;
- the merges API is called once with the M1-shaped message;
- the carried round's commit on origin has that message, and `git interpret-trailers --parse` reads `Model-Vendor: none` from it.

**E2 — promotion.** Through the same composition and settings, a promotion behind its target persists C3, calls merges once with the promotion branch and target in the message, and completes after verifying the ordered parents and the existing ancestry and tree proof.

**P — the reviewed pin and observed update.**

| id | observation for a valid trailer command | direct | promotion |
|----|----|----|----|
| P1 | PR already at `H′` before preflight for pin `H` | O4 and update attempt | O4 and `promotion-conflict` |
| P2 | observed `[H, B′]`, `B′` contained, predicted tree matches | carry the same result and attempt; run CI on the new head | advance to CI |
| P3 | observed `[B′, H]`, `B′` contained, predicted tree matches | update attempt; no carry | `effect-failed` |
| P4 | observed `[H, B′]`, `B′` contained, tree differs | update attempt; no carry | `effect-failed` |
| P5 | observed `[H, B′]`, `B′` outside current base, predicted tree matches | update attempt; no carry | `effect-failed` |
| P6 | a previously persisted direct pin differs from the referenced round, including on restart | update attempt; no carry | the promotion has no reviewed execution round |
| P7 | inspection observes a moved head, settings have changed, and only the persisted command has trailers | apply the same pin and proof as P2–P6 | apply the same proof as P2–P5 |

## Risks / Trade-offs

- The merges API has no conditional head pin. If the head moves between preflight and the POST, GitHub may merge on the moved head. The ordered-parent proof rejects the result and sends direct landing to an update attempt or fails the promotion.
- GitHub may change its own update subject. Kawai copies today's form, and a mismatch would only make the subject differ.

## Migration Plan

Nothing to migrate. The setting is opt-in, and a team without it sees the same commands and calls. To use it, the human adds `"updateMergeTrailers": ["Model-Vendor: none"]` to the team's `planExecution` in `~/.kawai/teams.json`, and the next scheduled branch update reads it.

## Implementation contract

### Acceptance
- A1: With `updateMergeTrailers` set, direct and promotion branch updates select `gh api -X POST repos/<repo>/merges`. On successful preflight the message is `Merge branch '<base>' into <branch>`, a blank line, and the trailers (O5, M1, C2, C3, E1, E2).
- A2: The trailer path refuses a pull request that isn't open or whose head differs from the pin, as a settled `conflict: true` outcome with zero merges calls. It settles GitHub's 409 the same way. The direct command pins the exact passed round's commit (O3, O4, O6, C2, P1).
- A3: A command without valid trailer fields goes through update-branch. Scheduling without trailers retains the existing command (O1, C1, C4).
- A4: `teams.json` parsing follows tables S and T and logs every malformed value (S1–S8, T1–T9).
- A5: An observed trailer merge advances only if its first parent is the persisted pin, the second parent is contained in the current base, and the tree matches the predicted merge. The direct pin must agree with the effect's round to carry the review, including after recovery (E1, E2, P2–P7).

### Invariants
- I1: The existing effect identities, inspectors, and schema still apply. The mode of the proof comes from the persisted command. Trailer commands add a first-parent requirement to the existing ancestry and tree proof.
- I2: A team without `updateMergeTrailers` gets byte-identical update-branch commands and gh calls.

### Scope
- src/server/plans/landing/updateMerge.ts
- src/server/plans/landing/cleanMerge.ts
- src/server/plans/landing/github.ts
- src/server/plans/execution/executionLanding.ts
- src/server/plans/execution/executor.ts
- src/server/plans/execution/executorDeps.ts
- src/server/plans/execution/fixtureAdapters.ts
- src/server/plans/landing/integration/promotion*.ts
- src/server/plans/planComposition.ts
- src/server/team/teamCaps.ts
- src/server/__tests__/**
- docs/architecture/plan-execution.md
- openspec/changes/update-merge-trailers/**

### Verification
- V1: `bun run check` passes on the clean committed tree.
- V2: Tables O, S, T, C, M and P have executable witnesses. E1 and E2 use production composition with disposable settings and a bare origin. Mutations to either settings edge or to the clean proof must fail the corresponding witness.

### Excluded
- X1: Setting any team's trailers in a real `teams.json`; the human does that.
- X2: Rewriting merges that were already made.
- X3: The landing merge and `mergeMethod`.
