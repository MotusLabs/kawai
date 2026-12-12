# Tasks

## 1. Shared validator, schema, and read compatibility

- [ ] 1.1 In `src/shared/coverageMaps.ts`:
  - add `coverageMapViolations`, `formatCoverageRefusal`, and the exported example and shape-description constants (D2, D4, D5);
  - rewrite `validateCoverageMap` over them, taking optional `{ suffix?, allowUnknownKeys? }` (defaulting to strict unknown-key refusal and no suffix; when `allowUnknownKeys: true`, stripping extra clause keys);
  - refuse unknown clause keys on submission (D3).
  - Verify:
    - commit the refusal table CR1–CR14 verbatim as a table-driven test in the new file `src/server/__tests__/coverageRefusals.test.ts` (annotating covered delta scenarios with `// @covers: task-results › …`);
    - kill these mutants: stop-at-first-violation (CR12, CR13), the "citations" wording restored (CR6), unknown keys stripped on submission (CR10, CR11), the cap removed (CR13), and the hint applied to every unknown key (CR11).
- [ ] 1.2 In `src/server/team/taskTools.ts`, replace both `coverage: z.unknown()` with `coverageInput(tool)` (D1). It is a lenient value with `.meta()` JSON-schema shape and a `superRefine` that reports `formatCoverageRefusal` with the tool's suffix.
  - Verify:
    - CS1 through both production `claudeIntegrationOptions` (`packages/agent-runtime/src/claude/integrations.ts` via `src/server/chat/provider/claudeRuntimeLaunch.ts`) and `createMailboxServer` (`src/server/team/mailboxTools.ts`) `tools/list`, and CS2 through production `codexDynamicTools` (`packages/agent-runtime/src/codex/tools.ts` via `src/server/chat/provider/codexRuntimeSupport.ts`) / `CodexToolSessions.dynamicTools`;
    - kill the mutant that restores `z.unknown()` (CS1, CS2).
    - If CS1 or CS2 shows the `.meta()` keys do not render, stop and raise a design blocker rather than switching to a parser that splits violations across attempts.
- [ ] 1.3 In `src/server/team/TaskResultService.ts` (`submit` and `submitCoverage`), pass the D4 suffixes so a handler-level refusal reads the same as the schema-level one.
  - Verify:
    - CS3–CS5 and CS10 through the production Claude MCP server and Codex dynamic-tool dispatch (hazard M1): on Claude, split assertions into (1) exact `MCP error -32602: Input validation error: Invalid arguments for tool <tool>:` prefix and (2) raw text containing the JSON-encoded refusal while the decoded Zod `issue.message` holds violation lines before the literal valid-clause example, has `exampleIndex < suffixIndex`, and ends with the tool suffix; on Codex, assert `Refused: invalid arguments for <tool>:` plus raw literal violation lines before the valid-clause example, `exampleIndex < suffixIndex`, and refusal payload ending with the tool suffix (followed only by `z.prettifyError`'s `\n  → at coverage` path trailer), including the multiline-issue reproduction CS10 across both runtimes; assert no result, pending check, or reviewer map row is written.
    - CS9 directly against `TaskResultService.submit` and `TaskResultService.submitCoverage` (bypassing runtime tool schemas), asserting both tool suffixes and zero rows written (results, checks, reviewer maps).
    - Kill these mutants: suffix omitted in `TaskResultService` (CS9), suffix omitted in `coverageInput` (CS3–CS5), and the Codex path bypassing runtime schema validation (CS4 — caught by the missing `Refused: invalid arguments for task_submit_result:` prefix even though the handler reparses).
- [ ] 1.4 In `src/server/team/taskResultStore.ts` (`parseCoverage` at `:72`, used for submitter maps at `:240` and newest-readable reviewer-row selection in `reviewerMapsOf` at `:253–270`), read stored coverage JSON with `{ allowUnknownKeys: true }` so each stored row hydrates per row to `{ clause, tests, note? }` (extra keys stripped), matching base readability (`src/shared/coverageMaps.ts:69–103`, where legacy maps already read with extra keys and only corrupt blobs read `null` or are skipped), newest-readable selection per reviewer/result (`:253–270`), and the unchanged blind-first seal (`src/server/verification/resultCheckStore.ts:156–159`; `src/server/team/TaskResultService.ts:347–363, 377–378`) (D3).
  - Verify:
    - CS8a and CS8b in `src/server/__tests__/coverageRefusals.test.ts` (annotated `// @covers: task-results › Coverage refusals are actionable › Stored map with extra clause keys remains readable`):
      - CS8a (sealed per-map read): one fixture modelled on `src/server/__tests__/taskResultCoverageSeal.test.ts:284–300` (review handoff on an older result to `reviewer`; `second` and `reviewer` each have a stored reviewer-map row on a newer result; `reviewer` has no map on the handoff result), with every stored submitter and reviewer map carrying valid `clause`/`tests` plus an extra `status` key, read by sealed `reviewer` through `TaskResultService` (`src/server/team/TaskResultService.ts:347–363, 377–378`; predicate `src/server/verification/resultCheckStore.ts:156–159`; main `openspec/specs/task-results/spec.md:434–441, 465`; I3): (i) each submitter map reads `{ withheld: true, clauses: n }`; (ii) `second`'s legacy reviewer row is absent; (iii) `reviewer`'s own legacy row on the newer result is present, normalized (`status` stripped), with `comparison: null`;
      - CS8b (unsealed per-map read + `parseCoverage`): reading the legacy-map fixture unsealed through `TaskResultService` (and directly via `parseCoverage`) returns the submitter map and the newest readable row per reviewer/result normalized (`{ clause, tests, note? }`, `status` stripped, other reviewers included), while a corrupt stored submitter blob reads `null` and a corrupt-only reviewer row is skipped by `reviewerMapsOf`; plus two unsealed two-row cases for one reviewer on one result: **R1** (two legacy rows with different clause text → only the newer row is returned normalized and the older row is absent) and **R2** (newest row corrupt, older row legacy → corrupt newest row is skipped and the older legacy row is returned normalized);
    - kill the mutant that leaves `parseCoverage` calling strict `validateCoverageMap` without `allowUnknownKeys: true` (CS8a(iii) and CS8b).

## 2. Descriptions, script, and existing tests

- [ ] 2.1 Build both `task_submit_result` and `task_submit_coverage` tool descriptions in `src/server/team/taskTools.ts` from the D5 constants (including the `task_submit_result` fallback sentence).
  - Verify: CS6 parses the example out of each description and validates it through `validateCoverageMap`. Kill the mutant that breaks the example's `›`.
- [ ] 2.2 `scripts/verify-result.ts` prints the collected refusal with no suffix and exits 2 on a malformed coverage file.
  - Verify: CS7 on a CR12 fixture file (in `src/server/__tests__/coverageRefusals.test.ts` or `scripts/__tests__/verifyResult.test.ts`).
- [ ] 2.3 Update message regexes in `src/shared/__tests__/coverageMaps.test.ts`, `src/server/__tests__/taskResultCoverage.test.ts`, and `src/server/__tests__/taskResultCoverageSeal.test.ts` to the new wording.
  - Verify: no test asserts `"list of citations"`; `grep -rn "list of citations" src scripts` is empty.

## 3. Property

- [ ] 3.1 Add P1 in `src/server/__tests__/coverageRefusals.test.ts`: seed `0xC0FE`, declared count 500 looped to `propertyCases(500)` (`src/server/__tests__/helpers/propertyCases.ts`), `mulberry32` written in the test, 20 cases through `TaskResultService.submit` with row counts.
  - Verify: kill the mutant that reports only the first faulty clause, and the one that accepts a map with an unknown key.

## 4. Docs and check

*(Former Section 4 group-file tasks for `.kawai/groups/{junior,middle,senior}-devs.md` and `.kawai/groups/reviewers.md` were dropped: commit `55adb121` moved those role files out of this repository into user-level `~/.kawai`, and `config/groups/` starter templates stay minimal.)*

- [ ] 4.1 Update `docs/architecture/tasks.md` ("Coverage maps and the blind-first seal" bullet) to describe the advertised schema, collected refusals naming `tests`, unknown-key refusal on submission, and lenient stored-map read.
  - Verify: `grep -rn "list of citations" AGENTS.md docs` is empty and `docs/architecture/tasks.md` matches D1–D5.
- [ ] 4.2 Run `bun run check` on the clean committed tree. The result maps each oracle id (CR1–CR14, CS1–CS7, CS8a, CS8b, CS9–CS10, P1) to a test title and a killed mutant, and every delta scenario has a `// @covers:` annotation passing `scripts/__tests__/specCoverageGuard.test.ts`.
