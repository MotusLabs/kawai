# Proposal

## Why

A project that uses Kawai went through its session transcripts and found that every agent that ever submitted a coverage map had failed at least once first. The counts were 3 to 6 refusals per task, and the Lead's own session was among them. Stronger models only got through by sending probe submissions to work out the format. A weaker model took the refusal text literally: it was told it "needs a list of citations", so it sent a `citations` field, and after 6 refusals it gave up.

The cause is in Kawai:
- Both coverage inputs are declared `coverage: z.unknown()` (`src/server/team/taskTools.ts`), so the JSON schema an agent sees has no shape for them.
- The tool descriptions give no example.
- The refusals stop at the first violation.
- The refusals call the field "citations", but the field is named `tests`.
- No refusal says that the whole result was not recorded.

The fix belongs in the tool surface, where it helps every agent, model, and provider at once. Group-file text is only a per-project workaround.

## What Changes

- **The coverage input has a real schema.** `coverage` on `task_submit_result` and `task_submit_coverage` is advertised as an array of `{ clause, tests[], note? }`. Each field carries a description, and the `tests` field states the `` `path` › `title` `` grammar with a literal example. The Claude MCP server and the Codex dynamic-tool namespace both render it from the one `teamToolTable`.
- **Refusals name the real field and list every violation.** Each refusal:
  - names every malformed clause by its 1-based index and the field at fault (up to a cap);
  - calls the list `tests`, never "citations";
  - names an unknown field such as `citations` on submission and says the cited tests go in `tests`;
  - follows the violations with one valid clause example (JSON-encoded inside the Claude MCP issue envelope; literal on Codex and CLI), before any tool suffix.
- **Refusals say what happened.** A refused `task_submit_result` states that no result was recorded, and that the call can be retried with the map fixed or without `coverage`. A refused `task_submit_coverage` states that no map was recorded.
- **Stored maps stay readable.** Unknown-field refusal applies at submission boundaries (`task_submit_result`, `task_submit_coverage`, `scripts/verify-result.ts`). Stored coverage maps read through `parseCoverage` (`src/server/team/taskResultStore.ts`) tolerate and strip extra clause keys from earlier builds instead of turning into `null`.
- **The tool descriptions carry the shape, an example, and the fallback.** Both tool descriptions state the clause shape, the grammar (including the `›` character, U+203A), and a one-clause example. `task_submit_result`'s description also notes that nothing is recorded until the call succeeds and that after repeated refusals an agent can submit without `coverage` and say so in its report.

*Dropped from the 2026-10-27 source proposal:* edits to `.kawai/groups/{junior,middle,senior}-devs.md` and `.kawai/groups/reviewers.md` (former D6 / tasks 4.1–4.2). Commit `55adb121` moved those role group files out of this repository into user-level `~/.kawai`, and the starter templates in `config/groups/` (shipped in `218a887f`) stay minimal.

Unchanged: the citation grammar, the limits (200 clauses, 500 characters, 10 citations, 500-character note), the check's resolution, the blind-first seal, and the rule that a refused submission writes nothing.

## Capabilities

### New Capabilities
- (none)

### Modified Capabilities
- `task-results`: coverage-map input gains requirements for a described input shape and for actionable refusals. These cover listing every violation, the field named `tests`, unknown fields named on submission while stored maps with extra keys remain readable, an example, and the statement that nothing was recorded. The existing coverage requirements stay as they are.

## Impact

- `src/shared/coverageMaps.ts`:
  - `validateCoverageMap` collects every violation instead of throwing at the first;
  - a pure `coverageMapViolations` feeds the zod schema, the service, and `parseCoverage`;
  - `scripts/verify-result.ts` gets the same messages through the shared module.
- `src/server/team/taskTools.ts`: a precise coverage schema and new descriptions for `task_submit_result` and `task_submit_coverage`.
- `src/server/team/TaskResultService.ts`: refusal wording, including the "nothing recorded" statement.
- `src/server/team/taskResultStore.ts`: `parseCoverage` reads stored maps with unknown clause keys allowed and stripped so historical rows remain readable.
- Both runtimes: the Claude SDK MCP layer (`packages/agent-runtime/src/claude/integrations.ts` via `src/server/chat/provider/claudeRuntimeLaunch.ts`, and `createMailboxServer` in `src/server/team/mailboxTools.ts`) and Codex dynamic-tool dispatch (`packages/agent-runtime/src/codex/tools.ts` and `packages/agent-runtime/src/tools/toolSet.ts` via `src/server/chat/provider/codexRuntimeSupport.ts`) already validate against each tool's zod schema from `teamToolTable`. They now refuse malformed maps before the handler runs, with the same violation messages (JSON-encoded inside Claude's MCP issue envelope, literal on Codex).
- Tests:
  - existing tests updated for the new refusal wording: `src/shared/__tests__/coverageMaps.test.ts`, `src/server/__tests__/taskResultCoverage.test.ts`, and `src/server/__tests__/taskResultCoverageSeal.test.ts`;
  - new test file `src/server/__tests__/coverageRefusals.test.ts` covering the refusal table, property P1, stored-map read compatibility, and the production Claude MCP server and Codex dynamic-tool namespace.
- Docs: `docs/architecture/tasks.md` coverage-maps bullet updated.
- No migration, no wire-protocol change, no client change.
- Out of scope:
  - ToolSearch being unavailable on some providers. Kawai's prompts never tell agents to use ToolSearch.
  - Accepting ASCII `>` as a separator (see design, Non-Goals).
  - User-level role files under `~/.kawai/groups/` and the minimal starter templates in `config/groups/`.
