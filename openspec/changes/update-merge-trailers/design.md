# Design

## Context

Direct landing (plan-execution D13) and promotions (integration-candidates D10) bring a pull request's branch up to date through the `update-branch` effect. Its adapter calls `PUT repos/<repo>/pulls/<n>/update-branch` with `expected_head_sha` set to the reviewed head. GitHub merges the base into the branch and refuses a moved head with 422. Afterwards, the outcome handler polls the head and runs the clean-merge check: parents [H, B'], the base contains B', and the tree equals merge-tree H B'. On restart, the inspector treats a moved head as done and runs the effect again while the head is unmoved.

The endpoint takes no commit message. A team whose commits must carry a trailer therefore gets update merges without one.

## Goals / Non-Goals

**Goals**

- Let a team list trailers for its branch-update merges.
- Keep the pin: never merge onto a head that isn't the reviewed one.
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

When Kawai inserts an update-branch effect, it reads the team's settings live and adds `{ branch, baseBranch, trailers }` to the command, but only when the list is non-empty. A team without trailers keeps the command it had before, so the effect's identity (A1) and every existing row are unchanged. A command inserted before an upgrade has no such fields, and it runs through update-branch. Changing `teams.json` affects the updates scheduled after the change, not effects that are already live. The message is `Merge branch '<baseBranch>' into <branch>`, a blank line, and the trailers joined by newlines.

*Alternative:* recording the list at Start, like the merge method. Rejected for now: that needs a migration for a value that never changes what lands.

### D3. The trailer path: check the pin, merge with the message, let the clean-merge check decide

For a command with trailers, the adapter reads `gh pr view` first:
- If the pull request isn't open, or its head isn't the pinned head, the update settles as `{ requested: false, conflict: true }` and no merge is made. This is what update-branch's 422 produces, and the follow-on handles it the same way.
- Otherwise the adapter calls `POST repos/<repo>/merges` with `base=<branch>`, `head=<baseBranch>` and the message. On 201 or 204 the update is requested. A 409 settles as a conflict. Any other error is the effect's error, and the runner retries or classifies it as before.

If the head moves between the read and the merge, the clean-merge check catches it: the new head's first parent isn't H, so the update fails as an update attempt, exactly as a hand merge does today. The inspector needs no change: a moved head is done, and while the head hasn't moved the adapter runs again and re-reads the pin first.

### Acceptance oracles

**O — the update-branch adapter.** "Present" means the command has a valid, non-empty trailer list and both branch names. Anything else is "absent". No row is unreachable.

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
- C2: direct, trailers: those fields plus `branch`, `baseBranch` and `trailers`.
- C3: promotion, trailers: `branch` is the promotion branch and `baseBranch` the target.
- C4: promotion, none: exactly `{ repo, pr, head }`.

**M — the message:**
- M1: `('main', 'feature', ['Model-Vendor: none'])` gives `Merge branch 'main' into feature`, a blank line, then `Model-Vendor: none`.
- M2: with no trailers, the message is the subject alone.

**E1 — end to end.** Over the landing matrix's real bare origin, a team with `["Model-Vendor: none"]` and a change behind its base:
- the change lands;
- GitHub's update-branch is never called;
- the merges API is called once with the M1-shaped message;
- the carried round's commit on origin has that message, and `git interpret-trailers --parse` reads `Model-Vendor: none` from it.

## Risks / Trade-offs

- The merges API has no head pin, so a head can move between the read and the merge. In that case the merge lands on the moved head, and the clean-merge check refuses it as an update attempt. That costs one extra attempt in a race window of one API round trip.
- GitHub may change its own update subject. Kawai copies today's form, and a mismatch would only make the subject differ.

## Migration Plan

Nothing to migrate. The setting is opt-in, and a team without it sees the same commands and calls. To use it, the human adds `"updateMergeTrailers": ["Model-Vendor: none"]` to the team's `planExecution` in `~/.kawai/teams.json`, and the next scheduled branch update reads it.

## Implementation contract

### Acceptance
- A1: With `updateMergeTrailers` set, every branch update Kawai schedules, whether direct or a promotion's, merges through `gh api -X POST repos/<repo>/merges`. The message is `Merge branch '<base>' into <branch>`, a blank line, and the trailers (O5, M1, C2, C3, E1).
- A2: The trailer path refuses, without merging, a pull request that isn't open or whose head isn't the pinned head, as a settled `conflict: true` outcome. It settles GitHub's 409 the same way (O3, O4, O6).
- A3: Without trailers, or for a command inserted before they existed, the update goes through update-branch with an unchanged command (O1, C1, C4).
- A4: `teams.json` parsing follows tables S and T and logs every malformed value (S1–S8, T1–T9).
- A5: After a trailer merge, the change lands through the existing clean-merge check (E1).

### Invariants
- I1: No migration, no new effect kind, and no change to the effect inspectors or the clean-merge check.
- I2: A team without `updateMergeTrailers` gets byte-identical update-branch commands and gh calls.

### Scope
- src/server/plans/landing/updateMerge.ts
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
- V2: Tables O, S, T, C and M are committed verbatim as table-driven tests, and E1 runs over the landing matrix's real bare origin.

### Excluded
- X1: Setting any team's trailers in a real `teams.json`; the human does that.
- X2: Rewriting merges that were already made.
- X3: The landing merge and `mergeMethod`.
