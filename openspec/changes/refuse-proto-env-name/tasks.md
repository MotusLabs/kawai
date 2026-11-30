# Tasks

This change only ADDS a requirement, so it has no archive-order constraint.

The oracle ids are the task contract's clauses (A1–A7, V1–V4). The mutants are: (a) drop the `__proto__` exclusion from the store name check; (b) make the migration throw instead of skipping; (c) remove the names-only log for an inherited `__proto__` from the Claude delivery copy or from `codexSpawnEnv` (one mutant per branch); (d) remove the resolveLaunch refusal.

## 1. Refuse the name at each source

- [ ] 1.1 `src/server/chat/credentialStoreDocument.ts` and `credentialStore.ts`: `__proto__` is an invalid store name. Set, reclassify, and the Settings import refuse it with `invalid-name` for both kinds, before any file change or registry call, and a store document holding it reads as malformed. Verify A1 and I1. This must kill mutant (a).
- [ ] 1.2 `src/server/chat/credentialMigration.ts`: the one-time Settings-map migration stores every other valid entry, records `__proto__` in its names-only `skipped` list, and completes. Verify A2. This must kill mutant (b).
- [ ] 1.3 `src/server/chat/chatProviderEnv.ts` and `src/client/components/ChatProviderSettings.tsx`: `AGENTBOARD_CHAT_ENV` parsing and the Settings chat-env name checks treat `__proto__` as an invalid name. The form has no name rule of its own; a test drives it with `__proto__` and sees the server's refusal. Verify A3.
- [ ] 1.4 `src/server/chat/credentialComposition.ts` and `src/server/chat/codexProfiles.ts`: both launch branches, the Claude delivery copy and the Codex spawn env (`codexSpawnEnv`), leave an inherited `__proto__` out with one names-only log line each, and no Claude or Codex launch fails because of it. Verify A4 and I1. This must kill both mutants (c).
- [ ] 1.5 `packages/agent-runtime/src/process/launch.ts`: `resolveLaunch` refuses an own `__proto__` entry with a typed configuration error naming it. Verify A5 and I3. This must kill mutant (d).

## 2. Tests

- [ ] 2.1 One table test runs `__proto__`, `constructor`, `prototype`, and a mixed-case legacy name through each source: store set, reclassify, import, document read, migration, `AGENTBOARD_CHAT_ENV`, both chat-env validators, the inherited env on both the Claude and the Codex launch branches, `resolveLaunch`, and a real child. The server validator is a row of the table; the Settings form runs the same four names through the real form in the client test file, and the inherited environment runs in a real helper process that inherited the variable. Verify V1 and I2. It must kill mutants (a)–(d) (V2).
- [ ] 2.2 Replace the old `__proto__` expectations in the existing credential, migration, composition, Table C, chat-env, Codex spawn-env, and client tests, and name each changed title in the result. Verify V3.

## 3. Docs and archive

- [ ] 3.1 `docs/claude-session-profiles.md` ("Credential store") states the rule. Verify A7.
- [ ] 3.2 Add `@covers` annotations for the four scenarios, archive the change, and validate the specs. Verify A6 and V4.
