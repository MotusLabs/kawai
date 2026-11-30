# Proposal

## Why

An own `__proto__` launch-env entry can be stored today, because the store's name rule accepts it. It is then lost without a word before the child process runs: the agent runtime's `resolveLaunch` copies the child environment by assignment, and node:child_process loses the key. The operator sees the entry in Settings and never learns that no launch received it. `constructor` and `prototype` already survive both steps, and secret-source names already follow the upper-case catalog rule. On 2026-11-30 the owner chose to refuse the name (parent task-23b74fba) over delivering it to the child.

## What Changes

- `__proto__` is an invalid variable name at every source that admits one. The credential store's set, reclassify, and Settings import refuse it with `invalid-name` before any file change or registry call, and a store document that holds it reads as malformed.
- The one-time Settings-map migration stores every other valid entry, records `__proto__` in its names-only `skipped` list, and completes.
- `AGENTBOARD_CHAT_ENV` parsing and the Settings chat-env name checks treat it as an invalid name. The Settings form has no name rule of its own: it shows the server's refusal.
- Both launch branches leave an inherited `__proto__` variable out, each with one names-only log line: the Claude delivery copy and the Codex spawn env (`codexSpawnEnv`). No Claude or Codex launch fails because of it.
- The agent runtime's `resolveLaunch` refuses an own `__proto__` entry with a typed configuration error naming the entry.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `provider-credentials`: adds the requirement "`__proto__` is not a credential or launch-env name".

## Impact

- Code: `src/server/chat/credentialStore.ts`, `credentialStoreDocument.ts`, `credentialMigration.ts`, `credentialComposition.ts`, `chatProviderEnv.ts`, `codexProfiles.ts`, `src/client/components/ChatProviderSettings.tsx`, and `packages/agent-runtime/src/process/launch.ts`.
- Docs: `docs/claude-session-profiles.md` ("Credential store").
- A store that already holds `__proto__` is not repaired: it reads as malformed and the operator repairs it by hand. The rules for every other name, the entry caps, the value rules, and the never-salvage rule are unchanged.
