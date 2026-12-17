# Tasks

Six slices, each one worktree and one dev. Order: 1 and 2 can run in
parallel (both add to `src/shared/types.ts`, in different unions; the second
to land merges master). 3 needs 1. 4 needs 2 and 3. 5 and 6 need 3 and can
run in parallel. Every slice commits its oracle tables verbatim as
table-driven tests together with the code they cover, annotates each spec
scenario it covers with `// @covers: team-command-feedback › …`, maps each
oracle id to a test title and a killed mutant in its result, and runs
`bun run check` on its clean committed tree. Each UI slice (3, 4, 5, 6) also
runs its part of `tests/e2e/team-pending-feedback.spec.ts` in an isolated
disposable checkout: `bun run build`, then
`bunx playwright test tests/e2e/team-pending-feedback.spec.ts` with an empty
HOME and a spare `E2E_PORT`, never `bun run test:e2e`.

## 1. Correlated results for mailbox, hand-off and chat requests (server, D2–D4)

- [ ] 1.1 Add the optional `requestId` to `team-mailbox-cancel`/`-retry`/`-discard` and `team-mailbox-hand-off`, the new `team-mailbox-result`, `requestId` on both `team-mailbox-hand-off-result` variants, the optional `clientRequestId` on `chat-approval`/`chat-answer`/`chat-question-hold`, and the new `chat-request-result` in `src/shared/types.ts`, exactly as design.md D2–D4 write them.
  - Verify: `bun run typecheck` passes, and the 1.2 and 1.3 tests compile against these types.
- [ ] 1.2 Implement D2 and the server half of D3 in `MailboxConnections.handle`: with a `requestId`, every outcome answers one result frame to the sender and no `error` frame; without one, nothing changes.
  - Verify: table M rows M1–M8 and H6–H7 are committed verbatim. M2 kills "the untagged `error` is still sent", M5 and M6 kill "early refusals skip the result", M8 and H7 kill "the legacy path changed".
- [ ] 1.3 Implement D4 in the three `ChatConnections` cases.
  - Verify: table Q rows Q1–Q6 are committed verbatim. Q1 kills "success sends nothing", Q2 kills "the `error` frame is also sent", Q5 kills "the legacy path changed", Q6 kills "the result is broadcast".
- [ ] 1.4 Add OW1 through the real `MailboxConnections` and `ChatConnections` over a fixture team. It covers a cancel, a refused retry, a hand-off and an approval, each with its id.
  - Verify: OW1 kills the mutant that answers with the untagged `error`. Update `docs/architecture/mailbox.md` and `chat.md` with the result frames.

## 2. Keyed team message send (server, D5)

- [ ] 2.1 Add migration `team-message-commands` (the next `MIGRATIONS` version) creating `team_message_commands`. Add the ledger store (`src/server/team/messageCommands.ts`): lookup, and an insert that runs inside a caller's transaction.
  - Verify: a migration test asserts the table and its primary key. A store test asserts that a second insert for the same (team, command id) throws and that a different team's identical command id is accepted.
- [ ] 2.2 Implement the D5 handler rule in `MessageConnections.act`: look up, replay or refuse a drift, then `prepareSend`/`prepareReply` and one `immediate` transaction holding the ledger insert and `commit()`, `after` once it commits, and a replay of the winner after a key collision. Add `commandId` to `team-message-send` and `replayed`/`field` to `team-message-send-result`.
  - Verify: table S rows S1–S8 are committed verbatim. S2 kills "a replay writes a message", S3 kills "a drift is accepted", S4 and S5 kill "a refusal records a row", S6 kills "a concurrent duplicate writes twice", S7 kills "the key is global", S8 kills "keyless sends are deduplicated".
- [ ] 2.3 Add property P-S (seed `0x5e4d`, 200 declared cases under `propertyCases`). It snapshots every `team_messages`, `team_message_events` and `team_message_commands` row. Add OW3 with a real `TeamMailbox` and `MailboxStore`.
  - Verify: P-S and OW3 kill the ledger insert moved outside the commit transaction, and P-S kills "a replay answers a new message id".
- [ ] 2.4 Add the `docs/recovery-matrix.md` row for the send replay key, citing S2, S6 and OW3 by exact test title, and describe the key in `docs/architecture/mailbox.md`.
  - Verify: `src/server/__tests__/recoveryMatrix.test.ts` passes with the new citations.

## 3. Pending primitive and the mailbox and chat request controls (client, D1, D3, D4)

- [ ] 3.1 Add `PendingButton` and `teamCommandStore` (D1): `begin`, `settle`, `dropPending` on the connection epoch, and version-gated reads. Route `team-mailbox-result`, `team-mailbox-hand-off-result` and `chat-request-result` to the store through the protocol router.
  - Verify: table C rows C1–C12 are committed verbatim as store tests. C2 kills "`begin` does not refuse a pending entry", C6 kills "a refusal replaces `done`", C8 kills "untagged errors settle", C9 kills "a reconnect keeps it pending", C12 kills "versions are ignored".
- [ ] 3.2 Render Mailbox Cancel/Retry/Discard (`MailboxActions`), Today's Retry/Discard (`DeliveryControl`), Hand off (`ParkedHandOff`), Approve once/Deny (`ApprovalControl`), and the chat form's Allow/Deny, Submit answers and Wait for me (`ChatRequests`) through the store and `PendingButton` with D8's labels. Make hand-off results per message with the sticky rule (D3), and remove `useCommandRefusal` once nothing uses it.
  - Verify: table H rows H1–H5 are committed verbatim. H3 kills "a refusal replaces a success" and H5 kills "results are per team". Render tests assert each control's pending and done labels and `aria-busy`.
- [ ] 3.3 Add property P-C (seed `0x7e4d`, 500 declared cases under `propertyCases`) and OW2, which drives the real protocol router into `MailboxActions` and `ApprovalControl`.
  - Verify: P-C kills dropping the `begin` refusal and letting a refusal replace `done`. OW2 kills the router dropping `team-mailbox-result`.
- [ ] 3.4 Add the Retry part of OW4 to `tests/e2e/team-pending-feedback.spec.ts`: a double click sends one frame, the pending label shows while the server is held, and a stale retry's refusal shows inline. Run it as the preamble says. Update `docs/architecture/team-page.md`.
  - Verify: the spec passes in the disposable checkout, and the result cites the command and its output.

## 4. ReworkControl Send (client, D5)

- [ ] 4.1 Give ReworkControl's Send its D5 command: a `commandId` reused while recipient, trimmed note and task are unchanged and not yet sent. Render Send through `PendingButton` ("Sending…", then "Note sent.").
  - Verify: a component test asserts that a double click sends one frame, killing "no `begin` guard". A reconnect followed by Send reuses the `commandId`, killing "minted per click". A changed note mints a new one, killing "reused across payloads". A success followed by a new note mints a new one, killing "reused after `done`".
- [ ] 4.2 Add the Send part of OW4: double-clicking Send against a seeded team leaves exactly one new team message.
  - Verify: the spec passes in the disposable checkout, and the result cites the command and its output.

## 5. Plans, tasks, strategy and plan workspace (client, D6, D8 P1–P3, P9–P11)

- [ ] 5.1 Render plan command dialogs (P1), task actions (P2) and strategy actions (P3) through `PendingButton`, fed by each store's `pending` value matched to the control's action.
  - Verify: table P rows P1–P3 are committed as render tests. Each kills "the label or `aria-busy` is missing", and P1 also kills "every plan control shows the label".
- [ ] 5.2 Add strategy `withdrawCommands` per target (D6) for Withdraw revision and Withdraw draft.
  - Verify: table W rows W1–W4 are committed verbatim. W1 and W4 kill "minted per click", W2 kills "kept after a result", W3 kills "shared across targets".
- [ ] 5.3 Make the reference Add form arm its command id on open, reuse it while the payload is unchanged, and stay open until its result. Extend `teamPlanWorkspaceStore`'s pending value to `{ command, target }`, and render Add, Remove and Bind with P9–P11.
  - Verify: table W rows W5–W7 and table P rows P9–P11 are committed verbatim. W5 kills "minted per click", W6 kills "reused after an edit", W7 kills "kept after a reopen". P10 kills "every row reads Removing…".
- [ ] 5.4 Add an OW4 case that withdraws a revision, holds the result, reconnects and withdraws again, and asserts success. Update `docs/architecture/strategy.md` and `plan-workspace.md` if their bullets describe the per-click ids.
  - Verify: the spec passes in the disposable checkout, and the result cites the command and its output.

## 6. Metrics, audit, composer, messages and rework acknowledgement (client, D8 P4–P8, P12, P13)

- [ ] 6.1 Render metrics commands (P4), the composer's Send (P5), Let it continue (P6), audit Load more and Acknowledge (P7, P8), Metrics Refresh (P12) and messages Load more (P13) through `PendingButton`, fed by their stores.
  - Verify: table P rows P4–P8, P12 and P13 are committed as render tests, each killing "the label or `aria-busy` is missing". P8 also kills "a pending acknowledge leaves the confirm enabled", and P12 kills "Refresh stays enabled while loading".
- [ ] 6.2 Add an OW4 case for Metrics Refresh and audit Acknowledge that asserts each pending label while the server is held.
  - Verify: the spec passes in the disposable checkout, and the result cites the command and its output.

## Workflow follow-up

- After the last slice lands, sync and archive the change. The archive adds
  `openspec/specs/team-command-feedback/spec.md`, and every scenario needs
  its covering annotation (AGENTS.md "Spec coverage").
