# Tasks

`providers-and-workers` section 4 (provider cooldown) landed in #219. Groups 2, 3.2–3.4 and 5 start only once its section 5 (per-provider usage) is on master too. Bring that master into the branch first, and confirm `cooldownFor`, `limit_window` and the per-provider `UsageLimitStore` exist.

## 1. Credentials and catalog

- [x] 1.1 Verify the auth precedence first (design Risks). With the host `CLAUDE_CONFIG_DIR` and its claude.ai login present, run one Claude Code turn with `ANTHROPIC_BASE_URL=https://openrouter.ai/api`, `ANTHROPIC_AUTH_TOKEN` set to a capped inference key, and `ANTHROPIC_API_KEY=""` and `CLAUDE_CODE_OAUTH_TOKEN=""`. Confirm the turn succeeds and `/api/v1/key` usage grows. Record the result in design.md D3. If the login wins, amend D3 with the per-provider `CLAUDE_CONFIG_DIR` before continuing.
- [x] 1.2 Parse `authTokenEnv` and `balanceKeyEnv` on providers in `catalogParse.ts`. Accept them only in shipped and user-level `providers.json`, with the env-identifier pattern. Reject them in project files and in any `profiles.json`, naming the file and field. Add `CLAUDE_CODE_MAX_OUTPUT_TOKENS` to `PROFILE_CONTROLLED_ENV`. Verify `profileCatalog.test.ts` cases for each scenario of "Trusted providers may name their credential variables" and "Catalogs may cap the output reservation".
- [x] 1.3 Refuse a project-level file that sets `ANTHROPIC_BASE_URL` on a provider that has a trusted credential variable (design D2), while model-mapping overlays still apply. Verify tests for both scenarios of "A credentialed provider's route comes only from trusted catalogs", plus a key-order-independence case like `providers-and-workers`' two-pass rule. Also verify the three new scenarios: "Project overlay blanks the base URL" (an empty value rejects the file like any other), "Credentialed provider without a base URL", and "Credentialed provider names an executable" (on the provider and on one of its models), each naming the provider and leaving other files usable.
- [x] 1.4 Implement withholding and injection (design D3): add `withheldCredentialNames(catalog)` in `chatProviderEnv.ts`. Make `resolveClaudeProfile` always return an explicit, filtered `env`, including no-override defaults and executable-backed profiles. For credentialed providers, set `ANTHROPIC_AUTH_TOKEN` from the named variable and blank `ANTHROPIC_API_KEY` and `CLAUDE_CODE_OAUTH_TOKEN` in both the env and `settings.env`. Use the same resolution in the availability probe. The base-URL pin (task 1.7) is part of the same launch path. Verify `claudeProfiles.test.ts` covers every scenario of "Named credential variables are withheld from every agent", and that `bun scripts/verify-claude-profile-settings.ts`, extended with a credentialed loopback provider, shows the bearer token reaching the mock gateway and no `x-api-key`.
- [x] 1.5 Gate auth for credentialed providers on their own variable (design D4) in `ChatSessionManager.authOk` and `chatAuth.ts`, with a refusal naming the provider and variable. Skip account notices for these sessions. Verify `chatSessionManager.test.ts` cases for "Key variable missing" with a host login present, and "No login-expiry notice".
- [x] 1.6 Add the `openrouter` provider to `config/providers.default.json` (design D5). Document `authTokenEnv`, `balanceKeyEnv`, the trust and withholding rules, `CLAUDE_CODE_MAX_OUTPUT_TOKENS`, the inference-versus-management key split, and the user-level copy of the entry in `docs/claude-session-profiles.md`. Update the AGENTS.md profiles wording on credentials. Verify that `shippedCatalog.test.ts` resolves the three models to provider `openrouter` with the listed mappings, and that a test loads the doc's user-level fenced block through `resolveProfileCatalog`.
- [x] 1.7 Pin the credentialed provider's base URL on every launch that receives its key (design D3). Whenever `resolveClaudeProfile` injects an `authTokenEnv` value, set `ANTHROPIC_BASE_URL` to the provider's trusted base URL, and the transport variables to the server environment's own values or empty, in both `env` and `settings.env`. This applies on the overrides path and on the no-override path, which must then build a settings layer. Keep the token out of `settings.env`. First confirm, as part of task 1.1, which transport variables Claude Code applies from settings `env`, and record the set in design.md D3. Verify `claudeProfiles.test.ts` with one case per scenario of "A credentialed provider's base URL is pinned on every launch":
  - "Project settings cannot redirect the base URL": the resolved `settings.env.ANTHROPIC_BASE_URL` is `https://openrouter.ai/api`. Extend `bun scripts/verify-claude-profile-settings.ts` with a project `.claude/settings.json` pointing at a second loopback mock, and show the bearer token reaching only the first mock.
  - "User settings cannot redirect the base URL".
  - "Project settings cannot add a proxy": `settings.env.HTTPS_PROXY` is empty when the server sets none, and equals the server value when it does.
  - "Token stays out of the flag settings": `settings.env` has no `ANTHROPIC_AUTH_TOKEN` and no key value anywhere in it.
  - A no-override credentialed profile still gets the pinned layer. Break the pin and confirm these cases fail.
- [x] 1.8 When `codex-chat-sessions` lands its launch path, that path uses the same withholding (`withheldCredentialNames` over the catalog resolved for the project path), so no Codex agent receives a named credential variable. Verify a Codex launch test where the server environment holds `OPENROUTER_API_KEY` and `OPENROUTER_MANAGEMENT_KEY`, and the Codex agent's environment contains neither. If `codex-chat-sessions` lands first, do this within this change. Otherwise `codex-chat-sessions` takes it on. (State at the 2026-10-19 rebase: master has no Codex launch path yet, so `codex-chat-sessions` takes it on; 3.1's Codex carve-out scenario belongs to the same follow-up.)

## 2. OpenRouter usage

- [x] 2.1 Add `src/server/chat/openRouterUsage.ts`: strict-shape parsers for `/api/v1/key` and `/api/v1/credits` responses into a `ChatUsageReport` with meters, labels, periods, status and `remainingUsd`, per design D6. Use the spike's captured shapes as fixtures, with the key value removed. Verify unit tests for every scenario of "An OpenRouter key's caps and budgets render as meters", "Account credits render when a balance key is configured", and "An exhausted OpenRouter meter reports a limited status", plus malformed bodies recording no data.
- [x] 2.2 Select the adapter by base URL host in the manager's provider pull (an `openrouter.ai` host never probes Z.AI and keeps the host-login pull suppressed). Read the session's effective token for `/key` and the server-side `balanceKeyEnv` value for `/credits`. Log refusals without key material. Verify `chatSessionManager.test.ts` with an injected fetch: one `/key` request and no quota request for "OpenRouter session starts", "Key refused" keeping the SDK pull suppressed, and a 403 from credits dropping only that meter. Add a case for "Key endpoint missing or failing" (404, 5xx, malformed, transport error: no quota request and the SDK pull stays suppressed), the MODIFIED scenarios "Own usage endpoint never falls back to the host login" and "Own usage endpoint is never probed", and "Agent report in an own-endpoint session" (a pushed or `/usage` report in an `openrouter` session is not kept for the provider). Also verify that the logged text contains no key.
- [x] 2.3 Refresh OpenRouter pulls on the 10-minute cadence while a non-archived session of the provider has a started agent, and stop when none qualifies. Schedule the extra pull after a turn carrying `providerCostUsd`: 30 s later, at most once per provider per minute. Background quota observation does not start these pulls. Verify fake-timer tests for "Balance change appears without a turn", "OpenRouter pulls stop without live sessions" and "Several quick turns", anchored on `Date.now()` per the CI Bun 1.3 rule.
- [x] 2.4 Update the usage bullet of AGENTS.md and the usage section of `docs/claude-session-profiles.md` for the OpenRouter source. Verify by review against the `chat-usage-limits` delta.

## 3. Credit limits

- [x] 3.1 Treat HTTP 402 as a final limit in `limitSignals.ts` (`assistantLimitSignal` and `retryLimitSignal`), whatever the class. Record it with `limit_window = 'credit'` and no reset. Verify `limitSignals.test.ts` with the spike's exact assistant frame (`error: "unknown"`, `API Error: 402 This request requires more credits…`), plus a `billing_error` 402 case, and "A Codex session's 402 is not a credit limit here" (a Codex-runtime turn's 402 records no `credit` event through this path).
- [x] 3.2 Implement the bounded credit cooldown in the provider cooldown (design D8): the one-hour rule, plus an in-memory early end fed by OpenRouter usage reports' `remainingUsd`, applied as the event's known reset so `cooldownFor`'s own rule decides. Verify `limitEvents` and cooldown tests for "Owner tops up", "The first pull only sets the baseline", "No balance source", and "Restart during a credit cooldown" (a fresh process applies only the hour, whatever later pulls report).
- [x] 3.3 Make limit outcomes take `otherwise` for credit events, and make the waiting reason, `waitingLabels.ts`, and the urgent-mail refusal say "out of credit" with the latest end. Verify `limitOutcomes.test.ts` for "Group parks short resets" (forwarded, never parked, forward excludes `openrouter`) and a `TeamMailService` refusal test for "Urgent mail to a member out of credit".
- [x] 3.4 Update the Limits bullet of AGENTS.md and the Limits section of `docs/routing/README.md` for 402 credit limits. Verify by review against the `profile-limit-handling` delta.

## 4. Provider-reported turn cost

- [x] 4.1 Sum `message_delta.usage.cost` over a turn's `stream_event` frames in `ChatSessionDriver`, and emit `providerCostUsd` on `turn_completed` when any was present (additive in `src/shared/chat.ts`). Verify `chatSessionDriver.test.ts` with the spike's frames: the sum is 0.001064075 against `total_cost_usd` 0.042563, and a turn with no cost field has no `providerCostUsd`.
- [x] 4.2 Show `providerCostUsd` in `ChatMessages.tsx`'s completion summary in place of the estimate, with the provider-reported hover text. Verify a client test for "OpenRouter turn" and "Provider without reported cost".

## 5. Integration

- [x] 5.1 Run `bun run lint && bun run typecheck && bun run test` on the final head, and `openspec validate openrouter-provider --strict`. Verify all pass.
- [ ] 5.2 Do a live check with a capped inference key in `OPENROUTER_API_KEY` and a management key in `OPENROUTER_MANAGEMENT_KEY`. An `openrouter-haiku` chat completes a turn; the usage bar shows the key cap and credits meters; the completion summary shows the provider-reported cost; a Bash tool `env` in an `openrouter` and in a GLM session shows neither key variable. Spending the cap records a `credit` event and cools `openrouter`. Delete the test key afterwards. Verify by recording the observations in the PR description, with no key material.
  Recorded unverified at archive (2026-12-04): no live check ran and no key
  was handled; the owner chose the recorded-unverified disposition (plan r2
  A3 and X3).

## 6. Closeout (proposed 2026-11-18)

- [x] 6.1 **Owner gate.** The owner runs task 5.2 with their own keys, or records at archive that 5.2 is unverified. No agent runs it, waives it, or invents its observations.
- [x] 6.2 Add `@covers: <capability> › <requirement> › <scenario>` annotations above existing tests for the scenarios design "Closeout map" lists, after a citation preflight that resolves every literal title; add a test only where a mapped scenario has none (test-only edits). Verify: `scripts/__tests__/specCoverageGuard.test.ts` and the touched files pass; `bun run check --full-properties` on the clean committed head under pinned Bun 1.4.3.
- [x] 6.3 Before archiving, diff each MODIFIED block against the then-current main spec (`openspec validate openrouter-provider --strict` plus a block-by-block scenario-name diff); re-derive it if main changed. Then sync and archive, before any relay change that REMOVES "The shipped catalog includes OpenRouter". No `process-observability` partition change waits for this archive (disjoint capabilities).

## Workflow follow-up

- Archive order (historical, superseded by task 6.3 and proposal "Closeout status"): `process-observability`, then `providers-and-workers`, then this change (design Risks). This change's MODIFIED `chat-usage-limits` blocks restate the text those two produce together, so archiving it earlier would drop their wording. Before archiving, diff each MODIFIED block against the then-current main spec. If either change rewrote the requirement again, re-derive the block.

## Landed evidence (archive reconciliation, 2026-12-04)

Items 1.1 to 5.1 were ticked before this archive and their work is on master:
items 1.1 to 1.7, 3.2 to 3.4, 4.1 and 4.2 with the implementation (PR #212,
merged 2026-10-20 05:26:55 +0400 as
`ed7143cd1cad9daca489ad0dd274c62573e03166`), item 1.8 by PR #245 (merged
2026-10-20 09:43:34 +0400 as
`17fa035142f30f6b1718956971604203502f515a`), items 2.1 to 2.4 and 5.1 by
PR #248 (merged 2026-10-20 11:29:59 +0400 as
`2998ebaf1fc993efaac2fb25aa810b23e3568a5e`), and item 3.1 by PR #274 (merged
2026-10-22 02:29:06 +0400 as
`45b748777ca6bfb523fdef472b7b32cbbd7c7b82`). The closeout annotations of item
6.2 landed by PR #459, merged 2026-11-24 05:39:52 +0400 as
`6b246650971fea936cab7a855be379348646fb74`; its accepted result is
`result-8539c233-5861-41ed-9522-7df9ada390cb` at
`8504812a69f86a395c89f0c31c932560fb3b4d24`. Paths and test titles below are
on master `169519ea`, which contains all of them.

- 1.1: recorded in `design.md` D3, "Verified (task 1.1, 2026-10-18, Claude
  Code 2.1.302)": with the host login present, the environment token won and
  reached a loopback mock gateway as a bearer token with no `x-api-key`. A
  verification record; no unit test.
- 1.2: `authTokenEnv` and `balanceKeyEnv` in `src/server/chat/catalogParse.ts`
  (`CREDENTIAL_NAME_FIELDS`; `CLAUDE_CODE_MAX_OUTPUT_TOKENS` is a
  profile-controlled variable there). Tests in
  `src/server/__tests__/profileCatalogCredentials.test.ts`: "a user-level
  provider names its token and balance variables", "a project providers.json
  setting authTokenEnv is rejected naming the file and field", "a project
  providers.json setting balanceKeyEnv is rejected naming the file and
  field", and "malformed variable name "my key" is rejected naming provider
  and field"; in `src/server/__tests__/claudeProfiles.test.ts`: "provider
  caps output tokens: the provider value wins over the inherited
  environment".
- 1.3: tests in `src/server/__tests__/profileCatalogCredentials.test.ts`:
  "a project overlay redirecting the provider is rejected whole", "a project
  overlay changing a model mapping applies", "an empty base URL in a project
  overlay is rejected too", "holder placed (production path): a credentialed
  provider without a base URL is dropped", "a trusted file giving a
  credentialed provider an executable is refused whole, naming both", and
  "holder placed (production path): an executable re-homed onto a
  credentialed model is dropped".
- 1.4: `withheldCredentialNames` in `src/server/chat/chatProviderEnv.ts`,
  imported by `src/server/chat/ClaudeProfiles.ts`. Tests in
  `src/server/__tests__/claudeProfilesCredentials.test.ts`: "another
  provider's session cannot read either variable", "a default launch without
  overrides passes an explicit filtered environment", "a credentialed
  provider's session sends its own key as the bearer token", and "project
  settings cannot restore an API key: the flag layer blanks it".
  `scripts/verify-claude-profile-settings.ts` is on master.
- 1.5: tests in `src/server/__tests__/chatSessionManager.auth-gate.test.ts`:
  "a credentialed provider needs its own key variable, whatever host login
  exists"; in `src/server/__tests__/chatSessionManager.notifications.test.ts`:
  "a credentialed provider session shows no host-login expiry notice".
- 1.6: the `openrouter` entry of `config/providers.default.json` and the
  "Provider credentials" section of `docs/claude-session-profiles.md`. Tests
  in `src/server/__tests__/shippedCatalog.test.ts`: "the three tier
  OpenRouter models resolve to provider openrouter with its key names and
  mappings"; in `src/server/__tests__/claudeProfiles.test.ts`: "the docs'
  user-level OpenRouter block is the shipped entry and resolves with its key
  names"; in `src/server/__tests__/claudeProfileRoutes.test.ts`: "New Session
  offers the three OpenRouter models grouped under OpenRouter".
- 1.7: tests in `src/server/__tests__/claudeProfilesCredentials.test.ts`:
  "project settings cannot redirect the base URL: both layers carry the
  trusted URL", "user settings cannot redirect the base URL either: the pin
  rides the flag layer of a minimal profile", "project settings cannot add a
  proxy: transports pin to the server values or empty", and "project settings
  cannot restore an API key: the flag layer blanks it". The five transport
  variables are confirmed in `design.md` D3.
- 1.8: the Codex spawn withholds the catalog-named variables. Test in
  `src/server/__tests__/codexSpawnEnv.test.ts`: "the catalog-named credential
  variables never reach the child (openrouter-provider 1.8)".
- 2.1: `src/server/chat/openRouterUsage.ts`. Tests in
  `src/server/__tests__/openRouterUsage.test.ts`: "Capped key: one key_limit
  meter with $0.04 left, 20% used, no reset, no period", "Daily budget: a
  24-hour period and the reported reset; weekly carries 7 days", "Uncapped
  key: no budgets and a null limit produce no meter", "Unknown budget scope:
  the raw scope value labels the meter", "Management key configured: $40
  purchased, $15.57 used → Credits · $24.43 left at ~39%", and "Cap spent:
  remaining 0 reports a limited status".
- 2.2: tests in
  `src/server/__tests__/chatSessionManager.provider-usage-openrouter.test.ts`:
  "an OpenRouter session start pulls /api/v1/key with the session key, never
  the quota endpoint", "a failing key endpoint (a 404) records no data and
  keeps the host-login pull suppressed" (with a server error, a foreign body
  and a transport error as its three siblings), and "agent reports are not
  kept for an own-endpoint provider". The refused key and the no-fallback
  cases are the `test.each` rows 401 and 403 of "a key pull refused with %s
  records no data and never shows the host plan".
- 2.3: tests in
  `src/server/__tests__/chatSessionManager.provider-usage-openrouter.test.ts`:
  "a topped-up balance appears through the scheduled pull without a turn"; in
  `src/server/__tests__/chatSessionManager.provider-usage-cadence.test.ts`:
  "archiving the last live session stops the OpenRouter pulls"; in
  `src/server/__tests__/chatSessionManager.provider-usage-costs.test.ts`:
  "several quick costed turns cause one extra pull about 30 s after the
  first".
- 2.4: commit 7cc41fed (PR #248) documented the OpenRouter usage source in
  AGENTS.md and `docs/claude-session-profiles.md`. On master, AGENTS.md's
  usage bullet has moved to `docs/architecture/chat.md` (commit 066b6ba7),
  and the OpenRouter source is specified in the "Provider usage" section of
  `docs/claude-session-profiles.md`. Documentation only; no test.
- 3.1: HTTP 402 in `src/server/chat/limitSignals.ts`. Tests in
  `src/server/__tests__/chatSessionManager.usage.test.ts`: "an OpenRouter
  turn's 402 assistant error records one final credit event for the profile
  and provider" and "a billing_error 402 on another provider records a final
  credit event with no reset"; in
  `src/server/__tests__/codexChatLifecycle.test.ts`: "a Codex 402 records no
  credit limit event (openrouter-provider 3.1)".
- 3.2: tests in `src/server/__tests__/limitEvents.test.ts`: "Owner tops up:
  the provider leaves cooldown at the pull that shows credit grew", "The
  first pull only sets the baseline: readings before the event are ignored",
  "No balance source: the provider cools for one hour after the event", and
  "Restart during a credit cooldown: a fresh store applies only the hour,
  whatever later pulls report".
- 3.3: tests in `src/server/__tests__/limitOutcomes.test.ts`: "Group parks
  short resets: a credit limit forwards with a handoff package outside the
  cooling provider, never parks"; in
  `src/server/__tests__/teamMailboxTools.test.ts`: "Urgent mail to a member
  out of credit is refused saying so and when the cooldown ends at the latest
  (openrouter-provider D8)".
- 3.4: commit e4656118 (PR #212) documented 402 credit limits in AGENTS.md
  and `docs/routing/README.md`. On master the Limits bullet has moved to
  `docs/architecture/routing.md`, and the "Credit limits (HTTP 402)" section
  stays in `docs/routing/README.md`. Documentation only; no test.
- 4.1: test in `src/server/__tests__/chatSessionDriver.test.ts`:
  "turn_completed carries the provider-reported cost summed over the turn's
  stream, beside the SDK estimate" (0.001064075 against an estimate of
  0.042563; a turn without a cost field carries none).
- 4.2: tests in `src/client/__tests__/chatTranscriptRows.test.tsx`:
  "OpenRouter turn: the provider-reported charge replaces the estimate,
  explained on hover" and "Provider without reported cost: the SDK estimate
  shows as before".
- 5.1: on `8504812a`, `bun run check --full-properties` exited 0 (11643 pass,
  0 fail; record `2499a159bff43459…`, Bun 1.4.3) and `openspec validate
  openrouter-provider --strict` was valid.
- 5.2: not run; left unticked, with the note under it. No live call was made
  and no key was handled; the owner chose the recorded-unverified disposition
  (plan r2 A3 and X3).
- 6.1: ticked at this archive: 5.2 is recorded as unverified. No live check
  ran, no key was handled and no observation was invented.
- 6.2: landed in PR #459 (28 test files, 91 added `@covers` lines). On
  master all 78 ADDED or MODIFIED scenarios of this change's deltas (47 ADDED
  and 31 in the four MODIFIED blocks) carry `@covers` annotations, 94 lines
  over 30 test files, for example "OpenRouter turn: the
  provider-reported charge replaces the estimate, explained on hover"
  (`src/client/__tests__/chatTranscriptRows.test.tsx`), "Capped key: one
  key_limit meter with $0.04 left, 20% used, no reset, no period"
  (`src/server/__tests__/openRouterUsage.test.ts`), "agent reports are not
  kept for an own-endpoint provider"
  (`src/server/__tests__/chatSessionManager.provider-usage-openrouter.test.ts`)
  and "several quick costed turns cause one extra pull about 30 s after the
  first"
  (`src/server/__tests__/chatSessionManager.provider-usage-costs.test.ts`);
  `scripts/__tests__/specCoverageGuard.test.ts` passes on master. On
  `8504812a`, `bun run check --full-properties` exited 0 (11643 pass, 0 fail
  across 1064 files; record `2499a159bff43459…`, Bun 1.4.3).
- 6.3: done at this archive (commit `ad7624ed`). `openspec validate
  openrouter-provider --strict` was valid before the move. Each of the four
  MODIFIED blocks was diffed against the current main requirement: main was
  byte-identical to main at the deltas' base (`3525f7c8`, `d4b4ae6c`), so
  every difference is this change's own edit. The blocks keep all 28 scenarios
  main has, edited where the delta edits them, and add 3: "Agent report in an
  own-endpoint session", "Own usage endpoint never falls back to the host
  login" and "Own usage endpoint is never probed". The four requirement texts
  are the delta's reviewed wording, which condenses main's wording to stay
  within 500 characters. The sync into `chat-sessions`, `chat-usage-limits`,
  `claude-session-profiles` and `profile-limit-handling` and the archive move
  are commit `ad7624ed`.
