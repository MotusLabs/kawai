# Design

## Context

Coverage maps (independent-verification D5) reach Kawai through two `kawai-team` tools:
- `task_submit_result.coverage`
- `task_submit_coverage.coverage`

Both are declared `coverage: z.unknown()` in `src/server/team/taskTools.ts` (`z.unknown().optional()` on `task_submit_result`, `z.unknown()` on `task_submit_coverage`), so the JSON schema has no shape for them. That makes `src/shared/coverageMaps.ts` `validateCoverageMap` the only validator, called by `TaskResultService.submit`/`submitCoverage`, by `scripts/verify-result.ts`, and by `parseCoverage` in `src/server/team/taskResultStore.ts` when re-validating stored SQLite blobs on read (where any throw turns the stored map into `null`). Today `validateCoverageMap` throws at the first violation, calls the list "citations" (`coverage clause 1 needs a list of citations`) while the field is named `tests`, and ignores unknown clause keys — so a clause sent as `{ clause, citations }` reads as "tests missing" and extra keys were persisted verbatim.

Both runtimes render and validate team tools from the one `teamToolTable` (`src/server/team/mailboxTools.ts`) before the handler runs:
- Claude: `src/server/chat/provider/claudeRuntimeLaunch.ts` (`teamToolSet`) into `packages/agent-runtime/src/claude/integrations.ts` (`claudeIntegrationOptions`), plus `createMailboxServer` in `src/server/team/mailboxTools.ts`; the SDK's MCP layer returns `MCP error -32602: Input validation error: Invalid arguments for tool …` with `isError: true`.
- Codex: `src/server/chat/provider/codexRuntimeSupport.ts` (`teamToolSet`) into `packages/agent-runtime/src/codex/tools.ts` (`codexDynamicTools` via `z.toJSONSchema(..., { io: 'input' })`, `dispatchCodexToolCall`) and `packages/agent-runtime/src/tools/toolSet.ts` (`bindToolSet().invoke` -> `safeParse` -> `Refused: invalid arguments for <tool>: …` as `success: false` text).

A handler's thrown message reaches the agent as the tool error text in both runtimes.

A user report from another project found 3 to 6 refusals per coverage submission in every session. A weaker model looped on the word "citations" and gave up. Earlier Kawai sessions recorded the same refusal friction.

## Goals / Non-Goals

**Goals:**
- An agent that reads only the tool schema and description can build a valid map on its first call.
- One refused call tells the agent everything wrong with the map, in the field names it must use.
- An agent knows that a refused `task_submit_result` recorded nothing, and that it can retry without `coverage`.
- One validator, one wording, for both runtimes, the service, and `verify-result.ts`.
- Previously stored coverage maps (including rows written by older builds with extra clause keys) remain readable on read.

**Non-Goals:**
- Changing the citation grammar, for example by accepting ASCII `>` or `::`. The check resolves citations literally, and the recovery matrix shares the grammar. A tolerant parser would need its own normalization decision and its own hazards.
- Changing limits, check resolution, the blind-first seal, or storage schema.
- ToolSearch availability on providers. Kawai's prompts never rely on ToolSearch.
- Editing user-level role files under `~/.kawai/groups/` (moved out of this repository in commit `55adb121`) or expanding the minimal starter templates in `config/groups/` (shipped in `218a887f`).

## Decisions

### D1 — Advertise the shape, keep one validator

The coverage field becomes `coverageInput(tool)`: a lenient zod value whose rendered JSON schema is the precise shape. The schema is:
- `{ type: 'array', maxItems: 200, items: { type: 'object', required: ['clause','tests'], additionalProperties: false, properties: { clause: { type: 'string', maxLength: 500 }, tests: { type: 'array', maxItems: 10, items: { type: 'string' } }, note: { type: 'string', maxLength: 500 } } } }`;
- a description on every property;
- the example clause.

The JSON schema metadata is attached through zod 4's `.meta()`, which both `z.toJSONSchema(..., { io: 'input' })` (`packages/agent-runtime/src/codex/tools.ts`) and the Claude SDK MCP server (`packages/agent-runtime/src/claude/integrations.ts`, `src/server/team/mailboxTools.ts`) merge into the advertised input schema. Parsing runs a `superRefine` over `coverageMapViolations(input)` and, when violations exist, adds a custom issue carrying `formatCoverageRefusal(violations, suffix)` before the handler runs. Each runtime formats Zod validation failures in its own envelope: on Claude, the pinned SDK's MCP layer prefixes `MCP error -32602: Input validation error:` and JSON-serializes the Zod issues array (so multiline violations, quoted field names, and the valid-clause example arrive JSON-escaped inside `content[0].text` and literal once the embedded issue's `message` is decoded); on Codex, `toolSet.invoke` (`z.prettifyError`) prefixes `Refused: invalid arguments for <tool>:` and emits the multiline violations, quoted fields, and literal valid-clause example directly in raw text. Accepting the Claude SDK's JSON-encoded envelope keeps validation at the runtime schema boundary without duplicating handler-side validation.

*Why not a precise zod schema?* zod's own type issues stop `superRefine` from running. A map with a type fault in clause 1 and a grammar fault in clause 3 would then take two round trips, and the type messages would be zod's wording, not ours.

*If rendering fails:* CS1 and CS2 verify `.meta()` rendering on both production runtimes. If either runtime's renderer ever drops `.meta()` keys, treat CS1 or CS2 failure as a blocker pending a design decision rather than shipping a precise zod parser that splits violations across attempts (which would violate the all-at-once refusal requirement).

### D2 — `coverageMapViolations` collects everything

The pure function `coverageMapViolations(input: unknown, options?: { allowUnknownKeys?: boolean }): Violation[]` walks every clause and returns `{ clause: number | null, field: string | null, message }` in clause order, then field order (`clause`, `tests`, `tests[j]`, `note`, unknown keys). `validateCoverageMap(input: unknown, options?: { suffix?: string; allowUnknownKeys?: boolean }): CoverageMap` becomes: compute the violations; if there are none, return the normalized map (`{ clause, tests, ...(note !== undefined ? { note } : {}) }` per clause, stripping any tolerated unknown keys when `allowUnknownKeys: true`); else throw `formatCoverageRefusal(violations, options?.suffix)`.

The format:
- the first 20 violations, one per line, as `coverage clause <i> <field>: <message>` (whole-map violations without a clause prefix);
- `…and <n> more` when there are more;
- then `A valid clause: {"clause":"2.1 Verify","tests":["\`src/a.test.ts\` › \`rejects a stale base\`"]}`;
- then the tool's suffix (when provided).

The 20 cap keeps a 200-clause disaster readable. A non-list input or more than 200 clauses is one whole-map violation, and nothing per clause is reported.

### D3 — Unknown clause fields refuse on submission; stored maps stay readable

A clause key outside `clause`, `tests`, `note` is a violation when `allowUnknownKeys` is false (the default for all submission surfaces: `task_submit_result`, `task_submit_coverage`, and `scripts/verify-result.ts`): `has unknown field "<key>"`. When the key is `citations`, `citation`, `test`, or `coverage`, the message adds `; the cited tests go in "tests"`.

At base, `validateCoverageMap` (`src/shared/coverageMaps.ts:69–103`) ignores extra clause keys, so legacy stored maps already read back with their extra keys via `parseCoverage` (`src/server/team/taskResultStore.ts:72`), and only a genuinely corrupt blob reads as `null` for a submitter map (`:240`) or has its reviewer row skipped by `reviewerMapsOf` (`:253–270`). Applying D3's stricter key check to `parseCoverage` would break those stored rows; under per-row hydration compatibility (invariant H'), `parseCoverage` reads with `{ allowUnknownKeys: true }` so per row, three behaviors match base unchanged: (1) which rows are readable (`parseCoverage`, `:72`, `:240`), (2) which row is selected — the newest readable row per reviewer and result (`reviewerMapsOf`, `src/server/team/taskResultStore.ts:253–270`), and (3) what the blind-first seal shows (predicate reads row existence only at `src/server/verification/resultCheckStore.ts:156–159`; per-map projection at `src/server/team/TaskResultService.ts:347–363, 377–378`; main `openspec/specs/task-results/spec.md:434–441, 465`; I3). The only read difference from base is that returned clauses carry just `{ clause, tests, note? }` with extra keys stripped: while sealed, each submitter map reads `{ withheld: true, clauses: n }`, other reviewers' rows are omitted, and the sealed reader's own selected legacy row on another result reads normalized with `comparison: null`; when unsealed, the submitter map and the newest readable row per reviewer and result (other reviewers included, superseded rows absent, and an older legacy row selected if a newer row is corrupt) read normalized.

### D4 — Wording

Everywhere a coverage message names the list, it says `tests` (the field) or "cited tests", never "citations". The grammar error keeps the term "citation" for one entry, because it names the format: ``"x" is not a citation; use `path` › `title` (› is U+203A, a space on each side)``. The refusal suffixes are:
- `task_submit_result`: `No result was recorded. Fix the map and submit again, or submit without coverage and say so in your report.`
- `task_submit_coverage`: `No coverage map was recorded.`
- `verify-result.ts`: no suffix.

### D5 — Descriptions

`task_submit_result`'s description adds: `coverage (optional): a list of {clause, tests, note?} — clause is a spec scenario or task verify clause; tests are citations \`path\` › \`title\` (› is U+203A); tests: [] declares the clause uncovered. Example: [{"clause":"2.1 Verify","tests":["\`src/a.test.ts\` › \`rejects a stale base\`"]}]. No result is recorded until the call succeeds; after repeated refusals, submit without coverage and note that in your report.`

`task_submit_coverage` replaces "the same clause/citation map" with the same shape sentence and example. Both strings come from shared constants in `src/shared/coverageMaps.ts`, so the example is identical everywhere and CS6 parses it directly.

### D6 — Dropped (group files moved out of repository)

The 2026-10-27 source proposal edited `.kawai/groups/{junior,middle,senior}-devs.md` and `.kawai/groups/reviewers.md`. Commit `55adb121` moved those team role group files out of this repository to user-level `~/.kawai`, and `config/groups/` (added in `218a887f`) stays minimal. D6 and former tasks 4.1–4.2 are dropped; the coverage fallback sentence moves into D5's `task_submit_result` description, and any user-level `~/.kawai/groups/` updates stay with the human.

## Acceptance oracles

### Refusal table (`coverageMapViolations` + `formatCoverageRefusal`)

`i` is the 1-based clause index. `ok` is a valid clause. Every refusal payload from `formatCoverageRefusal` ends with the valid-clause example and the tool's suffix, and a refused tool call writes no result, check, or map row (presented in each runtime's refusal envelope: Claude's JSON-serialized MCP issue array and Codex's literal `Refused:` text).

| id | input | violations (in order) |
|----|-------|-----------------------|
| CR1 | not an array (`"x"`, `{}`, `null`) | one: `coverage must be a list of clauses` |
| CR2 | array of 201 `ok` | one: `holds 201 clauses; at most 200` |
| CR3 | `[ok, 5]` | clause 2: `must be an object with clause and tests` |
| CR4 | `[{tests:[]}]` / `[{clause:"  ",tests:[]}]` | clause 1 `clause`: `needs non-empty text` |
| CR5 | clause of 501 chars | clause 1 `clause`: `is 501 characters; at most 500` |
| CR6 | `[{clause:"x"}]` / `tests:"a"` | clause 1 `tests`: `needs a list of cited tests` (never the word "citations") |
| CR7 | 11 valid citations | clause 1 `tests`: `cites 11 tests; at most 10` |
| CR8 | `tests:["`a.ts` > `t`"]` | clause 1 `tests[1]`: `is not a citation; use \`path\` › \`title\` (› is U+203A…)` |
| CR9 | `note: 3` / 501-char note | clause 1 `note`: `must be text of at most 500 characters` |
| CR10 | `{clause:"x",citations:["`a.ts` › `t`"]}` | clause 1 `tests`: missing; clause 1: `unknown field "citations"; the cited tests go in "tests"` |
| CR11 | `{clause:"x",tests:[],status:"done"}` | clause 1: `unknown field "status"` (no hint) |
| CR12 | faults in clauses 2 and 4 (CR8 + CR4) | both, clause 2 first |
| CR13 | 25 faulty clauses | first 20 listed, then `…and 5 more` |
| CR14 | `[]`, `[ok]`, `[{clause:"x",tests:[]}]`, `ok` with note | none: accepted; stored map deep-equals the input |

Unreachable: a whole-map violation (CR1, CR2) together with clause violations. The walk stops after a whole-map fault by construction.

### Surface table

| id | surface | observable |
|----|---------|------------|
| CS1 | Claude MCP server built from `teamToolTable` via production `claudeIntegrationOptions` (`packages/agent-runtime/src/claude/integrations.ts` + `src/server/chat/provider/claudeRuntimeLaunch.ts`) and `createMailboxServer` (`src/server/team/mailboxTools.ts`), `tools/list` | `task_submit_result` and `task_submit_coverage` `coverage` render D1's shape |
| CS2 | Codex dynamic-tool namespace built from `teamToolTable` via production `codexDynamicTools` (`packages/agent-runtime/src/codex/tools.ts` + `src/server/chat/provider/codexRuntimeSupport.ts`, or `CodexToolSessions.dynamicTools`) | same `inputSchema.properties.coverage` as CS1 |
| CS3 | CR10's input through CS1's Claude MCP `tools/call` | `isError: true`, split into two assertions on `content[0].text`: (1) starts with `MCP error -32602: Input validation error: Invalid arguments for tool task_submit_result:` (proving the runtime boundary refused before the handler ran), and (2) the raw text contains the JSON-encoded form of CR10's lines, valid-clause example, and `task_submit_result` suffix while parsing the embedded Zod issues JSON yields an issue whose decoded `message` holds CR10's lines before the literal valid-clause example, has `exampleIndex < suffixIndex`, and ends with the `task_submit_result` suffix; the task has no result and no pending check |
| CS4 | CR10's input through CS2's Codex dispatch (`CodexToolSessions.call` / `dispatchCodexToolCall`) | `success: false`, raw text starts with `Refused: invalid arguments for task_submit_result:` (proving `toolSet.invoke` refused at the runtime boundary rather than through the handler's `taskSchemas.parse` reparse), contains CR10's literal lines before the literal valid-clause example, has `exampleIndex < suffixIndex`, and its refusal payload ends with the `task_submit_result` suffix (followed only by `z.prettifyError`'s `\n  → at coverage` path trailer); the task has no result and no pending check |
| CS5 | `task_submit_coverage` with CR8 through CS1 and CS2 | Claude: `isError: true`, (1) starts with `MCP error -32602: Input validation error: Invalid arguments for tool task_submit_coverage:`, and (2) raw text contains the JSON-encoded form while the decoded Zod issue `message` holds CR8's literal lines before the literal valid-clause example, has `exampleIndex < suffixIndex`, and ends with `No coverage map was recorded.`; Codex: `success: false`, raw text starts with `Refused: invalid arguments for task_submit_coverage:`, holds CR8's literal lines before the literal valid-clause example, has `exampleIndex < suffixIndex`, and its refusal payload ends with `No coverage map was recorded.` (followed only by `z.prettifyError`'s `\n  → at coverage` path trailer); no reviewer map row in either runtime |
| CS6 | the D5 example parsed out of each tool description by `validateCoverageMap` | accepted |
| CS7 | `bun scripts/verify-result.ts --coverage` on a CR12 file | exit non-zero (exit 2), both violations and example, no tool suffix |
| CS8a | Sealed per-map read: one fixture modelled on `src/server/__tests__/taskResultCoverageSeal.test.ts:284–300` (review handoff on an older result to `reviewer`; `second` and `reviewer` each have a stored reviewer-map row on a newer result; `reviewer` has no map on the handoff result), with every stored submitter and reviewer map carrying valid `clause`/`tests` plus an extra `status` key, read by sealed `reviewer` through `TaskResultService` (`src/server/team/TaskResultService.ts:347–363, 377–378`; predicate `src/server/verification/resultCheckStore.ts:156–159`) | (i) each submitter map reads `{ withheld: true, clauses: n }`; (ii) `second`'s legacy reviewer row is absent; (iii) `reviewer`'s own legacy row on the newer result is present, normalized (`status` stripped), with `comparison: null` — unchanged per-map seal per main `openspec/specs/task-results/spec.md:434–441, 465` and I3 |
| CS8b | Unsealed per-map read and direct `parseCoverage` (`src/server/team/taskResultStore.ts:72, 240, 253–270`; base `src/shared/coverageMaps.ts:69–103`): the legacy-map fixture (plus a corrupt stored submitter blob and a corrupt-only reviewer row), plus two unsealed multi-row cases for one reviewer on one result — **R1**: two legacy rows with different clause text; **R2**: newest row corrupt and older row legacy — read unsealed through `TaskResultService` and directly via `parseCoverage` | the submitter map and the newest readable row per reviewer and result (other reviewers included) read normalized as `{ clause, tests, note? }` with `status` stripped (matching base readability and newest-readable selection, extra keys stripped); in **R1**, only the newer row is returned normalized and the older row is absent; in **R2**, the corrupt newest row is skipped and the older legacy row is returned normalized; a corrupt stored submitter blob still reads `null` and a corrupt-only reviewer row is still skipped by `reviewerMapsOf` |
| CS9 | Direct `TaskResultService.submit` (with CR10) and `TaskResultService.submitCoverage` (with CR8) calls, bypassing runtime tool schemas | `submit` throws CR10's lines, the valid-clause example, and the `task_submit_result` suffix, writing no result or pending check; `submitCoverage` throws CR8's lines, the valid-clause example, and `No coverage map was recorded.`, writing no reviewer map row |
| CS10 | Multiline-issue envelope reproduction (a synthetic multiline custom issue carrying a quoted field name and the literal JSON clause example, or CR10 + CR12) through both CS1's Claude MCP `tools/call` and CS2's Codex `dispatchCodexToolCall` | Claude: `isError: true`, (1) raw `content[0].text` starts with `MCP error -32602: Input validation error:`, (2) raw text contains the JSON-escaped form (newlines/quotes escaped) while the parsed Zod issue's decoded `message` holds the literal multiline violations, quoted field name, and literal valid-clause example; Codex: `success: false`, raw text starts with `Refused: invalid arguments for <tool>:` and holds the unescaped literal multiline violations, quoted field name, and literal valid-clause example directly |

### Property

P1: violations are per-clause and complete.
- **Generator:** seeded (`mulberry32`, seed `0xC0FE`, declared count 500 looped to `propertyCases(500)` from `src/server/__tests__/helpers/propertyCases.ts`, no new dependency) maps of 0–30 clauses. Each clause is `ok`, or `ok` with 1–3 mutations drawn from CR3–CR11's classes, each mutation recorded with its expected violation.
- **Property:** `coverageMapViolations(map)` equals the concatenation, in clause order, of each mutated clause's expected violations. The map is accepted iff no clause was mutated, and when accepted its stored value deep-equals the input.
- **Seam:** the pure function, plus 20 of the cases through `TaskResultService.submit` checking the row count.

## Risks / Trade-offs

- [The Claude SDK's or MCP's or Codex's JSON-schema renderer drops `.meta()` keys] → CS1 and CS2 are the oracles. If either fails, stop and escalate for a design decision rather than shipping a parser that splits violations across attempts.
- [Unknown-key refusal breaks an agent that decorates clauses] → The refusal names the key and the fix on submission; previously stored submitter and reviewer rows (which read with their extra keys at base via `src/shared/coverageMaps.ts:69–103`) hydrate per row to normalized `{ clause, tests, note? }` via `parseCoverage` (`src/server/team/taskResultStore.ts:72, 240, 253–270`) before the unchanged newest-readable selection and per-map blind-first seal (D3, CS8a, CS8b).
- [Long refusals use context] → The cap is 20 lines plus one example and the suffix, bounding line count for large maps; per-field length truncation of echoed unknown keys or malformed citations is out of scope here and left to a follow-up if needed.
- [Older live servers write rows with extra keys during rollout] → `parseCoverage` (`src/server/team/taskResultStore.ts:72, 240, 253–270`) hydrates stored submitter and reviewer rows per row with `allowUnknownKeys: true` so legacy rows written by older builds stay readable (matching base `src/shared/coverageMaps.ts:69–103`, with extra keys stripped) instead of failing D3's submission check, before the unchanged newest-readable selection (`:253–270`), seal predicate (`src/server/verification/resultCheckStore.ts:156–159`), and per-map projection (`src/server/team/TaskResultService.ts:347–363, 377–378`) run (D3, CS8a, CS8b).

## Migration Plan

No database schema migration. At base, `validateCoverageMap` (`src/shared/coverageMaps.ts:69–103`) ignores extra clause keys, so earlier builds stored and read back clause objects with extra keys verbatim via `parseCoverage` (`src/server/team/taskResultStore.ts:72`, submitter maps `:240`, reviewer rows `reviewerMapsOf` `:253–270`), returning `null` or skipping a reviewer row only for genuinely corrupt blobs. Under D3 (invariant H'), unknown-key refusal applies only at submission boundaries (`task_submit_result`, `task_submit_coverage`, `scripts/verify-result.ts`), while `parseCoverage` hydrates each stored row with `allowUnknownKeys: true` into `{ clause, tests, note? }` (extra keys stripped). Which rows are readable (`parseCoverage`), which row is selected per reviewer and result (`reviewerMapsOf`, `:253–270`, newest readable row), and what the blind-first seal shows (`src/server/verification/resultCheckStore.ts:156–159` existence predicate; `src/server/team/TaskResultService.ts:347–363, 377–378` per-map projection) all match base unchanged — the only read difference is that returned clauses strip extra keys. Deploy is a normal server update.

## Open Questions

- None blocking. Whether ASCII `>` should be normalized to `›` is left for a separate proposal with its own data from transcripts.

## Implementation contract

### Acceptance

- A1: `task_submit_result` and `task_submit_coverage` advertise `coverage` in both the Claude MCP server (`claudeIntegrationOptions` and `createMailboxServer`) and the Codex dynamic-tool namespace (`codexDynamicTools`) as an array (maxItems 200) of `{ clause, tests, note? }` objects with `required: ['clause', 'tests']`, `additionalProperties: false`, property limits (`clause` maxLength 500, `tests` maxItems 10 of string, `note` maxLength 500), descriptions, and an example clause (D1, CS1, CS2).
- A2: Both tool descriptions in `src/server/team/taskTools.ts` are built from shared constants in `src/shared/coverageMaps.ts`, state the `{clause, tests, note?}` shape and `` `path` › `title` `` grammar (naming U+203A), and include a literal valid example clause; `task_submit_result`'s description also states that nothing is recorded until the call succeeds and that after repeated refusals the caller may submit without `coverage` (D5, CS6).
- A3: `coverageMapViolations` and `formatCoverageRefusal` in `src/shared/coverageMaps.ts` collect every violation in clause order then field order (`clause`, `tests`, `tests[j]`, `note`, unknown keys), cap output at 20 lines with `…and <n> more`, never call the list field "citations", name unknown clause keys with the `"tests"` hint only for `citations`, `citation`, `test`, and `coverage`, and end with the valid-clause example and optional tool suffix, matching CR1–CR14 (D2, D3, D4).
- A4: Refused `task_submit_result` calls (at both runtime schema and direct `TaskResultService.submit` boundaries) carry `No result was recorded. Fix the map and submit again, or submit without coverage and say so in your report.` and write no result or pending check; refused `task_submit_coverage` calls (at both runtime schema and direct `TaskResultService.submitCoverage` boundaries) carry `No coverage map was recorded.` and write no reviewer map; on Claude the runtime boundary delivers the refusal JSON-encoded inside the SDK's `MCP error -32602: Input validation error:` Zod-issues envelope (literal once decoded from `issue.message`), on Codex it delivers literal text under `Refused: invalid arguments for <tool>:`, and `scripts/verify-result.ts --coverage` prints the collected refusal literally with no tool suffix and exits 2 (D1, D4, CS3–CS5, CS7, CS9, CS10).
- A5: `parseCoverage` (`src/server/team/taskResultStore.ts:72, 240, 253–270`) hydrates each stored row with `allowUnknownKeys: true` into `{ clause, tests, note? }` (extra keys stripped), keeping base readability (`src/shared/coverageMaps.ts:69–103`), newest-readable selection per reviewer/result (`reviewerMapsOf`, `:253–270`), and the unchanged seal (`src/server/verification/resultCheckStore.ts:156–159`; `src/server/team/TaskResultService.ts:347–363, 377–378`; main `openspec/specs/task-results/spec.md:434–441, 465`; I3): while sealed, submitter maps read `{ withheld: true, clauses: n }`, other reviewers' rows are absent, and the reader's own selected row on another result reads normalized with `comparison: null`; when unsealed, the submitter map and newest readable row per reviewer/result read normalized (R1 newer legacy wins; R2 older legacy wins over corrupt newer); corrupt blobs still read `null` or are skipped (D3, CS8a, CS8b).
- A6: `docs/architecture/tasks.md` ("Coverage maps and the blind-first seal" bullet) reflects D1–D5, and no test or doc asserts `"list of citations"` as the coverage field name.

### Invariants

- I1: One pure validator (`coverageMapViolations` / `formatCoverageRefusal` / `validateCoverageMap` in `src/shared/coverageMaps.ts`) drives schema validation in `src/server/team/taskTools.ts`, service validation in `src/server/team/TaskResultService.ts`, stored-row reads in `src/server/team/taskResultStore.ts`, and `scripts/verify-result.ts`.
- I2: A refused `task_submit_result` or `task_submit_coverage` writes no result row, pending check row, or reviewer coverage-map row in either runtime.
- I3: Citation grammar (`parseCitation`), limits (`COVERAGE_LIMITS`), check resolution, blind-first seal, and non-gating behavior are unchanged; P1 holds across `propertyCases(500)` cases.

### Scope

- `src/shared/coverageMaps.ts`
- `src/shared/__tests__/coverageMaps.test.ts`
- `src/server/team/taskTools.ts`
- `src/server/team/TaskResultService.ts`
- `src/server/team/taskResultStore.ts`
- `src/server/__tests__/coverageRefusals.test.ts`
- `src/server/__tests__/taskResultCoverage.test.ts`
- `src/server/__tests__/taskResultCoverageSeal.test.ts`
- `scripts/verify-result.ts`
- `scripts/__tests__/verifyResult.test.ts`
- `docs/architecture/tasks.md`
- `openspec/changes/coverage-tool-usability/**`

### Verification

- V1: New `src/server/__tests__/coverageRefusals.test.ts` runs CR1–CR14 verbatim as a table-driven test, P1 over `propertyCases(500)` (seed `0xC0FE`, `mulberry32`, plus 20 cases through `TaskResultService.submit`), and CS1–CS7, CS8a, CS8b, CS9–CS10 through production `claudeIntegrationOptions`, `createMailboxServer`, `codexDynamicTools` / `CodexToolSessions` (asserting Claude's MCP prefix, raw JSON-encoded envelope, and decoded `issue.message` literals and example-before-suffix order separately, Codex's literal `Refused:` text and example-before-suffix order, and the multiline-issue reproduction CS10), direct `TaskResultService.submit`/`submitCoverage`, `scripts/verify-result.ts`, and per-map sealed/unsealed reads via `parseCoverage` and `TaskResultService` (CS7 may live in `coverageRefusals.test.ts` or `scripts/__tests__/verifyResult.test.ts`).
- V2: Every delta scenario in `openspec/changes/coverage-tool-usability/specs/task-results/spec.md` has a `// @covers: task-results › …` annotation passing `scripts/__tests__/specCoverageGuard.test.ts`, including `Stored map with extra clause keys remains readable`.
- V3: Existing coverage tests (`src/shared/__tests__/coverageMaps.test.ts`, `src/server/__tests__/taskResultCoverage.test.ts`, `src/server/__tests__/taskResultCoverageSeal.test.ts`) pass with updated refusal regexes, and `grep -rn "list of citations" src scripts AGENTS.md docs` is empty.
- V4: `bun run check` passes on the clean committed tree, and the submitted result reports the killed mutants named in `tasks.md` (1.1–1.4, 2.1, 3.1).

### Excluded

- X1: Changing the citation grammar (such as accepting ASCII `>` or `::`), `COVERAGE_LIMITS`, check resolution, blind-first seal, wire protocol, database schema, or client UI.
- X2: Editing user-level `~/.kawai/groups/` role files (moved out of the repository in commit `55adb121`) or expanding the minimal starter templates in `config/groups/`.
- X3: Modifying `packages/agent-runtime/` or unwrapping the pinned Claude SDK MCP validation envelope (Claude refusals stay inside the SDK's JSON-serialized `MCP error -32602: Input validation error:` envelope rather than duplicating handler-side validation; if CS1 or CS2 shows `.meta()` rendering fails on a runtime, treat it as a blocker pending a design decision rather than widening scope or weakening aggregate refusals).
