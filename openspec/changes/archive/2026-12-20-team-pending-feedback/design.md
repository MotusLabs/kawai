# Design

## Context

See proposal.md for why. Every citation below is a file and line at
e6ee19f3 (the request's inventory was taken at 528e9ba8; each site was
re-read at e6ee19f3, and all of them still hold at the lines given).

How results are correlated today:

- Plans, tasks and strategy send a client `requestId` and get a result frame
  that echoes it (`team-plan-result`, `team-task-result`, `strategy-result`;
  `src/shared/types.ts:473-485`, `:564-580`). Keyed commands also carry a
  `commandId`, the ledger key, so a resend replays
  (`src/shared/planWorkspaceMessages.ts:7-9`,
  `src/server/plans/workspace/commandLedger.ts:1-6`). The view stores keep a
  `pending` map of request id to action and drop it on reconnect
  (`teamPlanStore.begin`, `src/client/stores/teamPlanStore.ts:271`;
  `teamAuditStore.ts:140-157`; `teamPlanWorkspaceStore.ts:165-171`).
- Mailbox Cancel, Retry and Discard send no id. The handler answers success
  with only a republish and a refusal with an untagged `error` frame
  (`src/server/team/mailboxConnections.ts:105-124`). Hand off answers
  `team-mailbox-hand-off-result` keyed by `messageId` (`:59-72`;
  `src/shared/types.ts:452-453`). The client keeps one hand-off result per
  team (`src/client/stores/teamMailboxStore.ts:28`, `:71`).
- `chat-approval`, `chat-answer` and `chat-question-hold` reuse `requestId`
  for the chat's pending request id. The handler sends nothing on success
  and an untagged `error` on refusal
  (`src/server/chat/ChatConnections.ts:854-876`).
- Today and the Mailbox read refusals through `useCommandRefusal`, which
  takes the first `error` frame within 10 s that contains the expected text,
  or any `error` frame when there is none to match
  (`src/client/components/team/today/useCommandRefusal.ts:1-35`).
- `team-message-send` carries a client `requestId` that "never lands in a
  durable row" (`src/server/team/messageConnections.ts:8-10`, `:195-222`).
  It has no idempotency key.
- The audit acknowledge dialog already arms one command id when it opens and
  keeps it while the payload is unchanged
  (`src/client/stores/teamAuditStore.ts:118-135`;
  `TeamAuditView.tsx:205-229`). D6 follows that precedent.

## Goals / Non-Goals

**Goals:**

- One client behaviour for every Team command control: pending, settled
  success, inline refusal, reconnect release (D1).
- A correlated result for every Team command that lacks one (D2–D4).
- No repeated effect from a double click or a resend of ReworkControl's
  Send, Withdraw, or reference Add (D5, D6).
- Old senders keep today's answers (D8).

**Non-Goals:**

- The `.btn` disabled styling (task-5c7e3bcc, lands first; this change only
  sets `disabled` and `aria-busy`).
- A spinner graphic. The primitive shows a pending label; the spec allows
  either, and a label needs no new asset.
- A client-side timeout for a result that never arrives while connected.
  No Team store has one today; every handler named here answers each
  request, and a reconnect releases the control (D1).
- Server deduplication of mailbox, hand-off or chat commands. A repeat is
  refused by state there, and D1's held success keeps the client from
  showing that refusal.

## Decisions

### D1 — The command state model and the pending-button primitive

A new `PendingButton` (`src/client/components/team/PendingButton.tsx`)
renders a `<button>` from `{ state, label, pendingLabel, doneLabel?,
disabled }`. `state` is `idle`, `pending`, `done` or `refused`. It sets
`disabled` when `disabled || state === 'pending' || state === 'done'`,
`aria-busy="true"` only while pending, and shows the pending or done label in
those states. The refusal text renders through the existing `Refusal`
(`TodayInlineControls.tsx:19-22`, `role="alert"`).

Controls without a store of their own use a new `teamCommandStore`
(`src/client/stores/teamCommandStore.ts`). It holds one entry per target key
and lives outside any view, so it needs no open plan or mailbox view and
survives unmounts:

| Target key | Controls | Entry fields beyond `{ requestId, action, state, error }` |
|---|---|---|
| `mailbox:<teamPath>:<messageId>` | Cancel, Retry, Discard, Hand off | `fromState`: the row's state at the click; `clickSeq` and `resultSeq`: the observation sequence at the click and at the result; `held`: earlier successes not yet released everywhere |
| `chat:<sessionId>:<requestId>` | Approve once, Deny, Allow, Submit answers | none |
| `hold:<sessionId>:<requestId>` | Wait for me | none |
| `rework:<teamPath>:<taskId>` | ReworkControl Send | `commandId`, `payload` (recipient, trimmed note, task id) |
| `bind:<teamPath>:<role>` | role Bind picker | none |

`state` is `idle`, `pending`, `done` or `refused`.

- `begin(target, action, extra)` mints the correlation id and returns it,
  or returns null and sends nothing when the target's entry is pending, or
  holds a success the calling rendering has not released. For a mailbox
  target it also refuses an action that the calling rendering's current
  data for M does not offer (the send-time guard, below). That null makes
  the second activation, or a stale captured handler, a no-op even before
  the DOM disables the button.
- `settle(result)` matches by correlation id only. A refusal never replaces
  `done` for the same target, and a result whose id is not the entry's
  current id is ignored.
- Release on disconnect: `releaseStrandedWaits` (`src/client/protocol/connectionWaits.ts:13-18`,
  run on every status change away from connected) calls
  `teamCommandStore.dropPending()`. It turns `pending` into `idle` and keeps
  `done`, `refused`, and every `commandId`.
- Controls that share a target (Cancel, Retry, Discard and Hand off on one
  message; Approve once and Deny, Allow and Deny, or Submit answers on one
  request) share its entry. While it is pending or done all of them are
  disabled, and only the one whose action matches `entry.action` shows the
  pending or done label. Retry and Discard can never both be in flight for
  one message. Wait for me has its own `hold:` target, so a hold never
  disables Submit answers (F2).

Retirement, per target kind (an entry that is retired is deleted, so a late
result matches nothing and the control reads `idle`; a mailbox success is
released per rendering, below):

- **Mailbox (F3).** This is the advisor's rule (task notes
  note-12aa0630 to note-3c8ffd12), stated for implementation.

  *Renderings and their data.* M's controls are chosen by
  `mailboxCommandsFor(state)` (`MailboxActions.tsx:18-21`) from the data of
  one of four renderings, and each rendering's accepted data decides which
  buttons exist:
  - Delivery: the applied `team-mailbox-snapshot`, a full replacement
    (`teamMailboxStore.ts:47-68`) that omits cancelled and discarded rows
    (`mailboxStore.ts:548-553`);
  - the Threads list: an applied `team-messages-snapshot` (one that D7b
    accepts), or a `team-messages` push covering M
    (`teamMessageStore.ts:99-108`, `:155-180`);
  - the Threads selected-thread detail: an applied `team-thread`
    replacement containing M;
  - Today: an accepted full `team-workspace`/`team-workspace-snapshot`
    frame (`teamWorkspaceDataStore.ts:101-122`). Its delivery item exists
    only while M is uncertain (`workspaceRead.ts:261-280`), and it gives
    Retry, Discard and Hand off from the id (`TodayInlineControls.tsx:69-94`).

  *Observations.* The router keeps a global observation sequence. For each
  rendering it records `replacedAt` when it applies a full replacement, and
  `pushedAt[id]` when it applies a push covering that id. M's observation
  sequence in a rendering is the larger of the two. These do not count:
  attention-only workspace frames, a page D7b rejects, a push or append that
  leaves M untouched, a frame for another rendering, data cached before the
  click, and an unmount or collapse.

  *Pending.* From the click until the matching result or a disconnect, the
  entry blocks every delivery command for M in every rendering. All of M's
  displayed actions are disabled. Only the clicked action, when it is
  rendered, shows its pending label and `aria-busy="true"`. If the current
  data no longer offers the clicked action, the row shows its current
  actions, plain and disabled: for example, a Retry whose row turned queued
  before the result shows a disabled Cancel with no `aria-busy` (C20). A
  row that leaves the data disappears at once, and the guard survives. Only
  a result carrying the entry's id settles it; another id or an untagged
  `error` cannot (C5, C8).

  *Success.* On `ok: true`, each rendering releases the success when either
  of these holds:
  - its latest observation of M since the click shows the successful
    transition (queued for Retry, cancelled for Cancel, discarded for
    Discard, no longer parked for Hand off) or shows M removed. Then it
    releases at the result, with no further frame (C12, C20);
  - it applies an observation of M after the result, whatever state that
    shows, including M back in its original state (C7, C13).

  Until then the success is held in that rendering:
  - every visible delivery command for M is disabled;
  - only the clicked action, if still offered, shows its done label;
  - no button is busy.

  On release the rendering shows its current controls with their normal
  labels and eligibility. The result never changes row data, which is left
  to the feeds. With no observation at all, a visible stale action stays
  held until an applicable update or the reopen or reconnect snapshot
  applies. A reconnect alone keeps the hold (C10). Without a fresh
  observation the client cannot tell an old offer from a recurrence.
  Today can lack a follow-up, because publication skips an unchanged
  projection (`workspaceConnections.ts:118-126`).

  *Send-time guard.* `begin` checks three things for the calling
  rendering: the action is eligible under the current data, no success is
  held there, and nothing is pending. So a Retry handler captured before
  the row turned queued sends nothing, even once Cancel is enabled (C20).

  *Earlier successes.* When a new command starts on the target, an earlier
  success that some rendering has not released moves to `held`. Each held
  success is released per rendering as above. It is dropped once every
  rendering that holds data for M has released it. A rendering with no
  data for M renders no controls for it, and its first data is an
  observation after the result. So a new action in one rendering never
  unlocks another rendering's stale offer (C19). Results and refusals for
  an old id are ignored while it is held and after (C6).

  *Refusals.* `ok: false` ends pending. The alert follows the rule for the
  current row:
  - it is shown under the row's controls;
  - it is cleared by the next click on the target (C11);
  - or it is cleared in a rendering once an observation after the result
    shows M in a state other than `fromState`, or without M (C14).

  The handler's republish after a refusal can show a changed state. A
  refused Retry can turn an uncertain message dead
  (`mailboxRetry.ts:25-33`). That observation clears the alert in that
  rendering.

  *Ordering.* The handler sends the result before its own publish (D2,
  M9). A store-driven push can still reach the socket before the result
  (`messageFeed.ts:72-75`; `sessionMailbox.ts:585-589`), and both arrive
  on the same socket (`bootstrap.ts:223-228`). The rule above holds in
  either order, and C12 and C20 cover the push-first order.
- **Chat request.** Chat request ids are minted per tool call and never
  reused. A `chat:` or `hold:` entry is read only while its request is in
  the session's pending list, and it is retired when the request leaves
  that list. A `hold:` entry is also retired when the request's
  `autoAnswer` deadline is gone (the held event), so a done hold never
  outlives its deadline line. Submit answers stays usable after a hold, in
  either order of the hold's result and the held event (rows QC1, QC2).
- **Rework Send (F5).** On success the control clears the note (as
  `ReworkControl.tsx:35` does today) and shows "Note sent." while the entry
  is `done`. The entry is retired when the human next types a non-empty
  note, so that note is a new command with a new `commandId`. `refused` and
  `idle` keep `commandId` while the payload is unchanged (D5). The entry
  lives in the store, not the component, so a pending Send that is
  unmounted and mounted again (Today item collapsed and reopened) still
  settles on its result.
- **Bind (F8).** A result retires the entry. `ok: true` leaves the bindings
  snapshot to show the new binding; `ok: false` stores the refusal on the
  `bind:` entry, shown under the picker until the next pick.

Results reach the store through the protocol router, before any existing
consumer: `team-mailbox-result` and `team-mailbox-hand-off-result`
(`src/client/protocol/teamMessages.ts`), `chat-request-result`
(`src/client/protocol/chatMessages.ts`), `team-message-send-result`
(`teamMessages.ts:69`; it goes to `teamCommandStore.settle` first, then to
the composer's store, which now settles only its own ids, D7a), and
`team-plan-workspace-result` (`teamMessages.ts:80`, then the workspace
store as today). They do not go through per-component
`subscribe` callbacks. A result therefore settles even when the control is
unmounted and later mounted in another area (Delivery, Threads, Today), or
when the Plans list shows the conversation with no plan selected
(`TeamPlansView.tsx:124-145`). `useCommandRefusal` and the conversation
panel's `ownRequests` set (`PlanWorkspaceConversation.tsx:125-140`) are
removed once nothing uses them.

The Bind control is a `<select>` (`PlanWorkspaceConversation.tsx:361-378`),
not a button. While its entry is pending the select is disabled and has
`aria-busy="true"`, and a `role="status"` line beside it reads "Binding…".

Alternative considered: keep per-component state as `useCommandRefusal`
does. Rejected because the same message renders in Delivery, Threads and
Today, and because the sticky-success rule then needs one copy per mount.

### D2 — `team-mailbox-result`

Client messages (`src/shared/types.ts:785`) gain an optional field:

```ts
| { type: 'team-mailbox-cancel' | 'team-mailbox-retry' | 'team-mailbox-discard'
    teamPath: string; messageId: string; requestId?: string }
```

New server message:

```ts
| { type: 'team-mailbox-result'; teamPath: string; requestId: string; messageId: string
    action: 'cancel' | 'retry' | 'discard'; ok: true }
| { type: 'team-mailbox-result'; teamPath: string; requestId: string; messageId: string
    action: 'cancel' | 'retry' | 'discard'; ok: false; error: string }
```

Handler: `MailboxConnections.handle` (`mailboxConnections.ts:74-125`). When
`requestId` is a non-empty string, each outcome answers with exactly one
`team-mailbox-result` to the sending connection, in place of the `error`
frame: an unknown team (`unknownTeamError`), a foreign or unknown message
("Message does not belong to this team"), a refusal (`cancelRefusalText`,
`retryRefusalText`, or the stale text), and a success. The store action,
`dispatcher.notify()` and `publish` stay as they are, except that the result
is sent before the handler's own `publish` (`mailboxConnections.ts:124`) on
the same connection (M9). That snapshot is an observation after the
result, so it releases a success held in Delivery. A store-driven
publication can reach the socket before the result. Its data is then a
pre-result observation, which releases at the result only when it shows the
successful transition or omits M (D1, C12, C20). When no publication follows
at all (Today's unchanged projection), the success stays held until the
next applicable update or the reopen snapshot. Without `requestId`, the
handler behaves as at e6ee19f3.

### D3 — Hand off: request id and the sticky success

`team-mailbox-hand-off` (`types.ts:787`) gains `requestId?: string`, and
both variants of `team-mailbox-hand-off-result` (`types.ts:452-453`) gain
`requestId?: string`, set exactly when the request carried one. With a
`requestId`, the unknown-team and foreign-message refusals
(`mailboxConnections.ts:93-110`) answer as `team-mailbox-hand-off-result`
`ok: false` instead of an `error` frame.

On the client, `MailboxView.handOffResult` (one per team) becomes
`handOffResults: Record<messageId, HandOffResult>`. `applyHandOffResult`
applies a result unless the stored one for that message is `ok: true` and
the new one is `ok: false`. **That is the rule that keeps a later refusal from
replacing an earlier success**, whichever request each came from and whether
or not it is correlated. Hand off's own button goes through
`teamCommandStore` (target `mailbox:<teamPath>:<messageId>`, action
`hand-off`), so it is pending until its correlated result. `ParkedHandOff`
shows "Handed off" (`role="status"`) for `ok: true`, and the error for
`ok: false` as today (`ParkedHandOff.tsx:32`). `DeliveryControl`'s private
hand-off state (`TodayInlineControls.tsx:79-82`) is removed in favour of the
store.

### D4 — `chat-request-result`

`chat-approval`, `chat-answer` and `chat-question-hold` (shared types) gain
`clientRequestId?: string`. The name differs from plans' `requestId` because
these messages already use `requestId` for the chat's pending request id.

```ts
| { type: 'chat-request-result'; sessionId: string; requestId: string; clientRequestId: string
    action: 'approval' | 'answer' | 'hold'; ok: true }
| { type: 'chat-request-result'; sessionId: string; requestId: string; clientRequestId: string
    action: 'approval' | 'answer' | 'hold'; ok: false; error: string }
```

Handler: `ChatConnections.handle`, in two places (F1).

- The unknown-session guard (`ChatConnections.ts:699-703`) runs before the
  switch. For these three types with a non-empty `clientRequestId`, it
  answers `chat-request-result` with `ok: false` and
  `error: "Unknown chat session <sessionId>"`, with the chat `requestId` and
  the action, instead of the untagged `error`. This covers a session that was
  removed after its request rendered.
- The `chat-approval`, `chat-answer` and `chat-question-hold` cases
  (`ChatConnections.ts:854-876`) send one `chat-request-result`, with `ok`
  and `error` taken from the manager's `ChatActionResult`, and no `error`
  frame.

Every path from the start of `handle` to these cases is therefore covered:
the earlier branches (`ChatConnections.ts:663-687`) never match a `chat-*`
message carrying a `sessionId`. Each keyed command gets exactly one result.
Without a `clientRequestId`, behaviour is unchanged at both places. The frame goes to the sender only. It is never a `ChatEvent`, so
it is not sequenced, persisted, replayed or broadcast, matching
`chat-send-result` (`types.ts:655-663`).

Senders: Today's `ApprovalControl` (`TodayInlineControls.tsx:24-48`), the
chat form's Allow/Deny (`ChatRequests.tsx:94-98`), Submit answers
(`ChatRequests.tsx:33-36`, `:75-78`), and Wait for me (`ChatRequests.tsx:70-73`)
send one and render through D1. The form's automatic hold on the first edit
(`ChatRequests.tsx:21-27`) sends none: it has no control to decorate, and its
refusal stays an untagged `error` as today. Done labels: "Approved",
"Denied", "Answer sent", and for Wait for me "Holding". Wait for me has its
own `hold:` target (D1). Its done state is retired when the held event
removes the deadline, and it never disables Submit answers. The held
question still awaits the human's answer, as `chat-sessions` requires.

### D5 — `team-message-send` replay, and ReworkControl's Send

`team-message-send` (`types.ts:946-958`) gains `commandId?: string`, and
`team-message-send-result` (`types.ts:545-551`) gains `replayed?: true` and
`field?: string`.

Ledger: migration `team-message-commands`, the next version in
`MIGRATIONS` (`src/server/dbSafety/migrations.ts:70`), creates

```sql
CREATE TABLE team_message_commands (
  team_id TEXT NOT NULL,
  command_id TEXT NOT NULL,
  payload TEXT NOT NULL,      -- canonical JSON of the payload fields below
  message_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (team_id, command_id)
);
```

Payload fields, compared in this order: `to` (kind, id), `inReplyTo`,
`body`, `taskId`, `urgent`, `tags`. The handler (`MessageConnections.act`,
`messageConnections.ts:195-222`) runs this rule when `commandId` is a
non-empty string:

1. **Lookup.** After the team resolves, look up (team, `commandId`). A row
   with an equal payload answers `team-message-send-result` with the stored
   message (`store.get(message_id)`) and `replayed: true`, and writes
   nothing: no message, no event, no dispatch. A row with a different
   payload answers `error: "Command <id> was already used with a different
   <field>"` with `field`, and writes nothing.
2. **Checks.** With no row, run the mailbox's existing split send:
   `TeamMailbox.prepareSend` or `prepareReply` (`TeamMailbox.ts:160-197`,
   `:225`). These are the only awaits. A refusal here (validation, unknown
   recipient, cooling or exhausted recipient) answers `error` and records
   nothing. A resend after the cause changes is evaluated afresh, as the
   plan workspace ledger does (`commandLedger.ts:4-5`).
3. **Commit, in one synchronous block with no await.** Look up
   (team, `commandId`) again, because another handler may have committed it
   while this one awaited. An equal payload replays and a drift refuses, as
   in step 1, and this handler's prepared send is dropped without being
   committed. Otherwise run the write through
   `mailbox.store.writeWithCommittedObservations(() => { const message =
   prepared.commit(); insert the ledger row with message.id; return message })`
   (`mailboxStore.ts:72-74`). That wrapper opens the outer `IMMEDIATE`
   transaction and holds back every `changed` and `enqueued` observation
   until it commits (`mailboxCommitObservers.ts:20-32`), as task and
   decision writes already do (`taskStore.ts:403`,
   `DecisionService.ts:212`). Without it, `enqueue` would announce the row
   to the message feed and the dispatcher during the transaction
   (`mailboxStore.ts:165-173`; `messageFeed.ts:35-36`, `:72-75`), and a
   rollback would leave a live Threads view showing a message that does not
   exist (F4). The ledger store writes through the mailbox store's
   `Database`. `commit()` is synchronous and returns the message
   (`TeamMailbox.ts:186-194`), and the ledger row needs that id, so the
   message row goes first. `MailboxStore.enqueue`'s own transaction
   (`mailboxStore.ts:155-163`) nests as a savepoint, which slice 2 asserts
   with a test. JavaScript runs this block without interleaving, and one
   server process owns the database, so no other handler can insert the
   same key between the re-check and the insert. The primary key is a
   backstop only. If the transaction throws for any reason (an I/O error, or
   the backstop), both rows roll back, no observation is emitted, and the
   send answers `error` with nothing written or announced (S11).
4. **Announce.** After the commit, run `prepared.after(message)`, the
   announcement (`TeamMailbox.ts:195`). The message and its ledger row are
   now durable, so a failed announcement is not a refusal. The handler
   answers `team-message-send-result` with the message, and logs the
   announcement's error. A resend replays that message (row S9). Before this
   change, `send()` let an announcement failure reach `act`'s catch and
   answer `error` for a message that had been written
   (`messageConnections.ts:211-221`). The keyed path stops doing that, and
   the unkeyed path keeps its behaviour (I3).

Races between two keyed sends with the same `commandId`, both past step 1:
the first to reach step 3 commits. The second's re-check finds that row. An
equal payload answers the winner's message with `replayed: true` (S6). A
different payload is refused, naming the field (S10). Neither writes
anything. The loser's step 2 may already have restored an archived
recipient (`TeamMailbox.ts:182`), which the winner did too.

Rows are never pruned, as in the plan workspace ledger. The ledger is a
replay key, so `docs/recovery-matrix.md` gains its row (AGENTS.md
"Recovery matrix").

ReworkControl (`today/ReworkControl.tsx:42-50`, button `:60`) keeps its
command in `teamCommandStore` under `rework:<teamPath>:<taskId>` (D1),
holding `{ requestId, commandId, payload, state }`; its own `subscribe`
listener and `request` ref (`ReworkControl.tsx:29-36`) are removed. Send
calls `begin`, which reuses the entry's `commandId` when the payload
(recipient, trimmed note, task id) equals the stored one and the entry is
not `done`, and mints a new one otherwise. Send renders through
`PendingButton` ("Sending…"). The router settles `team-message-send-result`
by `requestId` into the entry (D1). On success the control clears the note
and shows "Note sent." A double click sends one frame (D1 `begin`).

A resend after a reconnect carries the same `commandId`. What the server
does with it depends on what was lost with the connection (F9), and in
every case the team ends with one message for the note:
- **The first frame was never committed** (lost before dispatch, or
  refused in step 2). There is no ledger row, so the resend runs steps 2–4
  and answers the new message without `replayed` (S12).
- **The first frame committed and its result was lost.** The resend finds
  the ledger row and answers that message with `replayed: true` (S13).
- **The first frame is still in flight** when the resend arrives on the new
  connection. This is the race of S6: one commits, the other replays.

The client cannot tell the first two apart, and does not need to: both
answer `ok` with the message, and RW3 asserts only the reused id.

### D6 — Armed command ids for Withdraw and reference Add

"Armed" means the client holds a command id for one target until a
correlated result settles it. This is the audit dialog's rule
(`teamAuditStore.ts:118-135`) applied to two more controls.

- Strategy Withdraw (`ProductStrategyView.tsx:74`, `:317`;
  `StrategyRevisionHistory.tsx:59-60`). `strategyStore` gains
  `withdrawCommands: Record<target, commandId>`, keyed `revision:<n>` or
  `draft:<id>`. The first click on a target mints the id, and every later
  click on that target reuses it. The entry is deleted when either happens
  first:
  - a `strategy-result` arrives for a request that carried it, success or
    refusal;
  - a `strategy-detail` shows the target settled: revision N withdrawn, or
    the draft gone.

  A reconnect keeps the entry. The server already replays a revision
  withdrawal by command id (`StrategyService.withdraw`,
  `src/server/strategy/StrategyService.ts:184-198`, through
  `strategyStore.withdrawRevision`'s `decisionByCommand` lookup), and a
  draft withdrawal is idempotent, so no server change is needed.

  What the human sees after a Withdraw whose result was lost (F9):
  - **The first attempt committed.** The reconnect's fresh `strategy-detail`
    shows revision N withdrawn. The history hides its Withdraw button
    (`StrategyRevisionHistory.tsx:59`: only a revision that is not
    withdrawn shows one) and deletes the armed entry, so no repeat can
    happen.
  - **The first attempt never reached the server.** The fresh detail still
    shows N in review with its Withdraw button. A click sends the armed id
    K, and the server withdraws N once.
  - **The detail has not arrived yet.** In the window between reconnect and
    that detail, the view is the stale one and still shows Withdraw. A click
    then sends K. The server finds K's recorded decision and answers success
    (a `strategy-result` with no `error`, `strategyConnections.ts:164-175`),
    writing no second decision, instead of answering "Revision N is already
    withdrawn" (`strategyStore.ts:404`). This is the only window in which a same-key
    replay is visible.

  Rows W1a–W1c test the client side of these three cases. Row W8 tests the
  replay at the real server seam (`StrategyConnections` over a fresh
  database). The browser oracle (OW4) does not try to reproduce the stale
  window.
- Reference Add (`PlanWorkspaceSection.tsx:251-261`, form
  `PlanWorkspaceReader.tsx:119-166`). The Add form mints a command id when it
  opens and reuses it while the serialized payload is unchanged. An edited
  payload mints a new one, and a closed or reopened form starts fresh. The
  form now stays open until the result: `PlanWorkspaceReader.tsx:56` closes
  it on click today. A success closes it. A refusal keeps it open with the
  refusal inline. The server ledger already replays an equal payload and
  evaluates a refused one afresh (`commandLedger.ts:1-6`).
- Reference Remove (`PlanWorkspaceSection.tsx:263-267`) and Bind
  (`PlanWorkspaceConversation.tsx:128-136`) keep a fresh id per click.
  Remove of a removed ref and a Bind whose expected version moved are
  refused by state, and D1 disables both while pending, so a reused id adds
  nothing the human can observe (excluded, see the site map). Bind's wait is
  team-scoped (`bind:` in D1), so it works in the Plans list's conversation
  with no plan selected (F8).

### D7 — The six controls whose results are keyed by team

A team-keyed result is enough when two things hold. First, the control has
at most one request in flight per team on a connection: it is disabled
while that request is pending, and results go only to the sending
connection. Second, the wait is released when the connection drops, because
a reply to the old socket can never arrive. Four controls meet both
conditions today or after a one-line release. Messages Load more fails the
first (F7): the server answers filter changes and pages as separate opens,
and an older open's reply can arrive after the human has chosen new
filters. It therefore gets a request id. Decisions:

| Control | Site at e6ee19f3 | Release on reconnect | Decision and reason |
|---|---|---|---|
| Routing reload | `TeamRoutingSection.tsx:18-21`, `:27-28`; `mailboxConnections.ts:49-57` | **Missing**: `reloading` survives reopen (`teamMailboxStore.ts:53`, `:63-70`) and only a result clears it; `releaseStrandedWaits` (`connectionWaits.ts:13-18`) does not touch it | No request id. Add `useTeamMailboxStore.getState().dropPending()`, which clears every view's `reloading`, to `releaseStrandedWaits` (row K1). |
| Approval default | `TeamApprovalDefaultControl.tsx:38-42`, `:55`; `types.ts:586-587` | Present (`connectionWaits.ts:16`) | No request id. An absolute set, so a repeat writes the same value (row K2). |
| Team setup | `TeamSetupControl.tsx:38-47`, `:59-60`, `:77-78`; `types.ts:595-597` | Present (`connectionWaits.ts:17`) | No request id. Preview and run share one `pending` slot that disables both (row K2). |
| Rework threshold | `flow/ReworkThresholdControl.tsx:25-28`; `teamReworkStore.ts:34-37` | Present: the reconnect's fresh workspace snapshot drops it (`protocol/teamMessages.ts:53`) | No request id. Its two mounts (flow strip, Agents) share the store slot; an absolute set (row K2). |
| Messages Load more (and every Threads open) | `TeamMessagesView.tsx:86-90`, `:196-197`; `teamMessageStore.ts:140-143`, `:155-166` | `loadingMore` is reset only by a snapshot or a filter change | **Revised: request id** (D7b). `team-messages-open` (`types.ts:938-942`) gains `requestId?: string`, echoed on `team-messages-snapshot`. The store owns the expected id and drops every other snapshot, including one that lands between a filter change and the new open. `releaseStrandedWaits` clears `loadingMore`, and leaving Threads ends the open and page waits through `endOpen` (rows K3–K5, K7–K9, K12–K15). |
| ToolDrill | `metrics/ToolDrill.tsx:32-35`, `:45-47`; `metricsStore.ts:141-156` | Present: the reconnect re-runs the Metrics open (`metrics/MetricsView.tsx:113`), and `request` resets `toolDrill` (`metricsStore.ts:125`) | No request id. `applyToolPage` already drops a page whose window, slice, page size or cursor differ from the in-flight one (row K6). |

### D7a — The composer settles only its own sends (F11)

`team-message-send-result` now has two senders on one page: the Threads
composer and ReworkControl. Today `applyResult` sets the composer's `error`
from every result for an open view (`teamMessageStore.ts:182-188`), so a
Rework refusal would show under the composer. Two changes:

- **Ownership.** `applyResult` ignores a result whose `requestId` is not in
  the view's `pending`. The router hands the result to
  `teamCommandStore.settle` first (D1); each store settles only ids it
  minted, so a result reaches exactly one control (row CM1).
- **Release.** A composer send stranded by a dropped connection kept its
  `pending` entry: `open` preserves it (`teamMessageStore.ts:118-125`), and
  only a result removes it, so the composer stayed disabled after a
  reconnect. `releaseStrandedWaits` (`connectionWaits.ts:13-18`) now calls
  `useTeamMessageStore.getState().dropPending()`, which clears every view's
  `pending`, `loadingMore` and `openRequestId` (D7b) and leaves `error`
  (row CM2).

The composer keeps no command id (exclusions), so after a reconnect the
human sees in the reopened thread whether the send landed before sending
again.

### D7b — Keyed messages opens (F7)

Two defects make an old page land on new filters, and D7 fixes both:

- **Server routing.** `MessageConnections.handle` sends every message that
  has a `requestId` to `act`, the send handler (`messageConnections.ts:54`).
  A keyed open would be answered with a `team-message-send-result`. The
  handler now routes by type: only `team-message-send` goes to `act`, and
  every open and close keeps the subscription path. `open` passes the
  open's `requestId` to `sendSnapshot` (`:86-100`, `:173-185`), which echoes
  it. The open's superseding token (`:57-60`) is unchanged.

  Three outcomes of a keyed open get no snapshot (F13); each states how the
  client's wait ends:
  - **Superseded.** A later open of the same view on the same connection
    replaces the token while the team resolves, and the older open is
    dropped with no answer (`:57-63`). The client minted the newer id
    before sending the newer frame (`beginOpen`, `beginMore`), so it no
    longer waits for the older one. The newer open's snapshot or refusal
    ends the wait (rows K10, K12).
  - **Refused.** The unknown-team branch (`:65-70`) keeps the `error`
    frame and adds the open's `requestId` to it. That field already exists
    on `error` (`types.ts:654`) and is how a send's refusal is correlated
    today (`pendingSendRecovery.ts:40`), so this adds no new frame. The
    router's `handleError` (`serverMessages.ts:51-59`) also passes a keyed
    `error` to `teamMessageStore.applyOpenRefusal(requestId, message)`. When
    the id equals a view's `openRequestId`, that view gets `loading: false`,
    `loadingMore: false`, `openRequestId: null` and `error` set to the
    message; any other id changes nothing. The transient banner shows the
    error as today (rows K11, K13).
  - **Closed.** A `team-messages-close` of the same view replaces the token
    too (`:56-62`), so an open or page still resolving its team fails the
    check at `:66` and is never answered; one already past that check may
    still send its snapshot. The close does not remove the client's view.
    Leaving Threads for Delivery unmounts `TeamMessagesView`, whose effect
    cleanup only sends the close (`TeamMessagesView.tsx:69-74`), and
    `ConversationsView` calls the store's `open` when Threads shows, never
    `close` (`ConversationsView.tsx:39-44`, `:74`). The view keeps its
    rows, `loadingMore` and `openRequestId`. Back on Threads, `open` leaves
    `loadingMore` as it was (`teamMessageStore.ts:118-125`) and `beginOpen`
    does not change it, so without a release the reopen's first page would
    be appended to the old rows (`:155-166`). The store therefore gains
    `endOpen(teamKey)`, which sets `loading: false`, `loadingMore: false`
    and `openRequestId: null` in one update and changes nothing else: the
    filters, rows, the composer's `pending` and the selected thread stay.
    `TeamMessagesView` calls it from the cleanup of an effect keyed on
    `teamPath` alone. That cleanup runs when Threads unmounts or the team
    changes, never on a disconnect, so a dropped socket's waits stay with
    `dropPending` (D7) and K5 still kills its mutant. A reply the server
    sent before it read the close then fails the `openRequestId` check and
    is dropped, and the reopen's first page replaces the rows (rows K14,
    K15).

  Without a `requestId`, the unknown-team answer is unchanged.
- **The gap before the new open.** `setFilters` changes the view's filters
  at once (`teamMessageStore.ts:140-142`), but the open for them is sent
  later by an effect (`TeamMessagesView.tsx:69-74`). A reply to the
  previous open landing in that gap would be applied to the new filters.
  So the expected id lives in the store, not the effect. `MessageView`
  gains `openRequestId: string | null`. `setFilters`, `open` with filters,
  `endOpen` and `dropPending` set it to null in the same update that
  changes the view. `beginOpen(teamKey)` and `beginMore(teamKey)` mint it,
  and the view sends the frame with the id they return. `beginOpen`
  changes only `openRequestId` and `loading`, never `loadingMore` or
  `pending`. So `loadingMore` ends only through a snapshot, a refusal
  (`applyOpenRefusal`), a filter change, `endOpen` or `dropPending`, and a
  send's `pending` entry only through its result or `dropPending` (F12). `applySnapshot` applies a
  snapshot only when its `requestId` equals `openRequestId`. Every other
  snapshot is dropped: an older id, one that arrives while the id is null,
  and one with no `requestId`. That is safe because this client sends an id
  on every open, and the server is the same build.

### D8 — Controls that already track a pending request

These adopt `PendingButton` and feed it from their own store. The store
stays the source of truth, and no protocol changes. The control that sent
the request shows the pending label. The view's other controls stay
disabled as today (`busy`), without the label. To tell which control sent
the request, each store's `pending` value (the action, or the slot for
metrics) is compared with the control's own action.

Table P, the pending labels:

| Id | Control | Store signal | Pending label |
|---|---|---|---|
| P1 | Plan command dialog confirm (`PlanCommandDialog.tsx:69-76`) | `teamPlanStore` `pending` value equals the dialog's action | "Working…" |
| P2 | Task detail actions (`TeamTaskDetail.tsx:114`, `:206`, `:268`) and task list create (`TeamTasksView.tsx:71`) | `teamTaskStore` `pending` value equals the action | "Working…" |
| P3 | Strategy Save, Submit, Withdraw, Withdraw draft (`ProductStrategyView.tsx:66-75`, `:310-317`; `StrategyRevisionHistory.tsx:59-60`) | `strategyStore` `pending` value equals the action (and for Withdraw the armed target, D6) | "Saving…", "Submitting…", "Withdrawing…" |
| P4 | Metrics commands (`metricsStore.arm`, `metricsStore.ts:166-178`; `metrics/AdviceDecisions.tsx:33`, `metrics/Experiments.tsx:28`) | the slot's `busy` | "Working…" |
| P5 | Message composer Send (`TeamMessageComposer.tsx:56-66`, `:119`) | `teamMessageStore` send pending | "Sending…" (as today, now with `aria-busy`) |
| P6 | Let it continue (`today/ReworkControl.tsx:64-65`) | `teamReworkStore` ack `pending` | "Continuing…" |
| P7 | Audit Load more (`TeamAuditView.tsx:120-121`) | `loadingMore` | "Loading…" (as today, now with `aria-busy`) |
| P8 | Audit Acknowledge confirm (`TeamAuditView.tsx:270-271`) | `teamAuditStore` `pending` value `acknowledge` | "Acknowledging…" |
| P9 | Reference Add (`PlanWorkspaceReader.tsx:164`) | `teamPlanWorkspaceStore` `pending` value `ref-add` | "Adding…" |
| P10 | Reference Remove (`PlanWorkspaceReader.tsx:115`) | `pending` value `ref-remove` for this ref id | "Removing…" |
| P11 | Role Bind picker (`PlanWorkspaceConversation.tsx:231`, `:251`, a `<select>` at `:361-378`) | `teamCommandStore` entry `bind:<teamPath>:<role>` pending (D1; no plan view needed) | select disabled with `aria-busy`, status line "Binding…" |
| P12 | Metrics Refresh (`metrics/MetricsView.tsx:155`) | the view's `refresh` entry pending (D10), never the shared `loading` | "Refreshing…" |
| P13 | Messages Load more (`TeamMessagesView.tsx:196-197`) | `loadingMore` | "Loading more…" (as today, now with `aria-busy`) |

`teamPlanWorkspaceStore`'s `pending` value grows from the command kind to
`{ command, target }` (a ref id for Remove), so that P10 can name its row.
Its `error` stays the inline refusal. Bind no longer uses this store (D1).

D1's labels for the new controls: Cancel "Cancelling…"/"Cancelled", Retry
"Retrying…"/"Retried", Discard "Discarding…"/"Discarded", Hand off
"Handing off…"/"Handed off", Approve once and Allow "Approving…"/"Approved",
Deny "Denying…"/"Denied", Submit answers "Sending…"/"Answer sent", Wait for
me "Holding…"/"Holding", ReworkControl Send "Sending…"/"Note sent.".

### D9 — Compatibility and routing

Every new field is optional, and every handler keeps its e6ee19f3 answer
when the field is absent (spec "Senders without the new ids…"). The new
server types `team-mailbox-result`, `chat-request-result` and
`process-metrics-refresh-result` are added to the client router's accepted
types, and no client message type is new
(`src/server/chat/chatConnectionTypes.ts` lists client types; it changes
only if a reviewer finds a list keyed by field). A stale tab sends no ids
and keeps the old behaviour until it reloads.

### D10 — Metrics Refresh answers with its own result (F6)

The Metrics view's shared `loading` flag cannot tell when a refresh has
finished. The server also pushes unsolicited snapshots for the same window
and slice: `publish` and `publishAll` (`metricsConnections.ts:55-70`) run
after any committed report and after a tool-status change. The store clears
`loading` on any matching snapshot (`metricsStore.ts:158-164`). A refusal
(unknown window, bad slice, unknown team) is an untagged `error`
(`metricsConnections.ts:170-186`) that leaves `loading` set. And a newer
open or refresh for the same `teamPath` supersedes an older one in flight,
which then answers nothing (`metricsConnections.ts:182`).

So `process-metrics-refresh` (`src/shared/metricsMessages.ts:98`) gains `requestId?: string`, and a new server
message answers it:

```ts
| { type: 'process-metrics-refresh-result'; teamPath: string; requestId: string; ok: true }
| { type: 'process-metrics-refresh-result'; teamPath: string; requestId: string; ok: false
    error: string; superseded?: true }
```

Handler: `MetricsConnections.handle` (`metricsConnections.ts:160-193`).
With a non-empty `requestId` on a refresh:
- the window, slice and unknown-team refusals answer `ok: false` with their
  text, instead of the untagged `error`;
- a refresh that the token check drops because a newer request superseded it
  answers `ok: false, superseded: true`;
- a refresh that sends its snapshot answers `ok: true` right after that
  snapshot, on the same connection;
- a throw while computing the snapshot answers `ok: false` with its message.

Each keyed refresh therefore gets exactly one result. Opens and unkeyed
refreshes behave as at e6ee19f3.

Client: `metricsStore` gains a per-view `refresh: { requestId, state,
error }`. Refresh (`MetricsView.tsx:115-119`, button `:155`) begins it and
sends the id. Only `process-metrics-refresh-result` with that id settles it:
`ok: true` returns Refresh to idle, `superseded` returns it to idle with no
alert, and any other `ok: false` shows the error inline. `releaseStrandedWaits`
releases it. An unsolicited snapshot never settles it (rows R1–R5).

## Site map (task direction sections 2, 4 and 5)

| Direction item | Site at e6ee19f3 | Covered by |
|---|---|---|
| 2 Mailbox Cancel/Retry/Discard | `MailboxActions.tsx:49-50` (rendered by Delivery and by Threads, `ConversationsView.tsx:64-66`) | D1 (mailbox rule: per-rendering release, send-time guard), D2; spec "A Team command control shows…", "A settled success…", "Refusals come…", "Mailbox commands answer…"; tables C (C17, C19), M |
| 2 Today Retry/Discard | `today/TodayInlineControls.tsx:89-90` | D1 (mailbox rule; Today renders from accepted full workspace data), D2; same requirements; tables C (C18), M |
| 2 Today Approve once/Deny | `today/TodayInlineControls.tsx:41`, `:43` | D1, D4; "Chat request commands answer…"; tables C, Q, QC |
| 2 Hand off | `ParkedHandOff.tsx:34` | D1, D3; "Hand off echoes…"; table H |
| 2 Submit answers / Wait for me | `chat/ChatRequests.tsx:75`, `:70` | D1 (`chat:` and `hold:` targets), D4; "Chat request commands answer…"; tables Q, QC |
| 2 ReworkControl Send | `today/ReworkControl.tsx:60` | D1 (`rework:` target), D5, D7a; "ReworkControl Send is keyed…"; tables S (S11–S13), RW, CM |
| 2 Audit Acknowledge | `TeamAuditView.tsx:270` (`:250-251` opens the dialog) | D8 P8; "Plan workspace and audit controls…" |
| 2 Reference Add/Remove | `PlanWorkspaceSection.tsx:251`, `:263` | D6, D8 P9, P10; "Withdraw and reference Add…", "Plan workspace and audit controls…"; table W |
| 2 Bind | `PlanWorkspaceConversation.tsx:231`, `:251` | D1 (`bind:` target), D8 P11; "Plan workspace and audit controls…"; table B |
| 2 Metrics Refresh | `metrics/MetricsView.tsx:155` | D10, D8 P12; "Metrics Refresh answers with its own result"; table R |
| 4 Routing reload | `TeamRoutingSection.tsx:27` | D7: no request id; reconnect release added; "A lost connection releases…"; row K1 |
| 4 Approval default | `TeamApprovalDefaultControl.tsx:55` | D7: no request id, released today; row K2 |
| 4 Team setup | `TeamSetupControl.tsx:59`, `:77` | D7: no request id, released today; row K2 |
| 4 Rework threshold | `flow/ReworkThresholdControl.tsx:27` | D7: no request id, released today; row K2 |
| 4 Messages Load more | `TeamMessagesView.tsx:196` | D7, D7b: request id on `team-messages-open`, routed by type, expected id owned by the store; "A stale messages page is dropped"; rows K3–K5, K7–K9, K12–K15; D8 P13; OW5 |
| 4 ToolDrill | `metrics/ToolDrill.tsx:45` | D7: no request id; row K6 |
| 5 ReworkControl double send | `today/ReworkControl.tsx:42-50` | D5; "A keyed team message send replays", "ReworkControl Send is keyed…"; tables S, RW; property P-S |
| 5 Hand off refusal over success | `today/TodayInlineControls.tsx:80-82`; `teamMailboxStore.ts:71` | D3; "Hand off echoes…"; table H |
| 5 Misleading refusal on a repeat | `mailboxConnections.ts:116-121`; `ChatSessionManager.ts:2555` via `ChatConnections.ts:854-858` | D1 held success and its release, the send-time guard, D2, D4; "A settled success holds…"; rows C3, C6, C7, C13, C20, QC4; OW4 post-success repeat |
| 5 Withdraw fresh command id | `ProductStrategyView.tsx:74`, `:317`; `StrategyRevisionHistory.tsx:59` | D6; "Withdraw and reference Add…"; rows W1a–W4, W8 |
| 5 Reference add fresh command id | `PlanWorkspaceSection.tsx:255` | D6; rows W5–W7 |

Explicit exclusions, beyond D7:

- Reference Remove and Bind keep a fresh command id per click (D6, last
  bullet): a repeat is refused by state, and D1 makes a repeat from the
  same control impossible while pending.
- The message composer gets no `commandId`. The direction asks for one only
  on ReworkControl's Send, and the composer already disables while pending
  (P5). Adding one later needs only the client half of D5. Its result
  ownership and its release on reconnect are in scope (D7a).
- The chat form's automatic hold on the first edit stays uncorrelated (D4).
- No server deduplication for mailbox, hand-off or chat commands
  (Non-Goals).

## Acceptance oracles

Every row is an observable result. `*` means any value. The finding that
motivated a row is named where a review found the gap (F1–F10,
findings-ee5d7756; F3, F4, F7, F9, F11, F12 reopened or raised by
findings-68ab744c).

### C — client command state for mailbox targets (`teamCommandStore` with `PendingButton`)

| Id | Entry state | Event | Result |
|---|---|---|---|
| C1 | none or `idle`; M dead | click Retry | one frame with a fresh correlation id; Retry disabled, `aria-busy="true"`, "Retrying…"; Discard disabled, not busy |
| C2 | `pending` | click (handler runs again) | no frame; state unchanged |
| C3 (F3) | `pending` Retry (id R); the rendering still shows M dead (no observation since the click) | result R `ok: true` | held: Retry disabled reading "Retried", Discard disabled with its plain label, nothing busy; no alert |
| C4 (F3) | `pending` Retry (id R); M still dead | result R `ok: false`, error E | Retry and Discard enabled; alert reads E |
| C5 | `pending` (id R) | result R′ ≠ R, `*` | unchanged |
| C6 (F3) | success for id R held / released | a result or refusal for R, or any `ok: false` for the target from an older id | ignored: held stays held with no alert / the released controls stay as they are with no alert |
| C7 (F3) | Retry on dead M in Delivery: result R `ok: true` first (no observation since the click) | then the Delivery snapshot applies showing M queued / omitting M | held until the snapshot; at it Cancel is enabled with its plain label / M's row is gone |
| C8 | `pending` | untagged `error` frame | unchanged; no alert |
| C9 | `pending` | connection drops, then reconnects | `idle` after reconnect: M's controls follow their normal eligibility; no alert |
| C10 (F3) | success held in Delivery | connection drops and reconnects, the re-open's snapshot held / then applied | still held / released at the applied snapshot, current controls |
| C11 | `refused` | click | alert cleared; as C1 |
| C12 (F3) | `pending` Retry (id R) on dead M | before R the rendering applies (a) M queued, (b) M removed, (c) M uncertain (Retry still offered); then result R `ok: true` | while pending: (a) plain disabled Cancel, (b) no row, (c) Retry busy and Discard disabled; at R: (a) Cancel enabled, (b) nothing, (c) held "Retried" until an observation after R |
| C13 (F3) | Retry `ok: true` held on stale dead M (no observation since the click) | the first applicable frame after R shows M dead again (same state) | released: Retry and Discard enabled with plain labels |
| C14 | `refused` (`fromState` s) | an observation of M after the result shows M still in s / in s′ ≠ s / without M; or a frame that leaves M's data untouched | alert kept / cleared / cleared; untouched frame: kept |
| C15 | `pending` on Retry | render | only the visible siblings (Discard, and Hand off when M is parked) are disabled, with no pending label |
| C16 (F3) | `pending` | unmount; the result arrives; mount again with (a) stale data, (b) data already showing the transition | (a) held done label as C3; (b) current controls enabled |
| C17 (F3) | Retry from Threads, both the list and the selected thread detail showing dead M | (a) a list push covering M arrives after R, the detail untouched; (b) a detail replacement arrives after R, the list untouched; (c) a push for another row only | (a) list released, detail held; (b) detail released, list held; (c) both held |
| C18 (F3) | Retry from Today on uncertain M | (a) the first full workspace frame after R omits M; (b) it still shows M (coalesced); (c) later a fresh full frame shows M uncertain again; (d) an attention-only frame | (a) the item is gone; (b) released: Retry and Discard enabled; (c) the item's Retry and Discard enabled; (d) no change |
| C19 (F3) | success held in Delivery (stale) and released in Threads | (a) a Threads frame or an irrelevant Delivery frame for another team; (b) a new command from Threads on M; (c) Delivery's snapshot after R | (a) Delivery stays held; (b) Delivery stays held for the old success; (c) Delivery released |
| C20 (F3) | Retry pending from Threads (id R); a push showing M queued arrives before R | render before R; result R; the old Retry handler invoked after R | before R: plain disabled Cancel, not busy; at R: Cancel enabled with no further frame; the old handler sends nothing |

Unreachable: a result for a target with no entry matches nothing (`settle`
matches by id); a held success + click cannot send (the buttons are
disabled, and `begin` refuses a held success and an ineligible action).

### QC — client command state for chat requests (F2)

| Id | Sequence | Result |
|---|---|---|
| QC1 | Wait for me pending or done; answers filled; click Submit answers | Submit answers is enabled and sends one `chat-answer` with its own `clientRequestId` |
| QC2 | Wait for me pending; the held event removes the deadline; then the hold result `ok: true` | the `hold:` entry is retired at the held event; the result matches nothing; Submit answers stays usable |
| QC3 | Wait for me pending; hold result `ok: true`; then the held event | Wait for me reads "Holding" until the held event, then the deadline line is gone; Submit answers usable throughout |
| QC4 | Approve once `done`; the request leaves the pending list | the entry is retired; a refusal for that request arriving later shows nothing |

### RW — ReworkControl Send (F5)

| Id | Sequence | Result |
|---|---|---|
| RW1 | double click Send | one `team-message-send` frame |
| RW2 | Send pending; the item collapses (unmount); result `ok: true` through the real router; the item reopens | "Note sent." shows and Send is idle |
| RW3 | Send pending; connection drops and reconnects; Send with the same note | the frame carries the same `commandId` |
| RW4 | Send refused; Send with the same note / with an edited note | same `commandId` / a new one |
| RW5 | Send `done`; the human types a new note; Send | the entry was retired on typing; the frame carries a new `commandId` |

### B — Bind with no plan selected (F8)

The host is the Plans list's conversation panel, with no plan selected
(`TeamPlansView.tsx:124-145`).

| Id | Sequence | Result |
|---|---|---|
| B1 | pick a chat in the Bind picker | one `team-plan-workspace-bind` frame; the select is disabled with `aria-busy="true"`; a status line reads "Binding…" |
| B2 | B1, then its result `ok: true` | the select is enabled; no alert |
| B3 | B1, then its result `ok: false` E | the select is enabled; E is shown under it |
| B4 | B1, then the connection drops and reconnects | the select is enabled; no alert |

### M — mailbox command handler (with `requestId` R)

| Id | Team | Message | Action outcome | Answer to sender |
|---|---|---|---|---|
| M1 | known | own | cancel succeeds | `team-mailbox-result` R `cancel` `ok: true`; the subscribed Delivery snapshot omits M; a Threads view may still show M's row, with no actions |
| M2 | known | own | cancel refused | R `ok: false`, `cancelRefusalText` or the stale text; no `error` frame |
| M3 | known | own | retry refused, killed recipient | R `ok: false`, "Cannot retry: the recipient session no longer exists" |
| M4 | known | own | discard on a queued message | R `ok: false`, stale text |
| M5 | known | foreign or unknown | — | R `ok: false`, "Message does not belong to this team"; nothing changes |
| M6 | unknown | `*` | — | R `ok: false`, the `unknownTeamError` text |
| M7 | known | own | retry and discard succeed | R `ok: true` with the matching `action` |
| M8 | `*` | `*` | no `requestId` | as e6ee19f3: an `error` frame on refusal, nothing on success |
| M9 (F3) | known | own | `*` | on the sending connection, the result frame precedes the snapshot the handler itself publishes; a snapshot or push from an independent store-driven publication may precede the result |

### H — hand-off result and the sticky success

| Id | Stored for message M | Applied | Shown for M |
|---|---|---|---|
| H1 | none | `ok: true` | "Handed off" |
| H2 | none | `ok: false` E | E |
| H3 | `ok: true` | `ok: false` E (any `requestId`) | "Handed off" |
| H4 | `ok: false` E | `ok: true` | "Handed off" |
| H5 | `ok: true` for M | `ok: false` E for N ≠ M | M "Handed off", N E |
| H6 | server, with `requestId` R, invalid target | — | `team-mailbox-hand-off-result` R `ok: false` |
| H7 | server, no `requestId` | — | today's frame without `requestId` |

### Q — chat request handler (with `clientRequestId` C)

| Id | Command | Session / manager result | Answer to sender |
|---|---|---|---|
| Q1 | `chat-approval` | ok | `chat-request-result` C `approval` `ok: true` |
| Q2 | `chat-approval` | refused E | C `ok: false` E; no `error` frame |
| Q3 | `chat-answer` | ok / refused E | C `answer` `ok: true` / `ok: false` E |
| Q4 | `chat-question-hold` | ok / refused E | C `hold` `ok: true` / `ok: false` E |
| Q5 | any of the three | `*`, no `clientRequestId` | as e6ee19f3 |
| Q6 | any | `*` | no other connection attached to the session receives the frame |
| Q7 (F1) | each of the three | the session is unknown (removed after its request rendered) | C `ok: false`, "Unknown chat session <id>", with the chat `requestId` and the action; no `error` frame |
| Q8 | each of the three | the session is unknown, no `clientRequestId` | the untagged `error` as at e6ee19f3 |

### S — keyed team message send (`commandId` K, team T)

| Id | Ledger (T, K) | Payload vs ledger | Send outcome | Answer | Writes |
|---|---|---|---|---|---|
| S1 | none | — | accepted | `message` M | one message, one ledger row, its events |
| S2 | M, payload p | equal | — | `message` M, `replayed: true` | none |
| S3 | M, payload p | differs first in f | — | `error` naming f, `field: f` | none |
| S4 | none | — | refused E in the checks | `error` E | none |
| S5 | none, then S4, then the cause fixed | — | accepted | `message` M | one message, one ledger row |
| S6 (F4) | none; two sends with K interleaved at their awaits, both past the lookup | equal | — | both answer M; the second with `replayed: true` | one message, one ledger row |
| S7 | K recorded in team T′ ≠ T | — | accepted | `message` M | one message in T |
| S8 | no `commandId` | — | accepted twice | two messages | two messages, no ledger rows |
| S9 (F4) | none | — | committed; the announcement rejects | `message` M (no `error`); a resend answers M with `replayed: true` | one message, one ledger row |
| S10 (F4) | none; two sends with K and payloads p, p′ interleaved as in S6 | differs in f | — | the first answers M; the second `error` naming f | one message, one ledger row |
| S11 (F4) | none | — | the ledger insert throws inside the commit transaction (injected), with a Threads watch open on the team and a dispatcher `enqueued` listener | `error` | no message, event or ledger row; the watch received no `team-messages` push; the listener and `MailboxStore.subscribe` were not called; no workspace publish for the message |
| S12 (F9) | none; the first frame with K was dropped before dispatch (connection 1 closed) | — | the resend with K on connection 2 is accepted | `message` M, no `replayed` | one message, one ledger row |
| S13 (F9) | M; the first frame with K committed on connection 1, whose result send went to the closed connection | equal | the resend with K on connection 2 | `message` M, `replayed: true` | one message, one ledger row |

### W — armed command ids

| Id | Control | Sequence | Result |
|---|---|---|---|
| W1a (F9) | Withdraw revision N | click (the frame never reaches the server), reconnect, fresh detail shows N in review, click | both frames carry K; one decision row |
| W1b (F9) | Withdraw revision N | click (committed, result lost), reconnect, fresh detail shows N withdrawn | no Withdraw button for N; the armed entry is deleted |
| W1c (F9) | Withdraw revision N | click (committed, result lost), reconnect, click before the fresh detail | the frame carries K; success with no alert; one decision row |
| W2 | Withdraw revision N | click, result (ok or refused), click | K, then K′ ≠ K |
| W3 | Withdraw | click on N, click on N′ | K, K′ ≠ K |
| W4 | Withdraw draft | click (never reached), reconnect, click | K, K |
| W5 | Add reference | open, Add, refused, Add (unchanged) | K, K |
| W6 | Add reference | open, Add, refused, edit, Add | K, K′ ≠ K |
| W7 | Add reference | open, close, open, Add | the id minted at the second open |
| W8 (F9) | server seam | `strategy-withdraw` for N with K, then again with K / then with K′ | both answer success with one decision row / K′ answers "Revision N is already withdrawn" |

### K — the D7 controls (F7)

| Id | Control | Sequence | Result |
|---|---|---|---|
| K1 | Routing reload | reload pending; connection drops and reconnects | Reload is enabled and reads "Reload routing rules" |
| K2 | Approval default, Team setup, Rework threshold | pending; connection drops and reconnects | each control is enabled (existing releases, kept as regression rows) |
| K3 | Threads filters | open with filters A (id a), change to filters B, the view sends the open for B (id b); the snapshot for a arrives | dropped: filters stay B, the list is unchanged, still loading |
| K4 | Load more | Load more (id c) pending; filters change, the open for B is sent (id d); the snapshot for c arrives, then d's | c's is dropped; d's replaces the list with filters B |
| K5 | Load more | pending; connection drops and reconnects | Load more is enabled |
| K6 | ToolDrill | a page whose cursor differs from the in-flight one arrives | dropped (existing `applyToolPage` check, kept as a regression row) |
| K7 (F7) | Threads filters, before the effect | open for A (id a) sent; `setFilters(B)` with no effect run yet (no open for B sent); the snapshot for a arrives | dropped: filters are B, no A row is shown, `openRequestId` is null |
| K8 (F7) | server round trip | `team-messages-open` with `requestId` R through the real `MessageConnections.handle` | one `team-messages-snapshot` with `requestId` R and the open's filters; no `team-message-send-result`; a later push for the team still arrives |
| K9 (F7) | Threads, unkeyed snapshot | a `team-messages-snapshot` without `requestId` arrives for an open view | dropped |
| K10 (F13) | server, superseded | two `team-messages-open` frames for one view on one connection, R1 then R2, with team resolution held so that R2 replaces R1's token | exactly one `team-messages-snapshot`, carrying R2; nothing for R1; no `error` |
| K11 (F13) | server, refused | `team-messages-open` with `requestId` R for an unknown team / the same without `requestId` | one `error` with the unknown-team text and `requestId` R, and no snapshot / the `error` without `requestId`, as at e6ee19f3 |
| K12 (F13) | client, superseded | Load more (id c) pending, then a filter change and the open for B (id d); no answer to c ever arrives; d's snapshot arrives | the view applies d's snapshot; `loading` and `loadingMore` are false; Load more is enabled |
| K13 (F13) | client, refused | Load more (id c) pending; `error` with `requestId` c arrives through the real router / `error` with another id | `loadingMore` false, Load more enabled, the error shown in the view, `openRequestId` null / nothing in the view changes |
| K14 (F13) | client, closed and reopened | `ConversationsView` on Threads; Load more (id c) pending; the human switches to Delivery (Threads unmounts and sends `team-messages-close`) and back to Threads on the same socket, which sends the open (id e); no answer to c ever arrives; e's first page arrives | the rows are e's first page alone, with no row kept from before the close; `loading` and `loadingMore` are false; Load more is enabled |
| K15 (F13) | client, reply after the close | Load more (id c) pending; the human switches to Delivery; c's page arrives, sent before the server read the close | dropped: the view's rows are unchanged and `openRequestId` is null; back on Threads only the reopen's snapshot is applied |

### CM — the composer (F11)

| Id | Sequence | Result |
|---|---|---|
| CM1 | composer send pending (id x); Rework Send pending (id y); result y `ok: false` E through the real router | the composer stays pending and its `error` stays null; ReworkControl shows E |
| CM2 (F11) | a real composer send pending (id x; the composer cleared its body, `TeamMessageComposer.tsx:73`); connection drops and reconnects | `pending` is empty; the textarea and recipient fields are enabled; Send is disabled while the body is empty (`:60`); after a new body is typed, Send is enabled; no error |
| CM3 (F11) | a real composer send pending (id x); result x `ok: false` E | E is shown; the fields are enabled; the body stays empty (no draft is restored, as at e6ee19f3), so Send is disabled until a new body is typed, then enabled |

### R — Metrics Refresh (F6)

| Id | Sequence | Result |
|---|---|---|
| R1 | Refresh with id r; its snapshot, then `process-metrics-refresh-result` r `ok: true` | "Refreshing…" until the result, then idle |
| R2 | Refresh pending; an unsolicited snapshot for the same window and slice (`publish`, `publishAll`) | still "Refreshing…" |
| R3 | Refresh pending; result r `ok: false` E (bad window, bad slice, unknown team, compute error) | enabled; E inline |
| R4 | Refresh pending; result r `ok: false, superseded: true` | enabled; no alert |
| R5 | Refresh pending; connection drops and reconnects | enabled; no alert |
| R6 | server: a keyed refresh refused for each of the three reasons / superseded by a newer open / answered | one `process-metrics-refresh-result` each, after the snapshot when answered; no untagged `error` |
| R7 | server: an unkeyed refresh or any open | as at e6ee19f3 |

### MG — migration rollback (F10)

| Id | Sequence | Result |
|---|---|---|
| MG1 | a database migrated by this build opened with the registry minus `team-message-commands` | startup refuses before any write, naming the database version, the build version and the `pre-migration-<n>` backup |

### P — pending labels

Table P in D8 (P1–P13) is an oracle table: each row asserts the label,
`disabled` and `aria-busy="true"` while its store signal is set, and the
plain label once it clears.

### Properties

- P-C (I1): for any sequence of events over one mailbox target and one
  chat request, the control is never enabled while a request it sent is
  unsettled and connected. It sends at most one frame per `idle` state.
  It shows no refusal while it holds a success. In each rendering:
  - a held success is released exactly when D1's release rule holds;
  - it is never released by a frame that leaves M's data untouched;
  - a send for an action the current data does not offer never happens.

  A `hold:` entry never disables Submit answers. Events:
  - click on each control;
  - a result for its own id or another id, `ok` true or false;
  - an untagged error;
  - a disconnect and reconnect;
  - an applied update in each rendering (Delivery, Threads list, Threads
    detail, Today), before or after the result, showing the same state, the
    successful transition, another state that still offers the action, M
    absent, or a same-state recurrence;
  - a frame that leaves M's data untouched (another row, another team, an
    attention-only frame, a page D7b rejects);
  - a reopen snapshot;
  - a captured handler invoked after the data changed;
  - the held event;
  - the request leaving the pending list;
  - unmount and mount.

  Generator: seeded sequences of these events, length 1–40. Seams: the
  real protocol router into `teamCommandStore`. Seed `0x7e4d`, 500 declared
  cases under `propertyCases`.
- P-S (I2): for any interleaving of keyed sends, the number of messages
  written equals the number of distinct command ids first committed.
  Every replay answers its first message id, and no payload drift writes.
  The interleaving covers:
  - 1–4 command ids and 1–3 payloads;
  - a recipient that toggles between unknown and known;
  - announcements that reject at random;
  - two sends suspended at their awaits and resumed in either order.

  Seams: `MessageConnections.act` with a real `TeamMailbox` over a fresh
  test database, with a controllable await. Seed `0x5e4d`, 200 declared
  cases under `propertyCases`. The property snapshots every
  `team_messages`, `team_message_events` and `team_message_commands` row,
  not only the ledger (hazard "An idempotence oracle observing only the
  uniquely constrained row").

### Production wiring

- OW1: through the real `MailboxConnections`, `ChatConnections` and
  `MetricsConnections` over a fixture team, each of these carries an id
  and answers its result frame to the sender only:
  - a cancel;
  - a refused retry;
  - a hand-off;
  - an approval;
  - an approval to a removed session (Q7);
  - a keyed refresh.

  Mutant: a handler sends the untagged `error`.
- OW2: a client test drives the real protocol router with server frames
  into `teamCommandStore`. It renders `MailboxActions`, `ApprovalControl`,
  `ReworkControl` (mounted, unmounted and mounted again) and the no-plan
  conversation panel's Bind picker, asserting C1, C3, C4, RW2 and B1–B3
  (hazard M1: not a hand-built harness). It drives C7 and C12–C20 through
  the real row renderers:
  - Delivery's `TeamMailboxView` rows;
  - the Threads list rows and the selected-thread detail of
    `TeamMessagesView`;
  - Today's `DeliveryControl` from accepted workspace frames.

  It covers both orders of result and data. It also renders the composer
  beside ReworkControl, asserting CM1. Mutants:
  - the router drops `team-mailbox-result`;
  - the router does not send `team-message-send-result` to the store first;
  - early release at the result is removed (C12 and C20 then fail);
  - an irrelevant frame releases a hold (C17(c), C18(d) and C19(a) then
    fail);
  - a captured handler can send against an ineligible action (C20 then
    fails);
  - `applyResult` without the ownership check (CM1).
- OW3: `MessageConnections` with a real `TeamMailbox`, `MailboxStore` and
  `MessageFeed` asserts S2, S6, S9–S13, K8, K10 and K11. Mutants:
  - the re-check in step 3 is removed (S6 then writes two messages);
  - the announcement's rejection is answered as `error` (S9);
  - `handle` routes by `'requestId' in message` (K8 then gets a send
    result);
  - step 3 runs in a plain `db.transaction` instead of
    `writeWithCommittedObservations` (S11 then sees a push of a message
    that does not exist).

  S12 and S13 run over two real connections to one `MessageConnections`.
- OW4: the Playwright spec `tests/e2e/team-pending-feedback.spec.ts`, against
  a seeded team:
  - a Retry double click sends one frame and shows the pending label while
    the server is held;
  - stale first attempt: a Retry on a row that another path has already
    retried shows the server's refusal inline;
  - post-success repeat: after a successful Retry whose result arrives
    before Delivery's snapshot, clicking the held "Retried" control sends
    no frame and shows no alert, and the snapshot then shows Cancel;
  - a ReworkControl Send double click leaves one message;
  - Withdraw shows "Withdrawing…" and then the revision withdrawn (no
    stale-view case; see W1c);
  - Metrics Refresh shows "Refreshing…" until its result.
- OW5 (F12): slice 7's browser case, in the same spec file, through the
  production client router. It intercepts the socket with
  `page.routeWebSocket`, as `tests/e2e/support/teamMode.ts:93` does:
  - Threads with more messages than one page: click Load more and hold the
    server's reply. Load more reads "Loading more…" with
    `aria-busy="true"`. Change a filter, release the held reply, and assert
    that no row of the old page shows and the filter control keeps the new
    choice (K4, K7);
  - stranded waits (F12): click Load more and hold its reply; type a body
    and click the composer's Send, and hold its `team-message-send-result`.
    Close the socket. After the reconnect, hold the re-open's
    `team-messages-snapshot` as well. While it is held, assert that Load
    more is enabled and not busy, and that the composer's fields are
    enabled with Send enabled after a new body is typed (K5, CM2). Nothing
    in this sequence changes the filters or applies a snapshot, so only
    `dropPending` can release these waits;
  - with Reload routing rules' result held, close the socket. After the
    reconnect Reload is enabled and reads "Reload routing rules" (K1).

  Mutants: `applySnapshot` without the `openRequestId` check;
  `releaseStrandedWaits` without `useTeamMessageStore.dropPending`.

## Risks / Trade-offs

- [A pending control with no result while connected stays disabled] → every
  handler here answers each request that carries an id, on every path
  including the early guards (tables M, H, Q with Q7, S, R with R6), and a
  reconnect releases it (C9, B4, R5). No timeout, as in the other Team
  stores.
- [Old tabs keep showing the misleading refusal until reloaded] → they send
  no ids, so the server answers as before (M8, H7, Q5, S8).
- [`team_message_commands` grows without pruning] → one small row per human
  keyed send, as with the plan workspace ledger. Pruning needs its own
  retention decision.
- [The chat pane changes too, since it renders `ChatRequests`] → the same
  pending behaviour there is wanted. The chat pane's untagged-error display
  is untouched for its other commands.
- [Hiding a refusal after a success can hide a real later failure] → only
  refusals for the held success's own or older ids are ignored, and only on
  the same target. A later command from updated row data gets its own id
  and shows a genuine refusal (C6, QC4).
- [A held success can stay held with no follow-up] → when no observation of
  M follows the result (Today's deduplicated publication), the stale action
  stays disabled until the next applicable update or the reopen or
  reconnect snapshot. That is deliberate: without fresh data the client
  cannot tell an old offer from a recurrence (D1, C10, C18).
- [A refusal alert can outlive an unseen recurrence] → a refused entry is
  cleared by a state change the host sees, so a dead → queued → dead cycle
  that the host never saw queued keeps the old alert beside the enabled
  controls. It disables nothing, and the next click clears it (C11, C14).
- [A composer send released by a reconnect can be sent twice] → the
  composer has no command id (exclusions). The reopened thread shows
  whether the first send landed before the human sends again (D7a).
- [A Rework note resent after a database restore can send twice] → the
  restore drops the ledger rows (Migration Plan). This is accepted: a
  restore loses everything written after the backup anyway.

## Migration Plan

One additive migration (`team-message-commands`, the next version in
`MIGRATIONS`), with no backfill and nothing reconciled at startup: an absent
row means "not seen". Before it runs, the server takes the
`pre-migration-<n>` backup (`docs/operations/database-backups.md`).

Rollback is not code-only (F10). A build that predates this migration
refuses the newer recorded schema at startup, before writing anything
(`src/server/dbSafety/migrations.ts:312-317`; database-safety spec,
`openspec/specs/database-safety/spec.md:38-43`). So reverting the code
alone leaves the service unable to start. There are two ways back:

1. **Roll forward** (preferred): revert the client or handler behaviour in a
   build that still registers `team-message-commands`. The table stays, and
   nothing is lost.
2. **Restore**: stop the server, then restore the `pre-migration-<n>` backup
   named in the refusal message (that page's restore section), and start the
   older build. Everything written after the migration is lost with it:
   messages, task and plan writes, and every `team_message_commands` row. A
   ReworkControl resend after the restore is therefore evaluated afresh,
   and can send a note that was already sent before the restore.

Row MG1 pins the refusal: slice 2's migration test opens a database migrated
by this build with the registry minus `team-message-commands`. It asserts
the refusal before any write, naming the pre-migration backup. A client
loaded before the deploy keeps the old behaviour until it reloads.

## Implementation contract

### Acceptance

- A1: `team-mailbox-cancel`, `-retry` and `-discard` with a `requestId` are answered to the sender by exactly one `team-mailbox-result` (`requestId`, `messageId`, `action`, `ok`, `error` when refused) for every outcome, including unknown team and foreign message, with no `error` frame, and before the snapshot the handler publishes (table M rows M1–M7, M9). Without `requestId` the answer is as at e6ee19f3 (M8).
- A2: `team-mailbox-hand-off` with a `requestId` echoes it on `team-mailbox-hand-off-result` for every outcome, with no `error` frame (H6, H7). The client keeps hand-off results per message and never applies `ok: false` over a stored `ok: true` for the same message (H1–H5).
- A3: `chat-approval`, `chat-answer` and `chat-question-hold` with a `clientRequestId` are answered to the sending connection only by one `chat-request-result` (`sessionId`, `requestId`, `clientRequestId`, `action`, `ok`, `error` when refused), with no `error` frame, including at the unknown-session guard; without it, as at e6ee19f3 (table Q rows Q1–Q8).
- A4: `team-message-send` with a `commandId` follows D5 steps 1–4: lookup, checks, a synchronous re-check then one `writeWithCommittedObservations` write holding `commit()` and the ledger insert, so nothing is announced unless it commits, and the announcement after commit, which never turns a committed send into an error (table S rows S1–S13).
- A5: `teamCommandStore` and `PendingButton` implement D1, including the mailbox rule's per-rendering observations, release in both orders, send-time guard and held earlier successes, and tables C (C1–C20), QC (QC1–QC4), RW (RW1–RW5), B (B1–B4) and CM (CM1–CM3, D7a). Mailbox Cancel/Retry/Discard (Delivery, Threads, Today), Hand off, Approve once/Deny, the chat form's Allow/Deny, Submit answers and Wait for me, ReworkControl's Send and the Bind picker render through them with D8's labels.
- A6: Strategy Withdraw and reference Add follow D6 (table W rows W1a–W8).
- A7: Every control in table P (P1–P13) shows its label, `disabled` and `aria-busy="true"` while its store signal is set, and its plain label after.
- A8: The D7 controls behave as table K (K1–K15): routing reload and Load more are released on reconnect; `team-messages-open` carries an optional `requestId` and is routed by type; a keyed open is answered by a snapshot echoing it, by an `error` echoing it when refused, or not at all when a later open or close of the same view replaces it (D7b); the store applies only the snapshot of its current `openRequestId`; and leaving Threads ends the view's open and page waits through `endOpen`, never on a disconnect.
- A9: `process-metrics-refresh` with a `requestId` gets exactly one `process-metrics-refresh-result` (D10), and Refresh settles only on it (table R rows R1–R7).
- A10: Every scenario of the `team-command-feedback` delta has a test annotated `// @covers: team-command-feedback › <requirement> › <scenario>`.
- A11: `docs/architecture/mailbox.md`, `chat.md`, `team-page.md` and `metrics.md`, and where their bullets describe per-click ids `strategy.md` and `plan-workspace.md`, describe the result frames, the send replay key and the pending behaviour. `docs/recovery-matrix.md` has a row for the send replay key citing S2, S6, S9 and OW3.

### Invariants

- I1: A Team command control is never enabled while a request it sent is unsettled and the connection is up. It never shows a refusal for a target whose success it holds. In each rendering a held success is released exactly by D1's rule (a pre-result observation of the transition or removal, or an observation of M after the result), never by a frame that leaves M's data untouched. No action is sent that the rendering's current data does not offer (property P-C).
- I2: One keyed team message send writes at most one message per (team, command id), whatever the interleaving, resend, refusal or announcement failure (property P-S).
- I3: A sender that omits every new field gets exactly the frames it got at e6ee19f3 (M8, H7, Q5, Q8, S8, R7).
- I4: Routing reload, approval default, team setup, rework threshold and ToolDrill keep their protocol unchanged (D7).

### Scope

- `src/shared/types.ts`
- `src/shared/planWorkspaceMessages.ts`
- `src/shared/metricsMessages.ts`
- `src/server/team/mailboxConnections.ts`
- `src/server/team/messageConnections.ts`
- `src/server/team/TeamMailbox.ts`
- `src/server/team/messageCommands.ts`
- `src/server/chat/ChatConnections.ts`
- `src/server/chat/chatConnectionTypes.ts`
- `src/server/metrics/metricsConnections.ts`
- `src/server/dbSafety/migrations.ts`
- `src/client/protocol/**`
- `src/client/stores/**`
- `src/client/components/team/**`
- `src/client/components/chat/ChatRequests.tsx`
- `src/server/__tests__/**`
- `src/client/__tests__/**`
- `tests/e2e/team-pending-feedback.spec.ts`
- `docs/architecture/mailbox.md`
- `docs/architecture/chat.md`
- `docs/architecture/team-page.md`
- `docs/architecture/metrics.md`
- `docs/architecture/strategy.md`
- `docs/architecture/plan-workspace.md`
- `docs/recovery-matrix.md`
- `openspec/changes/team-pending-feedback/**`

### Verification

- V1: Tables M, H (H6, H7), Q, S, R (R6, R7), MG and rows K8, K10 and K11 are committed verbatim as table-driven server tests. Removing the `requestId` branch fails M1–M7. Sending the untagged `error` alongside fails M2. Removing the unknown-session result fails Q7. Removing D5's re-check fails S6. Answering a rejected announcement as `error` fails S9. A plain transaction in step 3 fails S11. Routing by `requestId` presence fails K8. Dropping `requestId` from the unknown-team `error` fails K11. Dropping the superseded result fails R6.
- V2: Tables C, QC, RW, B, CM, H (H1–H5), W (client rows), K (all but K8, K10 and K11) and R (R1–R5) are committed verbatim as client tests through the real protocol router. Dropping the sticky check fails H3, the `begin` refusal C2, release on M's data C7 and C13, early release C12 and C20, per-rendering observation C17 and C18, irrelevant-frame immunity C19, the send-time guard C20, the shared `hold:` split QC1, the store-owned Rework entry RW2, the team-scoped Bind wait B1, composer ownership CM1, the composer release CM2, the stale-snapshot drop K3, the store-owned open id K7, the keyed open refusal K13, the reload release K1, and the refresh-only settlement R2.
- V3: Table P is committed as a render test per row. Removing `aria-busy` or the label fails its row.
- V4: P-C (seed `0x7e4d`, 500 declared cases) and P-S (seed `0x5e4d`, 200 declared cases) run under `propertyCases`. P-S snapshots every `team_messages`, `team_message_events` and `team_message_commands` row.
- V5: OW1–OW3 pass through the production compositions named in design.md, each failing on its named mutants, and W8 runs through `StrategyConnections` over a fresh database.
- V6: OW4 and OW5 (`tests/e2e/team-pending-feedback.spec.ts`) pass in an isolated disposable checkout, after `bun run build`, with its own empty HOME and a spare `E2E_PORT`, never through `bun run test:e2e`.
- V7: `bun run check` passes on the clean committed tree of each slice, and `openspec validate team-pending-feedback --strict` passes.

### Excluded

- X1: The `.btn` disabled styling (task-5c7e3bcc-906d-4a0c-87f9-d20954229394), a spinner graphic, and a client-side timeout for a result that never arrives.
- X2: Per-request correlation for routing reload, approval default, team setup, rework threshold and ToolDrill (D7).
- X3: Server deduplication of mailbox, hand-off and chat commands; a `commandId` for the message composer; a reused command id for reference Remove and Bind; correlation of the chat form's automatic hold.
- X4: Pruning `team_message_commands`, and preserving its rows across a restore of the pre-migration backup.
