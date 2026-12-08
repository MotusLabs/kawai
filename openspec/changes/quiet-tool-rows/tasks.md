# Tasks

Every task below lands in one implementation pull request together with
this change's archive. That pull request merges only after
`bounded-chat-snapshot` has archived on master and the branch contains that
archive (design, Migration Plan, steps 2–3).

## 1. Shared handle rules (D2)

- [ ] 1.1 Move the raw handle rules from `src/client/components/chat/toolCallLabel.ts` to `src/shared/toolCallHandle.ts` as `toolCallHandle(tool, input): { text: string; path: boolean } | null`, with an own-property tool lookup (`Object.hasOwn`). It never makes a path relative. Keep `toolCallDetail(tool, input, projectPath)` and `relativeToProject` in the client file, built as `toolCallHandle` then `relativeToProject` when `path` is true.
  - Verify: table H rows H1–H4 in a new `src/shared/__tests__/toolCallHandle.test.ts`, and `src/client/__tests__/toolCallLabel.test.ts` passes unchanged (A5). H2 kills a shared helper that relativizes; H3 kills `path: true` for `EnterWorktree`'s `name`; H4 kills an ordinary `TOOL_HANDLES[tool]` read (`constructor` throws on `spec.fields`).

## 2. Delivery (D1, D2)

- [ ] 2.1 In `src/server/chat/toolOutputElision.ts`, deliver an over-limit output as `output: ''` with `outputElided`, and an over-limit input as `input: null` with `inputElided` and the optional `handle` (`toolCallHandle` of the full input, text cut to 256 serialized bytes with `cutString`). Remove `cutInputStrings` and `TOOL_INPUT_STRING_MAX_BYTES`'s per-string use. Add `handle?: { text: string; path: boolean }` to `tool_call` in `src/shared/chat.ts`. Update the file's header comment.
  - Verify: table T rows T1–T3, T5–T11 and T13 committed verbatim as a table-driven test in `src/server/__tests__/toolOutputElision.test.ts` (A1, I1, I2, I6). T2 kills "keep the prefix"; T3 kills a limit test on raw length instead of serialized length; T5 kills an off-by-one at the limit; T6 kills a server-side relative path; T8 kills a handle cut that splits a character; T9 kills the old "no long string, deliver whole" rule; T10 kills a handle taken from a non-designated field; T11 kills elision of approval inputs; T13 kills an inherited-property lookup.
- [ ] 2.2 Pin the three delivery routes and the route body through the real bootstrap.
  - Verify: T4 and T12 in `src/server/__tests__/boundedChatProduction.test.ts`, through the real `ChatSessionManager`, `ChatConnections`, WebSocket and `chatToolOutput` route (A1, I1, I4; hazard M1). T4 kills elision applied on one route only (snapshot, page, overflow send or flush send) and a handle missing on one route; T12 kills a route that serves the delivered event instead of the stored one (an empty body).
- [ ] 2.3 Recalibrate the live batch oracles (D7).
  - Verify: table B rows B1–B2 replace E16b in `src/server/__tests__/boundedChatBatches.test.ts`, and the "E22, E25 live" test expects the withheld input and handle (A6). B1 kills a batcher that measures only the events array or splits only by count; B2 kills a live route that skips elision.

## 3. The expanded entry and the collapsed row (D3)

- [ ] 3.1 In `ToolResultCard.tsx`, show an elided payload only when its whole body is adopted: the loading line "Loading output — N KB…" or "Loading input — N KB…", then the body, or Retry, or "Full output unavailable", with no preview `<pre>`. In `ChatMessages.tsx`, remove `shortenedBytes` and `inputShortenedBytes` from `SummaryLabel` and read the handle of a call with `inputElided` from its delivered `handle`, relativized when `path` is true.
  - Verify: table C rows C1–C12 committed verbatim in `src/client/__tests__/chatToolOutputDownload.test.tsx`, each rendering `ChatMessages` over a fake `fetch` (A2, I2, I3), and `grep -rn "Output shortened\|Input shortened" src` finds nothing (A7). C1 kills "always fetch on expand"; C2 kills a kept preview `<pre>`; C4 kills adopting a short or long body; C6 kills a handle recomputed from the `null` input (a bare `Write`) and a handle not made relative; C7, with a body of exactly the expected length, kills adoption without the JSON parse; C8 kills a download that waits for a toggle; C9 kills a size note left in the summary; C10–C12 keep E14, E15 and E20's fault checks with the loading line in place of the preview. The tests titled E13, E14, E15, E20 and E27 are replaced in the same commit (V2).
- [ ] 3.2 Update the "Full tool output download is interrupted" row of `docs/recovery-matrix.md`: no part of the body is shown; Retry on a network error or a body of the wrong length; "Full output unavailable" on 404; stale requests cancelled. Cite the new titles of C4/C5 and C10.
  - Verify: `src/server/__tests__/recoveryMatrix.test.ts` passes (V4).

## 4. The auto-approved mark (D4, D5, D6)

- [ ] 4.1 Add `toolCallId?: string` to `request_resolved` in `src/shared/chat.ts`. Set it on policy resolutions in `resolvedDraft` (`claudeRuntimeViews.ts`, from the card) and in `codexRuntime.ts` (from the card's `itemId`), only when non-empty.
  - Verify: table R rows R1–R5 committed verbatim in the runtime tests beside the existing policy-grant cases, each reading the emitted `tool_call` and `request_resolved` events (A4). R1 and R4 kill an id that does not match the emitted call; R2 and R5 kill an empty-string id, which would hide the row with no call to mark; R3 kills an id set on user decisions.
- [ ] 4.2 In `transcriptLayout.ts`, make `toolEntries` absorb policy resolutions that carry a `toolCallId` and mark the matching call entry `autoApproved`, in a pass that does not depend on event order. In `ChatMessages.tsx`, pass `autoApproved` to `ToolResultCard`, `ChatTaskRow` and `ChatWorkerRow`, each showing "Auto-approved" (`data-testid="tool-auto-approved"`) as the first line of its expanded body and never in its `<summary>`. Keep the standalone row (`data-testid="auto-approved"`) for a resolution with no id.
  - Verify: table G rows G1–G8 committed verbatim in `src/client/__tests__/chatComponents.test.tsx` (A3, I5, I7). G2 kills a single forward pass; G3 kills hiding every policy row; G5 kills absorbing user decisions; G6 kills a session-wide flag instead of a per-call one; G7 and G8 kill a mark wired only through the fallback card, and a roster summary replaced by the plain label. The existing id-less policy tests in `chatComponents.test.tsx`, `chatQuestionAutoAnswerClient.test.tsx` and `chatTranscriptRows.test.tsx` pass unchanged. Layout tests in the same file confirm that an absorbed resolution does not change turn or author spacing of its neighbours.
- [ ] 4.3 Pin the grant's lifetime through the real manager (D5, Lifetime).
  - Verify: G9 and G10 in a `src/server/__tests__/` manager test with a stub driver and a transcript fixture (A3). G9 kills a snapshot that drops in-memory resolutions; G10 kills a replay that invents a policy resolution, and proves the spec's "A restart drops the mark" scenario on the stored path.
- [ ] 4.4 Update `tests/e2e/chat-auto-approve.spec.ts` to expand the tool entry and read `tool-auto-approved` there, and to assert no `auto-approved` element for a grant that names its call.
  - Verify: in a disposable checkout with its own `HOME`, database and spare port, `bun run build`, then `NODE_ENV=development KAWAI_CHAT_FIXTURE=1 E2E_PORT=<port> bunx playwright test tests/e2e/chat-auto-approve.spec.ts --workers=1 --reporter=list`, and the list shows the auto-approve test passed, not skipped (A8, V3). Never `bun run test:e2e`. Mutant caught: the mark rendered in the `<summary>`.

## 5. Documents, specs and archive

- [ ] 5.1 Update the chat-history-window bullet in `AGENTS.md`: an over-limit output or input is withheld and loaded whole on expand, and a withheld call carries a handle.
  - Verify: the bullet no longer says "tool previews" or "cut to 256 bytes", and names the handle.
- [ ] 5.2 Move the `// @covers:` annotations to this change's scenarios: remove those naming "A large result opens as a preview" and "Non-ASCII output is cut on a character boundary", and add covering tests for each scenario this delta adds.
  - Verify: `scripts/__tests__/specCoverageGuard.test.ts` passes before and after 5.3 (V5).
- [ ] 5.3 Archive this change in the same pull request, syncing its delta into `openspec/specs/chat-sessions/spec.md`. The result and the archive record state that this change supersedes `fast-chat-switching`'s 65,536-byte prefix behaviour (D8); nothing waits on an edit to that change.
  - Verify: `openspec validate --specs --strict` passes, and the guard passes with this change archived.

## 6. Integration check

- [ ] 6.1 Run `bun run check` on the clean committed tree and map each oracle id (T1–T13, H1–H4, C1–C12, G1–G10, R1–R5, B1–B2) to its test title and the mutant it kills in the result.
  - Verify: the check passes and the map has one line per oracle id (V1, V3).
