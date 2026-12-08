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
  resolution with no tool call id keeps the separate row.
- Rows of manual sessions ("Approval · …", "Allowed by user", "Denied by
  user") do not change.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `chat-sessions`: the collapsed tool entry carries no notes; large tool
  outputs and inputs are withheld from delivered events instead of trimmed;
  the full-payload route's client rules no longer keep a preview; a
  policy-granted tool use is marked on its tool entry.

## Impact

- **Depends on `bounded-chat-snapshot`.** Three of the modified
  requirements ("Large tool outputs are elided from delivered events",
  "Large tool call inputs are elided from delivered events", "The full tool
  output is served byte for byte") exist only in that change's delta. Its
  code is on master and its change is still open. This change's delta
  modifies them, so it archives after `bounded-chat-snapshot` does, or is
  folded into that change before it archives. Oracle rows E2–E4, E7, E13,
  E22, E23 and E27 of that change describe the prefix preview and are
  replaced by this change's tables.
- Server: `src/server/chat/toolOutputElision.ts`, the policy resolution in
  `src/server/chat/provider/claudeRuntime.ts`, `claudeRuntimeViews.ts` and
  `codexRuntime.ts`.
- Shared: `src/shared/chat.ts` (event fields), a new
  `src/shared/toolCallHandle.ts` holding the handle rules now in
  `src/client/components/chat/toolCallLabel.ts`.
- Client: `ChatMessages.tsx`, `ToolResultCard.tsx`, `transcriptLayout.ts`.
- Tests: `toolOutputElision.test.ts`, `chatToolOutputDownload.test.tsx`,
  `chatComponents.test.tsx`, `toolCallLabel.test.ts`,
  `boundedChatProduction.test.ts`, `tests/e2e/chat-auto-approve.spec.ts`.
- Docs: the chat-history-window bullet in `AGENTS.md`.
- No database change, no new route, no new WebSocket message. Stored
  history, search, and what the agent receives are unchanged.
