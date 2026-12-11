# Proposal

## Why

On a phone over a VPN (about 1 s round trip, 250 kB/s) Kawai takes a minute
or more to become usable, and a long-running lead chat never loads. A profile
of the live server on 2026-12-08 (Playwright, Pixel 7 viewport, emulated
link) found that the open chat's snapshot is the failure (7.9 MB, carried by
`bounded-chat-snapshot`), and that everything else the page loads is also
sent uncompressed and unscoped:

| Message | Raw | Deflated | When |
|---|---|---|---|
| `team-workspace-snapshot` | 583 KB (closed task rows 431 KB, directory 133 KB, attention 3 KB) | 113 KB | every connect in Sessions mode once Team was shown, and every change push |
| `/api/chat/sessions/rows` from Team Today | about 650 KB in 11 requests for 1,061 archived chats | n/a | opening Team |
| `workspace-snapshot` | 140 KB | 13 KB | first connect |

The measured configuration left WebSocket compression disabled, so every
one of these went out at full size. The Sessions-mode Team marker needs only
the count of human-required attention items, yet it subscribes to the whole
team snapshot. Of 875 task rows, 796 are done or cancelled, and only the
Tasks area lists them. The snapshot's `directory` lists every session the
team ever had (1,071), although its contract is the killed sessions its rows
and items name. Team Today then asks the server for a row for every one of
those sessions.

## What Changes

- **Large non-terminal WebSocket messages are compressed by default.**
  Per-message deflate is negotiated by default. Only messages whose full
  serialized form is at least 16,384 encoded UTF-8 bytes and that are not
  terminal output are compressed in default mode. `KAWAI_WS_DEFLATE=true`
  compresses everything for negotiating clients and `false` disables the
  extension. Rename's deprecated `AGENTBOARD_WS_DEFLATE` fallback still
  applies. This carries the outbound policy of the held
  `fast-chat-switching` D3 and section 4 onto the current send paths.
- **The Sessions-mode marker subscribes to attention only.** The background
  subscription that feeds the mode switch's Team count asks for the
  attention scope. The server answers with the team's attention items alone
  (about 3 KB) and pushes only when they change. Team mode keeps the full
  snapshot. Returning to Team waits for the full open reply with the
  current request ID while keeping the marker current.
- **Closed task rows are sent only to a view that lists them.** By default a
  team workspace snapshot omits done and cancelled task rows. The Tasks area
  opens its subscription with closed rows included, so its filters and search
  behave exactly as today. From any other area, the command palette lists
  open tasks only, including while a replacement snapshot is pending.
- **The snapshot's directory names only the sessions the snapshot names.**
  The directory carries the entries for session ids the snapshot's task
  rows, attention items and members name, as its contract already says.
- **Team views resolve only the session rows they name.** The
  referenced-session lookup skips directories. Today and Agents pass the
  same task rows, items, and members as the server does. Summary links
  stay actionable on click.

**Not in this change.**
- Bounding the chat snapshot, eliding tool payloads, and connection liveness
  belong to `bounded-chat-snapshot`.
- Shrinking `workspace-snapshot`: compression reduces it to 13 KB.
- Code splitting the 460 KB (Brotli) client bundle: it is cached as
  immutable after the first visit.

**Overlap recorded for Lead.** The held `fast-chat-switching` includes the
RENAMED `terminal-streaming` requirement from "WebSocket compression is
opt-in" to "WebSocket compression applies to large non-terminal messages",
the MODIFIED requirement of that title, D3, tasks 4.1–4.3 and the compression
half of probe 1.1. This change carries the policy with Rename's precedence
and Snapshot's send path. Later reconciliation goes through Lead and the
held change's owner gate.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `terminal-streaming`: "WebSocket compression is opt-in" becomes
  compression of large non-terminal messages by default.
- `team-workspace`: new requirements for the attention-only marker
  subscription, closed task rows sent only on request, a directory scoped to
  the snapshot, and session-row resolution limited to named sessions.

## Impact

- Server:
  - `config.ts` (compression mode);
  - `ws/compression.ts` (new);
  - `bootstrap.ts`, `ws/ConnectionHub.ts`, and `ws/socketHandlers.ts` (one
    resolved mode for extension negotiation and an explicit `compress`
    flag at the shared frame boundary);
  - `team/workspaceConnections.ts` (subscription scope and closed rows, one
    diff key per subscription);
  - `team/workspaceRead.ts` (directory scoped to the snapshot, attention-only
    projection).
- Shared: `types.ts`, where `team-workspace-open` gains optional `scope`,
  `closedRows`, and a full-open `requestId`. Only its direct full snapshot
  echoes the ID. Attention has its own `team-workspace-attention` message.
- Client:
  - `components/shell/useBackgroundTeamSnapshot.ts`;
  - `stores/teamWorkspaceDataStore.ts` (per-team attention fed by both
    message kinds, with the same toast reconciliation);
  - `components/team/shell/ModeSwitch.tsx`;
  - `components/team/TeamWorkspaceView.tsx` (closed rows for Tasks);
  - `hooks/useReferencedSessions.ts`.
- Wire (additive):
  - an older client sends no `scope` and gets today's full snapshot, minus
    closed rows;
  - an older server ignores the new open fields. A direct full snapshot
    omitting both `requestId` and `closedRows` is treated as closed-inclusive,
    with closed rows filtered outside Tasks.
- Docs: `AGENTS.md` and README mentions of `KAWAI_WS_DEFLATE`, and the
  team-workspace bullet in `docs/architecture/`.
