# Tasks

One change, six ordered groups, one serialized writer (design "Execution
checkpoints"). A group starts only after the previous group's checkpoint is
recorded. Every Verify bullet cites oracle ids from design.md "Acceptance
oracles" and names the mutant it must kill; each table is committed
verbatim as a table-driven test with the code it covers; a test covering a
spec scenario names it with `// @covers`. Every test and rehearsal uses
temp or disposable homes, a private tmux socket, and fixture service
directories: never the owner's live data, tmux server, or units. Never run
`bun run test:e2e`; e2e runs only through the private CI fixture path
(a fixture-gated spec listed by `scripts/e2e-fixture-specs.ts`, run by the
CI fixture step or in a disposable checkout with its own database and a
spare port using CI's fixture setup). The old-to-new task map is in
design.md "Source task map".

## 1. Env aliases

- [x] 1.1 Add `src/server/env.ts` with `readEnv(name)`. It prefers `KAWAI_<name>`, falls back to `AGENTBOARD_<name>` when the new name is unset or empty, warns once per legacy name per process naming both names, and never logs the value. Verify: `src/server/__tests__/env.test.ts` runs table E1–E8 verbatim and property PE (seed `0x4b415731`, 200 cases); kills the mutants "warn on every read" (E8), "KAWAI empty string treated as set" (E6), and "value interpolated into the warning" (PE).
- [x] 1.2 Replace every `process.env.AGENTBOARD_*` read in `src/server/config.ts` (lines 16–226 at f52963d0) with `readEnv`. Rename the log prefixes to `[kawai]`. Update `src/server/__tests__/config.test.ts` to `KAWAI_*` names, and add one legacy-name case per kind of setting (numeric, boolean, list). Verify: E1/E2/E4 rows through the real `config.ts` module load; kills the mutant "one config read left on `process.env.AGENTBOARD_`".
- [x] 1.3 Do the same for the remaining readers in the design inventory: `db.ts` (`DB_PATH`), `bootstrap.ts` (`STATIC_DIR`, `CHAT_ENV`), `chat/chatProviderEnv.ts`, `routes/chatProviderEnv.ts`, and `chat/codexProfiles.ts` (`CHAT_ENV`), `chat/developmentFixture.ts` (`CHAT_FIXTURE`, `CHAT_FIXTURE_HOLD_MS`), `ws/socketHandlers.ts` (`WS_DEFLATE`), `SessionManager.ts`, `displayName.ts`, `routes/settings.ts` (`PREFER_WINDOW_NAME`), `routes/serverInfo.ts` (`PROJECT_DIR`), `terminal/PtyTerminalProxy.ts` (`TMUX_SET_CLIPBOARD`), `terminal/TerminalProxyBase.ts` (`TMUX_SYNC`), `updates/updateRestart.ts` (`SYSTEMD_UNIT`, `LAUNCHD_LABEL` reads only; resolution order is task 5.4), and any other `git grep 'process.env.AGENTBOARD_'` hit under `src/`. Update their tests. Verify: `git grep -n 'process.env.AGENTBOARD_' -- src ':!**/__tests__/**'` lists only `src/server/env.ts`; the terminal-streaming scenarios "Compression off by default", "Compression enabled explicitly", "Yield pause configuration", and the chat-sessions and claude-session-profiles scenarios naming `KAWAI_CHAT_ENV` pass under the new names (E1, E2); kills the mutant "`socketHandlers.ts` still reads the legacy name directly" (E4 with `KAWAI_WS_DEFLATE=true` and `AGENTBOARD_WS_DEFLATE=false`).
- [x] 1.4 Strip both `KAWAI_STATIC_DIR` and `AGENTBOARD_STATIC_DIR` in `tmuxEnv.ts`, and make the `SessionManager.ts` tmux-daemon fingerprint repair recognize either name. Rename the child-process variable in `routes/paste.ts` to `KAWAI_PASTE_IMAGE_MAX_BYTES` on both the setter and the Swift reader. Verify: E9/E10 rows in the `tmuxEnv` and `sessionManager` tests, one case per legacy name; kills the mutants "stripper drops only the new name" and "child env carries the legacy name".
- [x] 1.5 Update the client text that names variables: `ChatProviderSettings.tsx` and `shared/chatProviderSettings.ts` (`KAWAI_CHAT_ENV`), `Terminal.tsx` (`KAWAI_PREFER_WINDOW_NAME`), and `App.tsx`, `SettingsModal.tsx`, `settingsStore.ts`, `settingsPresets.ts` (`KAWAI_PROJECT_DIR`). Verify: component and store tests assert the new text; kills the mutant "legacy name left in `SettingsModal.tsx` help text".
- [x] 1.6 Rename the harness and CI env: `.github/workflows/ci.yml` (fixture step `KAWAI_CHAT_FIXTURE=1`), `local-runner-test.yml`, `playwright.config.ts` (`KAWAI_DB_PATH`, `KAWAI_STATIC_DIR`, `KAWAI_TMUX_PID_FILE`, the `kawai-e2e-` session prefix, temp `kawai.db`/`kawai.log`), `scripts/test-preload.ts` (`KAWAI_DB_PATH`, temp `kawai.db`/`kawai.log`), `scripts/e2e-fixture-specs.ts` `FIXTURE_VAR` and `scripts/__tests__/e2eFixtureSpecs.test.ts`, and `tests/e2e/*` plus `tests/e2e/support/*` (`KAWAI_CHAT_FIXTURE`, `KAWAI_DB_PATH`, `KAWAI_STATIC_DIR`, `KAWAI_TMUX_PID_FILE`, `KAWAI_REMOTE_HOSTS`). Verify: A2 — the fixture lister's unit test lists the same fixture-gated files as at base under the new variable, and the CI fixture step runs them (private CI path, never `bun run test:e2e`); kills the mutant "lister keeps `AGENTBOARD_CHAT_FIXTURE` while specs gate on `KAWAI_CHAT_FIXTURE`" (the lister refuses with "no spec file has a test Playwright runs only with the fixture on").
- [x] 1.7 Checkpoint (group 1): journal base/head, paths, checks run, and outcomes. Production path: the real `config.ts` load with only `AGENTBOARD_REMOTE_HOSTS=host-a` set reaches the remote poller configuration ("Legacy name still configures the server", E2) and "New name wins over legacy name" (E4) through the real `socketHandlers.ts` composition. Failure path: a secret-shaped `AGENTBOARD_CHAT_ENV` value is absent from captured stderr ("Secrets are not logged", PE). Run in a quiet window after the dev-checks archives (design "Dependencies and serialization").

## 2. Client storage keys

- [x] 2.1 Add `src/client/utils/legacyStorage.ts` (`migrateStorageKey`) and call it for settings, theme, workspace, and session before the stores hydrate (imported first from the client entry). Rename the persist keys to `kawai-*` (`sessionStore.ts:9`, `settingsStore.ts:293`, `themeStore.ts:22`, `workspaceStore.ts:110`) and the `[agentboard:settings]` log prefixes to `[kawai:settings]`. The copy writes and reads back through persistent `localStorage`, never `storage.ts`'s safe wrappers, and removes the legacy key only after the read-back matches (design Decision 7); on a failed or unconfirmed write, or when the existing new value is not a usable persist value (K3a), no key is removed and, for that load, the four stores' persist storage reads the legacy bytes. Verify: table K1–K6, K3a, K8, K9 verbatim in `src/client/__tests__/legacyStorage.test.ts` over a fake `localStorage` whose `setItem` can throw `QuotaExceededError` while `getItem`/`removeItem` work, covering "Settings survive the upgrade", "New key is never overwritten", and "A failed copy keeps the legacy settings" (K8 plus its reload control: `agentboard-settings` still persistent); kills the mutants "copy overwrites an existing new key" (K3), "legacy key not removed" (K2), and "copy through `safeStorage.setItem` then remove without a persistent read-back" (K8, the reviewer's counterexample).
- [x] 2.2 Checkpoint (group 2): production path — the real client entry with seeded `agentboard-settings` renders with those settings and K7 holds (migration before hydration, asserted through the import order, not a direct call); failure paths — storage throwing on access (K5) loads defaults with no uncaught error, and a quota-failing write (K8) through the real client entry keeps `agentboard-settings` persistent with the settings in effect. Journal base/head and outcomes. Kills the mutant "migration imported after the stores" (K7).

## 3. Data-home migration

- [x] 3.1 Blind second reading before any group-3 code (docs/agent-collaboration.md "Write acceptance as oracles"): commit A1 with the inputs of tables X and H (the explicit rows X1–X4, the default rows H2–H15 including the record × database-presence rows H14 and H15, and the witness controls W1–W13 and H14a) and every output `?`; an advisor from another model family fills the outputs from the runtime-naming spec alone; commit A2 holds the author's outputs; resolve every disagreement in the table; the Lead journals the resolved table as binding. Verify: both commits and the Lead's binding note are cited in the group-3 result.
- [x] 3.2 Add `src/server/dataHome.ts` with a pure `planDataHomeMigration(listing)` using the allowlist and order from design Decision 2 (siblings first, journal then database last). Verify: unit tests — rotated logs renamed, `chat-wire/`, `chat-workers/`, `chat-tasks/`, `chat-images/`, and `backups/` move, each backup under the `agentboard` stem (including `.corrupt` and `.partial`) is renamed to the `kawai` stem while unrecognized backup files keep their names ("Migration backups stay findable", "Owner files are untouched"), `app/`, `bin/`, `launchd.*.log`, and unknown files stay ("Program files stay in place"), existing `~/.kawai` files (team files, `credentials.json`) are never targeted ("Existing Kawai team files are kept"), an existing destination aborts (H7), and the database is the last move; kills the mutants "database planned first" and "`credentials.json` targeted".
- [x] 3.3 Add the in-use guard and the exclusive lock (design Decision 2 step 1, card-c0369dbc). Scan `/proc/*/fd` for links to the legacy database inode on Linux, or run `lsof -t` on macOS, and report "unavailable" when neither works or a `/proc/<pid>/fd` cannot be read. Then take `locking_mode=EXCLUSIVE` plus `BEGIN EXCLUSIVE` on the resolver's own connection, treat `SQLITE_BUSY` as "held", and hold the lock through the last rename. Verify:
  - H4/H5 over an injected probe: another holder skips ("Old instance still running"), our own process is ignored, and an unavailable probe skips.
  - A two-process test in the journal mode `initDatabase` actually uses. A second process opens the legacy database between the guard and the backup and either waits or gets `SQLITE_BUSY`, with no row lost. A process that held the database before the guard is skipped (H4).
  - Kills the mutants "unavailable probe treated as free", "lock dropped", and "lock taken after the backup".
- [x] 3.4 Add the `pre-rename` backup reason to `dbSafety/backupFiles.ts` (always kept by rotation) and take the backup through the lock-holding connection (task 3.3) and the `DatabaseBackups` copy path before any move. Verify: "Backup precedes the move" and "Failed backup stops the migration" (H6) — the backup passes `integrity_check` and is listed by `status()`, a failing copy aborts with nothing moved, and rotation never deletes a `pre-rename` file; kills the mutant "rotation counts `pre-rename` toward its limit".
- [x] 3.5 Implement the memoized `resolveDataHome()`: guard, backup, plan, intent record, then `renameSync` in order, undoing completed moves in reverse when any fails, returning `{ dir, legacy, outcome }`. Verify: rows H2–H11 (H11 reached by a failed directory fsync after the database rename followed by a failed undo) on temp homes with injected `homeDir` — fresh ("Fresh install uses the Kawai home"), already migrated ("Already migrated"), a successful migration whose sessions, tasks, mail, plans, and strategy read back from `kawai.db` ("Existing sessions survive the move", "Background-task outcomes survive the move"), a pre-existing destination kept as it was (H7), a mid-plan failure that restores everything ("Cross-device move fails", H9), and an undo failure ("Undo fails with the database still moved", H10, and the late refusal H11 keeping its `pre-rename` backup and strays); kills the mutants "undo skipped on failure" and "exit instead of legacy serving when the db is back" (H10). The mode is selected first (design Decision 2 "Mode first"): `readEnv('DB_PATH')`, then a database-only trim. Export the read-only passive-home rule `P` for `config.ts` and the Vite TLS consumer (`vite.config.ts:80-84`). Verify also, as planned production-boundary oracles through the real `resolveDataHome` → `config.ts` → `initDatabase` on disposable homes, each asserting its row and an owner-relative state diff (entries outside the permitted Φ ∪ N unchanged, and every changed path inside them):
  - X1 ("Explicit database path is honored"; W3, W6, W13).
  - X2 (W1, the de81 alias, "An explicit path inside the Kawai home is honored"; W1b, its valid-record counterpart; W2, the de81 missing custom target with the legacy db present and no record; W4; W5, "A new explicit database path is created"; W11, the record-path collision).
  - X3 (W8, W9, W12, each with only the reached prefix).
  - X4 (W7).
  - Selection W10 and W10b.
  - H3 as the fresh-default control.
  - Kills the mutants:
    - "recovery's no-create rule applied to an explicit path" (W2, W4);
    - "explicit mode consults or refuses on the record" (W1, W7);
    - "explicit mode runs a default-home step" (W2: a legacy entry moved);
    - "explicit log/pid ignore `P`" (W2: `kawai.log` created);
    - "owner diff exempts nothing for an alias" (W1);
    - "generic `readEnv` trims" (W10b).
- [x] 3.6 Add the startup reconciliation of design Decision 2 step 6 and its `docs/recovery-matrix.md` row (fault "data-home migration interrupted mid-apply"; mechanism "intent record + database-last roll forward/back"; owning change `rename-agentboard-to-kawai`; test cited by literal title). The reconciliation refuses startup for an unparseable record (H14) and for a valid record with neither database present (H15): exit before `initDatabase`, no moves, no database opened or created, and the log names the record, both database paths with presence, and the `pre-rename` backup. Roll forward only on proven placement (H12: recorded identity, legacy database absent, every recorded move at its destination), and refuse early on ambiguous placement (H12a) and on a held or uninspectable legacy database with entries already moved (H13a). H13 takes the guard and lock before the first inverse move. Verify: rows H12–H15, H12a, H13a, and H14a (no override, `kawai.db` present, legacy absent, record unparseable: exit and no `agentboard.db` created) through the real `resolveDataHome` → `initDatabase`, with W5 and H3 as the explicit-mode and fresh-default controls in the same test, the completeness test over the axes of tables X and H (explicit mode × target kind × prior existence × `initDatabase` outcome × the 12 default-home states, plus default mode × the H axes, unreachable alias tuples excluded), and property PH (seed `0x4b415733`, 200 cases) as a model-based test with a crash at each rename and record boundary plus injected record corruption and database deletion, covering "A crash mid-migration recovers at the next start", "Unreadable record with the migrated database present", "Record with neither database present", and "Readable record with both databases present" (H12a, after W1b's explicit start); `src/server/__tests__/recoveryMatrix.test.ts` resolves the new row (its mechanism names the refusal); kills the mutants "roll forward without checking `kawai.db`" (H13), "record removed before the database move" (PH), "unparseable record serves `~/.agentboard`" (H14a, the reviewer's counterexample), and "valid record with no database falls through to a fresh install" (H15).
- [x] 3.7 Defer the logger's file sink (design Decision 2, "Deferred log sink"; `src/server/logger.ts` once contract r2 publishes it): console from load, file opened only after the home resolves, earlier lines flushed from a bounded buffer, early refusals on stderr with no log file opened. Verify with the real logger: the H13 crash/restart control (moved `kawai.log`, legacy database present) ends with the log at one path and the `pre-rename` backup kept, and W1 still logs to `~/.agentboard/agentboard.log`; kills the mutant "file sink opened at import". Point `config.ts` (default log file and tmux PID file) and `db.ts` (`DEFAULT_DATA_DIR`, `kawai.db`, `resolveDataDir`) at `resolveDataHome()`, and log the outcome once the logger is ready. Verify: `db.test.ts`, `config.test.ts`, and the `dbSafety` tests updated to `kawai.db`, `kawai.log`, and the `kawai` backup stem; `git grep -n "'.agentboard'" -- src ':!**/__tests__/**'` lists only `dataHome.ts` and `installRoot.ts`; kills the mutant "`config.ts` keeps its own `~/.agentboard` default" (log and db diverge).
- [x] 3.8 Update `scripts/dev-server.ts`, `scripts/test-runner.ts` (`kawai-tests-` prefix), `scripts/verify-terminal-render-latency.mjs`, `scripts/ios-sim.sh`, and `vite.config.ts` (TLS pem files, falling back to the legacy location while not yet migrated) to the Kawai paths and names. Verify: a disposable-HOME run of `scripts/dev-server.ts`'s path logic resolves `~/.kawai/kawai.log`, and `bun run test` uses the temp `kawai.db`; kills the mutant "vite drops the legacy pem fallback".
- [x] 3.9 Disposable migration rehearsal: on a scratch HOME (never the owner's), seed `~/.agentboard` with a database holding a session, a task, mail, a plan, and strategy rows, a log, `chat-wire/`, `chat-tasks/`, and `backups/` with `agentboard-*` files; start the renamed server build from the worktree with default paths and confirm the H8 outcome; then repeat with a second process holding the legacy database (H4). Record HOME, commands, and outcomes in the journal.
- [x] 3.10 Checkpoint (group 3): production path — the real `resolveDataHome` composed with `initDatabase` on a disposable HOME (H8); failure paths — held database (H4), a crash at the database move followed by restart (H13), and an unparseable record with `kawai.db` present (H14a) exiting with no database created; boundary control — the same home with `KAWAI_DB_PATH=$HOME/.kawai/kawai.db` absent, a damaged record, and the legacy db present (W1) creates and serves that file, leaves the record unchanged, and moves nothing. Journal base/head, the 3.1 binding note, and outcomes.

## 4. tmux session

- [x] 4.1 Change the default `tmuxSession` to `kawai` (`config.ts:204`) and the bootstrap window to `__kawai_root__` (`tmuxFormat.ts:13`). Rename the `agentboard-pipes`, `agentboard-paste-`, and `agentboard-upload-` prefixes and `scripts/agentboard-window.sh` (to `kawai-window.sh`, updating its references). Verify: the updated `sessionManager`, `pipePaneTerminalProxy`, `terminalProxyBase`, and paste-route tests; kills the mutant "bootstrap check still matches only `__agentboard_root__`" (T4 with a restarted base session).
- [x] 4.2 Add the startup rename to `SessionManager.ensureSession`: only when `TMUX_SESSION` is unset, `=agentboard` exists, and `=kawai` does not. Verify: T1–T5 on a private tmux socket — "Running windows carry over", "Override is respected", a rename skipped because `kawai` exists (T2), and a raced rename (T5); kills the mutants "rename when `kawai` exists" (T2) and "kill instead of rename" (I3, T8).
- [x] 4.3 Add `rewriteWindowSessionPrefix(from, to)` for `agent_sessions.current_window` (re-check at implementation for any other column storing tmux targets). In one transaction it clears stale `kawai:` targets, then rewrites `agentboard:` ones, so the unique index never collides. Call it right after a successful rename and before the first refresh, and as the idempotent startup reconciliation of T6; add its `docs/recovery-matrix.md` row. Verify: `db.test.ts` cases (`agentboard:@42` becomes `kawai:@42`, a stale `kawai:@42` row is cleared first, other rows untouched), a `sessionManager` test showing the tracked session stays active ("Tracked sessions keep their windows"), T6 ("Stored targets are rewritten after an interrupted rename"), and property PT (seed `0x4b415734`, 100 cases); kills the mutants "rewrite before clearing stale rows" (unique-index violation) and "rewrite only on the rename path" (T6).
- [x] 4.4 Make `startupPreflight.ts` prune, and `SessionManager.ts` and `sessionRefreshWorker.ts:314` skip, both the `<session>-ws-` and the `agentboard-ws-` prefixes. Make `remoteSessions.ts` take lists of managed names and ws prefixes (`[tmuxSession, 'agentboard']`). Verify: T7, R1–R4 in the `remoteSessions` and preflight tests — "Leftover legacy viewer sessions are removed" and "Remote host not yet upgraded"; kills the mutants "remote managed test still `=== tmuxSessionPrefix`" (R1) and "prune matches the base `agentboard` session" (T8).
- [x] 4.5 Upgrade rehearsal on a scratch HOME and a private tmux socket (old 9.2): seed `~/.agentboard` (database with a session pointing at `agentboard:@N`, a task, mail, and a plan; log; `chat-wire/`, `chat-tasks/`; `backups/` with `agentboard-*` files), set `AGENTBOARD_*` variables, and run tmux session `agentboard` on the private socket. Start the renamed build and confirm: a `pre-rename` backup exists, data and renamed backups live in `~/.kawai`, the session is listed active on `kawai:@N`, a deprecation warning appears per legacy variable, and `~/.agentboard/app` is untouched. Browser-key migration is covered by group 2's tests, not by a live browser. Record HOME, socket, and outcomes.
- [x] 4.6 Checkpoint (group 4): production path — `SessionManager.ensureSession` on a private socket renames and rewrites (T3); failure path — a raced rename (T5) leaves `agentboard` untouched and no rewrite. Journal base/head and outcomes.

## 5. Release, updater, installers and services

- [x] 5.1 `installRoot.ts`: accept the binary names `kawai` and `agentboard` and return `binName`. The source-run root becomes `~/.kawai/app` with `bin/kawai`. Verify: U1–U4 in `installRoot.test.ts` — "Unknown binary name is refused", "Source install lands the binary", "Git tree is untouched"; kills the mutant "basename check still `!== 'agentboard'`" (U1).
- [x] 5.2 `updateDownload.ts`: fetch and verify `kawai-<platform>.tar.gz`. Verify: U5 in the `updateDownload`, `releaseChecksums`, and `updateInstaller` tests — "Kawai tarball is downloaded", "Checksum mismatch refuses the update", "Missing checksum file refuses the update", "Matching checksum proceeds"; kills the mutant "tarball name left `agentboard-`".
- [x] 5.3 `updateSwap.ts` and `updateInstaller.ts`: derive the live paths from `binName`, stage a copy as `bin/agentboard` for legacy roots, handle a live path that does not exist yet (moved in with nothing set aside, removed on restore), and rename the staging prefix to `.kawai-update-`. Verify: U2 and property PU (seed `0x4b415735`, 100 cases) in `updateSwap.test.ts` (legacy three-path swap, restore after a failure on the third path) and `updateFlow.integration.test.ts` against a legacy layout — "Both paths are replaced", "Legacy install root is updated in place", "Partial layout is refused"; kills the mutant "restore leaves a new `bin/kawai` that did not exist before" (PU).
- [x] 5.4 `updateRestart.ts`: resolve the systemd unit from `readEnv('SYSTEMD_UNIT')`, then `/proc/self/cgroup`, then `kawai.service`, and the launchd label from `readEnv('LAUNCHD_LABEL')`, then `XPC_SERVICE_NAME`, then `com.kawai`. Write `50-kawai-update.conf` and remove a stale `50-agentboard-update.conf`. Verify: U7–U9 in `updateRestart.test.ts` — "Legacy unit restarts itself", "Legacy unit without an override" (cgroup `…/app.slice/agentboard.service`), the default, and drop-in replacement; kills the mutants "cgroup step skipped" (U7) and "stale drop-in kept" (U9).
- [x] 5.5 Update the restart-failure hint in `UpdatePanel.tsx:24` to `~/.kawai/kawai.log`. Verify: its component test asserts the new path; kills the mutant "hint keeps `~/.agentboard/agentboard.log`".
- [x] 5.6 `.github/workflows/release.yml`: build and upload `kawai-<platform>` artifacts with `bin/kawai`, and smoke-test `./kawai`. In the publish job, derive `agentboard-<platform>.tar.gz` (`bin/agentboard` plus `dist/client`) from the same artifact and attach all eight tarballs. Verify: U6 and the github-workflows scenarios ("All four platforms build on one runner", "Frontend is built once", "Legacy updater finds its tarball", "Legacy and Kawai tarballs carry the same build") by `actionlint` (or `Bun.YAML.parse` of the workflow) and a review of the packaging script; kills the mutant "legacy tarball built from a separate compile" (byte-identity). No tag is pushed and nothing is published.
- [x] 5.7 `scripts/release-checksums.sh`: checksum the tarballs for every base name it is given (`kawai` and `agentboard`), and fail if any is missing. Update `scripts/release.ts:363` output text (and the release-note "Upgrading from agentboard" text if Open Question 6 is decided yes). Verify: U13 in `releaseChecksums.test.ts` — eight entries ("Legacy tarballs are covered", "Checksums accompany the release"), a missing legacy tarball fails ("Incomplete checksums block publishing"); kills the mutant "missing tarball skipped with a warning".
- [x] 5.8 `systemd/install.sh`: retire a legacy `agentboard.service` (disable --now, remove the unit and its `.d/`, daemon-reload), install `kawai.service` running `~/.kawai/app/bin/kawai` with `KAWAI_SYSTEMD_UNIT`, read `KAWAI_DIR` (legacy `AGENTBOARD_DIR` still accepted), download `kawai-<platform>.tar.gz`, rename `.gitignore`'s `systemd/agentboard.service`, and print the optional cleanup of `~/.agentboard/app` and `bin`. Verify: U10/U12 in `systemdInstall.test.ts` with a legacy-unit fixture home and a stubbed `systemctl` — "Re-running the installer on a legacy host", "Data is not duplicated by the installer"; kills the mutant "legacy `.d/` left behind".
- [x] 5.9 `launchd/install.sh`: the same for `com.agentboard` and `com.agentboard.logrotate`, replacing them with `com.kawai` and `com.kawai.logrotate`, with logs and wrappers under `~/.kawai` (`kawai-run.sh`, `kawai-log-rotate.sh` rotating `kawai.log`). Verify: U11/U12 in `launchdInstall.test.ts` with a legacy-agent fixture and stubbed `launchctl`; kills the mutant "logrotate agent not retired".
- [x] 5.10 Updater rehearsal (old 9.3): compile a release build in a temp source copy outside `node_modules`, run the compiled binary as `<scratch-root>/bin/agentboard` under a disposable HOME, point `KAWAI_UPDATE_ENDPOINT` at a local release server on loopback serving both tarballs and the checksum file, and confirm the update lands `bin/kawai` and `bin/agentboard` and restarts through a stub supervisor. Nothing is published; no real unit is touched. Record paths and outcomes.
- [x] 5.11 Checkpoint (group 5): production path — the updater flow on a legacy root fixture lands both binaries (U2); failure path — a failure on the third swap path restores all three (PU). Journal base/head and outcomes.

## 6. Docs

- [x] 6.1 Update `README.md` (env var tables, data paths, fixture commands, upgrade notes), `SECURITY.md`, `docs/pwa-install.md`, `docs/claude-session-profiles.md`, `docs/operations/database-backups.md` (paths, `kawai-…` backup names, the `pre-rename` backup, the intent record, the repair of a damaged record after an H14/H15 refusal, and the rollback from design), `docs/verification/*/README.md`, and `AGENTS.md` (the default tmux session and the `~/.kawai/` data directory line; `CLAUDE.md` is a symlink). Leave historical docs alone. Verify: `git grep -n -i agentboard -- README.md SECURITY.md AGENTS.md docs ':!docs/refactor-analysis'` lists only the deprecation and upgrade notes (A8); kills the mutant "README env table still lists `AGENTBOARD_DB_PATH` as current".
- [x] 6.2 Update the README sections that describe the tmux session, per-connection sessions, and `PRUNE_WS_SESSIONS` to the new names, including the legacy rename behavior (old 3.5). Verify: review of the README diff against table T; the grep gate of 6.1 stays green.
- [x] 6.3 Rewrite `systemd/README.md` and `launchd/README.md` (including the tmux watchdog snippet: `KAWAI_TMUX_PID_FILE`, `KAWAI_STATE_DIR`, the `kawai` session, `com.kawai.tmux-watchdog`, `tmux-kawai-watchdog.sh`), and add an "Upgrading from agentboard" section with the rollback steps from the design. Verify: every command in the READMEs uses the new names (`grep -i agentboard` hits only the upgrade section).
- [x] 6.4 Replace the remaining user-visible "Agentboard" strings (`prerequisites.ts:29`, `config.ts`, `ws/messageRouter.ts:81`, `routes/settings.ts`, `terminal/PtyTerminalProxy.ts:525`, `shared/chat.ts:596,599`, `client/terminal/setup.ts:118`, `chat/provider/claudeDriverTypes.ts:53`, and the driver's deny message wherever it now lives under `src/server/chat/provider/`) and the comments the design inventory lists, and regenerate `bun.lock` so its workspace name matches `package.json`. Verify: `git grep -n -i agentboard -- src ':!**/__tests__/**'` lists only the intentional legacy-compat sites (`env.ts`, `dataHome.ts`, `legacyStorage.ts`, the tmux and remote legacy names, `installRoot.ts`, `tmuxEnv.ts`, the `SessionManager` fingerprint, `updateRestart.ts`) — the chat-debug, openspec-visibility, and workspace-navigation scenarios keep passing with the renamed text; kills the mutant "a visible string left outside the allowlist" (the gate fails).
- [x] 6.5 Edit the Purpose text of `openspec/specs/workspace-navigation/spec.md`, `chat-debug/spec.md`, and `github-workflows/spec.md` directly to say Kawai, since Purpose is not delta-managed (implementation-time edit, not part of planning). Verify: `openspec validate --specs --strict` passes.
- [x] 6.6 Archive-time re-derivation check (replaces old 8.3): before archiving, re-derive every MODIFIED and RENAMED block against then-current main for the shared requirements in design "Dependencies and serialization" ("Named profiles configure independent provider sessions", "Operators configure the chat provider from Settings", "WebSocket compression is opt-in", the workspace-navigation block). Verify: a textual diff of each block against main shows only the rename edits, and `openspec validate rename-agentboard-to-kawai --strict` passes on the rebased tree.
- [x] 6.7 Final campaign (replaces old 9.1): literal citation preflight with zero unresolved citations, then a clean committed `bun run check --full-properties` on the result head under the Bun version `.bun-version` declares there (1.4.5 at 88169c3a; contract r2 V5), then `scripts/verify-result.ts --commit <head>` with the coverage map; record outcomes and any skips.
- [x] 6.8 Checkpoint (group 6): the 6.1 and 6.4 grep gates are green on the result head; a residual name injected outside the allowlist fails the gate (negative control). Journal base/head and outcomes.
- [ ] 6.9 Owner-only — NOT agent work: the live cutover of the owner's install (running the renamed build against the live data directory, moving the live service unit, renaming the tmux session hosting live agents, renaming the profile chat-env wiring). Agents never perform, schedule, or claim it; the owner records it.

## Workflow follow-up

- After the transition window (Open Question 1), propose a follow-up change that removes the legacy tarballs, the `AGENTBOARD_*` fallback, and the legacy tmux, remote, and storage names.
- Archive the change after review.

## Landed evidence (archive reconciliation, 2026-12-08)

Reconciled on 2026-12-08 from the landed PR #515 by task-e24314ad. The merge
`2994c50b` has the PR head `ba06850f` as its second parent and the same
tree. The accepted result `result-91592ec0-e15b-471f-b877-98d7a59d2cd6` on
`task-8fabd7b8-de4f-4130-a160-e79e65028734` was reviewed at `f563280e`, an
ancestor of the merge, with the counted pass
`findings-d40b64ce-efbd-4525-906b-ea8be032bd50` and the full Bun 1.4.5 check
receipt `6a451a4d748c`; pull-request CI run 47965282727 passed on
`ba06850f`. Each item's test titles are in `checklist-evidence.md`; runs,
limits and earlier failures are in `verification.md`. Note ids are journal
notes of that implementation task.

- 1.1: 4 tests.
- 1.2: 4 tests.
- 1.3: 4 tests.
- 1.4: 2 tests.
- 1.5: 1 test.
- 1.6: 3 tests.
- 1.7: 4 tests. Group 1 checkpoint:
      note-a947691f-10b2-4697-931b-df36d81d935d at `9bb63d5b9f76`. The
      production path runs through `fixtures/legacyEnvCompositionProbe.ts`,
      which imports the real remote session service, WebSocket handlers and
      config with only the poller's start stubbed.
- 2.1: 4 tests.
- 2.2: 4 tests. Group 2 checkpoints:
      note-dc77a202-1b55-4fef-8a8a-c99366580766 (head `729ff74661ca`) and
      note-7b0a7103-14d9-43d3-9c69-565bfb96a7b5 (at `492b1e81cae1`). Browser
      witness: note-95eed082-ff5f-4644-96d2-d20896153d67, the fixture-gated
      `tests/e2e/legacy-storage.spec.ts` at `790a8bdfc461`, 2 of 2 passing
      in a disposable checkout (K2 and K8), with the live server, data and
      tmux untouched and `bun run test:e2e` not invoked.
- 3.1: No test applies. A1 `f2a424e5d967` holds the table inputs with every
      output `?`; A2 `e6878638efc8` holds the author's outputs;
      `6173ef0a341a` reconciles them into design, delta and tasks. Notes:
      note-b1ec7635-afa3-44fa-ba1f-4ddf6ab8a971 (A1),
      note-eb7f06a6-7313-4b16-b727-31de0a56906d (A2 pinned before its
      commit) and note-976b7a46-565a-4801-b3d2-e64b642f717d (the commits and
      the resolved rows). The Lead's
      note-43cfe8fa-6fb7-459a-8330-5f269e046a9e makes the reconciled X, H, W
      and H14a tables binding for group 3.
- 3.2: 4 tests.
- 3.3: 5 tests.
- 3.4: 2 tests.
- 3.5: 4 tests.
- 3.6: 5 tests.
- 3.7: 4 tests. Commits `89edfa47275f` (code and tests) and `66e8f16231e5`
      (OpenSpec alignment); implementation notes in
      note-e5c69095-db5f-42b1-b8e4-79a26fc8ec4b. Four mutants, each restored
      after its run, were killed: a file sink opened at import (3 fails), no
      open in `startServer` (H8), an open before the refusal check (H14a)
      and an unbounded buffer (overflow).
- 3.8: 2 tests.
- 3.9: 4 tests. The cited tests are the in-suite counterparts of the
      disposable rehearsal. Rehearsal:
      note-035e1eb4-189a-4f25-8535-03a96fd1adf5 at `6e073c36625b`, the real
      server from the worktree on a scratch HOME with a private tmux socket.
      H8 served `~/.kawai/kawai.db` with the seeded rows read back, the
      data, logs, chat directories and backups moved under `~/.kawai`, and
      only `app/bin/agentboard` and `launchd.out.log` left under
      `~/.agentboard`. H4, a second process holding the legacy database,
      kept the legacy home, its names and its log, and logged the skip.
      Cleanup corrections: note-29bbd195-7989-482f-8892-8bb2864d424f
      withdraws the rehearsal note's explanation for the two private tmux
      servers its first cleanup left up (the cause is not established), and
      note-3e3dce06-8a04-4bc1-9e34-1924b62d2057 records that the cleanup had
      stopped a subshell, not the servers, which were stopped later. Nothing
      outside the rehearsal root was touched.
- 3.10: 4 tests. Group 3 checkpoint:
      note-e3598e5a-dc37-480f-8b07-e3d1417b30ed, head `6e073c36625b`, with
      the 3.1 binding in note-976b7a46-565a-4801-b3d2-e64b642f717d. The
      logger's file-sink placement for W1, H10 and H13 waited for r2 and
      landed as 3.7.
- 4.1: 4 tests.
- 4.2: 4 tests.
- 4.3: 2 tests.
- 4.4: 10 tests.
- 4.5: No test applies. Disposable upgrade rehearsal:
      note-3e3dce06-8a04-4bc1-9e34-1924b62d2057 on a scratch HOME with a
      private tmux socket and the legacy session. The renamed build kept a
      `pre-rename` backup, moved the data, chat directories and renamed
      backups to `~/.kawai`, renamed the session and rewrote the stored
      target to `kawai:@0`; `~/.agentboard/app` was unchanged. It found each
      legacy-variable warning printed four times, because workers load
      `config.ts` in their own module copies; `6640916338db` warns once per
      process on the main thread, with a regression test in
      `legacyEnvComposition.test.ts`, and the rerun printed exactly two
      warning lines.
- 4.6: 3 tests. Group 4 checkpoint:
      note-3c0ff1ef-5269-4392-8de6-d7e610a31011, head `44a7a1f049a3`; its
      hook's full check recorded pass `3d5998248dcf`. Mutants M1 to M10 were
      all killed.
- 5.1: 4 tests.
- 5.2: 4 tests.
- 5.3: 4 tests.
- 5.4: 4 tests.
- 5.5: 1 test.
- 5.6: 3 tests.
- 5.7: 3 tests.
- 5.8: 3 tests.
- 5.9: 3 tests.
- 5.10: No test applies. Disposable updater rehearsal:
      note-4e439ebc-b36d-43a8-83ca-0642669c595e at `7eb9b9c49b90`. A release
      build in a source copy outside `node_modules`, compiled with the
      `release.yml` command, ran as `bin/agentboard` under a disposable HOME
      against a loopback release server serving the real
      `release-package.sh` and `release-checksums.sh` output (four
      platforms, eight tarballs). The update landed `bin/kawai` and
      `bin/agentboard`, both the release binary, and restarted through a
      stub `systemctl`. Nothing was published and no real unit was touched.
- 5.11: 3 tests. Group 5 checkpoints:
      note-b847031f-b7f8-4f00-9d6a-ff274ecb6d81 at `2f6c4983be04`, whose
      hook's full check recorded pass `d1d5efe1ee85`, and
      note-aa0ae102-9067-4515-a5a9-5b6b372559ef at `58c89990f35f`. Twelve
      mutants were killed at the first checkpoint.
- 6.1: 3 tests.
- 6.2: 2 tests.
- 6.3: 2 tests.
- 6.4: 2 tests.
- 6.5: 1 test. The gate is `scripts/__tests__/renameGate.test.ts`. After
      this archive its Purpose check keeps one allowance, which
      `verification.md` records.
- 6.6: No test applies. Re-derivation:
      note-510c6090-1807-4b7f-b19c-f0624c0a3280 at `6ff548db4009`. Each
      MODIFIED block, diffed against its main requirement with the rename
      normalized, left 0 residual lines on the shared requirements,
      chat-debug, openspec-visibility and the release job requirement; the
      other residuals were the change's own behavior. It holds after the
      second merge of master (note-8742f152-c6c9-4ba3-a998-93d008b89de6).
      This archive derived the blocks again against `2994c50b`; see
      `verification.md`.
- 6.7: No test applies. The campaign is the accepted result's own record,
      which `verification.md` keeps with its earlier failed runs
      (note-705b83f4-011a-43ff-a37d-d821230bda24,
      note-58a2a277-e712-4653-a7e9-f6f546c7fcc3,
      note-0b5837f1-2a1d-4f97-b819-bdbbb4305f51 and
      note-92447f44-d60c-4e52-a399-572205c0ee6e).
- 6.8: 2 tests. Group 6 checkpoint:
      note-f1df0e6f-8515-488f-b75e-95e3c63a266a, head `6ff548db4009`; the
      gate's 4 tests passed; its two in-test negative controls are cited
      above and its live control is described in the note.
- 6.9: No test applies. OPEN, owner-only (X1). Not performed, scheduled or
      claimed by any agent; the owner performs and records it.
