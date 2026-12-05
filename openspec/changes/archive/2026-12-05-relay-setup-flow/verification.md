# Completion record

`relay-setup-flow` was implemented by task-05c3fe81 under its published r5
(`r5#c17347da4890`) and landed in PR #485. task-7ce811c6 archived it on
2026-12-05. This record keeps the landing receipts, the published r5
verification with its limits, the mutant campaign and the archive
verification. The 27 checklist items are ticked in `tasks.md`: the summary
under each is in its `## Landed evidence` section, and the test titles are
in `checklist-evidence.md`. Note ids are journal notes of task-05c3fe81
unless a task is named.

## Landing

- PR #485, "relay-setup-flow — Remaining OpenSpecs: complete disposition and
  ordered delivery (r2)", merged on 2026-12-04 at 17:52:41 UTC as
  `169519ea4c14d55d9496eef2f7d65751b56bbac2`. Its parents are master
  `b346af1428e178d0e3c3480621e8fbfbd4813102` and the branch head
  `bec0be6d0fbbee8b453c8b80ee8c40d253a75525`.
- `bec0be6d` merges master into the reviewed head
  `c75f4b0b5988c05d1813d95f2bb96c69fddc9aa5` without touching this change:
  `openspec/changes/relay-setup-flow` is byte-identical at `c75f4b0b` and
  `169519ea`.
- Accepted result: `result-af95ce70-6317-4f54-b5f8-86f837b2f38c` on
  `c75f4b0b`, submitted on 2026-12-04 at 17:02:22 UTC and accepted at
  17:52:53 UTC. It supersedes `result-2710f8c5` and is the last of the
  task's ten results (id prefixes, oldest first): `714f8d03`, `399aae27`,
  `7b65eb13`, `b110f09c`, `58117ec3`, `ba3fd9de`, `009acf9b`, `3b2e9969`,
  `2710f8c5`, `af95ce70`.
- Counted review: `findings-f7a970f2-328e-478e-8fa0-18df03a720d1`, a pass in
  round 10. The task's ledger holds F1 and F7 (P0) and F2 to F6 (P1), all
  resolved.
- CI: run 47388492229 passed on `bec0be6d` (pull request, 2026-12-04 17:34:42
  to 17:51:54 UTC). The `ci` job passed Lint, Type check, Test and Build;
  its two coverage steps were skipped. The `e2e` job passed "Run e2e tests"
  and "Run chat fixture e2e tests".
- Lead receipt (note-20e0fb7b): the full-profile record `4fe440e11b42`
  matches tree `e362c2016226` of `c75f4b0b` and the pinned Bun 1.4.5.
  Kawai's result check passed the commit, the clean head, the scope and all
  205 citations. It failed only the branch comparison, which the V4
  disposition below covers.

## Published r5 verification (item 6.3)

Item 6.3's text names Bun 1.4.3 and a `verify-result` exit 0. The accepted
result ran under the commit's own `.bun-version` pin, Bun 1.4.5, and its
`verify-result` exited 1 on one fact. Both are recorded as they ran.

- Full check: `bun run check --full-properties` passed on the clean head
  `c75f4b0b` through suite-run, with Bun 1.4.5 equal to the pin. Record
  `4fe440e11b42…`; tree `e362c2016226`, the commit's tree; case profile
  `full`; no real-tmux file skipped; merge-base `b9598a6c`.
- Main batch: 13439 passed and 1 failed on its first attempt, out of 13440
  tests in 1271 files.
- The passing retry: the one first-attempt failure was
  `packages/agent-runtime/__tests__/zombieFixture.test.ts`, "PID and exec
  observation deadlines reject while owned cleanup remains joinable". It
  passed on the runner's single alone-retry, which the runner grants only to
  a file unchanged since the merge-base; the record lists it as a main-tier
  retry. This branch does not touch that file. The writer did not investigate
  the failure: a deadline-class test under load.
- Build: `bun run build` exited 0 on `c75f4b0b`. The main chunk is 2,111,179
  bytes and is precached ("precache 16 entries (2227.06 KiB)").
- Why a merge was needed: CI run 47354606900 had failed at its Build step,
  where vite-plugin-pwa's 2 MiB precache limit refused that chunk
  (note-1f0c1695). By decision-c7125585 (option C) the branch merged master
  `b9598a6c`, where PR #496 raises the limit to 3 MiB. Run 47382662183 then
  passed on `c75f4b0b`.
- Citation preflight: `bun scripts/verify-result.ts` with the map exited 1 on
  the branches fact only. Base `origin/HEAD` was `b9598a6c`, behind 0, merge
  clean. Every citation ran and passed; items 1.1 and 6.2 to 6.4 were
  declared without a test citation.
- One complete result with its coverage map: 71 clauses and 205 citations.
  It claims A1 to A6 and I1 to I7; V1 to V3, V6 and V7; V4 by the
  disposition below.
- The round-10 review re-ran 275 focused full-property tests on a detached
  checkout under Bun 1.4.5, attributed the full check to tree `e362c2016226`
  and verified CI run 47382662183. Its own map holds 72 citations; both maps
  resolved every citation.

Item 6.3's verify list is the design's V1 to V5:

- V1: the tables, the seeded properties and the D9 completeness model ran in
  the full case profile; the accepted map cites tests for all 43 scenarios.
- V2: the mutant campaign below, with SFW1 to SFW5 composed through
  production code.
- V3: the full check passed with the preserved suites adjusted in
  `2b9c120a`, and CI run 47388492229 passed both e2e steps. One selector was
  updated: `tests/e2e/chat-profiles.spec.ts` in `5192da26`.
- V4: met as recorded above, with three differences from its text. The pin
  was Bun 1.4.5. `verify-result` exited 1 on the branches fact only. And the
  package test `packages/agent-runtime/__tests__/claudeFailureEvidence.test.ts`
  ran inside the full check, which includes each workspace package's tests,
  with its five citations read ran-passed; no separate `bun run test <files>`
  run is journaled.
- V5: no e2e spec ran locally. Both ran in CI, on a fixture path.

## V4 disposition: the peer comparison

The verifier's branch comparison failed for heads of other tasks that
conflict with this branch. The writer compared each failing or warning peer
with `git merge-tree --name-only`, once against base `b9598a6c` and once
against head `c75f4b0b`. All 14 gave the same result on both sides: on
paths, the reviewed head conflicts with no peer that its base does not
already conflict with. The counted review repeated the comparison against
the then-current base `b346af14` with the same outcome. The result was
accepted with this comparison as the disposition of its one failing fact.

Same conflict paths on both sides, with the peer's head:

- adopt-tool-call-metrics `317db3f8f15e`
- assess-execution-landing-result-identity-sol-20261121 `bd5e2f8a3c2b`
- continue-agent-runtime-native-check-20261112 `cfe2cc56d2d2`
- docs-android-keyboard-composer `d2b3b1ee6597`
- docs-bounded-chat-snapshot `1bd209d9b25b`
- fix-pckh-key-promotion-recovery-20261108 `4538ce6402cf`
- impl-bounded-chat-snapshot-20261126 `5d58da5c6608`
- impl-fast-chat-switching-d5-20261106 `8a0cf9aacee2`
- impl-plan-workspace-g-ci `bd64cfd4899a`
- propose-owned-git-command-hardening `ae919551a796`
- resume-fast-chat-switching-d5-20261115 `90f63670ec68`
- review-bounded-chat-snapshot-proposal-20261126 `1f3fa3f8a71b`

Clean with both, with the peer's head:

- continue-agent-runtime-42-20261107 `6fbf655409b9`
- docs-new-session-dialog-defaults `02effc18ff57`

Limits: the comparison covers conflict path sets, not hunks. The peers are
the verifier's heads at run time, so a peer that moved later is not covered.

## Limits carried from the accepted result

- The full check's one first-attempt failure (above) was not investigated.
- At submission CI had not yet run on `c75f4b0b`. Run 47382662183 then passed
  on it, and run 47388492229 on `bec0be6d` is the landing CI.
- F7 was still marked blocking in the ledger at submission. Its fix
  (`17a242bc`, `a17bc482`, `c32a0d17`) was unchanged in that round; the
  round-10 review resolved it.
- The coverage map is the 71-clause map of `result-2710f8c5`. Its 8 trimmed
  citations, dropped to fit the 10-per-clause cap, are listed in that
  result's limitations.
- The e2e specs run in CI only (design V5); none ran locally.
- The PT1 drain leak in `connectionTestComposed.test.ts` (note-047ace36)
  stays open as a follow-up, tracked in task-69d5f491.
- Mutant CT4, "the test path calls the live limit recorder", cannot be
  expressed: the tester holds no recorder. PT1 and CT4 assert the observable
  effect instead, and the review backed that with the composed positive
  control and the no-record assertions.

## Mutant campaign (design V2)

Run through the broker on the committed tree of `2b9c120a`, each mutant
restored afterwards (note-ae06f495, note-4a2a1f88): 22 of 22 expressible
named mutants were killed.

- Batch 1, the five production-composition oracles: SFW1 stamp skip, SFW2
  own env, SFW3 no-session-persistence, SFW4 diagnostic dropped, SFW5 key
  without generation.
- Batch 2, 17 mutants named for the oracle their item's mutant must fail:
  SW3, SW4, SW5; LP1, LP2, LP5, LP8; CT1, CT3, CT6; PR1; D9-8; P4; F3; MA2,
  MA4, MA7.
- Two caveats from the same notes. MA4 "raw startup label" at the cache
  target is killed by MA1, which is composed through the cache. SW4's mutant
  is also refused by the parser.
- The F7 fix round added five controls of its own (note-047ace36): M11 to
  M15, each killed, on a base, `8d639387`, that fails all 11 new tests.

The campaign's logs were in a temporary directory and are not kept; the
journal notes are the record. The round-10 review took its V2 evidence from
these writer records and ran no new mutants for the fix and the merge.

## Scenario coverage

All 43 scenarios of the three deltas carry `@covers` annotations on the
landed tree: 65 scenario and test pairs over 61 tests, at most 8 for one
scenario. The table gives, per scenario, its annotated tests and their
files. `scripts/__tests__/specCoverageGuard.test.ts` requires every scenario
of this archive to have one.

| Scenario | Tests | Files |
| --- | --- | --- |
| claude-session-profiles › Profiles are marked when the provider's catalog lacks their model › Unavailable model is marked | 2 | `src/client/__tests__/providerSetup.test.tsx`, `src/server/__tests__/modelsList.test.ts` |
| claude-session-profiles › Profiles are marked when the provider's catalog lacks their model › Unknown catalog marks nothing | 2 | `src/client/__tests__/providerSetup.test.tsx`, `src/server/__tests__/modelsList.test.ts` |
| profile-limit-handling › Connection failures are diagnostics, never limits › A relay 403 cools nothing | 2 | `src/server/__tests__/connectionDiagnostics.test.ts`, `src/server/__tests__/liveFailureDiagnostic.test.ts` |
| profile-limit-handling › Connection failures are diagnostics, never limits › A limit-shaped 403 cools as before | 1 | `src/server/__tests__/connectionDiagnostics.test.ts` |
| profile-limit-handling › Connection failures are diagnostics, never limits › The limit table is unchanged | 1 | `src/server/__tests__/connectionDiagnostics.test.ts` |
| profile-limit-handling › Connection tests never record limits › A test 429 reports and records nothing | 1 | `src/server/__tests__/connectionTest.test.ts` |
| profile-limit-handling › Connection tests never record limits › A test 402 reports the credit class | 1 | `src/server/__tests__/connectionTest.test.ts` |
| provider-setup › Relay setup configures a provider in one flow › One-flow setup | 2 | `src/server/__tests__/catalogEdit.test.ts`, `src/server/__tests__/oneFlowSetup.test.ts` |
| provider-setup › The setup write path is safe under failure and concurrency › Invalid entry refuses whole | 8 | `src/server/__tests__/catalogEdit.test.ts` (8) |
| provider-setup › The setup write path is safe under failure and concurrency › A concurrent edit conflicts instead of overwriting | 1 | `src/server/__tests__/catalogEdit.test.ts` |
| provider-setup › The setup write path is safe under failure and concurrency › A first save states what replace mode drops | 1 | `src/server/__tests__/catalogEdit.test.ts` |
| provider-setup › The setup write path is safe under failure and concurrency › A later save names the ids it removes | 1 | `src/server/__tests__/catalogEdit.test.ts` |
| provider-setup › Configuration sources are listed with their status › Rejected file is named | 1 | `src/server/__tests__/providerSetupRoutes.test.ts` |
| provider-setup › Configuration sources are listed with their status › Credential presence is shown | 1 | `src/server/__tests__/providerSetupRoutes.test.ts` |
| provider-setup › Configuration sources are listed with their status › A migration skip is listed | 1 | `src/server/__tests__/providerSetupRoutes.test.ts` |
| provider-setup › Configuration sources are listed with their status › A launch-env collision is listed | 1 | `src/server/__tests__/providerSetupRoutes.test.ts` |
| provider-setup › Validation failures name the supported setting › Custom-headers rejection directs the operator | 1 | `src/server/__tests__/providerSetupRoutes.test.ts` |
| provider-setup › Validation failures name the supported setting › Failures are never silent | 1 | `src/client/__tests__/providerSetup.test.tsx` |
| provider-setup › The effective configuration is previewed before creation › Preview equals the launch | 1 | `src/server/__tests__/profilePreview.test.ts` |
| provider-setup › The effective configuration is previewed before creation › Conflicting overrides warn | 1 | `src/server/__tests__/profilePreview.test.ts` |
| provider-setup › The effective configuration is previewed before creation › Values stay redacted | 1 | `src/server/__tests__/profilePreview.test.ts` |
| provider-setup › The effective configuration is previewed before creation › A missing header variable is marked | 1 | `src/server/__tests__/profilePreview.test.ts` |
| provider-setup › The connection test runs through the real launch path › Test exercises the resolved launch | 2 | `src/server/__tests__/connectionTest.test.ts`, `src/server/__tests__/connectionTestComposed.test.ts` |
| provider-setup › The connection test runs through the real launch path › Timeout is bounded and reaped | 1 | `src/server/__tests__/connectionTest.test.ts` |
| provider-setup › The connection test runs through the real launch path › Test is transient | 1 | `src/server/__tests__/connectionTest.test.ts` |
| provider-setup › The connection test runs through the real launch path › A limit-shaped test outcome records nothing | 1 | `src/server/__tests__/connectionTest.test.ts` |
| provider-setup › The connection test runs through the real launch path › Concurrent test reports busy | 1 | `src/server/__tests__/connectionTest.test.ts` |
| provider-setup › The connection test covers Claude-runtime profiles › Codex test is not supported | 1 | `src/server/__tests__/connectionTest.test.ts` |
| provider-setup › The connection test covers Claude-runtime profiles › A headers-only profile tests without a token gate | 1 | `src/server/__tests__/connectionTest.test.ts` |
| provider-setup › Diagnostic output is redacted before any sink › Echoed secret is redacted | 7 | `src/server/__tests__/connectionTest.test.ts` (2), `src/server/__tests__/connectionTestByteModel.test.ts`, `src/server/__tests__/connectionRedactorEscapes.test.ts`, `src/server/__tests__/connectionTestComposed.test.ts` (2), `src/server/__tests__/connectionRedactor.test.ts` |
| provider-setup › Diagnostic output is redacted before any sink › Spawn exception is redacted | 1 | `src/server/__tests__/connectionTest.test.ts` |
| provider-setup › Failure classes are distinguished with their evidence › A missing declared token refuses despite other credentials | 1 | `src/server/__tests__/connectionDiagnostics.test.ts` |
| provider-setup › Failure classes are distinguished with their evidence › A documented restriction type reads as restriction | 1 | `src/server/__tests__/connectionDiagnostics.test.ts` |
| provider-setup › Failure classes are distinguished with their evidence › Prose is never evidence | 1 | `src/server/__tests__/connectionDiagnostics.test.ts` |
| provider-setup › Failure classes are distinguished with their evidence › A schema-valid other 4xx reads as relay error | 1 | `src/server/__tests__/connectionDiagnostics.test.ts` |
| provider-setup › Failure classes are distinguished with their evidence › A limit-shaped 403 still cools | 1 | `src/server/__tests__/connectionDiagnostics.test.ts` |
| provider-setup › Failure classes are distinguished with their evidence › Limits are untouched | 1 | `src/server/__tests__/connectionDiagnostics.test.ts` |
| provider-setup › Live failures classify like tested ones › A documented restriction shows its class live | 2 | `src/client/__tests__/providerSetup.test.tsx`, `src/server/__tests__/liveFailureDiagnostic.test.ts` |
| provider-setup › Live failures classify like tested ones › A prose-only 403 shows the unknown live | 2 | `src/server/__tests__/liveFailureDiagnostic.test.ts`, `src/server/__tests__/liveFailureComposed.test.ts` |
| provider-setup › Model availability is checked against the provider's catalog › Absent model is marked | 2 | `src/server/__tests__/connectionTestComposed.test.ts`, `src/server/__tests__/modelsList.test.ts` |
| provider-setup › Model availability is checked against the provider's catalog › No list endpoint blocks nothing | 1 | `src/server/__tests__/modelsList.test.ts` |
| provider-setup › Model availability is checked against the provider's catalog › Partial list reads unknown | 2 | `src/server/__tests__/modelsList.test.ts` (2) |
| provider-setup › Model availability is checked against the provider's catalog › Alias resolution precedes the comparison | 1 | `src/server/__tests__/modelsList.test.ts` |

Five citations in the accepted result's scenario clauses name tests that
carry no `@covers` annotation for that scenario. They stay as the result
cited them; annotating them is a test-file change outside the archive's
scope:

- `src/server/__tests__/connectionTestComposed.test.ts`: "the recorder spy
  observes the live recorder: a session's limit failure on the same manager
  records once"
- `src/server/__tests__/liveFailureDiagnostic.test.ts`: "a short credential
  value (1-3 characters) in the failure text withholds the row's message
  whole"
- `src/server/__tests__/connectionTestCapture.test.ts`: "two values sharing
  characters: one read and a split read give the same card, nothing of
  either value"
- `src/server/__tests__/connectionTestCapture.test.ts`: "a timeout that
  stops capture inside a multibyte character of a value withholds the prefix
  before it, as a cut before it does"
- `src/server/__tests__/connectionTestCapture.test.ts`: "a tail cap cutting
  just after an escape that spells a value character still withholds the
  output"

## Archive verification (task-7ce811c6)

Base `a6e68baa5122613e6435df7d84e2911ddb2f87f3`, branch
`docs/archive-relay-setup-flow-20261205`, archive date 2026-12-05.

- Delta audit: the three delta specs hold only `## ADDED Requirements`, 14
  requirements with 43 scenarios: `provider-setup` 11 and 36,
  `claude-session-profiles` 1 and 2, `profile-limit-handling` 2 and 5.
- Sync: each block was appended verbatim, in delta order, at the end of
  `## Requirements`. `claude-session-profiles` keeps its 38 requirements
  ahead of the new one (39 in all) and `profile-limit-handling` its 23 (25);
  in both files the previous bytes are a prefix of the result, so no title,
  Purpose or existing requirement changed. `provider-setup` is a new main
  spec in the skeleton `openspec archive` writes.
- Purpose: the delta has no `## Purpose`, and the skeleton's placeholder
  fails strict validation under both installed CLIs. The archive wrote one
  sentence instead: the proposal's "Why" sentence that enumerates the
  operator path, with a six-word lead-in. No other wording was added to any
  spec; the choice is journaled on task-7ce811c6.
- Coverage guard: the guard's own library, run over the working tree before
  the commit, found 1368 test files and 0 failures. Every one of the 43
  archived scenarios has an annotation (table above), and
  `scripts/__tests__/specCoverageGuard.test.ts` requires each one.
- What that guard does not check, from negative controls on copies of the
  staged tree (the commit's for every file the guard reads): removing the one
  annotation of a scenario gives 1 failure; renaming a scenario that only the
  main specs hold, removing a requirement that holds two of them, and leaving
  every main spec as at the base give 1, 2 and 4 `annotation-unresolved`
  failures. But an annotation also resolves against an active change's
  delta, and the held `provider-relay-setup` carries 39 of the 43 scenario
  names: renaming one of those in its main spec gives 0 failures, and with
  no sync at all only the four scenarios the main specs alone hold are
  reported. The sync is evidenced by the byte comparison above, not by the
  guard alone.
- Strict validation before the commit, on the working tree, with openspec
  1.13.2: `openspec validate <capability> --type spec --strict` exits 0 for
  each of the three capabilities, and `openspec validate --specs --strict`
  exits 0 with 75 of 75. `profile-limit-handling` prints its documented INFO
  on a requirement over 500 characters.
- openspec 2.3.0 on the same tree: `provider-setup` and
  `claude-session-profiles` pass strictly. `profile-limit-handling` fails
  strictly on that requirement, as on the base, where
  `openspec validate --specs --strict` fails the same four specs:
  plan-supervision, profile-limit-handling, review-convergence and
  tool-call-metrics. The archive adds no strict failure.
- The clean committed tree's `bun run check` receipt under the commit's Bun
  pin, with the guard test's result, is in the result record of
  task-7ce811c6.
