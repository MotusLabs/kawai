# Completion record

`rename-agentboard-to-kawai` was implemented by task-8fabd7b8 under its
published r2 (`r2#c5a01fa0f4a8`) and landed in PR #515. task-e24314ad synced
and archived it on 2026-12-08 (r2#e79b2af142ed). This record keeps the landing
receipts, the accepted verification with its limits, the earlier failures, the
recorded decisions and the archive verification. The 44 agent items are ticked
in `tasks.md`; 6.9, the owner-only live cutover, stays unchecked. Each item's
test titles are in `checklist-evidence.md`. Note ids are journal notes of
task-8fabd7b8 unless a task is named.

## Landing

- PR #515 merged on 2026-12-08 at 02:06:44 UTC as
  `2994c50ba3d71cff56c71549844e4b85e6e30450`. Its parents are master
  `0f0476d4afd5` and the PR head `ba06850f31c059dc35f8087c908527f31cab529d`.
  Both commits have tree `fd89539c5dd4`, so master at the merge equals the PR
  branch.
- `ba06850f` merges master into the reviewed head
  `f563280e6eee9cb183414860ca695a3fc53d08b6` without touching this change:
  `openspec/changes/rename-agentboard-to-kawai` is byte-identical at
  `f563280e` and `2994c50b` (14 files).
- Accepted result: `result-91592ec0-e15b-471f-b877-98d7a59d2cd6` on
  `f563280e`, submitted on 2026-12-08 at 01:17:53 UTC and accepted at 02:06:53
  UTC. It is the last of the task's five results (id prefixes, oldest first):
  `f5e31e61`, `8eec5547`, `be1c9f48`, `3c9b32c0`, `91592ec0`.
- Counted review: `findings-d40b64ce-efbd-4525-906b-ea8be032bd50`, a pass in
  ledger round 5 (note-723628da-b7db-45c0-90de-c3788d84b513). The ledger holds
  F1 to F5, all P1, all resolved: F1 to F4 on the first result
  (`findings-4b2c2cd0`), F3 a second time (`findings-3dbc876c`), then F5
  (`findings-3807e5b6` and `findings-fda43a03`).
- CI: run 47965282727 passed on `ba06850f` (pull request, 2026-12-08 01:45:51
  to 02:05:31 UTC). The `ci` job passed Lint, Test and Build; its `coverage`
  job was skipped. The `e2e` job passed "Run e2e tests" and "Run chat fixture
  e2e tests".
- Receipt: the full Bun 1.4.5 check on `f563280e` recorded pass
  `6a451a4d748c` (note-92447f44-d60c-4e52-a399-572205c0ee6e).

## Accepted verification (result-91592ec0) and its limits

- Full check: `bun run check --full-properties` on the clean `f563280e` under
  Bun 1.4.5, the commit's pin, passed with exit 0 and recorded
  `6a451a4d748c`. Tests passed in 1825 s: the main batch ran 13745 tests with
  13745 pass, 0 fail and no retry, and the real-tmux tier ran all 8 files.
- `verify-result` on `f563280e` with the accepted map (157 clauses, 296
  literal citations) exited 1 on the one peer-branch overlap line only
  ("branches compared 20": conflicts with other held or unlanded branches).
  143 clauses were ran-passed, 14 were declared uncovered and 0 unresolved.
- The 17 touched test files passed. Two controls failed as they must: the same
  test file against `startupPreflight.ts` of `0c5bba1f` fails 3 tests, and
  the mutant "literalPattern escapes only # , }" fails 3.
- Private-socket probes and the retained regressions passed.
- Limits, as the accepted result states them: "Verify-result exits 1 only on
  the peer-branch overlap comparison (20 branches; conflicts with other held
  or unlanded branches), as in the earlier rounds. Every other line passes.
  Literal pattern matching was proven on tmux 3.3a, the version here. The name
  tables use names as tmux stores them: `new-session -s` expands formats, so
  `#{` and `#,` reach a name only through `##`, and it stores a backslash
  doubled. Session names cannot contain ':' or '.' (tmux replaces them). In
  the coverage map, the A6, I3 and tasks.md 4.4 clauses stay at the 10-test
  cap. Three citations were swapped out for the new tests, and each one is
  still cited under a sibling clause. Not done: current PR CI on this head
  (Kawai owns the push and CI stage), live cutover (X1), and publication
  (X2)."
- The PR CI that result waited for is run 47965282727, on `ba06850f`.
- At the merge: none of the 52 test files cited by the accepted map differs
  between `f563280e` and `2994c50b`. `verify-result --commit 2994c50b` with
  the same map resolves all 296 citations with 0 unresolved, each as
  `run-unknown`: no check ran on that tree with the map.

## Earlier failures, corrections and incidents

- Group 1 (note-976b7a46-565a-4801-b3d2-e64b642f717d): the first pre-commit
  full check at `be12323b75ae` failed one test: the test-preload test expected
  the old log and database names. Fixed, and the second full check passed.
- Group 5 checkpoint (note-b847031f-b7f8-4f00-9d6a-ff274ecb6d81): the first
  attempt failed in the hook on three of the writer's own guard misses, fixed
  before landing. The env-read guard flagged a comment naming the legacy unit
  variable; the `@reads` guard flagged fixture-home and setup-path literals;
  two installer `@covers` lines pointed at app-updates instead of
  runtime-naming. W07 (`decisionPublicationRecovery.integration`) timed out
  once at its 7 s wait under load and passes alone; this change does not
  touch that code.
- First final check (note-705b83f4-011a-43ff-a37d-d821230bda24): failed at
  `66e8f16231e5`, 13731 tests with 13730 pass and 1 fail. The
  `dataHomeCompleteness.test.ts` matrix "explicit mode × target kind × prior
  existence × initDatabase outcome × the 12 default-home states (120 reachable
  tuples)" took 21571 ms against the runner's 20 s per-test budget; alone at
  the full 120 tuples it passes in 14.71 s. The runner did not rerun it,
  because the file had changed since the merge-base. `6e87551e761e` gives
  that test a 120 s budget. The rerun on the clean `6e87551e` recorded
  `7c13d4b70c5f` on 2026-12-07 at 18:52:42 UTC: 13731 pass, 0 fail
  (note-58a2a277-e712-4653-a7e9-f6f546c7fcc3).
- Full check on `7799bd689276` (note-b0e46bc1-8179-4250-9143-2617a7798e41):
  one failure, `indexHandlers` › "prunes unattached websocket sessions after
  startup session recovery". Its `spawnSync` stub listed 4 fields and expected
  a direct `kill-session`, and the hook's affected set had not selected it.
  Fixed at `968f09b0dd13`; the rerun recorded `3bdbb23b8cc9`. The correction
  note-0b5837f1-2a1d-4f97-b819-bdbbb4305f51 states that the real-tmux tier of
  that run ran all 8 files and retried nothing: a "33 run, 15 skipped" figure
  had counted the runner's own fixture lines.
- Item 4.5 rehearsal (note-3e3dce06-8a04-4bc1-9e34-1924b62d2057): each
  legacy-variable warning printed four times. `6640916338db` warns once per
  process, with a regression test; the rerun printed exactly two warning
  lines.
- Item 3.9 rehearsal cleanup: note-29bbd195-7989-482f-8892-8bb2864d424f
  withdraws the stated cause for two private tmux servers that the first
  cleanup left up (not established), and note-3e3dce06 records that they were
  stopped. Nothing outside the rehearsal root was touched.
- Review safety incident (note-b734eb60-4b64-409c-96f7-75a5f8e6b81a,
  note-a08bb642-77a6-4900-96d5-03f08d8ca5b0): a reviewer's discarded prune
  probe omitted its private socket and may have contacted the default tmux
  socket. No prune event was observed and its result was discarded. The
  operator checked the live default server read-only at 19:27 UTC on
  2026-12-07: the `agentboard` session still existed with 2 windows and its
  two attached viewer sessions survived, so no lasting effect was visible. The
  window contents were not compared, since there is no baseline. Every later
  probe set its private socket explicitly.

## Recorded decisions and limits

- In-use exclusion (I2): card-c0369dbc, decided in
  note-eddad380-abef-4ae3-b56f-85c0f9bf2b04. An exclusive SQLite lock on the
  legacy database is taken after the fd-scan guard and before the backup, and
  is held through the last rename. Residual, as the design records it: a late
  opener of the old path, and non-SQLite tools.
- Guard population (H5): decision-35670881, decided in
  note-08dad101-b853-4ef8-b896-e996de5aeec5. Every process whose fd directory
  is readable is scanned. Unreadable (EACCES, EPERM) and exited (ENOENT)
  processes are skipped and counted; any other error makes the check
  unavailable. Precondition: the legacy data directory is owned by our uid
  with no group or other permission bits.
  Residual: idle connections held by root or by a non-dumpable process of ours
  are unseen; active SQLite users still meet the exclusive lock.
- Undo under a persistent dual fault (I5), decision-8c630b7d
  (note-0ce825ad-1cb2-4a03-8f20-9ac30af28947): I5 holds whenever the undo
  renames succeed. On an undo fault the original stays at a named recovery
  path, the report says NOT restored with both errors, and the next update run
  restores it before any change. There is no startup repair.
- Explicit database path (W11), decision-e56bff10: the explicit target keeps
  ordinary `initDatabase` behavior and the collision is reported. A separate
  record outside its ordinary footprint stays untouched.
- No-open observation (Lead note-1e95314a-84ee-4ec7-b2dc-ff752c0bf2cd): the
  actual no-open observation and its positive control apply on Linux. Off
  Linux the empty event list is no observation, and the file-footprint
  comparison alone cannot prove that no open happened.
- Literal pattern matching: proven on tmux 3.3a, the version on the
  verification host (accepted result, above).
- Follow-up proposal (note-3c0ff1ef-5269-4392-8de6-d7e610a31011):
  `SessionManager.ts` and `db.ts` exceeded 500 lines before this change and
  grew by about 70 and 30 lines. Extracting the tmux legacy-session helpers
  needs a scope of its own.

## Purpose gate correction (r2#e79b2af142ed › A4)

The landed runtime-naming delta names Kawai as the current product and keeps
one legacy reference in its Purpose: "the legacy `agentboard` names". The
rename gate, added later by item 6.5, reported any occurrence of the old name
in a main-spec Purpose, so a faithful sync would have failed it
(note-e7446476-9143-40a7-911b-db35ded0eac7 on task-e24314ad). The Lead's
decision is r2#e79b2af142ed (note-fb011c27-7aec-432d-84d3-04eafeaca1f9): keep
the delta Purpose verbatim and allow precisely that phrase in `runtime-naming`
only. A general code-span exemption was rejected: it would miss branding
regressions.

- `scripts/renameGate.ts`: `purposeResiduals` leaves one whole-word,
  case-sensitive occurrence of the phrase out of the `runtime-naming` Purpose
  (`PURPOSE_COMPAT`). Every other old name is still reported: another
  occurrence in that Purpose, a second or differently spelled, cased or bounded
  variant of the phrase, and the phrase itself in any other capability. The
  source and docs grep gate is unchanged.
- `scripts/__tests__/renameGate.test.ts`: two tests over scratch spec trees,
  titled "the runtime-naming Purpose keeps its one legacy compatibility
  reference" and "negative control: the Purpose check still reports the old
  product beside the compatibility reference, without its code span, and in
  any other capability". The four existing titles are unchanged.
- Under the pinned Bun 1.4.5, the test file alone: the corrected gate passes
  6 of 6. The gate of `2994c50b` with the same test file fails 3: the real-tree
  test, the allowance test and the negative control.
- Seven mutants of the allowance, each run through the committed test file.
  Each one fails the negative control and nothing else (1 fail, 5 pass): any
  capability may drop the phrase; any code span naming the old product, in
  any capability; any code span naming the old product in `runtime-naming`
  only, the rejected exemption; every occurrence dropped; no word boundaries;
  the phrase matched without case; only a prefix of the phrase. A control
  mutant that never applies the allowance fails the same 3 tests as the
  `2994c50b` gate.
- A 23-case matrix over the same gate variants, by a standalone probe: the
  corrected gate reports none of the 4 clean cases and all 19 that carry an
  old name. The `2994c50b` gate misses 1 report and makes 4 false ones, and
  every mutant differs from the corrected gate on 1 to 9 cases.
- oxlint: 0 warnings and 0 errors on both files. A targeted `tsc --noEmit`
  over both files exits 0, and exits 2 on a planted type error. On this tree
  `purposeResiduals` reports no residual, where the `2994c50b` gate reported
  `openspec/specs/runtime-naming/spec.md`. The test's copy of the
  runtime-naming Purpose equals the delta Purpose and the synced main-spec
  Purpose.

## Archive verification (task-e24314ad)

- Sync. The nine deltas hold 17 ADDED requirements (16 in the new
  `runtime-naming` spec and 1 in `github-workflows`) and 13 MODIFIED ones. A
  MODIFIED requirement is replaced by its whole delta block; each ADDED one is
  appended to its main spec's `## Requirements`. The new main spec is the
  title, the delta Purpose verbatim and the delta's ADDED section. Existing
  titles, Purposes and untouched requirements are unchanged.
- Audit. An independent line-oriented audit of the nine postimages, sharing
  no code with the sync: 326 checks, 0 failures. Controls: on the `2994c50b`
  main specs the same audit fails 41 of 225 checks, and three mutants of the
  postimage fail it with 2, 1 and 3 failures (an old name left in a modified
  block, the new Purpose altered, a modified block losing its last scenario).
  No committed test asserts the postimage equality; that audit is its
  evidence.
- Re-derivation (item 6.6) against `2994c50b`: of the 13 MODIFIED blocks, 8
  leave 0 residual lines once the main side's names are normalized. The 25
  residual lines of the other 5 lie in app-updates (3 blocks) and
  github-workflows (2) and are the change's own behavior: the
  `kawai-<platform>` tarball and its scenario, the legacy install root with
  both binary names and the unknown-name refusal, `~/.kawai/app` for source
  checkouts, the artifact-expiry sentence and scenario, and the eight-tarball
  checksum scenario. No main text is dropped.
- Validation. Under the CI-pinned OpenSpec CLI 1.12.0, `openspec validate
  --specs --strict` passes 76 of 76 (base: 75 of 75), the nine updated specs
  are valid, and the change was valid before the move. Under CLI 2.3.0 the
  same command passes 72 and fails 4 of 76; at base it passes 71 and fails the
  same 4 of 75: plan-supervision, profile-limit-handling, review-convergence
  and tool-call-metrics. Those four specs are byte-identical to base, so
  their strict warnings are inherited, not from this change.
- Coverage guard: 1405 files scanned, 0 failures. The archive is in the
  `exempt` list of `openspec/coverage.json`, which is unchanged.
- Inventory. `openspec list` reported 0 of 45 tasks complete at the start and
  44 of 45 before the move, under both CLIs. After the move the active list
  holds 15 changes and no `rename-agentboard-to-kawai`.
- Artifacts. After the move, the 13 files other than `tasks.md` are
  byte-identical to `2994c50b`. `tasks.md` differs only by its 44 ticks and
  the appended `## Landed evidence` section; its 6.9 line is unchanged.
  `checklist-evidence.md` and this record are the two added files.
- This archive's own check. The archive commit's hook runs the full
  `bun run check` under the pinned Bun 1.4.5 and records its pass for the
  commit's tree. That receipt, `verify-result` and the coverage map are
  reported on the result of task-e24314ad, not here.

## Open after this archive

- 6.9, the live cutover of the owner's install: owner-only (X1). No agent
  performed, scheduled or claimed it.
- The two "Workflow follow-up" bullets of `tasks.md`: a follow-up change
  after the transition window (Open Question 1).
- Publishing this branch (push, PR and landing), which the Lead owns; this
  task ends at its committed result.
