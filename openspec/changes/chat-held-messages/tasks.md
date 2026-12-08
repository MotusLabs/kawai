# Tasks

## 1. Held list and the hold decision (D1, D2)

- [ ] 1.1 Add `src/server/chat/heldMessages.ts` with the per-session list, the `releasing` flag, `holdsInput`, `hold`, `cancel`, `take`, `takeAll`, `discard`, `beginRelease`, `peek`, `removeHead`, `endRelease`, `list`, and one publish callback per mutation, as D2 describes.
  - Verify: unit tests over the module: `cancel` and `take` of an unknown id refuse with "That message was already sent or removed." and publish nothing; every other mutation publishes the full list once. Mutants caught: a refused cancel that still publishes; `holdsInput` ignoring `releasing`.
- [ ] 1.2 Add `delivery?: 'when-idle' | 'now'` to `chat-send` in `src/shared/types.ts`, the `held` field on `chat-send-result`, and the `ChatHeldMessage` type in `src/shared/chat.ts`. Make `ChatSessionManager.send` hold a `when-idle` send after every refusal step, per table H (plan-context sends never held), and answer `chat-send-result` with `held: true` from `ChatConnections`.
  - Verify: table H rows H1–H10 committed verbatim as a table-driven test in `src/server/__tests__/heldMessages.oracles.test.ts`, through `ChatConnections` and the real manager with the `chatSessionManagerHarness` fake driver (A1, I4). H3/H5 kill "hold whenever the list is checked first and the status ignored"; H4/H6 kill "status-only decision" (a message overtaking held ones); H7 kills "plan context held"; H8/H9 kill "absent delivery treated as when-idle"; H10 kills "entry appended before the image read".

## 2. Release (D3)

- [ ] 2.1 Implement `maybeRelease` in `ChatSessionManager` with the gate of table R, accepting status `waiting` or `unknown`. Call it on every status patch to either, on `request_resolved`, after `cancel` and `take`, and after every mailbox write for a session with held entries, on a microtask scheduled by the mailbox's change subscription so it runs only after the write commits (I6). Defer while urgent direct mail for the session is due and deliverable now (R9); mail the session cannot take now never defers. Loop over the live list: before each entry stop if such urgent mail is due or claimed; prepare the driver while the entry stays listed, then, with no await before the driver call, recheck that it is still first and the gate's conditions, remove it and send it through `sendDriverText`, one admission at a time, re-reading the list after each await; on a refusal or a driver throw, emit a chat `error` event with the refusal and the full text, then continue. Run `endRelease` in a `finally` with no await after the last empty check. Serialize a session's `when-idle` sends in frame-arrival order (A11).
  - Verify: table R rows R1–R9 verbatim in `heldMessages.oracles.test.ts` (A2). R7 kills "release ignores claimed mail" (urgent mail overtaken); R9 kills "release ignores due urgent mail"; R6 kills a re-entrant second release (a duplicate send, I1); R4 kills "release over a pending card". Add a test that holds "one" and "two", ends the turn and reads the admitted order "one", "two"; it kills a parallel `Promise.all` release. Add a test for a refused first entry and a throwing driver whose error events carry the text; it kills "refused entry dropped silently". A test shows the release starts only after the settling write committed (V8). A test whose first send's history load finishes after the second's reads the list in arrival order (A11).

## 3. Mail eligibility and member release (D5)

- [ ] 3.1 Add `heldInput` to `MailRecipient` (`src/server/team/dispatcher.ts`), set it from `holdsInput` in `sessionMailbox.recipient`, and make `memberStateCauses` in `src/server/team/routing/workerEligibility.ts` report `busy` with the detail "holds the human's queued messages". Exclude `heldInput` rows from `idleRecipients` and the `idleSince` order for normal and group mail; the idle urgent direct pass treats a recipient whose only busy cause is `heldInput` as idle, claims and delivers first, and leaves the held entries held (M8). Leave the urgent interrupt path and its post-interrupt `current.idle` re-check unchanged. Make `memberRelease.ts` readiness report "it is busy" on `heldInput`.
  - Verify: table M rows M1–M9 verbatim in `src/server/__tests__/heldMessagesMail.test.ts`, through the real dispatcher and `sessionMailbox` over `freshTestDatabase` (A3, A12, I3, I5). M2/M4 kill "heldInput not read by normal or group delivery"; M6 kills "urgent re-check reads heldInput" (urgent stranded behind held), with a row where the fake driver ends the turn while the urgent interrupt is awaited; M8 kills "urgent waits behind the release" and "held entries handed over before the urgent message"; M9 kills "member release ignores held input". A release running when urgent mail becomes due stops before its next entry. The waiting-reason row for M2 shows busy with the detail.
- [ ] 3.2 Update the `docs/architecture/mailbox.md` delivery bullet with the held-input rule and the urgent exception.
  - Verify: the bullet names `heldInput`, the `busy` detail, and the claimed-mail release gate; `grep -n heldInput docs/architecture/mailbox.md` finds it.

## 4. Stop, teardown and the wire (D4, D6)

- [ ] 4.1 Add `chat-held-cancel`, `chat-held-take`, `chat-held-messages`, `chat-held-returned`, and `chat-snapshot.heldMessages` to `src/shared/types.ts`, and add the new client types to the WebSocket router whitelist. Broadcast the full list on every publish, include it in the snapshot, and answer take and Stop to the requesting connection only. Make `manager.interrupt(sessionId, { returnHeld: true })` run `takeAll()` before `driver.interrupt()`. Make archive and kill run `discard()` before `driver.interrupt()`, and leave `sessionMailbox`'s interrupt option untouched.
  - Verify: `src/server/__tests__/chatConnections.held.test.ts` covers A4, A5, A6. Stop with two entries answers them in order to one connection, sends nothing and broadcasts an empty list (kills "takeAll after interrupt", which releases on the interrupt's `waiting` patch, and a broadcast return). Stop with none sends no `chat-held-returned`. Archive sends nothing, and a fresh manager over the same database has no entries. An urgent interrupt keeps the list (kills "urgent path calls takeAll"). Cancel and take of an unknown id are refused.
- [ ] 4.2 Update the `docs/architecture/chat.md` bullet list with a "Held messages" bullet (hold decision, release gate, Stop return, memory-only lifetime, wire types).
  - Verify: the bullet names `delivery`, `chat-held-messages`, `chat-held-returned`, and the restart loss.

## 5. Client (D7–D9)

- [ ] 5.1 Change `ChatComposer` to D7's key map: Enter sends `when-idle`, Ctrl/Cmd+Enter sends `now` (also with the slash menu open), Shift+Enter is a newline, and the slash menu keeps Enter and Tab when it has a highlight. Show Queue and Send now while the client's status is `working` or `permission` or the held list is not empty; otherwise show Send. Keep the reset commands' `ChatSurface` path ahead of the hold.
  - Verify: `src/client/__tests__/chatComposerHeld.test.tsx` checks every row of D7's table (A7). Mutants caught: Ctrl+Enter swallowed by the open slash menu; Send now shown in an idle chat; `/clear` sent with `delivery`.
- [ ] 5.2 Hold the list in `src/client/stores/chatStore.ts` from the snapshot and `chat-held-messages`. Add `src/client/components/chat/ChatHeldMessages.tsx` above the draft images, with one row per entry, an image count, and Edit and cancel controls named "Edit queued message" and "Cancel queued message".
  - Verify: component tests render two entries in order, send `chat-held-cancel` and `chat-held-take` with the right ids, and show the list restored from a reconnect snapshot.
- [ ] 5.3 On `chat-held-returned`, append each text below the draft joined by a blank line. Add the stored-reference entry kind to `chatImageDrafts` (preview from the scoped GET route), make Send skip the upload for stored entries, and keep the four-image limit with an error naming images not restored.
  - Verify: tests for A8: a returned entry with one image gives the draft "draft\n\none" plus the image, and its send makes no upload request (kills "re-upload on send"); a return that would make five images keeps four and shows the error (kills a silent drop).
- [ ] 5.4 Add `tests/e2e/chat-held-messages.spec.ts` on the development fixture: hold two messages during a turn, see both rows, cancel one, and see the other sent when the turn ends; then hold one, press Stop, and find its text in the composer.
  - Verify: `bun run build && bun run test:e2e tests/e2e/chat-held-messages.spec.ts` passes (A9).

## 6. Properties and integration

- [ ] 6.1 Add `src/server/__tests__/heldMessages.property.test.ts` with P1 (seed `0x48454C44`, 200 cases) and P2 (seed `0x484F4C44`, 200 cases) through `propertyCases`, over the harness fake driver and the real `sessionMailbox` dispatcher, as the design's Properties describe.
  - Verify: both pass (A10, I1, I2). P1 kills "Stop returns without removing" (a duplicate admission) and "release before claimed normal mail settles"; P2 kills a second idle derivation in `memberRelease` that ignores `releasing`.
- [ ] 6.2 Annotate every scenario of both delta specs with `@covers` on its test, and run `bun run check` on the clean committed tree.
  - Verify: `specCoverageGuard.test.ts` passes and `bun run check` records a full pass (V7). The result maps every oracle id (H1–H10, R1–R8, M1–M9, P1, P2) to a test title and its killed mutant.

## Workflow follow-up

- Archive the change after review and landing, adding `@covers` annotations for every ADDED scenario left in the main specs.
