# AGENTS.md

- Bun 1.x, TypeScript 5.x, React 18, Hono, xterm.js, Zustand, Tailwind.

## Commands

```
bun run dev        # frontend + backend
bun run build      # production build
bun run lint       # oxlint
bun run typecheck  # tsc --noEmit (incremental), a clean rerun on heap failure, then the agent-runtime package project
bun run test       # unit tests
bun run check      # lint + typecheck + tests, cached by content
```

`bun run test` gives each test file fresh temporary database, log, config, and
home directories (HOME points into the run root, so no test reads the real
~/.kawai, ~/.agentboard, or ~/.claude) and runs files with per-file isolation;
a bare `bun test` keeps the old shared-process mode. The preload
(`scripts/test-preload.ts`) also removes the launching shell's provider
variables from every child's `process.env`, so a local run sees what CI sees
(CI exports none): every `ANTHROPIC_*` and `OPENROUTER_*` name,
`OPENAI_API_KEY`, `OPENAI_BASE_URL`, `KAWAI_CHAT_ENV` and its legacy name
`AGENTBOARD_CHAT_ENV`, and every
credential or env name `config/providers.default.json` declares. It goes by
name only, never reading or printing a value. The transport variables
(`HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY`, `NODE_TLS_REJECT_UNAUTHORIZED`,
`NODE_EXTRA_CA_CERTS`) and every other variable pass through unchanged, a
test may set any of these itself, and a bare `bun test` removes nothing. The
removal reaches `process.env` alone: a `Bun.spawn` with no `env` option hands
its child the process's startup environment, so a test that spawns passes
`env`. The suite includes each
workspace package's `packages/*/__tests__/*.test.ts`, and the `@reads` and
`@covers` guards scan them. Non-tmux files run in one parallel `bun test`
step, and the real-tmux files serially after it (`--skip-real-tmux` skips
them). A full run runs a real-tmux file only when the working tree differs
from its merge-base with the local `origin/master` ref (no fetch) in a path
its `// @exercises:` header declares, the file itself, or a shared trigger
(`REAL_TMUX_SHARED_TRIGGERS` in `scripts/planBatches.ts`: the Bun pin,
manifest, lockfile, runner, preload, server entry points, and
`testEnvironment.ts`), or when there is no merge-base; it prints each file's
decision, and a full check records the skipped files and the merge-base.
Explicit file arguments and `--all-real-tmux` run what they name, and
`.github/workflows/nightly-real-tmux.yml` runs every real-tmux file on master
daily, filing failures on the open `nightly-real-tmux` issue. The main batch
can rerun one or two failed files, once each and alone, before real-tmux
starts. It does so in a full run outside `CI=true`, with its own JUnit
reporter, and only if every failed file is unchanged since the local
merge-base with `origin/master`. The exit, Bun summary, and JUnit cases must
agree, with no errors outside tests or ambiguous identities in a failed
file. Each rerun must pass the same tests and keep the first attempt's skip
and todo statuses. An unresolved main-batch failure stops the run before
real-tmux starts. The real-tmux tier finishes every selected file before
rerunning up to two failures, once each and alone. It judges its reruns by
exit code. `--no-retry`, `KAWAI_TEST_NO_RETRY=1`, and a caller's JUnit
reporter disable both retry tiers. Property, matrix, and model tests that
declare 50 or more cases loop to `propertyCases(CASES)`
(`src/server/__tests__/helpers/propertyCases.ts`): local and hook runs
execute the first quarter of the same seeded cases, and CI (`CI=true`) and
`bun run check --full-properties` run the declared count. The runner migrates
one template database per run and exports it as `KAWAI_TEST_DB_TEMPLATE`;
tests open a fresh database with `freshTestDatabase(path)`
(`src/server/__tests__/helpers/testDatabase.ts`), which copies it, while
migration, backup, restore, and startup-refusal tests keep `initDatabase`.
`--skip-slow` excludes the slow tier — every `*.integration.test.ts`
file plus the real-tmux files — and runs the rest; by default both tiers
run. After a full run the runner
records per-file durations to `<git-common-dir>/kawai-checks/timings.json`
(atomic rename) and keeps that run's snapshot beside it (newest five kept),
and the next full run reads that record with `--timings`,
so the slowest files start first; a missing or malformed record runs
unordered, and a filtered run (`bun run test <file…>` or `-t`) never
overwrites the record. After main-batch reruns, the runner publishes only
from a fresh main-batch snapshot. Rerun durations never enter the timings
record. The misplaced-file report judges each file by its
shortest duration across the kept snapshots, so one load-inflated run does
not name it. The default is 4 workers, overridable with `KAWAI_TEST_WORKERS` —
measured as the largest count whose peak process-tree memory stayed within
one serial run's, and capped at the cgroup CPU quota (`cpu.max`, else the
platform parallelism). `bun run test <file…>` runs just those test
files through the same machinery. The runner passes `--timeout=20000` to
every `bun test` child (per-file isolation pays cold-start costs the shared
process amortized); a bare `bun test` keeps Bun's 5 s default, and a later
`--timeout=<ms>` overrides the runner's value.

`bun run check` runs lint, typecheck, and the unit suite in order and records
a full pass under `<git-common-dir>/kawai-checks/`, keyed by a content hash of
the working tree (tracked and untracked non-ignored files) plus the Bun
version and platform. A qualifying recorded pass reports its time and
worktree and runs nothing. A failed or interrupted run records nothing.
`--force` reruns everything. The check reads retries in order from the
runner's `planned.json` manifest and takes their first-attempt failures from
the reports it names. Missing, orphaned or inconsistent evidence fails the
check. A replaced real-tmux first report may be unreadable. The record then
names that retry with unknown failures and omits the test list. Every retry
records the file, tier (`main` or `real-tmux`), and first-attempt failures.
Older retry entries without a tier read as `real-tmux`. The check prints
each retry on fresh and reused passes. Malformed retries invalidate a stored
pass. A full pass also records its case profile (`reduced`, or `full` under
CI or `--full-properties`). `--full-properties` reuses only a `full` pass or
one recorded before profiles existed. `--no-retry` reaches the unit runner
and reuses only a retry-free pass. Records are shared by every
linked worktree and pruned after 14 days or 500 records. The pre-commit hook
(`scripts/pre-commit.ts`) is fast and never records a pass: a source commit
runs lint, typecheck, and the affected fast-tier tests (`scripts/affected-tests.ts`:
tests whose `@reads` header matches a changed path, plus Bun's `--changed`
import following over the working tree — unstaged edits outside the commit
can select tests too, and the hook names them); a docs-only commit runs lint,
typecheck, and the `@reads` matches; a change to the check machinery, a
manifest, the Bun pin, a hook, or a root config (the D2 escapes) runs
`bun run check`; a message-only amend runs lint and typecheck when the
index tree has a recorded pass, else `bun run check`. The pre-push hook
(`scripts/pre-push.ts`) is the certificate: each pushed commit needs a
recorded full pass for its tree on this platform and architecture, under
the running Bun or the Bun the commit's own `.bun-version` pins (no other
version). With no such pass and a pin that differs from the running Bun,
the push is refused at once, naming both and `bun run check` under the
pinned Bun, and no check runs. Otherwise HEAD at that commit and a clean
working tree let it run `bun run check` itself; anything else is refused,
naming the commit and the command (deletions run nothing). The dirty and
changed-during-the-check path lists print each path with its whitespace and
control characters escaped under a leading `//` — a form no listed path can
begin with, since porcelain paths are repository-relative — so a filename
can never read as the network error wording Kawai's push effect retries on;
hidden-entry text stays raw. `bun run check`
and the push refuse an index with skip-worktree or assume-unchanged entries,
which hide edits from the key. So commit freely,
and run `bun run check` on the clean committed tree before every result and
push. A test that reads a repository file at runtime (`AGENTS.md`, `docs/`,
`.kawai/`, …) declares it with a `// @reads: <globs>` header in its first 20
lines; `scripts/__tests__/readsGuard.test.ts` fails on an undeclared literal
path. `bun run test` stays the raw, uncached runner (typecheck keeps its
build info under `node_modules/`, never committed). The root `tsc --noEmit`
runs through `scripts/typecheck.ts` at Node's default heap (a caller's
`NODE_OPTIONS` still reaches tsc): when tsc dies of a heap failure (exit
134, as after a large merge against stale build info) while that build info
exists, the build info is removed and the same command runs once more clean;
every other exit passes through unchanged.

## How It Works

- Single tmux session (default: `kawai`; an `agentboard` session left by an older build is renamed at startup) with one window per project
- Backend discovers windows, streams terminal output via WebSocket. Deflate defaults to outbound non-terminal messages of at least 16,384 encoded UTF-8 bytes for negotiating clients. `KAWAI_WS_DEFLATE=true` compresses all outbound messages for those clients and `false` disables negotiation. The general legacy environment fallback applies.
- Parses Claude/Codex JSONL logs from `~/.claude/projects/` and `~/.codex/sessions/` for status
- Status: unknown -> working -> waiting (derived from log events)
- Codex chats retry a terminal model-capacity failure (`serverOverloaded`) inside the package for at most ten minutes from the first one, with one continuation input and no quota event, cooldown or mail release; Stop, new input, urgent mail and teardown cancel it, and nothing survives a restart (`docs/architecture/chat.md`, "Codex capacity recovery").
- Chat history windows (`bounded-chat-snapshot` D1–D6) send up to 500 events and 512 KiB of delivered event JSON on attach and each earlier page. An oversized newest part can stand alone, and reconnect or search anchors can widen the window. Quiet cuts keep same-turn tool pairs and continuing assistant messages together. The budget includes workspace metadata and the delivered tool payloads (`quiet-tool-rows`): a result output over 2 KiB of JSON string bytes is withheld and delivered empty, and a call input over 2 KiB is withheld and delivered as `null` with a handle, its one-line label of at most 256 serialized bytes; approval inputs stay whole. Expanding a withheld payload downloads it whole over a read-only, session-scoped HTTP route (result text as `text/plain`, call input as JSON) and shows it only once the whole body has arrived. Live chat batches include the envelope in their 256 KiB cap and send individually oversized events alone. A rejected WebSocket send closes the connection for resync. Any inbound message on the current socket settles a liveness deadline, and only a matching armed pong on a visible page samples RTT.
- Claude auto-compaction windows: catalog `autoCompactWindow` (profile, provider, model) and role `autoCompactWindow`/`profileAutoCompactWindow` (warnings only) resolve role profile > role default > catalog > legacy env at each spawn in `src/server/chat/claudeCompaction.ts`, set the window and clear the disable switches in both env layers, and refuse a registered-name collision before spawn; Codex and wrapper launches never compose. Capacity stays in `[1m]` model tags. See `docs/claude-session-profiles.md` ("Auto-compaction window").
- Chat credentials live in the owner-only store `~/.kawai/credentials.json` (`launch-env` or `secret-source`), written only through the write-only `/api/settings/credentials` routes and composed per variable over the process env and `KAWAI_CHAT_ENV`; values never enter SQLite, logs, or client payloads, and the old Settings map migrates once at startup. See `docs/claude-session-profiles.md` ("Credential store") and `docs/architecture/chat.md`.
- Relay providers (`relay-setup-flow`, `fixture-relay`): the setup editor saves a user-level catalog through Kawai's own paths (typed values to the credential store, names only in the file, replace-mode confirmation), bound headers compose into the launch environment, the connection test and model availability run against the relay's real endpoints with table D9 classes on the test card and the live transcript error row, and diagnostics are redacted with the credential snapshot before any sink; the fixture-gated e2e `tests/e2e/relay-setup.spec.ts` proves the flow against a loopback relay. See `docs/claude-session-profiles.md` ("Relay setup") and `docs/architecture/chat.md`.
- Process observability records bounded managed-tool results and streaks without raw tool text or foreign names; collection/recovery and export status stay separate. Read `docs/operations/process-observability.md` before interpreting Tools metrics, activation boundaries, quarantine, or transcript drill paging. Active export does not establish collection completeness or source continuity.
- Apply (plan-revision-apply): only the human moves a running execution onto a newer approved plan revision — a preview, then one transaction over publication rows, task revisions, cancellations, the history row, and the `revision-applied` event, replayed by command id; landed changes are never redefined and manifests never rewritten. See `docs/architecture/plan-execution.md` ("Plan revision apply").
- Chat sessions (Claude Agent SDK and Codex app-server), teams and mailbox, routing and limits, tasks, strategy, plans (supervision, execution, workspace), outbound audit, process metrics, database safety, and the Team page are specified in `docs/architecture/`, one file per area (index: `docs/architecture/README.md`) and one bullet per subsystem. Before changing a subsystem, read its bullet: open the area's file or grep the directory (e.g. `grep -rn '^- Plan execution' docs/architecture/`).

## Structure

- src/server/     Hono backend, WebSocket, tmux/pty management, log parsing
  - `src/server/SessionManager.ts` - tmux window discovery, log parsing, status detection
  - `src/server/index.ts` - Hono routes, WebSocket handling
  - `src/server/chat/` - SDK driver, session lifecycle, transcript replay, subscriptions, and development fixture
  - `src/server/chat/wireTap.ts`, `ChatWireLog.ts`, `ChatWireLogs.ts` - always-on raw protocol capture for the chat debug view
  - `src/server/strategy/` - product strategy store, service, agent tools, and human-action connections; `impactSchema.ts`, `impactStore.ts`, `impactAssessment.ts`, `ImpactService.ts`, `impactRequestBody.ts`, `impactTools.ts` - strategy impact reviews (tables, derived assessment and gate, the owner's decisions, the assessment request, agent tools)
  - `src/server/plans/` - plan store, schema, hashing, approval preconditions, commands, service, lifecycle, agent tools, task link, and human-action connections
- src/client/     React frontend, xterm.js terminal, Zustand stores
  - `src/client/App.tsx` - main UI, keyboard shortcuts
  - `src/client/components/Terminal.tsx` - xterm.js wrapper
  - `src/client/components/chat/` - transcript, approvals, questions, and composer
  - `src/client/components/team/shell/` (`TopBar`, `ModeSwitch`, `TeamSwitcher`, `TeamRail`, `CommandPalette`, `AreaLayout`), `TeamWorkspaceView.tsx` - the Team mode shell and its area host (team-workspace-redesign)
  - `src/client/components/team/today/`, `flow/`, `ConversationsView.tsx`, `MailboxActions.tsx`, `TaskBoard.tsx`, `AgentsView.tsx`, `StrategyBanner.tsx` - Today and its inline controls, the task flow strip and rework controls, Conversations (Threads and Delivery), the Tasks Board, the Agents area, and the Strategy banner
  - `src/client/components/team/ProductStrategyView.tsx`, `StrategyDraftEditor.tsx`, `StrategyRevisionHistory.tsx` - strategy view (the Team page's Strategy area), draft editor, and revision history
  - `src/client/components/team/StrategyImpactReview.tsx`, `ImpactDialogs.tsx`, `PlanImpactBadge.tsx` - the Strategy area's impact sub-view, its Decide and Ask to assess dialogs, and the Plans view's impact badge
  - `src/client/components/team/TeamPlansView.tsx` (the Team page's Plans area), `Plan*Section.tsx`, `PlanCommandDialog.tsx`, `PlanLifecycleControls.tsx`, `planLabels.ts`, `usePlanTargetsRefresh.ts` (the task form's plan pickers); `src/client/stores/teamPlanStore.ts` - Plans view and its store
  - `src/client/stores/chatStore.ts` - ordered transcript and pending requests
  - `src/client/components/chat/ChatDebugPanel.tsx`, `src/client/stores/chatDebugStore.ts` - protocol-frame panel behind the session menu's Debug toggle
- src/shared/     Shared types
  - `src/shared/chat.ts` - SDK-independent chat events and request contracts
  - `src/shared/productStrategy.ts` - SDK-independent strategy records, template content, claim kinds, and canonical hashing
  - `src/shared/strategyImpact.ts` - the pure impact model: dispositions, the gate, plan groups, review states, and their labels
  - `src/shared/plans.ts`, `src/shared/planMessages.ts` - SDK-independent plan records, content, derived states, diff summary, and the plan wire messages

- Data directory: `~/.kawai/` (moved from `~/.agentboard/` on the first start; `docs/operations/database-backups.md`, "The rename to Kawai") contains `kawai.db` (session data), `kawai.log`, `chat-wire/` (per-chat-session raw protocol logs), `chat-workers/` (worker-outcome sidecars), `chat-tasks/` (background-task-outcome sidecars), and `backups/` (database snapshots), all beside the DB

## Git

- Check `git status`/`git diff` before commits
- Atomic commits; push only when asked
- Never destructive ops (`reset --hard`, `force push`) without explicit consent
- Conventional Commits: `feat:`, `fix:`, `docs:`, `refactor:`
- Commit early and often — make small, incremental commits as you work rather than one large commit at the end.

## Critical Thinking

- Read more code when stuck
- Document unexpected behavior
- Call out conflicts between instructions

## Engineering

- Small files (<500 LOC), descriptive paths, current header comments
- Fix root causes, not symptoms
- Simplicity > cleverness (even if it means bigger refactors)
- Aim for 100% test coverage
- Recovery matrix (execution-safety-recovery D11/D17, contract E7): `docs/recovery-matrix.md` maps each fault to its mechanism, owning change, contract, and test (`` `file` › `exact title` ``) or `gap — <reason>`; `src/server/__tests__/recoveryMatrix.test.ts` checks every citation under `bun run test`. A change that adds a recovery mechanism (a startup reconciliation, an inspector, a replay key) or an exclusive slot adds its matrix row in the same change. Every exclusive-slot holder kind ships a liveness predicate and clears orphan holders at startup and whenever the slot is found taken — never leases, epochs, or fencing tokens; results keep their revision pin.
- Spec coverage (independent-verification D8): a test that covers a spec scenario names it with `// @covers: <capability> › <requirement> › <scenario>` directly above its `test`/`it` call (stacked annotations, blank lines, and comments in between are fine); `scripts/__tests__/specCoverageGuard.test.ts` fails the suite when an annotation names no scenario of the main specs or an active change's delta specs, is not directly above a test, or a spec name contains the ` › ` separator — fix the annotation in place, never the guard's grammar. When a change archives, every ADDED or MODIFIED scenario it leaves in the main specs, from an archive dated on or after `since` in `openspec/coverage.json` and not in that file's `exempt` list, needs a covering annotation; add them in the same change that archives it.

## UI Testing

- Verify UI changes in a real browser with Playwright (`bun run test:e2e`, `playwright.config.ts`). The e2e server serves `dist/client`, so run `bun run build` after any source edit.
