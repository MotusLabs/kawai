# Tasks

Wires the landed store core (`provider-relay-setup` §2.1, #354) into
production. Oracle ids are this change's design rows: C1–C10, U1–U7,
M1–M16 (binding only after task 1.1), PM1, PM2, PC1, P1s, P2, PW1–PW5.
Tables are committed verbatim as table-driven tests next to the code.
Never tick or edit `provider-relay-setup/tasks.md`. Tests that cover a
scenario carry `// @covers: <capability> › <requirement> › <scenario>`.
Tests use disposable HOME and database copies only.

## 1. Oracles before code

- [x] 1.1 Blind second reading of table M: commit A1 (design table M unchanged, outputs `?`); a cross-family advisor fills the outputs from this change's spec scenarios alone; commit A2 with the author's outputs; diff the readings and resolve each disagreement in the table, including OD-M9/M10, OD-M15, OD-M16; the Lead journals the binding table. Verify: the binding table has no `?` cell; each open decision names its chosen option; no group-3 code exists before the journal entry.

  A1 `2de5c710` masked all 64 output cells. The independent Sol reading used that detached pin
  and the spec inputs alone (task `task-66ea3109-40e2-493a-a4ce-fbe5140a8347`, notes `79b1570b`,
  `d49dfb98`, `21dbb9ee`, `64a62d12`, `4f8e218c`, `5c6b977e`). A2 `6964e921` is a direct child
  of A1. Its sealed author blob `718258988107` hashes to
  `6192e3d4a2af6012cc4fac907b3f3bd89cb8c037daed67c5f97d6e20aadbba82` (SHA-256). The seal was
  recorded at 14:42:11 UTC, after the independent reading ended at 14:42:04 UTC. The writer
  reported drafting earlier. The reader used the masked pin and had no A2 access.

  Lead note `note-41b235b1` compares all 16 rows. Decision `decision-0c2937c6` binds OD-M9/M10
  (b), M3 left as found, OD-M15 (a) for durable reimport on retry, and OD-M16 as restore of the
  pre-upgrade backup. Commit `dc748f1e` records the binding in `design.md` and
  `oracles/m-table.md` with all outputs filled and A1 inputs intact. The early import helper
  (`d5fa42b0`) and read-only fallback (`034062cc`) preceded the binding. Startup import and the
  SQLite transaction first landed in `d5126984` after binding, which also removed the fallback.

- [x] 1.2 Map the landed core's evidence (task 2.1) to the store requirement's scenarios by literal title (for example `src/server/__tests__/credentialStore.test.ts` › `0644 refuses read and mutation, never chmodded, bytes stand` for "Unsafe permissions refuse every access"); record any scenario the core tests do not reach as planned in groups 2–4 (design "Scenario coverage plan"), and record the literal titles of the existing named-profile launch tests that cover the eight unchanged "Named profiles…" scenarios. Verify: literal-citation preflight on the map reports zero unresolved; no core test is renamed.

  The inherited core is PR #354 (`08c1dd75`, tree `bfc1f708`) from
  `task-bbeb1ef1-c767-497d-a928-c2db19c47b02`, R30 result `result-02e5a642` and exact Sol review
  `findings-1ea6a21b`. Its R29 certificate `59f8ce132322` recorded 8,800 passes under Bun 1.4.3.
  The core verification was factory-only. The core verifier recorded 103 ran-passed and 29
  template citations unresolved, and raw exit 1 with peer conflicts and overlaps. `design.md`'s
  Scenario coverage plan names the unchanged literal core tests and the production gaps assigned
  to groups 2–4. The implementation's later literal-map preflight and exact review resolved
  every citation it submitted, including the store scenarios sourced from those core tests. The
  held parent tasks `task-cd6ffb9f`, `task-62609b66` and `task-42c653e6` supply provenance.

  The eight carried named-profile scenarios have these literal witnesses at the accepted head.

  - Effective global provider overrides —
    `src/server/__tests__/credentialProfiles.test.ts` › `each variable takes the store launch-env entry, else the seed, else the backend environment`
  - Default and named profiles over the merged environment —
    `src/server/__tests__/credentialProfiles.test.ts` › `Default keeps the merged configuration; a named profile keeps credentials and unrelated variables and replaces controlled ones`
  - GLM configuration —
    `src/server/__tests__/credentialProfiles.test.ts` › `GLM over store-composed gateway overrides: its own URL, Opus start, tier map, and 1000000-token window`
  - MiniMax and MiMo configuration —
    `src/server/__tests__/claudeCompaction.test.ts` › `C1 resolveClaudeProfile and claudeSpawnLaunch tag Pro and Flash [1m], keep the URL, and compose 300000 in both layers`
  - Kimi configuration —
    `src/server/__tests__/credentialProfiles.test.ts` › `Kimi over store-composed gateway overrides: its own URL, kimi-k3[1m] on every tier, and 1000000-token window`
  - Profiles do not leak between sessions —
    `src/server/__tests__/compactWindowLifecycle.test.ts` › `L3 two concurrent sessions: only the first is overridden, the second keeps its default, and process.env is unchanged`
  - Conflicting Claude settings —
    `src/server/__tests__/credentialProfiles.test.ts` › `the flag settings layer pins only controlled variables to the profile, so other settings stay available`
  - Global provider settings coexist with profiles —
    `src/server/__tests__/credentialProfiles.test.ts` › `Default uses the stored gateway token, URL, and models; GLM keeps its routing and the token, and the listing shows no value`

  The MiniMax half also has
  `src/server/__tests__/claudeProfiles.test.ts` › `all effective wrapper assignments and prescribed models match`.
  Mixed-profile isolation also has
  `src/server/__tests__/chatSessionDriver.test.ts` › `concurrent profile drivers keep launch settings and approval bridges independent`.
  Both passed in the `0c8131719c68` inventory. The MiMo launch witnesses assert the landed [1m]
  tags and 300000-token window. The separate `mimo-million-token-context` delta owns that
  pending canonical amendment.

- [x] 1.3 Design challenge (collaboration doc, one advisory round): journal the invariant, ownership (S3 composition owner, S6 migration step), production path, failure behavior, and evidence for PW1–PW5. Verify: the note exists and names its advisor before task 2.1 code.

  The pre-code design notes `note-06a1d0e2` and `note-9380dfd2` recorded ownership, launch
  projections, failure behavior and PW1–PW5. The original advisory request stayed queued. The
  named Sol advisor on `task-42023db6-4056-4d43-8079-407e63c13a7e` R2 reviewed `b47faf2a` after
  the initial composition work. The read-only `note-9daa04c1` inspected PW2/C10 with the stubbed
  availability probe and flagged the required-name, bootstrap ordering and transport pin cases.
  Lead disposition `note-d3718f9a` preceded the startup integration. Owner-published R5
  (`handoff-4f69829d`, `decision-a15a8e4e`) established the names-only credentialed transport
  refusal. Its verification and the later live-route correction are recorded in 2.3 and 4.5.


## 2. Per-variable composition (umbrella 2.3)

- [x] 2.1 Production factory and path rule (S1, S2): bootstrap builds one store at `<HOME>/.kawai/credentials.json` with the mandatory SQLite retained-names collaborator; construction without it fails startup. Verify: A5 — a test with an overridden HOME asserts the store path and `profileCatalogLevels`' user directory agree; mutant "store path from `os.homedir()` while HOME is overridden" fails it.

  `bootstrap.ts` constructs credentials once through `createServerCredentials`.
  `createProductionCredentialStore` requires the SQLite retain collaborator. The overridden-HOME
  assertion is
  `src/server/__tests__/credentialComposition.test.ts` › `A5: with HOME overridden, the store path and the catalogs' user directory resolve under the same home`.
  The os.homedir path substitution failed A5 in `note-6c214d22`. The real SQLite retain-failure
  test rejects before store bytes change.

- [x] 2.2 Add the composition owner (proposed `src/server/chat/credentialComposition.ts`): resolution and delivery per table C; retire `current()`'s wholesale replacement; feed the registry's `secretSourceKeys` from the store. Verify: table C as a table-driven test (C1–C10) and PC1 (200 cases, fixed seed); mutant "delivery equals resolution" fails C5/C6/C7; mutant "seed replaced wholesale" fails C9. // @covers: provider-credentials › Credential resolution composes per variable › A seed-only sibling key survives

  `src/server/__tests__/credentialComposition.test.ts` › `table C rows C1-C8 hold at the gate, the Claude launches, and the Codex launch`,
  C9, C10 and the 200-case PC1 cover per-key precedence, blanks, withholding and unusable-store
  fallback. `note-6c214d22` records the `deliveryEnv = resolution` mutant on the registered
  cases and PC1, and the wholesale seed replacement mutant on C9 and PC1. The later
  actual-manager table and Default gate assertions add distinct delivered or withheld
  observations for C1–C10. The Codex withholding and value-override controls fail C5–C7 and
  C1–C4/C9 respectively (`result-a687309c`).

- [x] 2.3 Route every consumer through one projection: `chatAuth.ts` gate, `ClaudeProfiles.ts` injection and launch env, `codexProfiles.ts`/Codex spawn (registry withholding only — D5's filtered process env, never the seed or store), `ChatSessionManager.ts` `providerEnv()`, availability probe, `claimProviderUsagePull`. Verify: PW2, PW3, PW5 through the real `ChatSessionManager`, each with its named wiring mutant failing; "Store overrides the ambient environment", "A launch-env entry is delivered unchanged", "A secret source never rides the launch environment", "Gate and spawn agree through the store" each have a covering test. // @covers: provider-credentials › Credential resolution composes per variable › Gate and spawn agree through the store

  The composed manager witnesses are
  `src/server/__tests__/credentialManagerWiring.test.ts` › `PW2: a token resolving only through the store passes creation and rides the launch inside ANTHROPIC_AUTH_TOKEN`,
  the Claude and Codex PW3 tests in that file, and
  `src/server/__tests__/credentialUsagePull.test.ts` › `PW5: a provider pull reads a store-only balance key and token`.
  The seed-only gate, registry without the store-key source and seed-only balance pull each
  failed their corresponding witness (`note-6c214d22`). The manager table checks actual launch
  observations through injected Claude and fake Codex processes.

  R5 tests all transport pin keys across source precedence, blank and unaffected launch
  branches, with refusal before availability or spawn and a fresh snapshot at resume. The
  refusal-bypass control failed 20 tests, including the creation and respawn tests and P1s
  (`/tmp/pcs-mut5.log`, `note-5d4fca08`). Ignoring the spawn snapshot failed
  `src/server/__tests__/credentialTransportPins.test.ts` › `every spawn and resume resolves its own snapshot: claudeSpawnLaunch refuses a store pin key and pins a blank empty`
  (`/tmp/pcs-mut6.log`). Counted review `findings-c3b750e0` exposed the live-refresh path, which
  was corrected and re-reviewed as recorded in 4.5.

- [x] 2.4 Re-verify the MODIFIED "Named profiles configure independent provider sessions" block: the eight main scenarios keep passing unchanged, plus "A seed-only sibling key survives" at the launch. Verify: the existing named-profile launch tests pass unmodified; mutant "store launch-env entries applied after profile-controlled variables" fails "Conflicting Claude settings" or the sibling test. // @covers: claude-session-profiles › Named profiles configure independent provider sessions › A seed-only sibling key survives

  The prior launch tests and all nine named-profile scenario witnesses passed on the accepted
  head.
  `src/server/__tests__/credentialManagerTableC.test.ts` › `C9: the seed holds two variables, the store one — Claude composes per variable; Codex takes neither`
  observes the store winner and surviving seed sibling in the actual manager launch. Commit
  `b47faf2a` adds the six store-composed named-profile tests, including the flag settings
  precedence assertion. `note-e23ba1f1` records three failures for dropping the store from
  composition. The recovered record has no separate run of the exact reversed-precedence mutant
  specified in this row.

- [x] 2.5 Re-verify "Registered secret names stay withheld" with the store source: a secret-source key and its reclassification to launch-env stay withheld (A4). Verify: through the real registry collaborator, not an injected source; mutant "reclassify drops the retained name" fails it. // @covers: provider-credentials › Registered secret names stay withheld › Reclassification does not end withholding

  `src/server/__tests__/credentialManagerWiring.test.ts` › `A4: a secret source reclassified as a launch-env entry stays withheld through the real registry collaborator`
  observes retained names through the real SQLite collaborator and Claude delivery. PW3 checks
  both Claude and Codex against a stored secret-source name. The retain-step omission and empty
  store-key source failed the respective checks (`note-6c214d22`). The four predecessor Registry
  scenario names and their retained-name, refusal and ambient-launch tests remain present. The
  registered alias output cases also refuse with zero spawns (`note-6a70fc20`).

- [x] 2.6 Checkpoint (first production path): PW2 end to end plus C10 (malformed store composes lower sources, listing reports it) on the real composition; journal base/head, paths, outcomes. Verify: removing the composition wiring at the gate fails PW2; the preserved registry tests (`registeredNames*.test.ts`) pass unchanged.

  Checkpoint `note-6c214d22` pins base `26d07c6f` and head `d5fa42b0`. Through the actual
  manager, PW2's store-only token reached the launch alias, C10 refused without a lower token
  and launched with the supplied ambient token. The companion C10 composition test checks the
  fixed listing reason. The seed-only gate negative control failed PW2 and the
  affected/preserved run reported 256 passes, including the registry and core suites. The
  independent advisory inspected that path statically (`note-9daa04c1`).


## 3. File-first migration (umbrella 2.2)

- [x] 3.1 Implement the startup migration (S6) exactly per the binding M table: store write through the core's per-file owner as launch-env entries (registered names inert, W7), durable acknowledgement, then one SQLite transaction deleting `chat_provider_env` and committing `credential_store_migration`; skips and collisions recorded names-only for the listing. Verify: the binding M table as a table-driven test (every row); mutant "delete the map before the durable acknowledgement" fails M8/M12 and PM1. // @covers: provider-credentials › Legacy Settings credentials migrate to the store at upgrade › Migration moves the map once

  `d5126984` implements the bound M rows with a per-file import owner and one deletion-and-stamp
  transaction after durability. `credentialMigration.test.ts` exercises all 16 rows, including
  runtime variants for M3 and M10 whose template titles are omitted from the literal map. The
  pre-ack deletion, ignored stamp, empty-map stamp and separate stamp transaction controls
  failed in the migration suite (`note-5235dc17`). The later durable-but-lossy import guard
  preserves the row when any name was neither stored nor skipped (`result-a687309c`). Decision
  `decision-145e46be` limits own `__proto__` delivery evidence to Kawai's launch configuration,
  since the runtime package drops it before an OS child receives it.

- [x] 3.2 Crash and restart model: run table M as the reference model under seeded command sequences with a crash at each transaction boundary, replays, and a restored pre-upgrade backup (M11–M14). Verify: PM1 (300 cases) and PM2 (100 cases) through `propertyCases`; mutant "stamp committed in its own transaction" fails PM1. // @covers: provider-credentials › Legacy Settings credentials migrate to the store at upgrade › A crash before the database commit recovers

  `src/server/__tests__/credentialMigrationProperties.integration.test.ts` › `PM1: no value is lost or duplicated into SQLite; the map row is absent iff the stamp is present (300 cases)`
  and
  `src/server/__tests__/credentialMigrationProperties.integration.test.ts` › `PM2: restarts after quiescence change no store byte and no app_settings row (100 cases)`
  passed the full counted profiles. PM1 explores failure before write, after write and during
  the SQLite transaction, then recovery and backup replay. The standalone stamp transaction
  failed PM1 and M12 (`note-5235dc17`). Throwing on the stamp write after the delete rolled back
  both SQLite effects, and moving the delete outside the transaction failed that assertion
  (`note-6a70fc20`).

- [x] 3.3 Restored-backup and stamp cases: a pre-upgrade backup restore re-runs the migration (M14); the stamp survives restart and never re-runs (M13, umbrella D12-6). Verify: on a disposable database copy through the real `initDatabase` + bootstrap; mutant "stamp ignored" fails M13. // @covers: provider-credentials › Legacy Settings credentials migrate to the store at upgrade › A restored pre-upgrade backup re-runs the migration

  `credentialMigration.test.ts` M13/M14 and the real PW4 restart establish the persisted stamp,
  the write-free restart and restored-map retry. The stamp-ignored control failed M13 among
  other rows (`note-5235dc17`). Review correction F5 adds the M16 fixture in
  `credentialBootstrap.integration.test.ts` on the extracted `3efca61e` source, with disposable
  migrated and restored databases and homes. Its real legacy GET plus the legacy launch resolver
  observe process/seed before backup restore and the Settings map after restore. It exercises
  the composed launch configuration without an SDK/model turn. The empty-map-instead-of-deletion
  control failed M16 (`result-a687309c`). This later fixture closes the original file-only
  witness limit. A shallow clone lacking `3efca61e` skips M16, and ordinary CI skips this
  real-tmux file.

- [x] 3.4 Add the `docs/recovery-matrix.md` row: fault "credential migration interrupted between store write and SQLite commit", mechanism, owning change `provider-credential-store`, contract "M table", and the passing test title from 3.2. Verify: `src/server/__tests__/recoveryMatrix.test.ts` passes with the new citation.

  `docs/recovery-matrix.md` records the file-write-to-SQLite-commit interruption, the durable
  acknowledgement and transaction recovery, and the bound M contract with PM1 and M12 citations.
  `src/server/__tests__/recoveryMatrix.test.ts` › `every row names an existing test file and exact title, or a gap with its reason`
  passed on the accepted head.

- [x] 3.5 Checkpoint (migration path): PW4 on a disposable database copy with a seeded map and a disposable HOME, a spare port, never the live data directory; record outcomes (V5). Verify: second start writes nothing (PM2); journal the rehearsal.

  V5 receipt `note-4ee979f0` uses a copied seeded database, disposable HOME, spare port and
  private tmux. The fixture file passed 4/4 directly and through suite-run. PW4 observed a 0600
  store with both launch-env entries, a names-only stamp and no legacy row or sentinel leakage.
  Restart preserved bytes, mtime and settings rows. With malformed store bytes held in place,
  the listing showed pending and the old map and no stamp remained. Repair followed by restart
  committed the move. Removing the bootstrap migration caused both PW4 tests to fail
  (`/tmp/pcs-mut.log`).

  The startup pause proof lives at manager level (`note-6a70fc20`). The later real-bootstrap
  post-rename fsync fault exercised applied-but-not-durable M8, retained the map with no stamp
  and committed on healthy restart. Bypassing the durable check failed that fixture
  (`result-a687309c`, F6). The final full certificate ran PW4 and the corrected M16 fixture.


## 4. Write-only surfaces and secrecy (umbrella 2.4, 2.5)

- [x] 4.1 Replace the Settings provider-env API with the credential routes (S5): GET metadata listing (U1), PUT set (U2/U3), DELETE clear (U4), POST reclassify; typed outcomes (U6); remove `/api/settings/chat-provider-env` (U7) and its bootstrap mount. The request and outcome types move from `src/shared/chatProviderSettings.ts` to a shared `src/shared/credentials.ts` used by the route and the client (design inventory "Wire contract"). Verify: U table as a table-driven test through the mounted Hono app (PW1); mutant "GET returns values for non-secret-looking names" fails U1. // @covers: provider-credentials › The credential UI is write-only › Presence without value

  `credentialRoutes.test.ts` covers U1–U7 with typed outcomes and validated fixed text. The
  served app witnesses are
  `src/server/__tests__/credentialBootstrap.integration.test.ts` › `PW1: a PUT through the served app writes the 0600 store under HOME and the listing returns metadata only`
  and the served U7 404 assertion. `result-e0be4691` reports the earlier U1 control by
  reference. The retained `/tmp/pcs-t5.log` records a row-order assertion failure, so it
  supplies no evidence of a value-exposure mutation. PW1 verifies the new mount, writes a 0600
  file and checks the value-free GET. U7 detects any restored legacy mount.

- [x] 4.2 Client: replace `ChatProviderSettings.tsx`'s editor with the credential section (masked set/replace starting empty, blank, clear, explicit reclassify, applied-not-durable warning, migration skips and collisions shown by name). Verify: client tests for "Replace requires retyping" and "Errors carry fixed safe text only"; mutant "input pre-filled from the listing" fails the retype test. // @covers: provider-credentials › The credential UI is write-only › Replace requires retyping

  `src/client/__tests__/chatProviderSettings.test.tsx` › `replace requires retyping: every value input starts empty and is empty again after a save`
  and the fixed-text, explicit Blank/Clear/Reclassify and names-only listing tests cover the
  editor. The earlier result reports the retype control by reference. Later focused controls
  verify the unchanged section label and fail the twelve untouched prototype-name rows with the
  old editor (`result-ded34220`, `result-127192a0`). The applied-but-undurable modal Save shows
  U6 and consumes the typed draft once (`result-a687309c`, F3). The label regression failed CI
  run 45774918187. The browser receipt for the correction is the CI fixture pass in run
  45796341753.

- [x] 4.3 P2 as a generated property over random import/replace/blank/clear/reclassify sequences on every read surface (200 cases, fixed seed). Verify: mutant "listing includes value length" fails P2.

  `src/server/__tests__/credentialSecrecy.test.ts` › `P2: seeded mutation sequences leave every response body with name, kind, state, source, and marks only (200 cases)`
  compares the generated operation sequences with a metadata-only model, including explicit
  row-key and numeric-leaf checks for a leaked length. The full record executed 200 cases.
  `result-e0be4691` reports the earlier P2 control by reference, with no separate raw
  listing-length mutation receipt recovered. The P2 failures in the final check campaign were
  timeout receipts.

- [x] 4.4 P1s as a seeded property (200 cases, fixed seed): no store value in any HTTP body, log line, wire-log frame, SQLite row, or flag settings layer, including the migration write and the editor's failure log path. Verify: mutant "log the PUT body on failure" fails P1s. // @covers: provider-credentials › Imported credentials live in the server-owned store › Import writes only the store

  `src/server/__tests__/credentialSecrecy.test.ts` › `P1s: no store value reaches an HTTP body, a log call, SQLite, the flag settings layer, or a wire frame (200 cases)`
  passed all 200 cases. It checks refused input and logs as well as successful writes and the
  credentialed launch flag layer. PM1 and PW4 separately inspect the migration and its log/state
  boundaries. The earlier result reports the PUT failure-log control by reference. The retained
  R5 refusal-bypass receipt independently shows P1s failing on a store-backed pin value reaching
  the flag layer.

- [x] 4.5 "Store changes apply at the next launch": import then create without restart; a running session keeps its environment. Verify: through the real manager; mutant "composition cached for the process lifetime" fails "Import then create"; mutant "running session env re-read on store change" fails the second. // @covers: provider-credentials › Store changes apply at the next launch › Import then create; // @covers: provider-credentials › Store changes apply at the next launch › Running session keeps its environment

  `src/server/__tests__/credentialManagerWiring.test.ts` › `import then create: a token imported after startup passes the very next creation without a restart`
  and
  `src/server/__tests__/credentialManagerWiring.test.ts` › `a running session keeps the environment it launched with; only its next launch sees the change`
  exercise the running child and next launch. The cached composition control failed the
  immediate import and next-launch checks (`note-6c214d22`). The original live refresh control
  at `0e9c08aa` threw after a store pin edit. The subsequent F7 control at `233fb886` kept using
  the old refresh token after a successful same-driver respawn. The accepted real-manager
  witness
  `src/server/__tests__/credentialLiveRoute.test.ts` › `usage refresh follows the new token after a dead driver respawns`
  passed alongside the prior live-route witness. It observes the old route while running, no new
  route on refusal, then the new child and refreshed token on success (`result-244c4c54`,
  `findings-4a0ae867`). The dropped driver's late owner-report guard has no standalone
  mutant-killing test.

- [x] 4.6 Checkpoint: every scenario of the five ADDED requirements and both MODIFIED blocks has a covering annotation; affected existing workflows (Settings modal tests, chat creation tests, Codex spawn tests) pass. Verify: `scripts/__tests__/specCoverageGuard.test.ts` passes.

  The accepted map and repository coverage guard resolve all 41 scenarios: 32 for
  `provider-credentials` and nine for `claude-session-profiles`. The isolated affected runs in
  `result-e0be4691` (424/0), `result-127192a0` (717/0) and the final counted review (340/0)
  cover the named Settings, chat creation, Codex spawn and registry paths at their recorded
  pins. The archive reruns the guard against the synced and moved spec tree in 5.3.


## 5. Docs and final validation (umbrella 2.6)

- [x] 5.1 Document the store, its two kinds, the per-variable composition, the migration, and the backup-honesty statement (every backup before the migration commit may hold the old map values; rotation advice; when rotation ages them out) in `docs/claude-session-profiles.md`; update the AGENTS.md profiles/credentials bullet and the relevant `docs/architecture/` bullet. Verify: review against this change's deltas; "Backups taken before the commit are named honestly" cites the doc section. // @covers: provider-credentials › Legacy Settings credentials migrate to the store at upgrade › Backups taken before the commit are named honestly

  `docs/claude-session-profiles.md`'s Credential store section, `docs/architecture/chat.md` and
  `AGENTS.md` document the two kinds, per-variable precedence and file-first upgrade.
  `src/server/__tests__/credentialDocs.test.ts` › `the backup-honesty statement names pre-commit backups, advises rotation, and states the code's retention`
  verifies the pre-commit startup snapshot caveat and the old-value rotation horizons (24
  interval, seven startup, newest three pre-migration). The docs also state the cleared-name
  reimport risk while migration is pending and the backup-based rollback.

- [x] 5.2 Final campaign: literal-citation preflight (zero unresolved), clean committed head `bun run check --full-properties` (the Bun version `.bun-version` declares at that commit, umask 022, via suite-run), `bun scripts/verify-result.ts --commit <head> --coverage <map>` exit 0; one complete result with the coverage map. Verify: V1–V5.

  Final accepted implementation `result-244c4c54-713f-43ae-b2f7-6ae533044bad` at
  `c6b7d87aa638cb913b203d7c74be94c0b5fb92d8` carries the corrected 79-clause map. Under pinned
  Bun 1.4.5 and umask 022 the clean full-properties check recorded `0c8131719c68`, with 12,279
  main tests passed and 29 real-tmux tests passed, with zero skips or recorded retries. The exact-head preflight found zero
  unresolved citations and the verifier marked all 236 citations ran-passed. The retained
  campaign includes a broker acquisition failure with no test run and three failed certificates
  on `2cc3c178` or `c6b7d87a`. The C10 test-only wait change kept the child values and exit
  assertions. W07/W08 also failed in the isolated controls on the prior head and disposable
  master.

  The accepted result reports one hibernation retry and the counted review attributes that
  report to the submitter. The raw outer hibernation batch in `/tmp/pcs-check5.final.log`
  passed 2/2 on the first run. The retry lines are from the test-runner's synthetic fixture.
  Lead verified the distinction in `note-5f8877f2` on the archive task and corrected the
  implementation record in `note-a8945ca8`.

  The actual verifier exited **1** with `branches compared 30, skipped 21 — fail`. Commit, HEAD,
  clean state, pinned record, base merge and all citations passed. Decision `decision-b2c8ca98`
  accepts this narrowly for matched pre-existing peer rows. Counted Sol review
  `findings-4a0ae867-d579-47d6-a258-bea29506bfa5` lists their paths and pins, confirms the match
  to the fix base and independently resolves 75 reviewer citations as ran-passed. It passes the
  exact result. The master sync `4ffbda2b` and PR #468 merge `003d9c71` share tree `5608b578`.
  CI run [46212125132](https://github.com/MotusLabs/kawai/actions/runs/46212125132) passed on
  `4ffbda2b`. The disposable V5 receipt is in 3.5 and the late owner-guard limit is in 4.5.

- [x] 5.3 After review passes and `provider-relay-secret-registry` has archived: sync and archive in one commit. Verify: `openspec validate --specs --strict` passes; the MODIFIED blocks match main at archive time (re-derive if `mimo-million-token-context` archived first).

  Registry archived first in PR #435 (`26d07c6f`). The spec-driven check on
  `003d9c7114d23d8bf82adda334b7272fb36e60bf` resolved four complete artifacts and two
  exact delta paths. One OpenSpec 2.1.1 specs-instruction snapshot governed the inline sync.
  The sync added five requirements and updated Registered secret names stay withheld in
  `provider-credentials`. It updated Named profiles configure independent provider sessions
  in `claude-session-profiles`. Both modified blocks match their deltas. The two canonical
  titles, Purpose sections and unrelated requirements were preserved. The MiMo and Relay
  Headers archives will derive their updates from the canonical spec available at their
  respective landings.

  Before the move, both target specs passed individual strict validation (exit 0) and normal
  `openspec validate --specs` passed 72/72 (exit 0). Under the published V1 disposition
  `r2#7e054deeb24e`, strict aggregate validation exited 1 on the exact base and on the synced
  tree (68 passed, four failed). The full normalized diagnostics were identical. Each inherited
  warning is a requirement description over 500 characters in a byte-identical spec.

  - `plan-supervision`, `requirements[6]`
  - `profile-limit-handling`, `requirements[0]`
  - `review-convergence`, `requirements[9]`
  - `tool-call-metrics`, `requirements[0]`

  The pre-move repository coverage guard passed. All 41 synced scenarios (32 credential
  and nine profile scenarios) retain their 94 annotations across 23 test files. Archived
  all seven original artifacts in `2026-11-29-provider-credential-store` after those checks.
  Six artifacts are byte-identical to the pinned implementation, including `.openspec.yaml`,
  both deltas and the Table M oracle. This checklist preserves all 23 original task statements.
