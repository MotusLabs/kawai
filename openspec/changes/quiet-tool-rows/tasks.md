# Tasks

## 1. Shared handle rules (D2)

- [ ] 1.1 Move the handle rules from `src/client/components/chat/toolCallLabel.ts` to `src/shared/toolCallHandle.ts` as `toolCallHandle(tool, input): { text: string; path: boolean } | null`. Keep `toolCallDetail(tool, input, projectPath)` and `relativeToProject` in the client file, built on the shared function.
  - Verify: `src/client/__tests__/toolCallLabel.test.ts` passes unchanged (A5), and a new `src/shared/__tests__/toolCallHandle.test.ts` checks `path` is true only for the path fields (`Read`, `Write`, `Edit`, `NotebookEdit`, `EnterWorktree` path, `ExitPlanMode`). Mutant caught: `path: true` for `EnterWorktree`'s `name`, which would make a worktree name relative to the project.

## 2. Delivery (D1, D2)

- [ ] 2.1 In `src/server/chat/toolOutputElision.ts`, deliver an over-limit output as `output: ''` with `outputElided`, and an over-limit input as `input: null` with `inputElided` and the optional `handle` (text cut to 256 serialized bytes with `cutString`). Remove `cutInputStrings` and `TOOL_INPUT_STRING_MAX_BYTES`'s per-string use. Add `handle?: { text: string; path: boolean }` to `tool_call` in `src/shared/chat.ts`. Update the file's header comment.
  - Verify: table T rows T1–T11 committed verbatim as a table-driven test in `src/server/__tests__/toolOutputElision.test.ts` (A1, I1, I2, I6). T2 kills "keep the prefix"; T3 kills a limit test on raw length instead of serialized length; T5 kills an off-by-one at the limit; T8 kills a handle cut that splits a character; T9 kills the old "no long string, deliver whole" rule; T10 kills a handle taken from a non-designated field; T11 kills elision of approval inputs. Rows that pinned the prefix (E2–E4, E7, E22–E24 of `bounded-chat-snapshot`) are replaced in the same commit (V2).
- [ ] 2.2 Pin the three delivery routes and the route body through the real manager.
  - Verify: T4 and T12 in `src/server/__tests__/boundedChatProduction.test.ts`, through the real `ChatSessionManager`, `ChatConnections` and `chatToolOutput` route (A1, I4; hazard M1). T4 kills elision applied on one route only; T12 kills a route that serves the delivered event instead of the stored one (an empty body).

## 3. The expanded entry and the collapsed row (D3)

- [ ] 3.1 In `ToolResultCard.tsx`, show an elided payload only when its whole body is adopted: the loading line "Loading output — N KB…" or "Loading input — N KB…", then the body, or Retry, or "Full output unavailable", with no preview `<pre>`. In `ChatMessages.tsx`, remove `shortenedBytes` and `inputShortenedBytes` from `SummaryLabel` and read the handle of a call with `inputElided` from its delivered `handle`, relativized when `path` is true.
  - Verify: table C rows C1–C9 committed verbatim in `src/client/__tests__/chatToolOutputDownload.test.tsx` (A2, I2, I3), and `grep -rn "Output shortened\|Input shortened" src` finds nothing (A6). C1 kills "always fetch on expand"; C2 kills a kept preview `<pre>`; C4 kills adopting a short body; C6 kills a handle recomputed from the `null` input (a bare `Write`); C8 kills a download that waits for a toggle; C9 kills a size note left in the summary. Rows E13 and E27 of `bounded-chat-snapshot` are replaced in the same commit (V2).

## 4. The auto-approved mark (D4, D5)

- [ ] 4.1 Add `toolCallId?: string` to `request_resolved` in `src/shared/chat.ts`. Set it on policy resolutions in `resolvedDraft` (`claudeRuntimeViews.ts`, from the card) and in `codexRuntime.ts` (from the card's `itemId`), only when non-empty.
  - Verify: table R rows R1–R5 committed verbatim in the runtime tests beside the existing policy-grant cases (A4). R2 and R5 kill an empty-string id, which would hide the row with no call to mark; R3 kills an id set on user decisions.
- [ ] 4.2 In `transcriptLayout.ts`, make `toolEntries` absorb policy resolutions that carry a `toolCallId` and mark the matching call entry `autoApproved`, in a pass that does not depend on event order. In `ChatMessages.tsx`, show "Auto-approved" (`data-testid="auto-approved"`) as the first line of the expanded entry, and keep the standalone row for a resolution with no id.
  - Verify: table G rows G1–G6 committed verbatim in `src/client/__tests__/chatComponents.test.tsx` (A3, I5). G2 kills a single forward pass; G3 kills hiding every policy row; G5 kills absorbing user decisions; G6 kills a session-wide flag instead of a per-call one. Layout tests in the same file confirm that an absorbed resolution does not change turn or author spacing of its neighbours.
- [ ] 4.3 Update `tests/e2e/chat-auto-approve.spec.ts` to expand the tool entry and read the mark there, and to assert no standalone auto-approved row for a grant that names its call.
  - Verify: `bun run build`, then `bun run test:e2e tests/e2e/chat-auto-approve.spec.ts` passes (A7). Mutant caught: the mark rendered in the `<summary>`.

## 5. Documents and specs

- [ ] 5.1 Update the chat-history-window bullet in `AGENTS.md`: an over-limit output or input is withheld and loaded whole on expand, and a withheld call carries a handle.
  - Verify: the bullet no longer says "tool previews" or "cut to 256 bytes", and names the handle.
- [ ] 5.2 Move or add `// @covers:` annotations for the scenarios this change's delta adds or renames, and, when the change is folded into `bounded-chat-snapshot`, replace that change's delta text, D2/D3 text and oracle rows instead of keeping two deltas.
  - Verify: `openspec validate quiet-tool-rows --strict` (or the folded change) passes, and `scripts/__tests__/specCoverageGuard.test.ts` passes.

## 6. Integration check

- [ ] 6.1 Run `bun run check` on the clean committed tree and map each oracle id (T1–T12, C1–C9, G1–G6, R1–R5) to its test title and the mutant it kills in the result.
  - Verify: the check passes and the map has one line per oracle id (V1, V3).

## Workflow follow-up

- Archive after `bounded-chat-snapshot` archives, since three modified requirements enter the main spec with that change; or fold this change into it before it archives.
