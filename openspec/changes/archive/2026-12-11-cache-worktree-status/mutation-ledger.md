# Mutation ledger

Closeout of task 3.1 on 2026-12-11 (task-e9b2136b-cb3e-4a3b-9a4c-813fb5187ead). Every test named here lives in `src/server/__tests__/worktreeStatusComposition.integration.test.ts`, landed by PR #533 (`5df0ad0f`, `df5b12aa`). Titles are copied from the test source.

## Oracle-to-test map

| Oracle (design) | Literal test title | `@covers` scenarios |
| --- | --- | --- |
| D01 | `D01: cold, unrelated scope and 30-second timer run N, zero and N statuses` | A warm scope has no worktree status inputs; A refresh needs a full repository check |
| D02 | `D02: a watch on one linked checkout checks only that checkout and preserves its peers` | A warm scope affects one worktree |
| D03 | `D03: the timer checks every checkout and publishes an unwatched nested edit` | Reconciliation recovers missed nested changes |
| D04 | `D04: the timer finds unwatched nested untracked additions and removals` | Reconciliation recovers missed nested changes |
| D05 | `D05: shared metadata and ambiguous roots check the affected repository` | A refresh needs a full repository check |
| D05 | `D05: a nested checkout event selects it and its containing checkout, leaving sibling checkouts alone` | none |
| D06 | `D06: new seeds, attached revisions and new registrations each select the full repository` | none |
| D07 | `D07: a replacement at the same HEAD, a prunable checkout and a retired registration are refreshed` | A worktree disappears or returns at the same path |
| D08 | `D08: a nonzero Git status reports clean, retries outside scope and then reuses success` | A status probe fails |
| D09 | `D09/P2: seeded force orderings dominate earlier scopes and retain events arriving during force` | A refresh arrives during a pass |
| D10 | `D10: a failed listing stays stale without blocking another repository or reusing observations on recovery` | none |
| D11 | `D11: two repositories share four status slots until exit and publish the forced pass before its queued scope` | Concurrent repository refresh keeps the live-child cap; Output failure before exit retains the slot; A refresh arrives during a pass |
| P1 | `P1: seeded tracked, staged and untracked edits match Git without rewriting index or checkout` | none |
| P2 | `D09/P2: seeded force orderings dominate earlier scopes and retain events arriving during force` | A refresh arrives during a pass |

Thirteen tests cover the thirteen oracle rows: D05 has two tests and D09 shares its seeded test with P2. All 13 pass under Bun 1.4.5 at the closeout head, with the scoped selection and timer behavior also described in the Workspace discovery bullet of `docs/architecture/chat.md`. Every ADDED scenario of this change has an annotation above a passing test. Four tests carry none (the nested D05, D06, D10 and P1): the task list maps them to scenarios that sibling tests annotate.

## Controls re-run at the closeout

Method. A detached scratch worktree at `fb8c922f` under `~/.cache`, outside every task worktree, with Bun 1.4.5 and `bun install --frozen-lockfile`. One broker request ran the campaign: a baseline, the five controls in turn, then a second baseline. A control runs the whole file unmutated, applies one single-line mutant whose original line must match exactly once, runs the file again, and restores the saved original bytes. The named test and its failing line were predicted before the run. `git status --porcelain` was empty after every restore, and the scratch worktree was removed clean. No mutant was committed and no task worktree was edited. The scripts and the complete logs are in the closeout task's result.

| Control | Mutant | Named test | Failed at | Also failing | Restore |
| --- | --- | --- | --- | --- | --- |
| M1 scoped status-all | `workspaceCoordinator.ts`: `selected: null`, so a warm scoped pass checks every worktree | D02 | line 144, `expect(takeCalls()).toEqual([edited])`: three status calls instead of one | D05 (both tests), D08, D09/P2, D11 | byte-identical to the original |
| M2 skipped forced sweep | the same line: `selected: forceFull ? new Set<string>() : …`, so a forced pass checks no worktree | D03 | line 158, `expect(discovery.dirty(edited)).toBe(true)`: the flag stays false | D01, D04, D09/P2, D10, D11, P1 | byte-identical to the original |
| M3 failed as success | `worktreeStatusSelection.ts`: `dirty: dirty ?? false`, so a failed status is kept as a clean answer | D08 | line 177, `expect(takeCalls()).toEqual([edited, peer].sort())`: the failed checkout is not checked again | D11 | byte-identical to the original |
| M4 early release on output failure | `gitCommand.ts`: drop `await exited.catch(() => undefined)`, so the slot is released before the child exits | D11 | line 243, `expect(starts).toHaveLength(4)`: five starts while the failed reader's child is live | none | byte-identical to the original |
| M5 unbounded dispatch | `worktreeStatusSelection.ts`: `new ConcurrencyPool(40)`, so there is no four-slot bound | D11 | line 236, `expect(starts).toHaveLength(4)`: six starts at once | none | byte-identical to the original |

Each control held at its predicted line, and the unmutated file passed 13 of 13 before every apply and after the last restore.

Removing only `forceFull ||` from the selection line is not an equivalent mutant. `reconcile()` clears the scope queued before it (`workspaceCoordinator.ts:139`), but a later scope from `refreshPaths()` (`:150`) can join before the pass captures the force flag and the scope together (`:177-183`), so without `forceFull` the selection line (`:265`) narrows that forced pass to the scope instead of checking every worktree. Only an isolated timer tick, a forced pass captured with no scope, behaves the same: the scope lookup finds nothing and every worktree is still checked. The independent review recorded that mutant killed by D09/P2 (findings-dbe4657e-8083-4b9e-89fb-c217796c5396): the force-then-scope ordering at `worktreeStatusComposition.integration.test.ts:461-467` queues a scope after `reconcile()` while a pass is still in flight. M2 above is a different mutant, the deletion of the forced sweep itself, and D03 kills it. The separate removal of `seedsChanged` from the same line survived, as the review's one non-blocking finding records.

Nine further controls were killed at the implementation (result-44fd63fd-5fa5-4a86-b3c6-fefe6eeb0263) and were not re-run, the closeout being limited to five: tracked-only reconciliation, deepest-only scope, narrow shared scope, ignored listing, ignored identity, stale success retention, queued force loss, dropped in-flight event and the `--no-optional-locks` removal.

## The change's only measurement

Task 1.2's scoped-versus-forced cohort comparison is retired by owner decision 2026-12-11 and has no claimed result. The forced comparison of 36 disposable checkouts below is recorded in journal notes note-70744a3e-4b8d-4637-b0a4-0ca723005896 and note-a0335838-13a3-45da-b43d-d0c17b8a3e52 on task-197b0029-ec6f-4b48-850b-8d94bfb5f25f.

| Variant | Status / total Git starts | Median wall (ms) | Event-loop delay p99 / max (ms) | Peak outstanding status |
| --- | --- | --- | --- | --- |
| Base | 36 / 39 | 749.20 | 267.71 / 407.39 | 36 |
| First slice (`5df0ad0f`) | 36 / 39 | 714.84 | 185.73 / 469.11 | 36 |
| Four-slot FIFO (the checkpoint's disposable variant, landed in `df5b12aa`) | 36 / 39 | 1071.85 | 21.94 / 74.31 | 4 |

Median synchronous status-spawn time per forced pass was 302.26, 291.46 and 17.45 ms for base, first slice and FIFO. The cohort was generated and disposable, and the owner's original sample (52 of 140) carries no trigger labels, so it supports no comparison by trigger.
