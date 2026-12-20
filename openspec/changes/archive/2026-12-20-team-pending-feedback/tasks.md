# Tasks

Seven slices, each one worktree and one dev. Order: 1 and 2 can run in
parallel. Both add to `src/shared/types.ts` in different unions, and the
second to land merges master. 3 needs 1. 4 needs 2 and 3. 5 and 6 need 3
and can run in parallel with each other and with 4. 7 needs 4, because it
extends the messages store's `dropPending` that 4 adds and the
`MessageConnections` routing next to 2's `act`. Every slice:

- commits its oracle tables verbatim as table-driven tests, together with
  the code they cover;
- annotates each spec scenario it covers with
  `// @covers: team-command-feedback › …`;
- maps each oracle id to a test title and a killed mutant in its result;
- runs `bun run check` on its clean committed tree.

Each UI slice (3–7) also runs its part of
`tests/e2e/team-pending-feedback.spec.ts` in an isolated disposable
checkout: `bun run build`, then
`bunx playwright test tests/e2e/team-pending-feedback.spec.ts` with an empty
HOME and a spare `E2E_PORT`, never `bun run test:e2e`.

## 1. Correlated results for mailbox, hand-off, chat requests and metrics refresh (server, D2–D4, D10)

- [x] 1.1 Add to `src/shared/types.ts` and `src/shared/metricsMessages.ts`, exactly as design.md D2–D4 and D10 write them:
  - the optional `requestId` on `team-mailbox-cancel`/`-retry`/`-discard` and `team-mailbox-hand-off`, and on both `team-mailbox-hand-off-result` variants;
  - the new `team-mailbox-result`;
  - the optional `clientRequestId` on `chat-approval`/`chat-answer`/`chat-question-hold`, and the new `chat-request-result`;
  - the optional `requestId` on `process-metrics-refresh`, and the new `process-metrics-refresh-result`.
  - Verify: `bun run typecheck` passes, and the 1.2–1.5 tests compile against these types.
- [x] 1.2 Implement D2 and the server half of D3 in `MailboxConnections.handle`. With a `requestId`, every outcome answers one result frame to the sender, before the handler's own publish, and no `error` frame. Without one, nothing changes.
  - Verify: table M rows M1–M9 and H6–H7 are committed verbatim.
    - M2 kills "the untagged `error` is still sent".
    - M5 and M6 kill "early refusals skip the result".
    - M1 asserts that the subscribed Delivery snapshot omits the cancelled M.
    - M9 kills "the handler publishes before the result". It also allows a store-driven push to precede the result.
    - M8 and H7 kill "the legacy path changed".
- [x] 1.3 Implement D4 at the unknown-session guard and in the three `ChatConnections` cases.
  - Verify: table Q rows Q1–Q8 are committed verbatim.
    - Q1 kills "success sends nothing".
    - Q2 kills "the `error` frame is also sent".
    - Q5 and Q8 kill "the legacy path changed".
    - Q6 kills "the result is broadcast".
    - Q7 kills "the early guard answers the untagged `error`".
- [x] 1.4 Implement D10 in `MetricsConnections.handle`: refusals, superseded and compute errors answer the refresh result, and an answered refresh sends `ok: true` after its snapshot.
  - Verify: table R rows R6–R7 are committed verbatim. R6 kills "the superseded refresh answers nothing" and "refusals stay untagged", and R7 kills "the legacy path changed".
- [x] 1.5 Add OW1 through the real `MailboxConnections`, `ChatConnections` and `MetricsConnections` over a fixture team, with every case design.md OW1 lists. Update `docs/architecture/mailbox.md`, `chat.md` and `metrics.md` with the result frames.
  - Verify: OW1 kills the mutant that answers with the untagged `error`.

## 2. Keyed team message send (server, D5)

- [x] 2.1 Add migration `team-message-commands` (the next `MIGRATIONS` version), creating `team_message_commands`. Add the ledger store (`src/server/team/messageCommands.ts`): a lookup, and an insert that runs inside a caller's transaction.
  - Verify: a migration test asserts the table and its primary key. Row MG1 asserts that a registry without `team-message-commands` refuses the migrated database before any write, naming the `pre-migration-<n>` backup.
- [x] 2.2 Implement D5 steps 1–4 in `MessageConnections.act`:
  - the lookup;
  - `prepareSend` or `prepareReply` as the only awaits;
  - a synchronous re-check, then one `mailbox.store.writeWithCommittedObservations` write holding `commit()` and the ledger insert, with the ledger written through the mailbox store's `Database`;
  - the announcement after commit, whose failure still answers the message.

  Add `commandId` to `team-message-send`, and `replayed`/`field` to `team-message-send-result`.
  - Verify: table S rows S1–S13 are committed verbatim.
    - S2 kills "a replay writes a message", and S3 kills "a drift is accepted".
    - S4 and S5 kill "a refusal records a row".
    - S6 and S10 kill "the re-check in step 3 is removed": both sends are suspended at their awaits through a controllable seam.
    - S7 kills "the key is global", and S8 kills "keyless sends are deduplicated".
    - S9 kills "a rejected announcement answers `error`".
    - S11 kills "the message commits outside the ledger's transaction" and "step 3 uses a plain `db.transaction`": with a Threads watch and an `enqueued` listener attached, it asserts no rows, no `team-messages` push and no listener call. It also proves that `enqueue`'s nested transaction rolls back with it.
    - S12 and S13 run over two connections. S12 kills "a resend after a lost frame is answered as a replay of nothing", and S13 kills "a resend after a lost result writes again".
- [x] 2.3 Add property P-S (seed `0x5e4d`, 200 declared cases under `propertyCases`). It snapshots every `team_messages`, `team_message_events` and `team_message_commands` row. Add OW3's send rows (S2, S6, S9–S13) with a real `TeamMailbox`, `MailboxStore` and `MessageFeed`.
  - Verify: P-S and OW3 kill the removed re-check, the announcement answered as `error`, and the plain transaction in step 3. P-S also kills "a replay answers a new message id".
- [x] 2.4 Add the `docs/recovery-matrix.md` row for the send replay key, citing S2, S6, S9 and OW3 by exact test title. Describe the key and the Migration Plan's restore consequence in `docs/architecture/mailbox.md`.
  - Verify: `src/server/__tests__/recoveryMatrix.test.ts` passes with the new citations.

## 3. Pending primitive and the mailbox and chat request controls (client, D1, D3, D4)

- [x] 3.1 Add `PendingButton` and `teamCommandStore` (D1):
  - the five target kinds, `begin` and `settle`;
  - D1's mailbox rule: the observation sequence with each rendering's `replacedAt` and `pushedAt` (Delivery, Threads list, Threads detail, Today); `clickSeq`, `resultSeq` and `fromState`; release in both orders; the send-time guard on eligibility; and `held` earlier successes;
  - retirement per target kind;
  - `dropPending` called from `releaseStrandedWaits`.

  Route `team-mailbox-result`, `team-mailbox-hand-off-result` and `chat-request-result` to the store through the protocol router.
  - Verify: table C rows C1–C20 and table QC rows QC1–QC4 are committed verbatim as tests through the real router.
    - C2 kills "`begin` does not refuse a pending entry".
    - C3 kills "the result changes the row's actions".
    - C6 kills "a refusal for a held or older id is shown".
    - C7 and C13 kill "a held success is released without an observation of M after the result".
    - C10 kills "a reconnect releases a held success".
    - C8 kills "untagged errors settle".
    - C9 kills "a reconnect keeps it pending".
    - C12 and C20 kill "no early release at the result" and "a pre-result change that still offers the action releases".
    - C14 kills "an untouched frame clears the alert".
    - C17 and C18 kill "observations are per host rather than per rendering" and "an irrelevant frame releases".
    - C19 kills "one rendering's release or new command unlocks another".
    - C20 also kills "a captured handler sends against an ineligible action".
    - C16 kills "per-component state".
    - QC1 kills "hold shares the `chat:` target".
    - QC2 kills "the hold entry survives the held event".
- [x] 3.2 Render the following through the store and `PendingButton`, with D8's labels:
  - Mailbox Cancel/Retry/Discard (`MailboxActions`);
  - Today's Retry, Discard and Hand off (`DeliveryControl`, rendered from accepted full workspace data);
  - Hand off (`ParkedHandOff`);
  - Approve once/Deny (`ApprovalControl`);
  - the chat form's Allow/Deny, Submit answers and Wait for me (`ChatRequests`).

  Make hand-off results per message, with the sticky rule (D3). Remove `useCommandRefusal` once nothing uses it.
  - Verify: table H rows H1–H5 are committed verbatim. H3 kills "a refusal replaces a success", and H5 kills "results are per team". Render tests assert each control's pending and done labels, and `aria-busy`.
- [x] 3.3 Add property P-C (seed `0x7e4d`, 500 declared cases under `propertyCases`), and the mailbox and approval part of OW2.
  - Verify: P-C kills dropping the `begin` refusal, letting a refusal replace a held success, removing early release, letting an irrelevant frame release a hold, and letting a stale handler send. OW2 drives C7 and C12–C20 through the real row renderers (Delivery rows, the Threads list and detail, Today's `DeliveryControl`) in both orders of result and data. It kills the router dropping `team-mailbox-result` and the same three release mutants.
- [x] 3.4 Add the Retry part of OW4, which has three cases:
  - a double click sends one frame, and the pending label shows while the server is held;
  - stale first attempt: a stale retry's refusal shows inline;
  - post-success repeat: clicking the held "Retried" sends no frame and shows no alert.

  Update `docs/architecture/team-page.md`.
  - Verify: the spec passes in the disposable checkout, and the result cites the command and its output.

## 4. ReworkControl Send (client, D1 `rework:`, D5)

- [x] 4.1 Move ReworkControl's Send into `teamCommandStore` under `rework:<teamPath>:<taskId>`, and route `team-message-send-result` to the store before the composer's store. Reuse the `commandId` while the payload is unchanged and the entry is not `done`. Retire `done` when a new non-empty note is typed. Render Send through `PendingButton` ("Sending…", then "Note sent.").
  - Verify: table RW rows RW1–RW5 are committed verbatim through the real router.
    - RW1 kills "no `begin` guard".
    - RW2 kills "the listener lives in the component".
    - RW3 kills "minted per click".
    - RW4 kills "reused across payloads".
    - RW5 kills "reused after `done`".

    The OW2 Rework case kills "the router does not send `team-message-send-result` to the store first".
- [x] 4.2 Make the composer settle only its own sends, and release it on reconnect (D7a). `applyResult` ignores a `requestId` not in the view's `pending`. Add `useTeamMessageStore.dropPending()`, clearing every view's `pending` and `loadingMore`, and call it from `releaseStrandedWaits`.
  - Verify: table CM rows CM1–CM3 are committed verbatim through the real router, with the composer and ReworkControl mounted together. CM1 kills "`applyResult` without the ownership check", CM2 kills "no composer release", and CM3 stays as a regression row.
- [x] 4.3 Add the Send part of OW4: double-clicking Send against a seeded team leaves exactly one new team message.
  - Verify: the spec passes in the disposable checkout, and the result cites the command and its output.

## 5. Plans, tasks, strategy and plan workspace (client, D1 `bind:`, D6, D8 P1–P3, P9–P11)

- [x] 5.1 Render plan command dialogs (P1), task actions (P2) and strategy actions (P3) through `PendingButton`, fed by each store's `pending` value matched to the control's action.
  - Verify: table P rows P1–P3 are committed as render tests. Each kills "the label or `aria-busy` is missing", and P1 also kills "every plan control shows the label".
- [x] 5.2 Add strategy `withdrawCommands` per target (D6), deleted on a correlated result or when the strategy detail shows the target settled. Add the server-seam test W8 through `StrategyConnections` over a fresh database.
  - Verify: table W rows W1a–W4 and W8 are committed verbatim.
    - W1a and W4 kill "minted per click".
    - W1b kills "the entry survives a detail showing N withdrawn".
    - W1c and W8 kill "a same-key resend is refused".
    - W2 kills "kept after a result".
    - W3 kills "shared across targets".
- [x] 5.3 Make the reference Add form arm its command id on open, reuse it while the payload is unchanged, and stay open until its result. Extend `teamPlanWorkspaceStore`'s pending value to `{ command, target }`, and render Add and Remove with P9–P10. Move Bind's wait to `teamCommandStore` under `bind:<teamPath>:<role>`, and route `team-plan-workspace-result` there first. Render the picker per P11, and remove the panel's `ownRequests` set.
  - Verify: rows W5–W7, P9–P11 and B1–B4 are committed verbatim.
    - W5 kills "minted per click", W6 kills "reused after an edit", and W7 kills "kept after a reopen".
    - P10 kills "every row reads Removing…".
    - B1–B4 run in the no-plan Plans list host, and kill "Bind's wait needs a workspace view".
- [x] 5.4 Add an OW4 case where Withdraw shows "Withdrawing…" and then the revision withdrawn. Update `docs/architecture/strategy.md` and `plan-workspace.md` where their bullets describe per-click ids.
  - Verify: the spec passes in the disposable checkout, and the result cites the command and its output.

## 6. Metrics, audit, composer and rework acknowledgement (client, D8 P4–P8, P12, D10)

- [x] 6.1 Render the following through `PendingButton`, fed by their stores:
  - metrics commands (P4);
  - the composer's Send (P5);
  - Let it continue (P6);
  - audit Load more and Acknowledge (P7, P8).
  - Verify: table P rows P4–P8 are committed as render tests, each killing "the label or `aria-busy` is missing". P8 also kills "a pending acknowledge leaves the confirm enabled".
- [x] 6.2 Add `metricsStore`'s per-view `refresh` entry (D10). Refresh sends its `requestId` and settles only on `process-metrics-refresh-result`. Route the result, and release the entry from `releaseStrandedWaits`. Render Refresh with P12.
  - Verify: table R rows R1–R5 and P12 are committed verbatim through the real router.
    - R2 kills "any matching snapshot settles Refresh".
    - R3 kills "a refusal leaves Refresh busy".
    - R4 kills "a superseded refresh shows an alert".
    - R5 kills "no reconnect release".
- [x] 6.3 Add an OW4 case for Metrics Refresh and audit Acknowledge, asserting each pending label while the server is held.
  - Verify: the spec passes in the disposable checkout, and the result cites the command and its output.

## 7. The D7 controls: routing reload and Threads paging (client and server, D7, D7b)

- [x] 7.1 Add `useTeamMailboxStore.getState().dropPending()` (clearing `reloading`) to `releaseStrandedWaits`.
  - Verify: rows K1, K2 and K5 are committed verbatim. K1 kills "no reload release", and K5 kills "no Load more release" (4.2's `dropPending`). K2 stays as a regression row for the existing releases.
- [x] 7.2 Server half of D7b: `MessageConnections.handle` routes by type, so only `team-message-send` reaches `act`. Add the optional `requestId` to `team-messages-open`, passed through `open` to `sendSnapshot` and echoed on `team-messages-snapshot`.
  The unknown-team `error` for a keyed open carries its `requestId` (D7b, F13); a superseded open stays unanswered.
  - Verify: rows K8, K10 and K11 are committed verbatim through the real `MessageConnections`. K8 kills "routing by `'requestId' in message`". K10 holds team resolution so that the second open replaces the first, and kills "a superseded open is answered". K11 kills "the refusal drops `requestId`" and checks that an unkeyed open's refusal is unchanged. A server test asserts that an open without `requestId` answers as at e6ee19f3.
- [x] 7.3 Client half of D7b: `MessageView.openRequestId`; `setFilters`, `open` with filters, `endOpen` and `dropPending` null it in the same update; `beginOpen` and `beginMore` mint it, and `TeamMessagesView` sends the id they return; `applySnapshot` applies only a snapshot whose `requestId` equals it. `beginOpen` changes only `openRequestId` and `loading`. Add `applyOpenRefusal`, called from `handleError` (`serverMessages.ts`) for an `error` carrying a `requestId`. Add `endOpen(teamKey)` (`loading` and `loadingMore` false, `openRequestId` null, nothing else), called from the cleanup of a `TeamMessagesView` effect keyed on `teamPath` alone (D7b "Closed"). Render Load more with P13.
  - Verify: rows K3, K4, K6, K7, K9, K12–K15 and P13 are committed verbatim through the real router. K3 and K4 kill "a stale snapshot overwrites the filters". K7 kills "the expected id lives in the effect", and is driven by calling `setFilters` with no effect run. K9 kills "an unkeyed snapshot is applied". K12 kills "the wait ends only on its own id". K13 kills "a refused open leaves Load more busy" and "any keyed error ends the wait". K14 and K15 render `ConversationsView` and switch Threads → Delivery → Threads on one socket: K14 kills "no `endOpen`" and "an `endOpen` that keeps `loadingMore`" (the reopen's first page is appended), and K15 kills "an `endOpen` that keeps `openRequestId`" (c's page is applied). K6 stays as a regression row for `applyToolPage`.
- [x] 7.4 Add OW5 to `tests/e2e/team-pending-feedback.spec.ts`: the Threads paging case, the stranded-waits case (a real Load more and a real composer send held across the socket close, with the re-open's snapshot held while asserting) and the routing reload case, each through `page.routeWebSocket` and the production router, as design.md OW5 lists. Update `docs/architecture/team-page.md` for the keyed open.
  - Verify: the spec passes in the disposable checkout, and the result cites the command and its output. OW5 kills `applySnapshot` without the `openRequestId` check and `releaseStrandedWaits` without the messages store's `dropPending`.

## Workflow follow-up

- After the last slice lands, sync and archive the change. The archive adds
  `openspec/specs/team-command-feedback/spec.md`, and every scenario needs
  its covering annotation (AGENTS.md "Spec coverage").
