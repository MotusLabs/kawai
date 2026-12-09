# Proposal

## Why

A collapsed tool row in a chat transcript carries more than its target. A
large result adds "Output shortened — 10 KB total" to the row, a large input
adds "Input shortened — N KB total", and in an auto-approve session every
tool use adds a second row, "Auto-approved Bash". The owner reads the
transcript by its tool targets and wants one row per tool use that shows
only `Tool(handle)`, with everything else behind the expand.

The shortened state is also a half measure. A large payload is delivered as
a trimmed preview that is neither the answer nor absent, and the expanded
row then replaces it with the full text. The owner asked for no trimmed
state: a payload is delivered whole when it is small, and otherwise loaded
whole when the row is expanded.

## What Changes

- A collapsed tool row shows the tool name, its handle, and the failure
  mark. It shows no size note and no approval note.
- A tool result whose output is over the existing 2,048-byte limit is
  delivered without its output, with only its full size. Expanding the row
  loads the whole output over the existing HTTP route. No prefix preview is
  delivered or shown.
- A tool call whose input is over the existing 2,048-byte limit is delivered
  without its input, with its full size and a server-computed handle, so the
  collapsed row reads as it does today. Expanding loads the whole input.
- Payloads at or under the limit are delivered whole and open with no
  request, as today.
- The "Output shortened" and "Input shortened" notes are removed. An
  expanded row that is loading names the size it is loading.
- A tool use granted by the approval policy is marked inside its own
  expanded row instead of by a separate "Auto-approved <tool>" row. The
  policy resolution event carries the tool call id that links the two. A
  resolution with no tool call id keeps the separate row. A tool use drawn
  as a background-task or worker row carries the mark in that row's
  expanded body and keeps its lifecycle summary.
- Rows of manual sessions ("Approval · …", "Allowed by user", "Denied by
  user") do not change.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `chat-sessions`: the collapsed tool entry carries no notes; large tool
  outputs and inputs are withheld from delivered events instead of trimmed;
  the full-payload route's client rules no longer keep a preview; the live
  batch scenarios are recalibrated to payloads that are still delivered; a
  policy-granted tool use is marked on its tool entry.

## Impact

- **Order.** Three of the modified requirements ("Large tool outputs are
  elided from delivered events", "Large tool call inputs are elided from
  delivered events", "The full tool output is served byte for byte") and a
  fourth ("Live chat event batches are bounded in size") exist only in the
  `bounded-chat-snapshot` delta. That change archives first, with its code
  and tests as they are on master. This change's code then lands in one
  pull request with its tests, its `@covers` annotations and this change's
  archive, so the coverage guard never sees a main-spec scenario that no
  honest test can cover (design, Migration Plan).
- **Peer change `fast-chat-switching`.** Its delta requires a 65,536-byte
  output prefix that the expanded entry keeps until the whole body arrives.
  The owner's decision (no trimmed payloads) supersedes that requirement.
  This change states the precedence on its own and depends on no edit to
  that change, which is under an owner hold (design, D8).
- Server: `src/server/chat/toolOutputElision.ts`, the policy resolution in
  `src/server/chat/provider/claudeRuntimeViews.ts` and `codexRuntime.ts`.
- Shared: `src/shared/chat.ts` (event fields), a new
  `src/shared/toolCallHandle.ts` holding the raw handle rules now in
  `src/client/components/chat/toolCallLabel.ts`.
- Client: `ChatMessages.tsx`, `ToolResultCard.tsx`, `transcriptLayout.ts`,
  `ChatTaskRow.tsx`, `ChatWorkerRow.tsx`, `toolCallLabel.ts`.
- Tests: `toolOutputElision.test.ts`, `boundedChatProduction.test.ts`,
  `boundedChatBatches.test.ts`, `chatToolOutputDownload.test.tsx`,
  `chatComponents.test.tsx`, `chatQuestionAutoAnswerClient.test.tsx`,
  `chatTranscriptRows.test.tsx`, `toolCallLabel.test.ts`, the runtime
  policy-grant tests, a new `src/shared/__tests__/toolCallHandle.test.ts`,
  and `tests/e2e/chat-auto-approve.spec.ts`.
- Docs: the chat-history-window bullet in `AGENTS.md` and the "Full tool
  output download is interrupted" row of `docs/recovery-matrix.md`.
- No database change, no new route, no new WebSocket message. Stored
  history, search, and what the agent receives are unchanged. A policy
  grant's mark lives as long as today's "Auto-approved" row: while the
  server holds the session's live events, and not after a restart.

## Archive record

Archived on 2026-12-09 with its implementation, after `bounded-chat-snapshot`'s
archive landed on master. This change supersedes `fast-chat-switching`'s
65,536-byte prefix behaviour (design D8): an over-limit output is delivered
empty and an expanded entry shows its whole body or none of it, never a kept
preview. The scenarios "A large result opens as a preview" and "Non-ASCII
output is cut on a character boundary" left the main spec with this archive.
Nothing here edits `fast-chat-switching`'s delta, which stays under its
owner's hold.

At archive, the requirement text of "Large tool call inputs are elided from
delivered events" was reworded, with the same meaning, from 547 to 484
characters, so that `openspec validate --specs --strict` passes its
500-character limit. The Team Lead approved the wording. The reword is
identical in this delta and in the main spec, and the scenarios are
unchanged.
