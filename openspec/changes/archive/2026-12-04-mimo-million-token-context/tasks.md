# Tasks

Planned work (0/10 on master `f52963d0`); retargeted 2026-11-18 (proposal
"Update status"). The task numbers are unchanged.

## 1. Global model defaults and Claude launch composition

- [x] 1.1 Add typed `autoCompactWindow` validation and propagation for legacy Claude profiles, providers, and models through `catalogParse.ts`, `catalogMerge.ts`, `profileCatalog.ts` flatten/re-homing and embedded defaults; refuse it on Codex and executable-backed entries. Commit C2–C4, C5a, C5b and L5 as table-driven cases in the catalog tests. Verify: C2/C3 kill dropped model/nearer/inherited scalar mutants, C4 kills invalid-size acceptance, C5a kills shipped-default leakage into a user-level catalog, C5b kills a project overlay that drops the base scalar, L5 kills cross-runtime/wrapper acceptance.
- [x] 1.2 Add the launch normalization (a focused `src/server/chat/claudeCompaction.ts` called from `claudeSpawnLaunch` in `provider/claudeRuntimeLaunch.ts`): set the window and blank `DISABLE_AUTO_COMPACT`/`DISABLE_COMPACT` (and `CLAUDE_CODE_DISABLE_1M_CONTEXT` under D1's condition) in `launch.childEnv` and `settingsEnv`, after checking C against the spawn's registered-name set and throwing `RegisteredNameRefusal` on a collision before either layer is written. Add W1–W5 in a focused test file. Verify: W1–W3 kill reversed precedence and a single-layer write, W4/W5 kill unconditional composition, and the table kills a normalization that skips the C∩R check or mutates R.
- [x] 1.3 Set shipped MiMo's `autoCompactWindow` to 300000 and add `[1m]` to startup and every tier mapping in `config/profiles.default.json`; update launch assertions and `docs/claude-session-profiles.md`. Verify C1 through `resolveClaudeProfile` and `claudeSpawnLaunch` with an isolated empty home; it must kill each omitted suffix, a wrong Pro/Flash mapping, a wrong URL, and a missing window. Declare `@reads` for repository files read at runtime.

## 2. Agent role configuration and resolution

- [x] 2.1 Parse optional role `autoCompactWindow` and single-line `profileAutoCompactWindow` in `groupFile.ts`, with per-entry warnings, bounds, duplicates, and qualified keys resolved in `groupCatalog.ts` as `profileEffort` is. Add G1–G4 as table-driven cases in `teamGroupFile.test.ts` and `teamGroupCatalog.test.ts`. Verify: G1 kills group rejection for invalid optional fields, G2 kills invalid-entry leakage or sibling loss, G3 kills last-wins duplicates, G4 kills dropping known unlisted overrides.
- [x] 2.2 Add `SessionTeams.compactWindowFor` beside `effortFor`, expose configured values in `workspaceRead.ts` and `src/shared/teamWorkspace.ts`, and document fields, precedence, warnings, and the runtime boundary in AGENTS.md and the profile guide. Verify W1/W2 at the resolver and V1 in workspace read tests.

## 3. Runtime wiring and effective context reporting

- [x] 3.1 Wire a `getCompactWindow` callback from `ChatSessionManager.ts` (beside `getEffort`, `:2878`) through `ChatSessionDriverOptions` into `claudeSpawnLaunch` so every start and respawn applies it before the package, the tracker, `onSpawn`, and the settings observation consume the launch. Production-composition tests in `chatSessionGroups.test.ts` (or a focused adjacent file): L1 for human-created and staffed members; L6 through the existing `registeredNames*` wiring (driver created first, name registered after, binding removed, then start and respawn assert the names-only settled failed send and zero package launches, Default and named/credentialed branches); L7 as the noncolliding control. Verify: L1 kills an omitted callback, a single-layer write, a retained disable switch, or a tracker seeded from the catalog instead of the role; L4 kills composition on Codex/wrapper launches. (Checkpoint: this is the first production path, before 1.1/2.1 expand.)
- [x] 3.2 Add edit/removal/restart coverage and concurrent-session isolation, plus property P1 (seed `0x4d494d4f`, 128 cases). Verify: L2 kills caching the role value across spawns; L3/P1 kill shared env mutation or reuse of another session's value; W4/W5 kill changes to untouched profiles.
- [x] 3.3 Extend context tests with the normalized 300K launch and an explicit report/reserve fixture; document configured window versus displayed threshold. Verify M1 kills a hard-coded 1M/300K threshold or discarded report precedence; existing reserve/approximation tests stay green.

## 4. Integration acceptance

- [x] 4.1 **Owner gate (credentialed).** With the owner's MiMo credentials and consent only, run a disposable smoke with the minimum supported CLI (`CLAUDE_CODE_MIN_VERSION`, 2.1.289; a newer CLI does not certify it and no baseline bump is authorized) and a minimal prompt; record CLI version, recognized capacity, effective `isAutoCompactEnabled`/window, raw report/threshold/reserve fields per their versioned meanings, and accepted untagged Pro and Flash model ids. Save a redacted report fixture. If credentials, the baseline CLI, or report access are unavailable, record R1 as unverified; never waive or invent it, never touch a live chat.
- [x] 4.2 Run affected tests while iterating, then citation preflight, `bun run check --full-properties` on the clean committed head under pinned Bun 1.4.3, `scripts/verify-result.ts`, and `openspec validate mimo-million-token-context --strict`. Map every W/C/G/L/M/V/R oracle and P1 to a literal test title or runtime evidence and its killed mutant; name unverified runtime evidence. At archive, add `@covers` for every ADDED and MODIFIED scenario.

## Landed evidence (archive reconciliation, 2026-12-04)

All ten items were implemented on plan execution `task-2ada6af7` and landed
by PR #436, merged 2026-11-18 19:26:14 +0400 as
`d474a0db10c45c385e90251461113a1ebd5e244b`. The accepted result is
`result-35580589-0281-4eca-af98-c7e215e12307` at
`a56c3d0a3aba5928d9cd6cf00386fafe74bbda79`. Paths and test titles below are
on master `169519ea`, which contains both commits.

- 1.1: `autoCompactWindow` in `src/server/chat/catalogParse.ts`,
  `catalogMerge.ts` and `profileCatalog.ts`. Tests in
  `src/server/__tests__/profileCatalogCompactWindow.test.ts`: "C2 a provider
  at 400000 with one model at 300000: that model 300000, its sibling inherits
  400000", "C3 the nearer model value wins; a shipped key re-homed without a
  value keeps its inherited 300000", "C4 a string, boolean, null, fractional,
  99999 or 1000001 rejects its whole file with an actionable error; another
  file stays usable", "C5a a user-level catalog defining mimo without the
  scalar gets no shipped 300000", "C5b a project overlay redefining mimo
  models without the scalar inherits the base 300000", and "L5 a Codex entry
  or an executable-backed Claude entry carrying autoCompactWindow is an
  actionable incompatibility error".
- 1.2: `composeCompaction` and `selectAutoCompactWindow` in
  `src/server/chat/claudeCompaction.ts`, called by `claudeSpawnLaunch` in
  `src/server/chat/provider/claudeRuntimeLaunch.ts`. Tests in
  `src/server/__tests__/claudeCompaction.test.ts`: "W1-W5 resolve role
  profile > role default > catalog scalar > legacy env in both layers; W4/W5
  launch exactly as today", "each composed name that is registered refuses
  names-only before either layer is written; the set never grows", "the 1M
  opt-out joins the composed set only for an explicit [1m] declaration with a
  selected value", and "role window tokens accept plain decimal integers in
  range only".
- 1.3: the `mimo` entry of `config/profiles.default.json`
  (`mimo-v2.6-pro[1m]`, `autoCompactWindow` 300000, `[1m]` on the Sonnet,
  Opus, Haiku and Fable mappings) and "Auto-compaction window" in
  `docs/claude-session-profiles.md`. Test: "C1 resolveClaudeProfile and
  claudeSpawnLaunch tag Pro and Flash [1m], keep the URL, and compose 300000
  in both layers".
- 2.1: `autoCompactWindow` and `profileAutoCompactWindow` in
  `src/server/team/groupFile.ts` and `src/server/team/groupCatalog.ts`. Tests
  in `src/server/__tests__/teamGroupCompactWindow.test.ts`: "the role keys
  parse as plain frontmatter fields and never reject the file", "G1 keeps the
  group, warns and ignores the field, and the valid fallback applies", "G2 an
  invalid, unknown or wrong-qualified entry is warned alone and its sibling
  applies", "G3 two valid keys resolving to one profile: the first written
  wins and the later is warned", "G3 a numeric profile id keeps written order
  against its qualified alias (records list integer keys first)", "G3 a
  repeated written key is consumed by its first occurrence even when invalid;
  a later valid alias supplies the value", and "G4 a known unlisted profile,
  bare and qualified, is warned and still applies to a member on it".
- 2.2: `compactWindowFor` in `src/server/team/sessionTeams.ts`, read out by
  `src/server/team/workspaceRead.ts` into `autoCompactWindow` and
  `profileAutoCompactWindow` of `src/shared/teamWorkspace.ts`; the "Claude
  auto-compaction windows" bullet in `AGENTS.md` and the "Auto-compaction
  window" section of `docs/claude-session-profiles.md`. Tests: "V1 the member
  row exposes the role default, the resolved per-profile map and the
  warnings" (`src/server/__tests__/teamGroupCompactWindow.test.ts`) and "W2
  at the resolver: the role default wins over the catalog while a session
  without the role keeps the catalog value"
  (`src/server/__tests__/claudeCompaction.test.ts`).
- 3.1: `getCompactWindow` on `ChatSessionDriverOptions`
  (`src/server/chat/provider/claudeDriverTypes.ts`), passed by
  `src/server/chat/ChatSessionManager.ts`. Tests in
  `src/server/__tests__/compactWindowManager.test.ts`: "L1 both package
  launches carry the role window in childEnv and settings.env with switches
  blank; tracker and start observation use it", "L6 Default branch: the start
  succeeds, then a respawn and a later start refuse names-only with zero
  launches", "L6 named branch: the start succeeds, then a respawn and a later
  start refuse names-only with zero launches", "L6 credentialed branch: the
  start succeeds, then a respawn and a later start refuse names-only with
  zero launches", and "L7 a noncolliding preference launches at start and
  respawn and leaves the retained set unchanged".
- 3.2: in `src/server/__tests__/compactWindowLifecycle.test.ts`, "L2 the
  running launch keeps its value, the next start uses the edit, and removal
  falls back to the role default then the catalog" and "L3 two concurrent
  sessions: only the first is overridden, the second keeps its default, and
  process.env is unchanged"; in
  `src/server/__tests__/claudeCompaction.test.ts`, "P1 seed 0x4d494d4f over
  128 cases: each session launches its own W resolution and process.env never
  changes".
- 3.3: "M1 window 300000: the first reading is approximate 300000, then the
  report threshold 267000 wins exactly"
  (`src/server/__tests__/compactWindowLifecycle.test.ts`), and the paragraph
  "The configured window is not the displayed threshold" in
  `docs/claude-session-profiles.md`.
- 4.1: not run, ticked on this item's own fallback. No owner credentials or
  consent were available and the CLI on PATH was not the 2.1.289 baseline, so
  R1 is recorded as unverified in `r1-runtime-smoke.md`; the accepted result
  lists "R1 (A5) is UNVERIFIED". No credentialed session, live chat or
  report fixture exists.
- 4.2: on `a56c3d0a`, `bun run check --full-properties` exited 0 (record
  `2ad6298d253c`, Bun 1.4.3), `scripts/verify-result.ts` ran 92 of 92 cited
  titles passing (it exited 1 only on comparisons with other teams'
  branches), and `openspec validate mimo-million-token-context --strict` was
  valid. All 31 ADDED or MODIFIED scenarios carry `@covers` annotations on
  master, checked by `scripts/__tests__/specCoverageGuard.test.ts`; the sync
  into `agent-teams` and `claude-session-profiles` and this archive move are
  this change's archive commit.
