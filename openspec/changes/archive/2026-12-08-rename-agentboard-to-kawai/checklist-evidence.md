# Checklist evidence

The tests behind each item of `tasks.md`, reconciled at the archive
(task-e24314ad) against the landed tree of PR #515 (merge `2994c50b`). Every
title below is the literal title of a test in the named file, and the
accepted result `result-91592ec0-e15b-471f-b877-98d7a59d2cd6` cited it for
that item; a title cited under several items is listed under each. Receipts,
limits and earlier failures are in `verification.md`.

- These tests were not re-run for this archive. Their run is the full Bun
  1.4.5 check receipt `6a451a4d748c` on the reviewed head `f563280e`, and
  none of the 52 test files the accepted map cites differs between
  `f563280e` and `2994c50b`.
- 39 items cite 131 titles in 38 files. Six items cite none. 3.1, 4.5, 5.10,
  6.6 and 6.7 are process steps: their evidence is a journal note of the
  implementation task, read whole for this archive, and a note is process
  evidence, not a test result. 6.9 is the owner-only live cutover, which
  stays open.
- The 4.4 list holds the 10 titles of the accepted map, which caps a clause at
  10 citations.

## 1. Env aliases

### 1.1 Env alias reader `readEnv`

4 tests.

- `src/server/__tests__/config.test.ts`
  - `KAWAI_REMOTE_HOSTS configures the remote hosts with no warning (E1)`
  - `a legacy numeric setting is used and warned once without its value (E2, E8)`
  - `a secret-shaped legacy AGENTBOARD_CHAT_ENV configures chat and never reaches the console (PE)`
- `src/server/__tests__/env.test.ts`
  - `table E rows E1-E8 hold verbatim`

### 1.2 Config reads through `readEnv`

4 tests.

- `src/server/__tests__/config.test.ts`
  - `KAWAI_REMOTE_HOSTS configures the remote hosts with no warning (E1)`
  - `a legacy numeric setting is used and warned once without its value (E2, E8)`
  - `a legacy boolean setting is used (E2)`
- `src/server/__tests__/env.test.ts`
  - `table E rows E1-E8 hold verbatim`

### 1.3 Remaining readers through `readEnv`

4 tests.

- `src/server/__tests__/envReadGuard.test.ts`
  - `no non-test src file reads an AGENTBOARD_ name outside env.ts`
  - `negative control: the scanner flags each read spelling`
- `src/server/__tests__/config.test.ts`
  - `KAWAI_WS_DEFLATE=true wins over AGENTBOARD_WS_DEFLATE=false (E4)`
  - `KAWAI_REMOTE_HOSTS configures the remote hosts with no warning (E1)`

### 1.4 Static-dir stripper, tmux fingerprint repair and paste-limit name

2 tests.

- `src/server/__tests__/tmuxEnv.test.ts`
  - `E10: the stripper drops KAWAI_STATIC_DIR and AGENTBOARD_STATIC_DIR`
  - `E10: a daemon carrying only the legacy fingerprint is scrubbed`

### 1.5 Client text naming variables

1 test.

- `src/client/__tests__/chatProviderSettings.test.tsx`
  - `a seed-sourced row names KAWAI_CHAT_ENV as its source`

### 1.6 Harness and CI environment names

3 tests.

- `src/server/__tests__/envReadGuard.test.ts`
  - `the harnesses set only KAWAI_ names`
- `scripts/__tests__/e2eFixtureSpecs.test.ts`
  - `the step check passes over ci.yml parsed with Bun.YAML.parse`
  - `prints the gated specs and omits the ungated, zeroed, and both-ways-skipped ones`

### 1.7 Group 1 checkpoint

4 tests.

- `src/server/__tests__/config.test.ts`
  - `a secret-shaped legacy AGENTBOARD_CHAT_ENV configures chat and never reaches the console (PE)`
  - `KAWAI_WS_DEFLATE=true wins over AGENTBOARD_WS_DEFLATE=false (E4)`
- `src/server/__tests__/env.test.ts`
  - `E2 through the process reader: the legacy value is used and warned once`
  - `table E rows E1-E8 hold verbatim`

Process evidence: Group 1 checkpoint:
note-a947691f-10b2-4697-931b-df36d81d935d at `9bb63d5b9f76`. The production
path runs through `fixtures/legacyEnvCompositionProbe.ts`, which imports the
real remote session service, WebSocket handlers and config with only the
poller's start stubbed.

## 2. Client storage keys

### 2.1 Legacy storage-key migration

4 tests.

- `src/client/__tests__/legacyStorage.test.ts`
  - `table K rows K1-K6, K3a, K8, K9 hold verbatim`
  - `K8 reload control: the legacy key survives a reload and the copy is retried`
- `src/client/__tests__/storageMigrationReload.test.ts`
  - `K3 control: a usable new value from another tab wins on reload and the legacy key goes`
  - `K3a: after an altered write, every fresh load keeps both keys and hydrates the legacy settings`

### 2.2 Group 2 checkpoint

4 tests.

- `src/client/__tests__/storageMigrationEntry.test.ts`
  - `the entry imports move the legacy bytes to kawai-* before the four stores hydrate`
  - `main.tsx actively imports the storage migration first`
- `src/client/__tests__/legacyStorage.test.ts`
  - `table K rows K1-K6, K3a, K8, K9 hold verbatim`
  - `K8 reload control: the legacy key survives a reload and the copy is retried`

Process evidence: Group 2 checkpoints:
note-dc77a202-1b55-4fef-8a8a-c99366580766 (head `729ff74661ca`) and
note-7b0a7103-14d9-43d3-9c69-565bfb96a7b5 (at `492b1e81cae1`). Browser
witness: note-95eed082-ff5f-4644-96d2-d20896153d67, the fixture-gated
`tests/e2e/legacy-storage.spec.ts` at `790a8bdfc461`, 2 of 2 passing in a
disposable checkout (K2 and K8), with the live server, data and tmux
untouched and `bun run test:e2e` not invoked.

## 3. Data-home migration

### 3.1 Blind second reading of the acceptance tables

No test applies.

Process evidence: A1 `f2a424e5d967` holds the table inputs with every output
`?`; A2 `e6878638efc8` holds the author's outputs; `6173ef0a341a` reconciles
them into design, delta and tasks. Notes:
note-b1ec7635-afa3-44fa-ba1f-4ddf6ab8a971 (A1),
note-eb7f06a6-7313-4b16-b727-31de0a56906d (A2 pinned before its commit) and
note-976b7a46-565a-4801-b3d2-e64b642f717d (the commits and the resolved
rows). The Lead's note-43cfe8fa-6fb7-459a-8330-5f269e046a9e makes the
reconciled X, H, W and H14a tables binding for group 3.

### 3.2 Migration plan

4 tests.

- `src/server/__tests__/dataHomePlan.test.ts`
  - `moves the allowlist in order, renames legacy-stem backups, and moves the database last`
  - `program files, launchd logs, unknown entries, and existing Kawai files are never planned`
  - `H7: an existing destination aborts the plan, naming it`
- `src/server/__tests__/dataHomeResolve.test.ts`
  - `H7: an existing destination serves the legacy home, keeps it as it was, and leaves the backup under the legacy backups`

### 3.3 In-use guard and exclusive lock

5 tests.

- `src/server/__tests__/dataHomeComposition.test.ts`
  - `H4 composed: an old instance holding the legacy database keeps the legacy home, its names, and its log`
- `src/server/__tests__/dataHomeGuard.test.ts`
  - `another holder is held; our own pid and other files are ignored; an exited pid is skipped`
  - `H4: a process holding the database before the guard skips the migration`
  - `a listed fd that fails to stat: closed meanwhile is skipped, a permission refusal is counted, any other error is unavailable`
- `src/server/__tests__/dataHomeResolve.test.ts`
  - `H4 and H5: a held or unavailable probe, or a busy lock, serves the legacy home and moves nothing`

### 3.4 Pre-rename backup

2 tests.

- `src/server/__tests__/dataHomeResolve.test.ts`
  - `H8: a legacy-only home moves to ~/.kawai with its rows, siblings, and renamed backups, and the record is gone`
  - `H6: a failing backup serves the legacy home and moves nothing`

### 3.5 `resolveDataHome()` and explicit paths

4 tests.

- `src/server/__tests__/dataHomeComposition.test.ts`
  - `H3 composed control: a fresh HOME opens a new ~/.kawai/kawai.db and logs under ~/.kawai`
  - `H8 composed: the legacy home moves before config.ts loads; the log, pid file, and database are under ~/.kawai and the rows read back`
- `src/server/__tests__/dataHomeResolve.test.ts`
  - `H3: with neither database and no record, the Kawai home is served fresh and nothing is created`
  - `H2: kawai.db present serves the Kawai home and leaves a legacy database untouched`

### 3.6 Startup reconciliation and recovery-matrix row

5 tests.

- `src/server/__tests__/dataHomeComposition.test.ts`
  - `H13 composed: after a crash before the database move, the restart rolls back, migrates again, and opens the moved rows`
  - `H14a through startServer: an unparseable record beside kawai.db exits non-zero before any database is opened or created`
- `src/server/__tests__/dataHomeJournal.test.ts`
  - `a hot journal cut before the database move goes back and is replayed before the re-run backs up: the backup and the served database hold the pre-transaction rows`
  - `a hot journal at both its legacy path and its destination refuses early under the real lock: no connection opens, the database, both journals, and the record keep their bytes`
- `src/server/__tests__/dataHomeLogSink.test.ts`
  - `H14a through startServer in production: the refusal goes to stderr and opens no log file, so the tree is byte-identical`

### 3.7 Deferred log sink and default paths

4 tests.

- `src/server/__tests__/logger.test.ts`
  - `importing the logger opens no file; lines logged before openLogFile come first, in order, once it opens`
  - `lines past the buffer bound are counted and reported once the file opens`
  - `openLogFile is idempotent: a second call neither reopens nor repeats the buffered lines`
- `src/server/__tests__/dataHomeLogSink.test.ts`
  - `H13 with the real logger: after a crash that moved the log, the restart puts it back, migrates again, and the log lives at ~/.kawai/kawai.log alone; the pre-rename backup is kept`

Process evidence: Commits `89edfa47275f` (code and tests) and `66e8f16231e5`
(OpenSpec alignment); implementation notes in
note-e5c69095-db5f-42b1-b8e4-79a26fc8ec4b. Four mutants, each restored after
its run, were killed: a file sink opened at import (3 fails), no open in
`startServer` (H8), an open before the refusal check (H14a) and an unbounded
buffer (overflow).

### 3.8 Development and test scripts

2 tests.

- `scripts/__tests__/devPaths.test.ts`
  - `passes no LOG_FILE, so the server started under it logs to ~/.kawai/kawai.log`
  - `the Kawai pair wins; the legacy pair serves while not migrated; half pairs and no HOME mean plain HTTP`

### 3.9 Disposable migration rehearsal

4 tests.

- `src/server/__tests__/dataHomeComposition.test.ts`
  - `H8 composed: the legacy home moves before config.ts loads; the log, pid file, and database are under ~/.kawai and the rows read back`
  - `H4 composed: an old instance holding the legacy database keeps the legacy home, its names, and its log`
- `src/server/__tests__/dataHomeLogSink.test.ts`
  - `H8 through startServer: the log opens after the home settles, in ~/.kawai/kawai.log with its moved lines and the data_home note, and no agentboard.log is left`
- `src/server/__tests__/dataHomeGuard.test.ts`
  - `H4: a process holding the database before the guard skips the migration`

Process evidence: The cited tests are the in-suite counterparts of the
disposable rehearsal. Rehearsal: note-035e1eb4-189a-4f25-8535-03a96fd1adf5
at `6e073c36625b`, the real server from the worktree on a scratch HOME with
a private tmux socket. H8 served `~/.kawai/kawai.db` with the seeded rows
read back, the data, logs, chat directories and backups moved under
`~/.kawai`, and only `app/bin/agentboard` and `launchd.out.log` left under
`~/.agentboard`. H4, a second process holding the legacy database, kept the
legacy home, its names and its log, and logged the skip. Cleanup
corrections: note-29bbd195-7989-482f-8892-8bb2864d424f withdraws the
rehearsal note's explanation for the two private tmux servers its first
cleanup left up (the cause is not established), and
note-3e3dce06-8a04-4bc1-9e34-1924b62d2057 records that the cleanup had
stopped a subshell, not the servers, which were stopped later. Nothing
outside the rehearsal root was touched.

### 3.10 Group 3 checkpoint

4 tests.

- `src/server/__tests__/dataHomeComposition.test.ts`
  - `H8 composed: the legacy home moves before config.ts loads; the log, pid file, and database are under ~/.kawai and the rows read back`
  - `H4 composed: an old instance holding the legacy database keeps the legacy home, its names, and its log`
- `src/server/__tests__/dataHomeLogSink.test.ts`
  - `H8 through startServer: the log opens after the home settles, in ~/.kawai/kawai.log with its moved lines and the data_home note, and no agentboard.log is left`
- `src/server/__tests__/dataHomeGuard.test.ts`
  - `H4: a process holding the database before the guard skips the migration`

Process evidence: Group 3 checkpoint:
note-e3598e5a-dc37-480f-8b07-e3d1417b30ed, head `6e073c36625b`, with the 3.1
binding in note-976b7a46-565a-4801-b3d2-e64b642f717d. The logger's file-sink
placement for W1, H10 and H13 waited for r2 and landed as 3.7.

## 4. tmux session

### 4.1 Session, window and script names

4 tests.

- `src/server/__tests__/tmuxSessionRename.test.ts`
  - `table T rows T1-T6 hold verbatim`
- `src/server/__tests__/sessionManager.test.ts`
  - `listWindows hides the reserved bootstrap placeholder in every session`
  - `createWindow rejects the reserved bootstrap window name`
- `src/server/__tests__/sessionRefreshWorker.test.ts`
  - `T7/T8: both ws prefixes skipped, both placeholder names hidden, legacy base windows kept`

### 4.2 Startup session rename

4 tests.

- `src/server/__tests__/tmuxSessionRename.test.ts`
  - `table T rows T1-T6 hold verbatim`
  - `T1: a TMUX_SESSION override leaves the production manager no legacy session to rename`
- `src/server/__tests__/tmuxSessionRename.integration.test.ts`
  - `T5: a raced rename leaves agentboard untouched and rewrites nothing`
- `src/server/__tests__/sessionRefreshWorker.test.ts`
  - `T7/T8: both ws prefixes skipped, both placeholder names hidden, legacy base windows kept`

### 4.3 Stored-target rewrite

2 tests.

- `src/server/__tests__/tmuxSessionRename.test.ts`
  - `table T rows T1-T6 hold verbatim`
  - `PT: the unique index holds, rows follow live managed windows, no session with windows is killed`

### 4.4 Legacy viewer prefixes

10 tests.

- `src/server/__tests__/sessionRefreshWorker.test.ts`
  - `T7/T8: both ws prefixes skipped, both placeholder names hidden, legacy base windows kept`
- `src/server/__tests__/startupPreflight.test.ts`
  - `T7: orphaned kawai-ws-* and agentboard-ws-* viewers of a live base are pruned; T8: base sessions never are`
- `src/server/__tests__/remoteSessions.test.ts`
  - `table R rows R1-R4 hold verbatim`
- `src/server/__tests__/tmuxSessionRename.integration.test.ts`
  - `T7: with TMUX_SESSION unset, a detached legacy viewer grouped with #[literal] by its id is pruned and #[literal] keeps its window`
  - `T7/T8: the prune kills a grouped viewer of a live base, never an independent or orphaned windowed ws-prefixed session`
  - `T7: with TMUX_SESSION unset, a detached legacy viewer grouped with work+ops is pruned and work+ops keeps its window`
  - `the server-side guard prunes a viewer of a group whose name holds format or glob characters, and no wrong group`
  - `T8: a configured base named agentboard-ws-work keeps its windows while its unattached grouped peer exists`
  - `I3: a viewer whose base disappears after the final listing, just before the kill, keeps the windows`
  - `the server-side guard kills a viewer only while a distinct non-prunable member of its group holds the windows`

### 4.5 Disposable upgrade rehearsal

No test applies.

Process evidence: Disposable upgrade rehearsal:
note-3e3dce06-8a04-4bc1-9e34-1924b62d2057 on a scratch HOME with a private
tmux socket and the legacy session. The renamed build kept a `pre-rename`
backup, moved the data, chat directories and renamed backups to `~/.kawai`,
renamed the session and rewrote the stored target to `kawai:@0`;
`~/.agentboard/app` was unchanged. It found each legacy-variable warning
printed four times, because workers load `config.ts` in their own module
copies; `6640916338db` warns once per process on the main thread, with a
regression test in `legacyEnvComposition.test.ts`, and the rerun printed
exactly two warning lines.

### 4.6 Group 4 checkpoint

3 tests.

- `src/server/__tests__/tmuxSessionRename.integration.test.ts`
  - `T3: the production ensureSession renames agentboard to kawai and the targets follow`
  - `T5: a raced rename leaves agentboard untouched and rewrites nothing`
- `src/server/__tests__/toolBootstrapStatus.test.ts`
  - `F1: production bootstrap pushes a status-only commit to both warm team subscriptions without refresh`

Process evidence: Group 4 checkpoint:
note-3c0ff1ef-5269-4392-8de6-d7e610a31011, head `44a7a1f049a3`; its hook's
full check recorded pass `3d5998248dcf`. Mutants M1 to M10 were all killed.

## 5. Release, updater, installers and services

### 5.1 Install root and binary names

4 tests.

- `src/server/__tests__/installRoot.test.ts`
  - `U3: a binary named other than kawai or agentboard is refused naming the layout`
  - `U1: a bin/kawai root updates bin/kawai and dist/client`
  - `U2: a legacy bin/agentboard root also refreshes its legacy binary`
- `src/server/__tests__/updateInstaller.test.ts`
  - `installs the release under ~/.kawai/app without touching the checkout`

### 5.2 Tarball download and checksum

4 tests.

- `src/server/__tests__/updateDownload.test.ts`
  - `U5: a transition release carrying both names downloads and verifies kawai-linux-x64.tar.gz`
  - `a checksum mismatch refuses before extract and writes nothing`
  - `a missing checksum file refuses with no fallback`
  - `a missing entry for the platform tarball refuses with no fallback`

### 5.3 Update swap and installer paths

4 tests.

- `src/server/__tests__/updateFlow.integration.test.ts`
  - `a bin/kawai root: download → verify → extract → swap → restart lands the new files`
  - `a legacy ~/.agentboard/app/bin/agentboard root lands bin/kawai and bin/agentboard, then restarts`
- `src/server/__tests__/updateInstaller.test.ts`
  - `swaps the live root and invokes the restart verb`
  - `dual fault: the client placement and its undo fail; the retry settles the trusted root, revalidates the layout, and installs the release`

### 5.4 Service restart resolution

4 tests.

- `src/server/__tests__/updateRestart.test.ts`
  - `a legacy unit exporting AGENTBOARD_SYSTEMD_UNIT restarts agentboard.service`
  - `a legacy unit without an override restarts the unit its cgroup names, not kawai.service`
  - `U9: a stale 50-agentboard-update.conf is removed when the new drop-in is written`
  - `U8 none: a launchd context without a label kickstarts com.kawai`

### 5.5 Restart-failure hint

1 test.

- `src/client/__tests__/updateSurface.test.tsx`
  - `a restart that outlasts the settle window recovers to a retryable failure`

### 5.6 Release workflow tarballs

3 tests.

- `src/server/__tests__/releasePackaging.test.ts`
  - `the build job compiles each platform once into a kawai-<platform> artifact with bin/kawai`
  - `the frontend is built once and copied into every artifact`
  - `both tarballs carry the same build for every platform`

### 5.7 Release checksums

3 tests.

- `src/server/__tests__/releaseChecksums.test.ts`
  - `all eight tarballs yield a manifest entry each, matching their bytes`
  - `a missing Kawai or legacy tarball fails the run instead of publishing a partial manifest`
- `src/server/__tests__/releasePackaging.test.ts`
  - `U13: the packaged release checksums to eight entries matching each tarball`

### 5.8 systemd installer

3 tests.

- `src/server/__tests__/systemdInstall.test.ts`
  - `U10 present and U12: a legacy unit is retired before kawai.service starts, and no data moves`
  - `U10 absent: downloads the release and installs only kawai.service running the binary with Restart=always`
- `src/server/__tests__/launchdInstall.test.ts`
  - `U11 present and U12: both legacy agents are retired before the com.kawai agents load, and no data moves`

### 5.9 launchd installer

3 tests.

- `src/server/__tests__/launchdInstall.test.ts`
  - `U11 absent: downloads the release, wraps the binary, and loads only the com.kawai agents`
  - `U11 present and U12: both legacy agents are retired before the com.kawai agents load, and no data moves`
- `src/server/__tests__/systemdInstall.test.ts`
  - `U10 present and U12: a legacy unit is retired before kawai.service starts, and no data moves`

### 5.10 Disposable updater rehearsal

No test applies.

Process evidence: Disposable updater rehearsal:
note-4e439ebc-b36d-43a8-83ca-0642669c595e at `7eb9b9c49b90`. A release build
in a source copy outside `node_modules`, compiled with the `release.yml`
command, ran as `bin/agentboard` under a disposable HOME against a loopback
release server serving the real `release-package.sh` and
`release-checksums.sh` output (four platforms, eight tarballs). The update
landed `bin/kawai` and `bin/agentboard`, both the release binary, and
restarted through a stub `systemctl`. Nothing was published and no real unit
was touched.

### 5.11 Group 5 checkpoint

3 tests.

- `src/server/__tests__/installRoot.test.ts`
  - `U2: a legacy bin/agentboard root also refreshes its legacy binary`
- `src/server/__tests__/updateInstaller.test.ts`
  - `U2: a legacy bin/agentboard root gets the new binary under both names`
- `src/server/__tests__/updateSwap.test.ts`
  - `PU: seeded failure points over the two- and three-path swaps leave every path new or every path old (100 cases)`

Process evidence: Group 5 checkpoints:
note-b847031f-b7f8-4f00-9d6a-ff274ecb6d81 at `2f6c4983be04`, whose hook's
full check recorded pass `d1d5efe1ee85`, and
note-aa0ae102-9067-4515-a5a9-5b6b372559ef at `58c89990f35f`. Twelve mutants
were killed at the first checkpoint.

## 6. Docs

### 6.1 Documentation rename

3 tests.

- `scripts/__tests__/renameGate.test.ts`
  - `the working tree has no residual old name in non-test src or the current docs`
- `scripts/__tests__/upgradeDocs.test.ts`
  - `the section the release note links to exists under that anchor and carries the first-start, repair, and rollback steps`
- `scripts/__tests__/releaseUpgradeNote.test.ts`
  - `names each renamed default before and after, and links the tagged README notes`

### 6.2 README session sections

2 tests.

- `scripts/__tests__/renameGate.test.ts`
  - `the working tree has no residual old name in non-test src or the current docs`
- `scripts/__tests__/upgradeDocs.test.ts`
  - `the rollback SQL undoes the server's stored-target rewrite: kawai:@N becomes agentboard:@N, other rows stay`

### 6.3 Service READMEs

2 tests.

- `scripts/__tests__/upgradeDocs.test.ts`
  - `systemd/README.md: every legacy name sits in its upgrade section, which links to the README notes`
  - `launchd/README.md: every legacy name sits in its upgrade section, which links to the README notes`

### 6.4 Visible strings, comments and lockfile

2 tests.

- `scripts/__tests__/renameGate.test.ts`
  - `the working tree has no residual old name in non-test src or the current docs`
  - `negative control: each allowlist rule admits only its own lines`

### 6.5 Main spec Purposes

1 test.

- `scripts/__tests__/renameGate.test.ts`
  - `no main spec Purpose names the old product`

Process evidence: The gate is `scripts/__tests__/renameGate.test.ts`. After
this archive its Purpose check keeps one allowance, which `verification.md`
records.

### 6.6 Archive-time re-derivation

No test applies.

Process evidence: Re-derivation: note-510c6090-1807-4b7f-b19c-f0624c0a3280
at `6ff548db4009`. Each MODIFIED block, diffed against its main requirement
with the rename normalized, left 0 residual lines on the shared
requirements, chat-debug, openspec-visibility and the release job
requirement; the other residuals were the change's own behavior. It holds
after the second merge of master
(note-8742f152-c6c9-4ba3-a998-93d008b89de6). This archive derived the blocks
again against `2994c50b`; see `verification.md`.

### 6.7 Final campaign

No test applies.

Process evidence: The campaign is the accepted result's own record, which
`verification.md` keeps with its earlier failed runs
(note-705b83f4-011a-43ff-a37d-d821230bda24,
note-58a2a277-e712-4653-a7e9-f6f546c7fcc3,
note-0b5837f1-2a1d-4f97-b819-bdbbb4305f51 and
note-92447f44-d60c-4e52-a399-572205c0ee6e).

### 6.8 Group 6 checkpoint

2 tests.

- `scripts/__tests__/renameGate.test.ts`
  - `negative control: a residual name injected outside the allowlist in a scratch repository is reported, and the compat sites are not`
  - `the working tree has no residual old name in non-test src or the current docs`

Process evidence: Group 6 checkpoint:
note-f1df0e6f-8515-488f-b75e-95e3c63a266a, head `6ff548db4009`; the gate's 4
tests passed; its two in-test negative controls are cited above and its live
control is described in the note.

### 6.9 Live cutover (owner-only, open)

No test applies.

Open item: OPEN, owner-only (X1). Not performed, scheduled or claimed by any
agent; the owner performs and records it.
