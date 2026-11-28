# Tasks

## 1. Session kind order

- [x] 1.1 In `src/client/components/NewSessionModal.tsx`, render `<option value="chat">AI agent</option>` before `<option value="terminal">Terminal</option>`. Change nothing else on the select. Update UI1 in `src/client/__tests__/newSessionAgentLabel.test.tsx` to expect `[{chat, AI agent}, {terminal, Terminal}]` (K1). Add a test for K2 (change-section open: same order, `terminal` selected) annotated `// @covers: claude-session-profiles › The New Session dialog names agent sessions independently of runtime › Order is independent of the preselection`. Verify: `bun run test src/client/__tests__/newSessionAgentLabel.test.tsx` passes. Mutant: restoring the old order fails K1 and K2.

## 2. Custom command default

- [x] 2.1 Add `DEFAULT_CUSTOM_COMMAND = '/bin/bash'` to `NewSessionModal.tsx`. Use it in `handleCustomSelect()` and in the open block's no-preset branch; leave the unmatched-`initialCommand` branch alone (D1, D3). Verify: `grep -rn "/bin/bash" src/client` names only that constant outside tests (V3).
- [x] 2.2 Commit rows C1–C8 from design.md verbatim as a table-driven test in a new `src/client/__tests__/newSessionCustomCommand.test.tsx` (the modal test file is already over 2,000 lines). Annotate each row's test with its `// @covers: workspace-navigation › Custom terminal command starts from /bin/bash › <scenario>` (C1 Picking Custom fills /bin/bash; C2 Arrowing onto Custom fills /bin/bash; C3 No presets configured; C4 An unmatched initial command is not replaced; C6 Leaving Custom restores the preset command; C8 Creating with the untouched default runs bash; a test that edits the value covers An edited custom command is kept). Update existing tests in `src/client/__tests__/newSessionModal.test.tsx` that expect `''` after Custom: the arrow-wrap test at "Reaching Custom clears the command" should expect `/bin/bash`, and the custom-submit test still types over the value. Verify: `bun run test src/client/__tests__/newSession*.test.tsx` passes. Mutants: `''` in `handleCustomSelect` fails C1/C2/C7/C8; `''` in the no-preset branch fails C3; the default overriding an unmatched initial command fails C4.

## 3. Integration

- [x] 3.1 Run `bun run build`, then `bun run test:e2e` for the specs that drive the New Session dialog (for example `tests/e2e/chat-create.spec.ts` and `tests/e2e/change-seeding.spec.ts`). Fix any spec that relied on the option order or an empty Custom input. Verify: those specs pass.
- [ ] 3.2 Run `bun run check` on the clean committed tree and `openspec validate new-session-dialog-defaults --strict`. Verify: both pass, and the result maps C1–C8, K1, and K2 to test titles and their killed mutants.

## Workflow follow-up

- Archive the change after review, adding the `@covers` annotations its archived scenarios need.
