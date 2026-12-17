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

Controls without a store of their own (Mailbox, Today, Hand off, chat
requests, ReworkControl Send) use a new `teamCommandStore`
(`src/client/stores/teamCommandStore.ts`). One entry per target key:
`mailbox:<teamPath>:<messageId>` and `chat:<sessionId>:<requestId>`. An entry
holds `{ requestId, action, version, state, error }`, where `version` is the
target's version at the click: the message's state for mailbox targets, and
the constant `pending` for chat targets, whose item unmounts once the request
is gone.

- `begin(target, action, version)` mints the correlation id and returns it,
  or returns null and sends nothing when the target's entry is pending. That
  null makes the second activation a no-op even when the DOM has not yet
  disabled the button.
- `settle(result)` matches by correlation id only. A refusal never replaces
  `done` for the same target, and a result whose id is not the entry's is
  ignored.
- `dropPending()` runs on every connection epoch, the same hook the other
  stores use. It turns `pending` into `idle` and keeps `done` and `refused`.
- Controls that share a target (Cancel, Retry, Discard and Hand off on one
  message; Approve once and Deny, or Allow and Deny, on one request) share
  its entry. While the entry is pending or done, all of them are disabled.
  Only the one whose action matches `entry.action` shows the pending or done
  label, so Retry and Discard can never both be in flight for one message.
- A control reads its entry only when `entry.version` equals the target's
  current version, and otherwise reads `idle`. So a result that lands after
  the snapshot that changed the target never decorates the new controls
  (spec "A result after the changed snapshot…").

Results reach the store through the protocol router
(`src/client/protocol/teamMessages.ts` for `team-mailbox-*`,
`src/client/protocol/chatMessages.ts` for `chat-request-result`), not through
per-component `subscribe` callbacks. A result then settles even when the
control is unmounted and mounted again in another area (Delivery, Threads,
Today). `useCommandRefusal` is removed once no caller is left.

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
`dispatcher.notify()` and `publish` stay as they are. Without `requestId`,
the handler behaves as at e6ee19f3.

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

Handler: the `chat-approval`, `chat-answer` and `chat-question-hold` cases of
`ChatConnections` (`ChatConnections.ts:854-876`). With a non-empty
`clientRequestId`, each sends exactly one `chat-request-result` to the
sending connection, with `ok` and `error` taken from the manager's
`ChatActionResult`, and no `error` frame. Without one, behaviour is
unchanged. The frame goes to the sender only. It is never a `ChatEvent`, so
it is not sequenced, persisted, replayed or broadcast, matching
`chat-send-result` (`types.ts:655-663`).

Senders: Today's `ApprovalControl` (`TodayInlineControls.tsx:24-48`), the
chat form's Allow/Deny (`ChatRequests.tsx:94-98`), Submit answers
(`ChatRequests.tsx:33-36`, `:75-78`), and Wait for me (`ChatRequests.tsx:70-73`)
send one and render through D1. The form's automatic hold on the first edit
(`ChatRequests.tsx:21-27`) sends none: it has no control to decorate, and its
refusal stays an untagged `error` as today. Done labels: "Approved",
"Denied", "Answer sent", and for Wait for me "Holding" (the deadline line
leaves with the held event).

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

1. After the team resolves, look up (team, `commandId`). A row with an equal
   payload answers `team-message-send-result` with the stored message
   (`store.get(message_id)`) and `replayed: true`. It writes nothing:
   no message, no event, no dispatch. A row with a different payload answers
   `error: "Command <id> was already used with a different <field>"` with
   `field`, and writes nothing.
2. With no row, run the mailbox's existing split send:
   `TeamMailbox.prepareSend` or `prepareReply` (`TeamMailbox.ts:160-197`,
   `:225`). Its checks run first and return a synchronous `commit`, built
   "so a caller may run it inside its own transaction". The handler then runs
   one `immediate` transaction that inserts the ledger row and calls
   `commit()`, and after the commit it runs `after` (the announcement). A
   message therefore never commits without its ledger row, and the reverse is
   equally impossible. `MailboxStore.enqueue` is unchanged.
3. If that transaction fails on the primary key because a concurrent send
   with the same command committed first (two handlers interleaved at their
   awaits), it rolls back its own message row and its `after` never runs.
   The handler then repeats step 1 and answers the winner's message as a
   replay. The only effect the loser's checks can leave is
   `prepareSend`'s restore of an archived recipient (`TeamMailbox.ts:182`),
   which the winner performed too.
4. A refusal (validation, unknown recipient, any throw) records no row, so a
   resend after the state changes is evaluated afresh, as the plan workspace
   ledger does (`commandLedger.ts:4-5`).

Rows are never pruned, as in the plan workspace ledger. The ledger is a
replay key, so `docs/recovery-matrix.md` gains its row (AGENTS.md
"Recovery matrix").

ReworkControl (`today/ReworkControl.tsx:42-50`, button `:60`) keeps
`{ commandId, payload, done }` in a ref. Send reuses `commandId` while the
payload (recipient, trimmed note, task id) is unchanged and `done` is false,
and mints a new one otherwise. Send renders through D1 with the correlation
`requestId` it already sends ("Sending…"). On success it shows "Note sent."
and sets `done`, so the next note is a new command. A double click sends one
frame (D1 `begin`). A resend after a reconnect carries the same `commandId`,
and the server replays it.

### D6 — Armed command ids for Withdraw and reference Add

"Armed" means the client holds a command id for one target until a
correlated result settles it. This is the audit dialog's rule
(`teamAuditStore.ts:118-135`) applied to two more controls.

- Strategy Withdraw (`ProductStrategyView.tsx:74`, `:317`;
  `StrategyRevisionHistory.tsx:59-60`). `strategyStore` gains
  `withdrawCommands: Record<target, commandId>`, keyed `revision:<n>` or
  `draft:<id>`. The first click on a target mints the id. Every later click
  on that target reuses it until a `strategy-result` for a request that
  carried it arrives, which deletes the entry, whether it reports success or
  refusal. A reconnect keeps the entry, because that is when a resend has to
  replay. The server already replays a revision withdrawal by command id
  (`StrategyService.withdraw`, `src/server/strategy/StrategyService.ts:184-198`)
  and treats a draft withdrawal as idempotent, so no server change is needed.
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
  nothing the human can observe (excluded, see the site map).

### D7 — The six controls whose results are keyed by team

Each of these sends at most one request per team per connection, because the
control disables while its request is pending. Results go only to the
sending connection, and every store releases the wait on reconnect, so a
team-keyed result always answers the one request that could be in flight. A
per-request id would add nothing observable. Decisions:

| Control | Site at e6ee19f3 | Result keyed by | Decision and reason |
|---|---|---|---|
| Routing reload | `TeamRoutingSection.tsx:18-21`, `:27-28`; `mailboxConnections.ts:49-57` | `teamPath` | No id. The button disables on `reloading`; a second team view in the same tab has its own `teamPath` slot. |
| Approval default | `TeamApprovalDefaultControl.tsx:38-42`, `:55`; `types.ts:586-587` | `teamPath` | No id. Disabled while `pending`; an absolute set, so a repeat writes the same value. |
| Team setup | `TeamSetupControl.tsx:38-47`, `:59-60`, `:77-78`; `types.ts:595-597` | `teamPath` | No id. Preview and run share one `pending` slot that disables both. |
| Rework threshold | `flow/ReworkThresholdControl.tsx:25-28`; `teamReworkStore.ts:34-37` | `teamPath` | No id. Its two mounts (flow strip, Agents) share the store slot, so both disable; an absolute set. |
| Messages Load more | `TeamMessagesView.tsx:86-90`, `:196-197`; `teamMessageStore.ts:155-166` | `teamPath` (the snapshot echoes `filters`) | No id. Disabled on `loadingMore`; a filter change resets it (`teamMessageStore.ts:123`), and a stale page is replaced by the next snapshot of the current filters, a read with no effect to repeat. |
| ToolDrill | `metrics/ToolDrill.tsx:32-35`, `:45-47`; `metricsStore.ts:141-156` | window, slice, page size and cursor | No id. `applyToolPage` already drops a page whose request fields differ from the in-flight one. |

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
| P11 | Role Bind (`PlanWorkspaceConversation.tsx:231`, `:251`) | `pending` value `bind` for this role | "Binding…" |
| P12 | Metrics Refresh (`metrics/MetricsView.tsx:155`) | the view's `loading` after a refresh | "Refreshing…" |
| P13 | Messages Load more (`TeamMessagesView.tsx:196-197`) | `loadingMore` | "Loading more…" (as today, now with `aria-busy`) |

`teamPlanWorkspaceStore`'s `pending` value grows from the command kind to
`{ command, target }` (ref id for remove, role for bind), so P10 and P11 can
name their row. Its `error` stays the inline refusal.

D1's labels for the new controls: Cancel "Cancelling…"/"Cancelled", Retry
"Retrying…"/"Retried", Discard "Discarding…"/"Discarded", Hand off
"Handing off…"/"Handed off", Approve once and Allow "Approving…"/"Approved",
Deny "Denying…"/"Denied", Submit answers "Sending…"/"Answer sent", Wait for
me "Holding…"/"Holding", ReworkControl Send "Sending…"/"Note sent.".

### D9 — Compatibility and routing

Every new field is optional, and every handler keeps its e6ee19f3 answer
when the field is absent (spec "Senders without the new ids…"). The new
server types `team-mailbox-result` and `chat-request-result` are added to the
client router's accepted types, and no client message type is new
(`src/server/chat/chatConnectionTypes.ts` lists client types; it changes
only if a reviewer finds a list keyed by field). A stale tab sends no ids
and keeps the old behaviour until it reloads.

## Site map (task direction sections 2, 4 and 5)

| Direction item | Site at e6ee19f3 | Covered by |
|---|---|---|
| 2 Mailbox Cancel/Retry/Discard | `MailboxActions.tsx:49-50` | D1, D2; spec "A Team command control shows…", "A settled success…", "Refusals come…", "Mailbox commands answer…"; tables C, M |
| 2 Today Retry/Discard | `today/TodayInlineControls.tsx:89-90` | D1, D2; same requirements; tables C, M |
| 2 Today Approve once/Deny | `today/TodayInlineControls.tsx:41`, `:43` | D1, D4; "Chat request commands answer…"; tables C, Q |
| 2 Hand off | `ParkedHandOff.tsx:34` | D1, D3; "Hand off echoes…"; table H |
| 2 Submit answers / Wait for me | `chat/ChatRequests.tsx:75`, `:70` | D1, D4; "Chat request commands answer…"; table Q |
| 2 ReworkControl Send | `today/ReworkControl.tsx:60` | D1, D5; "ReworkControl Send is keyed…"; tables C, S |
| 2 Audit Acknowledge | `TeamAuditView.tsx:270` (`:250-251` opens the dialog) | D8 P8; "Plan workspace, audit and metrics controls…" |
| 2 Reference Add/Remove | `PlanWorkspaceSection.tsx:251`, `:263` | D6, D8 P9, P10; "Withdraw and reference Add…", "Plan workspace, audit and metrics…"; table W |
| 2 Bind | `PlanWorkspaceConversation.tsx:231`, `:251` | D8 P11; "Plan workspace, audit and metrics…" |
| 2 Metrics Refresh | `metrics/MetricsView.tsx:155` | D8 P12; "Plan workspace, audit and metrics…" |
| 4 Routing reload | `TeamRoutingSection.tsx:27` | Exclusion, D7 |
| 4 Approval default | `TeamApprovalDefaultControl.tsx:55` | Exclusion, D7 |
| 4 Team setup | `TeamSetupControl.tsx:59`, `:77` | Exclusion, D7 |
| 4 Rework threshold | `flow/ReworkThresholdControl.tsx:27` | Exclusion, D7 |
| 4 Messages Load more | `TeamMessagesView.tsx:196` | Exclusion, D7 (pending label kept, D8 P13) |
| 4 ToolDrill | `metrics/ToolDrill.tsx:45` | Exclusion, D7 |
| 5 ReworkControl double send | `today/ReworkControl.tsx:42-50` | D5; "A keyed team message send replays", "ReworkControl Send is keyed…"; table S, P2 |
| 5 Hand off refusal over success | `today/TodayInlineControls.tsx:80-82`; `teamMailboxStore.ts:71` | D3; "Hand off echoes…"; table H |
| 5 Misleading refusal on a repeat | `mailboxConnections.ts:116-121`; `ChatSessionManager.ts:2555` via `ChatConnections.ts:854-858` | D1 held success, D2, D4; "A settled success holds…"; table C rows C6, C7 |
| 5 Withdraw fresh command id | `ProductStrategyView.tsx:74`, `:317`; `StrategyRevisionHistory.tsx:59` | D6; "Withdraw and reference Add…"; table W |
| 5 Reference add fresh command id | `PlanWorkspaceSection.tsx:255` | D6; table W |

Explicit exclusions, beyond D7:

- Reference Remove and Bind keep a fresh command id per click (D6, last
  bullet): a repeat is refused by state, and D1 makes a repeat from the
  same control impossible while pending.
- The message composer gets no `commandId`. The direction asks for one only
  on ReworkControl's Send, and the composer already disables while pending
  (P5). Adding one later needs only the client half of D5.
- The chat form's automatic hold on the first edit stays uncorrelated (D4).
- No server deduplication for mailbox, hand-off or chat commands
  (Non-Goals).

## Acceptance oracles

Every row is an observable result. `*` means any value.

### C — client command state (`teamCommandStore` with `PendingButton`)

| Id | Entry state | Event | Result |
|---|---|---|---|
| C1 | none or `idle` | click | one frame with a fresh correlation id; button disabled, `aria-busy="true"`, pending label |
| C2 | `pending` | click (handler runs again) | no frame; state unchanged |
| C3 | `pending` (id R) | result R `ok: true` | `done`; disabled; done label; no alert |
| C4 | `pending` (id R) | result R `ok: false`, error E | `refused`; enabled; alert reads E |
| C5 | `pending` (id R) | result R′ ≠ R, `*` | unchanged |
| C6 | `done` | result `*` `ok: false` for the same target | `done`; no alert |
| C7 | `done` (version v) | target version becomes v′ ≠ v | the control reads `idle` (enabled, label) |
| C8 | `pending` | untagged `error` frame | unchanged; no alert |
| C9 | `pending` | connection epoch changes | `idle` after reconnect; no alert |
| C10 | `done` or `refused` | connection epoch changes | unchanged |
| C11 | `refused` | click | alert cleared; as C1 |
| C12 | `pending` (version v) | target version becomes v′, then result R `ok: true` | the control for v′ reads `idle`; no done label |

Unreachable: a result for a target with no entry is ignored (no row needed:
`settle` matches by id); `done` + click cannot send (button disabled, and
`begin` refuses a `done` entry whose version is current).

### M — mailbox command handler (with `requestId` R)

| Id | Team | Message | Action outcome | Answer to sender |
|---|---|---|---|---|
| M1 | known | own | cancel succeeds | `team-mailbox-result` R `cancel` `ok: true`; snapshot shows it cancelled |
| M2 | known | own | cancel refused | R `ok: false`, `cancelRefusalText` or the stale text; no `error` frame |
| M3 | known | own | retry refused, killed recipient | R `ok: false`, "Cannot retry: the recipient session no longer exists" |
| M4 | known | own | discard on a queued message | R `ok: false`, stale text |
| M5 | known | foreign or unknown | — | R `ok: false`, "Message does not belong to this team"; nothing changes |
| M6 | unknown | `*` | — | R `ok: false`, the `unknownTeamError` text |
| M7 | known | own | retry and discard succeed | R `ok: true` with the matching `action` |
| M8 | `*` | `*` | no `requestId` | as e6ee19f3: an `error` frame on refusal, nothing on success |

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

| Id | Command | Manager result | Answer to sender |
|---|---|---|---|
| Q1 | `chat-approval` | ok | `chat-request-result` C `approval` `ok: true` |
| Q2 | `chat-approval` | refused E | C `ok: false` E; no `error` frame |
| Q3 | `chat-answer` | ok / refused E | C `answer` `ok: true` / `ok: false` E |
| Q4 | `chat-question-hold` | ok / refused E | C `hold` `ok: true` / `ok: false` E |
| Q5 | any of the three | `*`, no `clientRequestId` | as e6ee19f3 |
| Q6 | any | `*` | no other connection attached to the session receives the frame |

### S — keyed team message send (`commandId` K, team T)

| Id | Ledger (T, K) | Payload vs ledger | Send outcome | Answer | Writes |
|---|---|---|---|---|---|
| S1 | none | — | accepted | `message` M | one message, one ledger row, its events |
| S2 | M, payload p | equal | — | `message` M, `replayed: true` | none |
| S3 | M, payload p | differs first in f | — | `error` naming f, `field: f` | none |
| S4 | none | — | refused E | `error` E | none |
| S5 | none, then S4, then the cause fixed | — | accepted | `message` M | one message, one ledger row |
| S6 | none, two concurrent | equal | — | both answer the same M; the later with `replayed: true` | one message, one ledger row |
| S7 | K recorded in team T′ ≠ T | — | accepted | `message` M | one message in T |
| S8 | no `commandId` | — | accepted twice | two messages | two messages, no ledger rows |

### W — armed command ids

| Id | Control | Sequence | Command ids sent |
|---|---|---|---|
| W1 | Withdraw revision N | click, reconnect, click | K, K |
| W2 | Withdraw revision N | click, result (ok or refused), click | K, K′ ≠ K |
| W3 | Withdraw | click on N, click on N′ | K, K′ ≠ K |
| W4 | Withdraw draft | click, reconnect, click | K, K |
| W5 | Add reference | open, Add, refused, Add (unchanged) | K, K |
| W6 | Add reference | open, Add, refused, edit, Add | K, K′ ≠ K |
| W7 | Add reference | open, close, open, Add | the id minted at the second open |

### P — pending labels

Table P in D8 (P1–P13) is an oracle table: each row asserts the label,
`disabled` and `aria-busy="true"` while its store signal is set, and the
plain label once it clears.

### Properties

- P-C (I1): for any sequence of commands over one target (click, result
  for its own id or another id with `ok` true or false, untagged error,
  connection epoch change, target version change), the control is never
  enabled while a request it sent is unsettled and connected, sends at
  most one frame per `idle` state, and shows no refusal while a success
  for its current version is held. Generator: seeded commands over the
  alphabet above, sequences of length 1–30; seams: `teamCommandStore`
  through the protocol router; seed `0x7e4d`, 500 declared cases under
  `propertyCases`.
- P-S (I2): for any interleaving of keyed sends over a set of command ids
  and payload variants, including concurrent pairs and refused sends, the
  number of messages written equals the number of distinct command ids
  first accepted, every replay answers its first message id, and no
  payload drift writes. Generator: seeded sends over 1–4 ids and 1–3
  payloads, with a recipient that toggles between unknown and known; seams:
  `MessageConnections.act` over a fresh test database; seed `0x5e4d`, 200
  declared cases under `propertyCases`. Snapshot every `team_messages`,
  `team_message_events` and `team_message_commands` row, not only the
  ledger (hazard "An idempotence oracle observing only the uniquely
  constrained row").

### Production wiring

- OW1: through the real `MailboxConnections` and `ChatConnections` over a
  fixture team, a cancel, a refused retry, a hand-off and an approval each
  carrying an id answer their result frame to the sender only. Mutant: the
  handler sends the untagged `error`.
- OW2: a client test drives the real protocol router with server frames
  into `teamCommandStore` and renders `MailboxActions` and
  `ApprovalControl`, asserting C1, C3, C4 and C12 (hazard M1: not a
  hand-built harness). Mutant: the router drops `team-mailbox-result`.
- OW3: `MessageConnections.act` with a real `TeamMailbox` and
  `MailboxStore` asserts S2 and S6. Mutant: the ledger insert moved after
  the commit transaction (S6 then writes two messages under a forced
  interleaving).
- OW4: the Playwright spec `tests/e2e/team-pending-feedback.spec.ts`
  double-clicks Retry and ReworkControl's Send against a seeded team and
  asserts one frame and one message, the pending label while the server
  is held, and the inline refusal of a stale retry.

## Risks / Trade-offs

- [A pending control with no result while connected stays disabled] → every
  handler here answers each request with an id (tables M, H, Q, S), and a
  reconnect releases it (C9). No timeout, as in the other Team stores.
- [Old tabs keep showing the misleading refusal until reloaded] → they send
  no ids, so the server answers as before (M8, H7, Q5, S8).
- [`team_message_commands` grows without pruning] → one small row per human
  keyed send, as with the plan workspace ledger. Pruning needs its own
  retention decision.
- [The chat pane changes too, since it renders `ChatRequests`] → the same
  pending behaviour there is wanted. The chat pane's untagged-error display
  is untouched for its other commands.
- [Hiding a refusal after a success can hide a real later failure] → only
  for the same target and only until its version changes (C6, C7). A later
  command on the changed target shows its own refusal.

## Migration Plan

One additive migration (`team-message-commands`), no backfill, and nothing
reconciled at startup: an absent row means "not seen". Rolling back the
code leaves an unused table. A client loaded before the deploy keeps the old
behaviour until it reloads.

## Implementation contract

### Acceptance

- A1: `team-mailbox-cancel`, `-retry` and `-discard` with a `requestId` are answered to the sender by exactly one `team-mailbox-result` (`requestId`, `messageId`, `action`, `ok`, `error` when refused) for every outcome, including unknown team and foreign message, with no `error` frame (table M rows M1–M7). Without `requestId` the answer is as at e6ee19f3 (M8).
- A2: `team-mailbox-hand-off` with a `requestId` echoes it on `team-mailbox-hand-off-result` for every outcome, with no `error` frame (H6, H7). The client keeps hand-off results per message and never applies `ok: false` over a stored `ok: true` for the same message (H1–H5).
- A3: `chat-approval`, `chat-answer` and `chat-question-hold` with a `clientRequestId` are answered to the sending connection only by one `chat-request-result` (`sessionId`, `requestId`, `clientRequestId`, `action`, `ok`, `error` when refused), with no `error` frame; without it, as at e6ee19f3 (table Q rows Q1–Q6).
- A4: `team-message-send` with a `commandId` follows D5: a ledger row in `team_message_commands` committed in the same transaction as its message, replay of an equal payload with `replayed: true` and no write, refusal naming the first differing field, no row for a refused send, and one message for concurrent duplicates (table S rows S1–S8).
- A5: `teamCommandStore` and `PendingButton` implement table C rows C1–C12. Mailbox Cancel/Retry/Discard (Delivery, Threads, Today), Hand off, Approve once/Deny, the chat form's Allow/Deny, Submit answers and Wait for me, and ReworkControl's Send render through them with D8's labels.
- A6: ReworkControl's Send carries a `commandId` reused while recipient, trimmed note and task are unchanged and not yet sent, and a double click sends one frame. Strategy Withdraw and reference Add follow D6 (table W rows W1–W7).
- A7: Every control in table P (P1–P13) shows its label, `disabled` and `aria-busy="true"` while its store signal is set, and its plain label after.
- A8: Every scenario of the `team-command-feedback` delta has a test annotated `// @covers: team-command-feedback › <requirement> › <scenario>`.
- A9: `docs/architecture/mailbox.md`, `chat.md`, `team-page.md`, and where their bullets describe per-click ids `strategy.md` and `plan-workspace.md`, describe the result frames, the send replay key and the pending behaviour, and `docs/recovery-matrix.md` has a row for the send replay key citing S2, S6 and OW3.

### Invariants

- I1: A Team command control is never enabled while a request it sent is unsettled and the connection is up, and never shows a refusal for a target whose success it holds at the current version (property P-C).
- I2: One keyed team message send writes at most one message per (team, command id), whatever the interleaving, resend or refusal (property P-S).
- I3: A sender that omits every new field gets exactly the frames it got at e6ee19f3 (M8, H7, Q5, S8).
- I4: The six team-keyed controls of D7 keep their protocol unchanged.

### Scope

- `src/shared/types.ts`
- `src/shared/planWorkspaceMessages.ts`
- `src/server/team/mailboxConnections.ts`
- `src/server/team/messageConnections.ts`
- `src/server/team/TeamMailbox.ts`
- `src/server/team/messageCommands.ts`
- `src/server/team/messageSchema.ts`
- `src/server/chat/ChatConnections.ts`
- `src/server/chat/chatConnectionTypes.ts`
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
- `docs/architecture/strategy.md`
- `docs/architecture/plan-workspace.md`
- `docs/recovery-matrix.md`
- `openspec/changes/team-pending-feedback/**`

### Verification

- V1: Tables M, H (H6, H7), Q and S are committed verbatim as table-driven server tests. Removing the `requestId` branch fails M1–M7, sending the untagged `error` alongside fails M2, and moving the ledger insert outside the send's commit transaction fails S6.
- V2: Tables C, H (H1–H5) and W are committed verbatim as client store tests. Dropping the sticky check fails H3, dropping the `begin` refusal fails C2, letting a refusal replace `done` fails C6, ignoring the version fails C12, minting per click fails W1 and W5, and keeping the id after a result fails W2.
- V3: Table P is committed as a render test per row. Removing `aria-busy` or the label fails its row.
- V4: P-C (seed `0x7e4d`, 500 declared cases) and P-S (seed `0x5e4d`, 200 declared cases) run under `propertyCases`. P-S snapshots every `team_messages`, `team_message_events` and `team_message_commands` row.
- V5: OW1–OW3 pass through the production compositions named in design.md, each failing on its named mutant.
- V6: OW4 (`tests/e2e/team-pending-feedback.spec.ts`) passes in an isolated disposable checkout, after `bun run build`, with its own empty HOME and a spare `E2E_PORT`, never through `bun run test:e2e`.
- V7: `bun run check` passes on the clean committed tree of each slice, and `openspec validate team-pending-feedback --strict` passes.

### Excluded

- X1: The `.btn` disabled styling (task-5c7e3bcc-906d-4a0c-87f9-d20954229394), a spinner graphic, and a client-side timeout for a result that never arrives.
- X2: Per-request correlation for routing reload, approval default, team setup, rework threshold, messages Load more and ToolDrill (D7).
- X3: Server deduplication of mailbox, hand-off and chat commands; a `commandId` for the message composer; a reused command id for reference Remove and Bind; correlation of the chat form's automatic hold.
- X4: Pruning `team_message_commands`.
