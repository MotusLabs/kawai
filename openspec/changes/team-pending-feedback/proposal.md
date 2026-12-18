# Proposal

## Why

Team page buttons give no visible feedback between a click and the server's
answer, so the human clicks again (scope request 36e78558, relayed by
chat-368e7183). Several controls cannot show feedback at all because the
server answers their success with nothing, or their refusal with an untagged
`error` frame the client matches by text and a 10-second window. Two of
those controls can also do harm on a repeat: ReworkControl's Send writes a
second team message, and a second Hand off's refusal replaces the first
one's success. The human has seen no duplicate effects yet; this change
closes the gap before they do.

## What Changes

- A shared pending-button primitive for Team controls: disabled and marked
  busy while its request is in flight, a pending label, and a refusal shown
  inline. A success holds the old action disabled with its done label, and
  late refusals for it are never shown. Once the view's data for the message
  is updated, the view shows that row's normal actions. Every Team control that already tracks a pending request (plans,
  tasks, strategy, metrics commands, the composer, Let it continue, audit
  Load more) renders through it.
- Pending state and inline results for the controls that have none today:
  Mailbox Cancel/Retry/Discard, Today's Retry/Discard and Approve once/Deny,
  Hand off, the chat question form's Submit answers and Wait for me,
  ReworkControl's Send, audit Acknowledge, the plan workspace's reference
  Add/Remove and role Bind, and Metrics Refresh.
- Correlated result frames, keeping today's shape for senders that omit the
  new id:
  - `team-mailbox-cancel`, `-retry`, `-discard` take an optional `requestId`
    and answer every outcome with a new `team-mailbox-result` frame.
  - `team-mailbox-hand-off` takes an optional `requestId`, echoed on its
    existing `team-mailbox-hand-off-result`.
  - `chat-approval`, `chat-answer` and `chat-question-hold` take an optional
    `clientRequestId` and answer with a new `chat-request-result` frame on
    success and refusal, including when the session is gone.
  - `process-metrics-refresh` takes an optional `requestId` and answers with
    a new `process-metrics-refresh-result`, so Refresh settles on its own
    answer rather than on any snapshot of the same window.
- `team-message-send` takes an optional `commandId`. The server records it
  in a new per-team ledger in the same transaction as the message, and
  announces the message only after that transaction commits. A resend
  therefore writes one message in total, whether the first frame or only
  its result was lost.
- The Threads composer settles only its own sends and is released when the
  connection drops.
- Strategy Withdraw (revision and draft) and the plan workspace's reference
  Add reuse one command id while the command stays armed, so a resend after
  a lost result replays instead of reading "already withdrawn".
- An explicit per-control decision for the six controls whose results are
  keyed by team only (design.md D7):
  - Routing reload, approval default, team setup, rework threshold and
    ToolDrill need no request id. Routing reload gains the reconnect release
    it lacks today.
  - Messages Load more gets an optional `requestId` on `team-messages-open`,
    routed by message type and echoed on its snapshot. The view holds the id
    it expects in its store, so a page for abandoned filters is dropped even
    before the new open is sent. Leaving Threads ends its page wait, so a
    reopen starts from a fresh first page.

No change is **BREAKING**: every new field is optional and every old message
shape keeps its old answer.

## Capabilities

### New Capabilities

- `team-command-feedback`: how a Team control shows a command in flight,
  settles it on its correlated result, and keeps a settled success, plus the
  correlated result frames and replay keys the mailbox, chat request and team
  message commands answer with.

### Modified Capabilities

None. The existing capabilities' requirements stay true: the new behaviour
is additive and keyed by fields old senders do not send.

## Impact

- Client: a new primitive under `src/client/components/team/`, a command
  store under `src/client/stores/`, the protocol router
  (`src/client/protocol/`), and the controls named above, including the
  shared `src/client/components/chat/ChatRequests.tsx` (the chat pane gets
  the same pending state, since it renders the same form).
- Server: `src/server/team/mailboxConnections.ts`, `src/server/metrics/metricsConnections.ts`,
  `src/server/team/messageConnections.ts`, the mailbox's split send
  (`TeamMailbox.prepareSend`/`prepareReply`, unchanged, run inside the handler's transaction), `src/server/chat/ChatConnections.ts`,
  and one migration adding the `team_message_commands` table.
- Shared types: `src/shared/types.ts`, `src/shared/metricsMessages.ts`.
- Docs: `docs/architecture/mailbox.md`, `chat.md`, `team-page.md`,
  `metrics.md`, and a `docs/recovery-matrix.md` row for the send replay key.
- Operations: the migration makes a code-only rollback refuse to start;
  going back means rolling forward or restoring the pre-migration backup
  (design.md Migration Plan).
- Depends on task-5c7e3bcc (disabled styling for `.btn`), which lands first.
