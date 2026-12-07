# Proposal

## Why

A message the user sends while a chat's agent is working goes to the agent at
once: a Claude chat writes it to the CLI, which may fold it into the running
turn at a tool boundary, and a Codex chat steers it into the running turn.
There is no way to say "after you finish", and a Claude message waiting in the
CLI's queue is shown nowhere until its turn opens. Users of Claude Code expect
the opposite default: a message typed while the agent works waits until the
turn ends, and an explicit key sends it into the running turn now.

## What Changes

- **Held messages.** While a chat's turn runs (status `working` or
  `permission`), Enter (and a **Queue** button) holds the message on the
  server instead of sending it. Held messages form an ordered list per
  session, shown above the composer as entries the user can cancel (×) or
  take back into the composer (Edit). An idle chat sends on Enter exactly as
  today.
- **Send now.** Ctrl+Enter (Cmd+Enter on macOS, and a **Send now** button for
  touch keyboards) sends into the running turn through today's path: the
  Claude CLI queue, or a Codex steer. Nothing about that path changes.
- **Release at turn end.** When the turn ends, the held messages are sent in
  order: the first opens the next turn and the rest follow through today's
  path. Held human messages go before waiting peer mail, normal or urgent
  group mail alike. Urgent direct
  mail, which already interrupts a running turn, keeps cutting in: held
  messages stay held and release after the urgent mail's turn.
- **Stop.** Stop takes the held messages out of the queue and returns them to
  the stopping client's composer (appended below its draft), sending nothing.
  Other clients see the list empty.
- **Lifetime.** Held messages live in server memory: kill, archive and a
  server restart drop them. Images are uploaded when the message is held; a
  held entry carries image references, checked when it is held. Local reset
  commands (`/clear`, `/reset`, `/new`) and messages carrying a plan-workspace
  context are never held.
- Older clients send without the new hold mode and keep today's behaviour.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `chat-sessions`: new requirements for holding a message while a turn runs,
  sending into the running turn, releasing held messages at turn end, showing
  and cancelling them, and Stop returning them to the composer.
- `agent-mailbox`: a new requirement that normal mail waits while a session
  holds human messages, and that urgent direct mail still cuts in ahead of
  them.

## Impact

- Server: `src/server/chat/ChatSessionManager.ts` (a per-session held list
  and its release), a new small module for the held-list state, and
  `src/server/chat/ChatConnections.ts` (the `chat-send` hold mode, the
  cancel and take-back messages, the Stop return).
- Mailbox: `src/server/team/sessionMailbox.ts` (the recipient view gains a
  held-input fact), `src/server/team/routing/workerEligibility.ts` and
  `src/server/team/dispatcher.ts` (normal delivery treats held input as busy;
  the urgent path does not), `src/server/team/memberRelease.ts` (a member
  with held messages is not settled).
- Shared contracts: `src/shared/types.ts` and `src/shared/chat.ts`
  (`chat-send` gains an optional delivery mode, a new `chat-held-messages`
  push, a `heldMessages` snapshot field, and the cancel and take-back client
  messages); new types need the WebSocket router whitelist.
- Client: `src/client/components/chat/ChatComposer.tsx` (key map, Queue and
  Send now buttons), a new held-messages row component, `ChatSurface.tsx`
  and `src/client/stores/chatStore.ts` (held list state, the Stop return
  into the draft).
- Docs: `docs/architecture/chat.md` and `docs/architecture/mailbox.md`
  bullets.
- No database migration, no runtime-package (`packages/agent-runtime`)
  change.
