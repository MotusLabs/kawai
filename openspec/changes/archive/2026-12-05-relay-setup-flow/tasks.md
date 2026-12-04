# Tasks

Implements `provider-relay-setup` §6–§10 on the current tree, without the
held install-modes parts. Oracle ids are this change's design rows: SW1–SW6,
LP1–LP9, CT1–CT9, D9-0…D9-12, MA1–MA7, P4, P5, PR1, PT1, SFW1–SFW5. Tables
are committed verbatim as table-driven tests next to the code. Never tick or
edit `provider-relay-setup/tasks.md`. Browser checks run only through the CI
fixture path or a disposable checkout/database/spare port with CI's fixture
setup — never `bun run test:e2e`, never live data.

## 1. Setup write path and provider editor (umbrella 6.1, 6.2 without adoption)

- [x] 1.1 Design challenge (one advisory round): journal invariant/ownership/production path/failure/evidence for F1 (replace-mode preview, SW5) and F3 (runtime evidence fields). Verify: the note names its advisor before 1.2 code.
- [x] 1.2 Catalog-edit API: validation through the production parsers, atomic user-level save (temp in place, fsync, rename), stamp-based conflict detection. Verify: SW1, SW2, SW3, SW6 as a table-driven test; mutant "skip the stamp comparison" fails SW2; mutant "write in place without rename" fails SW3. // @covers: provider-setup › The setup write path is safe under failure and concurrency › Invalid entry refuses whole
- [x] 1.3 Replace-mode guard (F1, r2 I4): every save compares the current and candidate global picker offers through production resolution (no project path, real sibling `profiles.json`, effective shipped catalog) and previews the exact set of offered ids it removes; nothing is written unless the operator confirms exactly that set. Verify: SW5; mutant "write before confirmation" fails SW5 and I4. // @covers: provider-setup › The setup write path is safe under failure and concurrency › A first save states what replace mode drops
- [x] 1.4 Provider editor (New Session and Settings, new components outside `NewSessionModal.tsx`): base URL, token variable, header bindings, model IDs in one flow; credential values go only to the credential store. Verify: SW4 and client tests; mutant "token value written into the catalog entry" fails SW4. // @covers: provider-setup › Relay setup configures a provider in one flow › One-flow setup
- [x] 1.5 Checkpoint: SFW1 (editor route → file → `/api/chat/profiles` offers the provider) plus SW2 through the real routes. Verify: SFW1's mutant fails; journal base/head. // @covers: provider-setup › The setup write path is safe under failure and concurrency › A concurrent edit conflicts instead of overwriting

## 2. Source listing, preview, rejection routing (umbrella 7.1–7.4)

- [x] 2.1 Source listing on the profiles payload: every catalog file with loaded/missing/rejected status and full reason, credential presence/kind/source per variable (the credential-store projection), migration skips, launch-env collisions; rendered prominently in New Session and Settings. Verify: LP1–LP4, LP6; mutant "rejected files omitted from the payload" fails LP1. // @covers: provider-setup › Configuration sources are listed with their status › Rejected file is named
- [x] 2.2 Cover the remaining listing scenarios. Verify: LP2, LP3, LP4 through the real composition; mutant "listing reads the raw seed instead of the store projection" fails LP2. // @covers: provider-setup › Configuration sources are listed with their status › Credential presence is shown; // @covers: provider-setup › Configuration sources are listed with their status › A migration skip is listed; // @covers: provider-setup › Configuration sources are listed with their status › A launch-env collision is listed
- [x] 2.3 Preview endpoint and dialog through the production resolution: layer of origin per field, wire model per tier, credential names with presence/source, header names with presence (LP9), conflict warnings; values never appear. Verify: LP7, LP8, LP9; mutant "preview includes header values" fails LP8. // @covers: provider-setup › The effective configuration is previewed before creation › Values stay redacted; // @covers: provider-setup › The effective configuration is previewed before creation › A missing header variable is marked; // @covers: provider-setup › The effective configuration is previewed before creation › Conflicting overrides warn
- [x] 2.4 P5 as a generated test (100 cases, fixed seed) and SFW2. Verify: mutant "preview composes its own env" fails P5. // @covers: provider-setup › The effective configuration is previewed before creation › Preview equals the launch
- [x] 2.5 Route every catalog rejection's message to the supported setting, including the `ANTHROPIC_CUSTOM_HEADERS` refusal (trusted `headers` + store). Verify: LP5, LP6; mutant "generic rejection text" fails LP5. // @covers: provider-setup › Validation failures name the supported setting › Custom-headers rejection directs the operator; // @covers: provider-setup › Validation failures name the supported setting › Failures are never silent

## 3. Connection test through the real launch path (umbrella 8.1–8.5)

- [x] 3.1 Test module: resolve via `resolveClaudeProfile`, compose `claudeSpawnLaunch` + `launchFields` exactly as creation, print mode, one-line prompt, transcript persistence disabled; gates through the production resolver. Verify: CT1, CT7, CT8 on composed structures; mutant "test omits `settingSources`" fails CT1. // @covers: provider-setup › The connection test runs through the real launch path › Test exercises the resolved launch; // @covers: provider-setup › The connection test covers Claude-runtime profiles › A headers-only profile tests without a token gate
- [x] 3.2 Lifecycle: 30 s budget over list fetch, spawn, request, cancel, cleanup; process group killed and reaped on every exit path; tail-capped output; one test per provider. Verify: CT2, CT3, CT5 including a reap assertion after success (process-tree probe); mutant "reap only on timeout" fails CT3. // @covers: provider-setup › The connection test runs through the real launch path › Timeout is bounded and reaped; // @covers: provider-setup › The connection test runs through the real launch path › Test is transient; // @covers: provider-setup › The connection test runs through the real launch path › Concurrent test reports busy
- [x] 3.3 Purity: test context records nothing (D9-0 test half). Verify: CT4 and PT1 (100 cases); mutant "test path calls the live limit recorder" fails CT4. // @covers: provider-setup › The connection test runs through the real launch path › A limit-shaped test outcome records nothing; // @covers: profile-limit-handling › Connection tests never record limits › A test 429 reports and records nothing; // @covers: profile-limit-handling › Connection tests never record limits › A test 402 reports the credit class
- [x] 3.4 Codex scope: not supported, login check kept. Verify: CT6; mutant "Codex test spawns" fails CT6. // @covers: provider-setup › The connection test covers Claude-runtime profiles › Codex test is not supported
- [x] 3.5 Redaction before every sink (exact snapshot + pattern; chunk-safe). Verify: CT9 and PR1 (200 cases) with unshaped sentinels, split chunks, overlapping values, bounded buffers; mutant "pattern-only redaction" fails PR1. // @covers: provider-setup › Diagnostic output is redacted before any sink › Echoed secret is redacted; // @covers: provider-setup › Diagnostic output is redacted before any sink › Spawn exception is redacted
- [x] 3.6 Checkpoint: SFW3 with a fake CLI executable on a loopback relay — success and timeout. Verify: SFW3's mutant fails; journal.

## 4. Classifier and live classification (umbrella 9.1–9.3)

- [x] 4.1 `connectionDiagnostics.ts` as the ordered rule list of table D9; the documented structured-evidence table pinned from relay documentation at implementation time. Verify: D9 as a table-driven test and the completeness model-based test (seeded sequences incl. kill-boundary timeout, TTL expiry, superseded generation); mutant "prose 'Failed to authenticate' maps to gateway-auth-failure" fails D9-8. // @covers: provider-setup › Failure classes are distinguished with their evidence › Prose is never evidence; // @covers: provider-setup › Failure classes are distinguished with their evidence › A missing declared token refuses despite other credentials; // @covers: provider-setup › Failure classes are distinguished with their evidence › A documented restriction type reads as restriction; // @covers: provider-setup › Failure classes are distinguished with their evidence › A schema-valid other 4xx reads as relay error
- [x] 4.2 P4 in both contexts (200 cases): diagnostics never record limits; live limit-shaped signals record exactly as today; test context records nothing. Verify: the package `usage/limits.ts` table outputs are unchanged (diff of outputs over the existing limit tests); mutant "403 with rate_limit classified as a diagnostic" fails P4. // @covers: profile-limit-handling › Connection failures are diagnostics, never limits › A relay 403 cools nothing; // @covers: profile-limit-handling › Connection failures are diagnostics, never limits › A limit-shaped 403 cools as before; // @covers: profile-limit-handling › Connection failures are diagnostics, never limits › The limit table is unchanged; // @covers: provider-setup › Failure classes are distinguished with their evidence › A limit-shaped 403 still cools; // @covers: provider-setup › Failure classes are distinguished with their evidence › Limits are untouched
- [x] 4.3 Runtime evidence (F3): add optional HTTP status and structured `error.type`/`error.code` to the in-tree package's error event if absent (additive; no publication); package tests through `bun run test <files>`. Verify: package tests assert the fields on 403 and api_retry shapes; mutant "field dropped in resultSettlement" fails them.
- [x] 4.4 Live classification: Kawai's projection (`runtimeEvents.ts`) computes the class before emission and attaches the optional `diagnostic` to the transcript error row; list evidence pinned to the same credential generation; turn, mail, and limit outcomes unchanged. Verify: SFW4 on a live-session fixture, a mid-session failure, and a stale-generation case; mutant "diagnostic computed after emission" fails SFW4. // @covers: provider-setup › Live failures classify like tested ones › A documented restriction shows its class live; // @covers: provider-setup › Live failures classify like tested ones › A prose-only 403 shows the unknown live

## 5. Model availability (umbrella 10.1–10.3)

- [x] 5.1 Models-list adapter: `GET {base URL}/v1/models` path preserved, composed credentials and headers, Anthropic list schema, ≤10 pages / ≤10,000 ids / 5 s, no redirects, malformed/partial → unknown. Verify: MA2, MA3, MA5 against a loopback fixture relay incl. redirect refusal; mutant "follow redirects" fails MA2. // @covers: provider-setup › Model availability is checked against the provider's catalog › No list endpoint blocks nothing; // @covers: provider-setup › Model availability is checked against the provider's catalog › Partial list reads unknown
- [x] 5.2 Cache per (provider id, resolved project layer, catalog stamp, credential-store stamp, server boot), 5-minute TTL, 60-second negative cache. Verify: MA6, MA7 (umbrella D12-5); mutant "cache keyed by provider id" fails MA7.
- [x] 5.3 Wire-ID comparison after CLI alias resolution; marks in picker and preview only on a complete valid list. Verify: MA1, MA4 and SFW5 (relay-observed ID equals checked ID on the fixture relay); mutant "compare the raw startup label" fails MA4. // @covers: provider-setup › Model availability is checked against the provider's catalog › Absent model is marked; // @covers: provider-setup › Model availability is checked against the provider's catalog › Alias resolution precedes the comparison; // @covers: claude-session-profiles › Profiles are marked when the provider's catalog lacks their model › Unavailable model is marked; // @covers: claude-session-profiles › Profiles are marked when the provider's catalog lacks their model › Unknown catalog marks nothing

## 6. Final validation

- [x] 6.1 Affected existing workflows: profile catalog, creation gate, availability probe, limit predicate (package and Kawai), runtime event projection, New Session dialog tests; fixture-gated `tests/e2e/chat-profiles.spec.ts` in CI's chat fixture step and the ungated `tests/e2e/new-session-defaults.spec.ts` in CI's isolated main e2e step (V3, V5). Verify: all pass; any updated selector is listed in the result.
- [x] 6.2 Document the setup surface, replace-mode preview, listing, preview, connection test, classes, and availability in `docs/claude-session-profiles.md` and the relevant `docs/architecture/` bullet. Verify: review against this change's deltas.
- [x] 6.3 Final campaign: citation preflight (zero unresolved), clean committed head `bun run check --full-properties` (pinned Bun 1.4.3, umask 022, via suite-run), `bun scripts/verify-result.ts` exit 0, one complete result with the coverage map. Verify: V1–V5.
- [x] 6.4 After review passes: sync and archive in one commit. Verify: `openspec validate --specs --strict` passes.

## Landed evidence (archive reconciliation, 2026-12-05)

Landed by PR #485 (merge `169519ea`, 2026-12-04). Reviewed head `c75f4b0b`:
accepted `result-af95ce70`, counted pass `findings-f7a970f2`. PR head
`bec0be6d` merged master without touching this change; CI run 47388492229
passed on it. Receipts, the published r5 verification and its limits, the
mutant campaign and the archive verification are in `verification.md`; each
item's test titles are in `checklist-evidence.md`.

- 1.1: Design notes 1/3 to 3/3 on task-05c3fe81 (note-0c8593f4,
  note-96c370b5, note-68d48c4e; 2026-12-02 02:33 to 02:34 UTC, base
  `a2003ab8`): invariants, ownership, production paths, failure behavior and
  the evidence plan for F1 and F3. Advisor: note 3/3 requested one; the Lead
  then moved the challenge to child task-ee115d5b (message `bc2ba675`,
  claimed by the Sol advisor at 02:38:46 UTC and acknowledged at 02:38:59
  UTC). The first 1.2 commit, `59e92964`, is dated 02:39:41 UTC, after the
  advisor was named and 48 seconds before the challenge text (note-5c9311ee
  on task-ee115d5b). Its handling is note-cafba8b0; the accepted points are
  in `2b9c120a`. The child task closed done on 2026-12-03 at 12:12 UTC
  (note-7a3c31d3). No test applies.
- 1.2: `59e92964`: `src/server/chat/catalogEdit.ts`,
  `src/server/routes/catalogEdit.ts`, `src/shared/providerSetup.ts`.
  Mutants: the stamp comparison skip (the journal's SFW1 stamp skip, which
  SW2 catches) and SW3 (write in place without rename) killed. The mutant
  campaign ran through the broker on the committed tree of `2b9c120a`: 22 of
  22 expressible named mutants were killed, each restored afterwards
  (note-ae06f495, note-4a2a1f88 on task-05c3fe81). Tests (9):
  `checklist-evidence.md`, section 1.2.
- 1.3: `src/server/chat/catalogEdit.ts`: the guard in `59e92964`; the global
  offer comparison against the real sibling `profiles.json`, accepted from
  advisory point 1 (note-5c9311ee, note-cafba8b0), in `2b9c120a`. Mutant:
  SW5 (write before confirmation) killed. Tests (8):
  `checklist-evidence.md`, section 1.3.
- 1.4: `2b9c120a`: `src/client/components/providerSetup/ProviderEditor.tsx`,
  `ProviderSetupSection.tsx` and `ProviderSettingsSection.tsx`.
  `NewSessionModal.tsx` only mounts them and labels the picker options (+5
  and -3 lines). Mutant: SW4 (token value written into the catalog entry)
  killed; it is also refused by the parser. Tests (5):
  `checklist-evidence.md`, section 1.4.
- 1.5: `src/server/__tests__/providerSetupRoutes.test.ts` (`2b9c120a`) and
  `src/server/__tests__/oneFlowSetup.test.ts` (`f2d2f308`). Journal base and
  head: base `a2003ab8` (note-0c8593f4); milestone head `2b9c120a`, where
  the mutant campaign ran (note-ae06f495, note-4a2a1f88); first submission
  head `4eab6fba` (note-3ee9d883). Mutant: SFW1's stamp comparison skip
  killed. Tests (6): `checklist-evidence.md`, section 1.5.
- 2.1: `2b9c120a`: `src/server/chat/catalogSources.ts`,
  `src/client/components/providerSetup/ConfigSourcesPanel.tsx`,
  `src/client/components/chat/useClaudeProfiles.ts`; the `sources` field of
  `GET /api/chat/profiles`. Mutant: LP1 (rejected files omitted from the
  payload) killed. Tests (5): `checklist-evidence.md`, section 2.1.
- 2.2: The listing files of 2.1, in `2b9c120a`. Mutant: LP2 (listing reads
  the raw seed instead of the store projection) killed. Tests (3):
  `checklist-evidence.md`, section 2.2.
- 2.3: `2b9c120a`: `src/server/chat/profilePreview.ts` and
  `src/client/components/providerSetup/ProfilePreviewPanel.tsx`. Mutant: LP8
  (preview includes header values) killed. Tests (5):
  `checklist-evidence.md`, section 2.3.
- 2.4: `src/server/__tests__/profilePreview.test.ts` (`2b9c120a`). Mutant:
  SFW2 own env (preview composes its own env) killed. Tests (2):
  `checklist-evidence.md`, section 2.4.
- 2.5: `2b9c120a`: `src/server/chat/catalogParse.ts` (the parser message),
  including the `ANTHROPIC_CUSTOM_HEADERS` refusal. Mutant: LP5 (generic
  rejection text) killed. Tests (3): `checklist-evidence.md`, section 2.5.
- 3.1: `2b9c120a`: `src/server/chat/connectionTest.ts` and
  `src/server/__tests__/fixtures/fakeRelayCli.ts`. Mutant: CT1 (test omits
  `settingSources`) killed. Tests (4): `checklist-evidence.md`, section 3.1.
- 3.2: `src/server/chat/connectionTest.ts` (`2b9c120a`). Journal:
  note-432faae5 (the test settles on the top-level result frame and the
  `finally` block reaps the group); note-ae06f495 (the CT2 budget raised
  from 2.5 s to 8 s under load). Mutant: CT3 (reap only on timeout) killed.
  Tests (5): `checklist-evidence.md`, section 3.2.
- 3.3: `src/server/chat/connectionTest.ts` (`2b9c120a`). The mutant CT4
  cannot be expressed: `ConnectionTester` has no recorder dependency or
  reference. PT1 and CT4 assert the observable outcome instead
  (note-ae06f495, note-4a2a1f88). The PT1 drain leak in
  `connectionTestComposed.test.ts` (note-047ace36) stays open as a
  follow-up, task-69d5f491. Tests (4): `checklist-evidence.md`, section 3.3.
- 3.4: `src/server/chat/connectionTest.ts` (`2b9c120a`). Mutant: CT6 (Codex
  test spawns) killed. Tests (2): `checklist-evidence.md`, section 3.4.
- 3.5: `2b9c120a`: `src/server/chat/connectionRedactor.ts`. The review fix
  rounds for F1 and F7 changed the redactor and its tests through
  `17a242bc`; `connectionRedactorEscapes.test.ts` and
  `connectionTestCapture.test.ts` came with them. Mutant: PR1 (pattern-only
  redaction) killed. Tests (10): `checklist-evidence.md`, section 3.5.
- 3.6: `src/server/__tests__/connectionTestComposed.test.ts` (`2b9c120a`).
  Journal: note-fd8c2c82 and note-432faae5 record the first CT/SFW3 run and
  its fix; note-3ee9d883 states that SFW3 uses the real
  `ChatSessionManager.setupSpawnInput` and the mounted route. Design
  checkpoint 4 reads "SFW3 success plus CT2 timeout"; its tests are that
  success path, PT1 and CT2 (`checklist-evidence.md`, section 3.6). Mutant:
  SFW3 no-session-persistence killed. Tests (3): `checklist-evidence.md`,
  section 3.6.
- 4.1: `2b9c120a`: `src/server/chat/connectionDiagnostics.ts`, with the
  documented structured-evidence table pinned from the relay documentation
  on 2026-12-02. Mutant: D9-8 (prose 'Failed to authenticate' maps to
  gateway-auth-failure) killed. Tests (10): `checklist-evidence.md`, section
  4.1.
- 4.2: P4 holds through its tests;
  `packages/agent-runtime/src/usage/limits.ts` is unchanged by the PR.
  Mutant: P4 (403 with rate_limit classified as a diagnostic) killed. Tests
  (7): `checklist-evidence.md`, section 4.2.
- 4.3: `2b9c120a`: `packages/agent-runtime/src/claude/failureEvidence.ts`,
  `resultSettlement.ts`, `session.ts`, `turns.ts`, `errors.ts` and
  `index.ts` (the additive `AgentErrorEvidence`).
  `packages/agent-runtime/package.json` is unchanged, so nothing is
  published. Mutant: F3 (field dropped in resultSettlement) killed. Tests
  (5): `checklist-evidence.md`, section 4.3.
- 4.4: `2b9c120a`: `src/server/chat/provider/claudeRuntime.ts` (the I6 spawn
  context), `src/server/chat/provider/runtimeEvents.ts` (`chatDraftOf`),
  `src/shared/chat.ts`, `src/client/components/chat/ChatMessages.tsx` and
  `src/server/chat/ChatSessionManager.ts`. Mutant: SFW4 diagnostic dropped
  killed. Tests (10): `checklist-evidence.md`, section 4.4.
- 5.1: `2b9c120a`: `src/server/chat/modelsList.ts`. Mutant: MA2 (follow
  redirects) killed. Tests (7): `checklist-evidence.md`, section 5.1.
- 5.2: `src/server/chat/modelsList.ts` (`2b9c120a`; the malformed-list
  refusal in `f2d2f308`). Mutants: MA7 (cache keyed by provider id) and SFW5
  key without generation killed. Tests (4): `checklist-evidence.md`, section
  5.2.
- 5.3: `profileOptionLabel` in
  `src/client/components/providerSetup/ProviderSetupSection.tsx` and the
  `absent` set of `src/client/components/chat/useClaudeProfiles.ts`
  (`2b9c120a`). Mutant: MA4 raw startup label. It is killed by MA1, which is
  composed through the cache (note-4a2a1f88). Tests (6):
  `checklist-evidence.md`, section 5.3.
- 6.1: `bun run check --full-properties` passed on `c75f4b0b` (record
  `4fe440e11b42`, full case profile). It runs the profile catalog, creation
  gate, availability probe, limit predicate, runtime projection and New
  Session dialog suites. Preserved tests adjusted in `2b9c120a`:
  `newSessionAgentLabel.test.tsx` (UI1 asserts both requests),
  `newSessionModal.test.tsx` and `catalogMemo.test.ts`. One e2e selector
  changed: `tests/e2e/chat-profiles.spec.ts` in `5192da26` finds the
  rejected file in `dialog.getByRole('alert')` instead of `status`
  (note-63bfb0de). `tests/e2e/new-session-defaults.spec.ts` is untouched.
  Both specs run in CI only (V5); CI run 47388492229 on `bec0be6d` passed
  the main e2e step and the chat fixture e2e step. Tests (3):
  `checklist-evidence.md`, section 6.1.
- 6.2: `docs/claude-session-profiles.md` gains its "Relay setup" section
  (`2b9c120a`; wording extended in `f2d2f308` and `a17bc482`), and
  `docs/architecture/chat.md` its "Relay setup (`relay-setup-flow`)" bullet
  (`2b9c120a`). The two recovery rows (V7) are in `docs/recovery-matrix.md`.
  Reviewed against the deltas by the counted rounds: F1 to F7 of the task's
  ledger are resolved. No test applies.
- 6.3: The published r5 verification and its limits: `verification.md`,
  section Published r5 verification. Recorded under the commit's Bun pin,
  1.4.5, not the 1.4.3 this item's text names. Design V4's exit 0 is met by
  the V4 disposition recorded there. No test applies.
- 6.4: Synced and archived in one commit by task-7ce811c6: 14 ADDED
  requirements with 43 scenarios appended verbatim to `provider-setup` (new
  main spec), `claude-session-profiles` and `profile-limit-handling`; this
  folder moved to `openspec/changes/archive/2026-12-05-relay-setup-flow`.
  Before the commit, on the working tree: `openspec validate <capability>
  --type spec --strict` passes for the three capabilities under openspec
  1.13.2, and the spec coverage guard passes (`verification.md`, section
  Archive verification). Tests (1): `checklist-evidence.md`, section 6.4.
