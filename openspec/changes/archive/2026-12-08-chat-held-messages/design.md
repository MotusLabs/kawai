# Design

## Context

See proposal.md for the motivation. The current state that shapes the design:

- `ChatComposer` submits on Enter (Shift+Enter is a newline, the slash menu
  takes Enter first) and keeps Send enabled while a turn runs.
  `ChatSurface` handles the local reset commands (`CLEAR_COMMAND`) before
  anything reaches the server.
- `chat-send` reaches `ChatConnections` (correlated by `requestId`, answered
  by `chat-send-result` or a correlated `error`) and then
  `ChatSessionManager.send`. That runs `loadHistory`, `startBlocker`, the
  image read (`imageStore.read`), the plan-workspace validation, and
  `ensureDriver`, then `sendDriverText`. The Claude runtime adapter sends
  with `continuation: 'queue'`; the Codex adapter steers when the inner
  driver is `active`. Neither path changes here.
- The mail dispatcher's recipient view (`sessionMailbox.recipient`) reads
  `idle: record.status === 'waiting'`. Normal direct and group delivery
  claim only idle recipients (`idleRecipients`, `eligibleFor`, the claim
  predicate's `busy` cause). Urgent direct mail to a busy recipient claims
  **first**, then awaits the interrupt (`options.interrupt`, which calls
  the driver's `interrupt()` directly), then re-checks `current.idle` and
  delivers (`dispatcher.push`). `applyPatch` calls `dispatcher.notify()` on
  a status change; the pass runs on a microtask.
- `ChatSessionManager.interrupt` (Stop) calls the driver's `interrupt()`.
  Archive and kill call `driver.interrupt()` and `driver.kill()`.
- Member release readiness (`memberRelease.ts`, D3) reads the same
  recipient view's `idle` and `pendingRequest`.
- Image drafts (`chatImageDrafts.ts`) hold client-local files and upload on
  Send through `POST /api/chat/:sessionId/images`. The assets stay on disk
  until the session is killed, so a held reference stays readable.

## Goals / Non-Goals

**Goals:**
- One server-side derivation answers "does this session hold human input?",
  and the hold decision, the release gate, mail eligibility and member
  release all read it.
- Release order is fixed: urgent direct mail, then held human messages in
  order, then normal and urgent group mail.
- No runtime-package change and no database migration.

**Non-Goals:**
- Persisting held messages across a restart (the proposal's lifetime rule).
- Holding peer mail, MCP tool sends or plan-workspace context sends.
- Changing how Send now reaches the agent (Claude CLI queue, Codex steer).
- Plan supervision's `holderIdle` (a held list exists only while a turn
  runs or its release is in progress, which supervision already reads as
  busy through `turnRunning`).

## Decisions

### D1. The server decides whether a send is held

`chat-send` gains an optional `delivery: 'when-idle' | 'now'`. An absent
field means `now`, so older clients keep today's behaviour. On
`when-idle` the manager holds the message when `holdsInput(sessionId)` is
true or the status is `working` or `permission`, and otherwise sends it as
today. The client never decides from its own copy of the status, which can
lag, so a Queue press that arrives after the turn ended still sends at once.

A held send runs every refusal step of `send` first: `loadHistory`,
`startBlocker`, the image parse and read. A refusal holds nothing and is
answered with the correlated `error` (draft kept). On success the answer is
`chat-send-result` with `accepted: true, held: true` (an additive field;
older clients ignore it). A `when-idle` send carrying `workspaceContext` is
never held: it takes today's path whatever the status. The `when-idle` sends
of one session decide one at a time, in the order their frames arrived, so a
slow history load or image read never lets a later message overtake an
earlier one in the list.

Alternative: a client-side queue. Rejected because the dispatcher, which
runs in-process at the moment the session goes idle, would claim mail
before any browser could react (explored with the owner).

### D2. One module owns the held list and its derivation

`src/server/chat/heldMessages.ts` holds, per session, an ordered list of
`HeldEntry { id, text, images: TrustedChatImage descriptors, createdAt }`
and a `releasing` flag. It exports:

- `holdsInput(sessionId)`: the list is not empty or a release is running.
  This is the single derivation (oracle-hazards "Several readers
  disagreeing on derived state"). The hold decision (D1), the release gate
  (D3), the recipient view (D5) and member release (D5) all call it.
- `hold`, `cancel(id)`, `take(id)`, `takeAll()`, `discard()`,
  `beginRelease()`, `peek()`, `removeHead(id)`, `endRelease()`, `list()`.
  `removeHead(id)` removes the first entry only while `id` is still first.
  Each mutation publishes the full list through one callback (D6).

Ids are server-minted UUIDs. `cancel`/`take` of an id that is not listed
(already released, already taken) refuses with "That message was already
sent or removed." and changes nothing.

### D3. Release is gated on idle, no card, no claimed mail, and no due urgent mail

Order rule: urgent direct mail always goes before any held entry not yet
handed to the driver; held entries go before normal and group mail.

`maybeRelease(sessionId)` releases when all of these hold:

- status is `waiting` or `unknown` (R8);
- no pending request;
- the list is not empty;
- no release is running;
- the session has no mail in the `claimed` state (`claimsFor(id)` empty);
- no urgent direct mail for the session is due and deliverable now: queued,
  due, and the session could take it this moment (available, not cooling,
  not context-exhausted). Urgent mail that cannot reach the session now
  never defers a release.

The gate check and `beginRelease()` are one synchronous step (no await
between), so a second trigger sees `releasing` (R6).

The manager calls it on every status patch to `waiting` or `unknown`, on
`request_resolved`, after `cancel`/`take`, and after every mailbox write
for a session that holds entries: the mailbox's change subscription
schedules the call on a microtask, so it runs only after the write has
committed and never inside a store transaction (I6).

The claimed-mail and due-urgent conditions put urgent direct mail first.
Urgent mail to a working session claims before it interrupts, so the
interrupt's `waiting` patch finds a claim and defers the release. If the
turn ends while the interrupt is awaited, the turn-end settle requeues the
unpushed claim, and the due-urgent condition still defers the release; the
next dispatch pass delivers the urgent message to the idle session (D5).
The urgent turn runs, its claim settles, and the release runs when the
session is next idle. Normal mail cannot be claimed while `holdsInput` is
true (D5), so it never wins the race at turn end. A normal claim made
before the user's message was held (the session was idle) also defers the
release; that mail had already been taken, so running it first is correct.

Release: `beginRelease()`, then a loop over the live list. Before each
entry the loop stops if urgent direct mail for the session is due and
deliverable or claimed. Otherwise it `peek()`s the first entry and
prepares the driver for it (the start guard and `ensureDriver`) while the
entry stays listed, so Stop, cancel, take, archive and kill still see it.
After that await, with no await before the driver call, the loop checks
that the entry is still first and asks table R's conditions again (before
the first handoff the status must be `waiting` or `unknown`; no card, no
claim, no due deliverable or claimed urgent direct mail). If any fails, the
loop ends and every entry stays held. Otherwise `removeHead(id)` removes
the entry and the same step calls the driver through `sendDriverText`
with its stored images. The entry leaves the list only in the step that
hands it to the driver. The first opens the
next turn, and later ones take today's path because the driver is now
active. Sends are awaited one at a time, so admission order equals list
order, and the list is re-read after each await. A refused send, or a
driver throw, emits a chat `error` event naming the refusal with the
entry's text in full, and the loop continues. `endRelease()` runs in a
`finally`, with no await between the loop's last empty check and it.
Entries held while a release runs are appended to the list and sent by
the same loop (the spec's "joins the list" scenario). Entries left by a
stop for urgent mail stay held and release after the urgent turn ends.

Alternative: release only the first entry and hold the rest for later
turns. Rejected by the owner (list option 1, later entries follow through
today's path).

### D4. Stop returns, urgent interrupts keep, teardown discards

- **Stop** (`chat-interrupt`): `ChatConnections` calls a new
  `manager.interrupt(sessionId, { returnHeld: true })`. That runs
  `takeAll()` **before** `driver.interrupt()`, so the interrupt's
  `waiting` patch finds nothing to release. The taken entries are answered
  to the stopping connection only, as `chat-held-returned`.
- **Urgent mail** interrupts through `sessionMailbox`'s `interrupt` option,
  which calls the driver directly and never touches the list.
- **Archive and kill** call `discard()` first, before the interrupt, the
  claim settle and the status patch. Nothing is returned or sent. Kill also
  drops the session's held state, so `holdsInput` reads false.
- **A server restart** loses the list (memory only). There is no
  reconciliation and no recovery-matrix row, because nothing recovers.

During a running release, Stop takes the entries not yet handed to the
driver, including one whose driver is being prepared. Entries
already handed to the driver follow today's Stop rule ("queued unsent
messages are discarded"); a send the interrupt withdraws shows the chat
`error` event with its text, so the text is not lost.

### D5. Mail eligibility and member release read holdsInput

`MailRecipient` gains `heldInput: boolean`, set from `holdsInput`.
`memberStateCauses` (`routing/workerEligibility.ts`) reports `busy` with
the detail "holds the human's queued messages" when `heldInput` is true.
So normal direct and group delivery, the group router's eligibility, and
the waiting reasons all treat the session as busy without a new cause
kind. `idleRecipients` and the `idleSince` order exclude `heldInput` rows.

Urgent direct mail is the exception. The idle urgent direct pass treats a
recipient whose only busy cause is `heldInput` (status idle, no card) as
idle: it claims the urgent message and delivers it as the next turn, and
the held entries stay held (M8). The interrupt path is unchanged: it
already accepts `busy` when interrupting, and its post-interrupt re-check
reads `current.idle` (status only), which stays status-only (M6, I5).
Member release readiness reports "it is busy" when `heldInput` is true.

### D6. New messages are additive

The client-to-server and server-to-client messages are additive. Each new
type is added to the WebSocket router whitelist.

- **Client to server:**
  - `chat-send.delivery?`;
  - `{ type: 'chat-held-cancel'; sessionId; heldId }`;
  - `{ type: 'chat-held-take'; sessionId; heldId }` (Edit).
- **Server to clients:**
  - `{ type: 'chat-held-messages'; sessionId; held: ChatHeldMessage[] }`, a
    full-set level signal broadcast to every attached client, like
    `chat-background-tasks`;
  - `chat-snapshot.heldMessages: ChatHeldMessage[]`;
  - `{ type: 'chat-held-returned'; sessionId; entries: ChatHeldMessage[] }`,
    sent to the requesting connection only. It answers Stop with every
    entry and Edit with one.
- `ChatHeldMessage { id; text; images: ChatImageReference[]; createdAt }`.

A cancel or take refusal is an `error` to that connection.

### D7. Composer key map and controls

| Key or control | Session idle, nothing held | Turn running or list not empty |
|---|---|---|
| Enter (slash menu closed) | send, `delivery: 'when-idle'` | send, `delivery: 'when-idle'` (server holds) |
| Ctrl+Enter / Cmd+Enter | send, `delivery: 'now'` | send, `delivery: 'now'` |
| Shift+Enter | newline | newline |
| Enter or Tab, slash menu open with a highlight | choose the command | choose the command |
| Primary button | "Send" (`when-idle`) | "Queue" (`when-idle`) |
| Second button | none | "Send now" (`now`) |
| Stop | as today | as today, plus the held return |

The buttons follow the client's status copy for their labels only; the
server still decides (D1). Ctrl+Enter with the slash menu open sends. The
reset commands keep their client-side path in `ChatSurface`, so they never
reach the hold decision.

### D8. Returned entries restore text and stored images to the draft

`chat-held-returned` appends each entry's text below the draft, joined by
`\n\n`. `chatImageDrafts` gains a stored-reference entry kind (an id and
media type, its preview from the existing scoped `GET` image route). Send
skips the upload for stored entries and sends their references. This keeps
the "no new upload" rule and the existing four-image limit. A return that
would exceed four images keeps the first four in the draft and reports
the rest as not restored, with an error on the draft (the text is still
restored).

### D9. Held-list row

`ChatHeldMessages.tsx` renders above the composer's draft images. Each
entry is one row: truncated text (a single line, the full text in the
title), an image count when the entry has images, an Edit button and a ×
button with accessible names ("Edit queued message", "Cancel queued
message").

## Acceptance oracles

### Table H: the hold decision (D1)

Inputs: `delivery`, plan context, status, `holdsInput`. Output: `held`
(entry appended, nothing sent), `sent` (today's path).

| id | delivery | plan context | status | holdsInput | result |
|---|---|---|---|---|---|
| H1 | when-idle | no | working | * | held |
| H2 | when-idle | no | permission | * | held |
| H3 | when-idle | no | waiting | false | sent |
| H4 | when-idle | no | waiting | true | held |
| H5 | when-idle | no | unknown | false | sent |
| H6 | when-idle | no | unknown | true | held |
| H7 | when-idle | yes | * | * | sent |
| H8 | now | * | * | * | sent |
| H9 | absent | * | * | * | sent |

H1-H6 apply only after every refusal step passed. A refusal at any step
gives `refused`, with nothing held and nothing sent, whatever the row
(H10). Reset commands never reach the server's hold decision (client path,
D7).

### Table R: the release gate (D3)

Inputs: status, pending request, list, releasing, claimed or due urgent
mail. Output: `release` or `defer`. Urgent direct mail the session cannot
take now (cooling, unavailable) does not defer: that row reads as R1.

| id | status | pending request | list | releasing | claimed mail | result |
|---|---|---|---|---|---|---|
| R1 | waiting | no | non-empty | no | none | release |
| R2 | working | * | * | * | * | defer |
| R3 | permission | * | * | * | * | defer |
| R4 | waiting | yes | * | * | * | defer |
| R5 | waiting | no | empty | * | * | defer |
| R6 | waiting | no | non-empty | yes | * | defer |
| R7 | waiting | no | non-empty | no | some | defer |
| R8 | unknown | no | non-empty | no | none | release |
| R9 | waiting | no | non-empty | no | none, but urgent direct mail due and deliverable | defer |

Unreachable: status `waiting` with a pending request is reachable only
transiently (R4 covers it); `permission` with no pending request is
treated as R3.

### Table M: mail against held input (D5)

Inputs: mail priority and target, the turn, `heldInput`. Output: `claim`
(deliver as a new turn), `wait`, or `interrupt` (claim, interrupt, deliver
next).

| id | mail | turn running | heldInput | result |
|---|---|---|---|---|
| M1 | normal direct | no | false | claim |
| M2 | normal direct | no | true | wait (busy) |
| M3 | normal direct | yes | * | wait (busy) |
| M4 | group (normal or urgent) | no | true | wait (busy) |
| M5 | group (normal or urgent) | no | false | claim (routing as today) |
| M6 | urgent direct | yes | * | interrupt |
| M7 | urgent direct | no | false | claim |
| M8 | urgent direct | no | true | claim (delivered first; the held entries stay held and release after its turn ends) |
| M9 | member release request | no | true | refused, "it is busy" |

M8 follows from the order rule (D3) and the idle urgent pass (D5): the
idle direct pass for urgent mail treats `heldInput`-only busy as idle, and
the release gate defers while that mail is due. If a release is already
running, it stops before its next entry once the mail is due or claimed;
entries already handed to the driver are not recalled. The held messages
are never lost and release after the urgent message's turn ends.

### Properties

- **P1 (order and exactly-once).** Generator: seeded sequences of up to 40
  commands over one session, drawn from: hold(text), sendNow(text),
  cancel(i), take(i), stop, turnEnd, urgentMail, normalMail, cardOpen,
  cardAnswer, archive. Seams: the `chatSessionManagerHarness` fake driver
  (records every admitted text in order) with the real `sessionMailbox`
  dispatcher over a fresh test database. Property: the texts the driver
  admits contain each held text at most once. Held texts appear in hold
  order, minus cancelled, taken, stopped and discarded ones. No held text
  is admitted after the stop, take, cancel or archive that removed it. A
  held text is admitted before any normal mail claimed after it was held,
  and after any urgent direct mail that was due and deliverable before the
  held text was handed over (the order rule, D3).
  Seed 0x48454C44, 200 cases through `propertyCases`.
- **P2 (single derivation).** Generator: the same sequences. Property:
  after every command, the recipient view's `heldInput`, member release
  readiness, and the hold decision's `holdsInput` agree with
  `heldMessages.holdsInput`. Seed 0x484F4C44, 200 cases.

The completeness and model-based test rule does not apply: the held list
has no recovery (memory only, D4).

## Risks / Trade-offs

- [A release refused mid-loop leaves later entries to open a turn] → Each
  refusal is shown with its text, and the loop continues. Order holds
  among the entries that are admitted.
- [Stop during a release loses entries already handed to the driver] →
  That matches today's Stop rule for queued unsent messages. The return
  covers every entry not yet handed over.
- [A claimed mail whose receipt never settles defers the release
  forever] → Uncertain receipts move to `uncertain` (not `claimed`) under
  the existing receipt rules, and the human can resolve them. A release
  deferred on `claimed` mail shows the held list, so it stays visible.
- [`bounded-chat-snapshot` also edits `chat-snapshot`] → `heldMessages` is
  a small additive field outside the history window. Whichever change
  lands second rebases on a one-field conflict.
- [Urgent direct mail arriving during a release interrupts the entry
  already handed to the driver] → The release stops before its next entry,
  so only entries already handed over are affected; they follow today's
  interrupt rule, and a withdrawn send shows its text in an error row. The
  remaining entries stay held and release after the urgent turn.

## Migration Plan

Additive wire fields and memory-only state: deploy as one release.
Rollback removes the feature; an older client never sends `delivery` and
is unaffected.

## Implementation contract

### Acceptance
- A1: Table H rows H1-H10 hold through `ChatConnections` driving the real
  `ChatSessionManager` with the harness fake driver; each row's result is
  read from the driver's admitted texts and the `chat-held-messages` push.
- A2: Table R rows R1-R9 hold through the manager: each row is set up, a
  status patch to its status is applied, and release or defer is read from
  the driver's admitted texts.
- A3: Table M rows M1-M9 hold through the real dispatcher and
  `sessionMailbox` over a fresh test database. M6 also checks that the
  held entry is admitted after the urgent message's turn ends, including
  when the fake driver ends the turn while the urgent interrupt is still
  awaited.
- A4: Stop with held entries answers `chat-held-returned` with every entry
  in order to the stopping connection only, sends nothing, and broadcasts
  an empty list. A Stop with no held entries sends no
  `chat-held-returned`.
- A5: Archive and kill discard held entries before any interrupt, claim
  settle or status patch, and send none of them; kill also drops the
  session's held state, so `holdsInput` reads false; a fresh manager built
  over the same database (restart) has no held entries.
- A6: `chat-held-cancel` and `chat-held-take` remove exactly the named
  entry; take answers `chat-held-returned` with it to the requester; an
  unknown id is refused with "That message was already sent or removed."
  and changes nothing.
- A7: The composer's key map matches D7's table in a component test, and
  the Queue and Send now buttons appear only while the turn runs or the
  list is not empty.
- A8: A returned entry's text is appended below the draft with a blank line
  between, and its images reappear in the draft as stored references whose
  send makes no upload request.
- A9: A Playwright spec on the development fixture holds two messages
  during a turn, shows both rows, cancels one, and sees the other sent when
  the turn ends; a second spec presses Stop and finds the held text in the
  composer.
- A10: Properties P1 and P2 pass at their declared seeds and case counts.
- A11: Two `when-idle` sends for one session are held in the order their
  frames arrived, even when the first one's history load or image read
  finishes after the second's.
- A12: Urgent direct mail that is due and deliverable to the session
  defers the release, and a running release stops before its next entry
  once such mail is due or claimed; the remaining entries stay held and
  release after the urgent message's turn ends. A release never waits on
  mail that cannot be delivered to the session now.

### Invariants
- I1: A held message is handed to the agent at most once.
- I2: No held message is handed to the agent after a Stop, cancel, take,
  archive or kill that removed it.
- I3: While `holdsInput` is true, no normal mail and no group mail is
  claimed for the session.
- I4: A `delivery`-less `chat-send` behaves exactly as before this change.
- I5: The urgent direct interrupt path claims, interrupts and delivers as
  before this change, whatever the held list holds.
- I6: A release never starts inside a mailbox store write; the settle hook
  runs only after the write has committed.

### Scope
- `src/server/chat/heldMessages.ts`
- `src/server/chat/ChatSessionManager.ts`
- `src/server/chat/ChatConnections.ts`
- `src/server/chat/**/*Router*.ts`
- `src/server/team/sessionMailbox.ts`
- `src/server/team/dispatcher.ts`
- `src/server/team/memberRelease.ts`
- `src/server/team/routing/workerEligibility.ts`
- `src/server/team/mailboxStore.ts`
- `src/server/index.ts`
- `src/shared/types.ts`
- `src/shared/chat.ts`
- `src/client/components/chat/ChatComposer.tsx`
- `src/client/components/chat/ChatHeldMessages.tsx`
- `src/client/components/chat/ChatSurface.tsx`
- `src/client/components/chat/ChatDraftImages.tsx`
- `src/client/stores/chatStore.ts`
- `src/client/stores/chatImageDrafts.ts`
- `src/client/stores/*Connection*.ts`
- `src/client/hooks/**`
- `src/server/__tests__/**`
- `src/client/__tests__/**`
- `tests/e2e/chat-held-messages.spec.ts`
- `docs/architecture/chat.md`
- `docs/architecture/mailbox.md`

### Verification
- V1: `src/server/__tests__/heldMessages.oracles.test.ts` runs tables H and
  R verbatim as table-driven tests, including R9 (A1, A2, I4).
- V2: `src/server/__tests__/heldMessagesMail.test.ts` runs table M verbatim
  through the real dispatcher, including M8 and the row where the fake
  driver ends the turn while the urgent interrupt is awaited (A3, A12, I3,
  I5).
- V3: `src/server/__tests__/heldMessages.property.test.ts` runs P1 and P2
  (A10, I1, I2).
- V4: `src/server/__tests__/chatConnections.held.test.ts` covers A4, A5, A6
  and A11.
- V5: `src/client/__tests__/chatComposerHeld.test.tsx` covers A7 and A8.
- V6: `tests/e2e/chat-held-messages.spec.ts` covers A9 after `bun run
  build`.
- V7: `bun run check --full-properties` passes under the `.bun-version` Bun
  on the clean committed tree, and every new spec scenario has an `@covers`
  annotation.
- V8: A test shows the release starts only after the settling mailbox write
  has committed (I6).

### Excluded
- X1: Persisting held messages across a server restart.
- X2: Holding peer mail, MCP sends, or plan-workspace context sends.
- X3: Any change to `packages/agent-runtime` or to how Send now reaches
  the agent.
- X4: Plan supervision's idle predicate.
- X5: Editing a held entry in place (Edit takes it back into the composer).
