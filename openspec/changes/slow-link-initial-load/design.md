# Design

## Context

See proposal.md, "Why", for the measured payloads. The current state that
shapes the approach:

- **Compression.** `socketHandlers.ts` sets `perMessageDeflate` from
  `config.wsPerMessageDeflate`, which enables it only for an effective value
  of `true`. Rename established `KAWAI_WS_DEFLATE` and its deprecated
  `AGENTBOARD_WS_DEFLATE` alias. Snapshot centralized frame admission in
  `ConnectionHub.sendFrame`, which calls `ws.send` without a compression flag.
  The held `fast-chat-switching` describes default negotiation in D3 and C.
- **Team subscriptions.** `WorkspaceConnections` keeps one subscription per
  connection and `teamPath`. Open always answers `team-workspace-snapshot`.
  Publishes coalesce per team on a microtask, share one `WorkspaceRead`
  result per team identity, and send a full-set `team-workspace` push to each
  subscriber whose diff key changed (`lastSent`).
- **The Sessions-mode marker.** `useBackgroundTeamSnapshot` (App, Sessions
  mode) sends the same `team-workspace-open` as the Team page. `ModeSwitch`
  reads only `snapshot.attention` from `teamWorkspaceDataStore`, which also
  runs the attention toast reconciliation (`seen`).
- **Closed rows.** A done or cancelled row always has `stage: null`
  (`teamTaskStage.ts`), so the rail's open count and the flow strip already
  ignore it. Its readers are:
  - the Tasks area's filters (`TeamTasksView`, through `filterTeamTaskRows`,
    whose fallback path ignores group, worktree and plan filters for a task
    missing from `rows`);
  - the command palette.
- **Directory.** `WorkspaceRead.snapshot` returns `manager.directory.list(teamId)`
  whole, although the type comment says "killed sessions named by rows and
  items". No client component reads it. Yet `useReferencedSessions` walks the
  Today and Agents payload, directory included, and its `sessionId` keys turn
  every directory entry into a `/api/chat/sessions/rows` request (11 requests
  of 100 ids on the live team).

## Goals / Non-Goals

**Goals:**
- With default configuration, every non-terminal message of at least
  16 KiB crosses the link compressed.
- Sessions mode costs a few KB per team change instead of a full team
  snapshot.
- Team Today loads without paging through the archive.

**Non-Goals:**
- No change to chat snapshots, history windows, tool payloads or liveness
  (`bounded-chat-snapshot`).
- No incremental (delta) team pushes; pushes stay full-set within their
  scope.
- No change to the Tasks area's own `team-tasks-snapshot`.
- No reduction of the server's read cost: an attention-only subscriber still
  shares the per-team read.

## Decisions

### D1 — Outbound compression mode

- **Mode.** `readEnv('WS_DEFLATE')` applies Rename's nonempty
  `KAWAI_WS_DEFLATE` precedence and warned nonempty `AGENTBOARD_WS_DEFLATE`
  fallback. Effective `false` selects `off`, `true` selects `all`, and other
  values or no value select `large`. Bootstrap passes the mode to the hub.
  The Bun handlers advertise the extension in `large` and `all`.
- **Flag on every send.** `ConnectionHub.sendFrame` passes the result of
  `compressFor(mode, type, encodedLength)` as the second argument of
  `ServerWebSocket.send`. Broadcast, plain direct delivery, direct control
  after flushing queued terminal output, and the terminal coalescer's flush
  use that boundary. `TerminalOutputCoalescer.sendOrdered` has no production
  caller. Keep Snapshot's accepted prefix, first-rejection close and
  cancellation of subsequent frames. The hub still drains pending terminal
  output before sending a later control frame.
- **Threshold and terminal types.** The threshold is 16,384 encoded UTF-8
  bytes of the full serialized message. The terminal types are
  `terminal-output`, `terminal-ready`, `terminal-error` and
  `terminal-attach`.

The isolated Bun 1.4.5 probe sent 21,600-byte text frames with `compress`
omitted, `true`, and `false`. RSV1 was `0, 1, 0` with negotiation and
`0, 0, 0` without it. The negotiated inbound probe sent masked compressed
UTF-8 text with RSV1 set and the application received the original text.
The 16 KiB policy governs outbound sends. Negotiating clients can choose
compression on their own messages, including small inbound frames.

*Why here and not in `fast-chat-switching`.* That change is held. The
compression slice stands alone: it needs no resume, budget or memo
release, and it gives a 5–11× saving on every measured payload (chat snapshot
7.9 MB → 1.6 MB, team snapshot 583 KB → 113 KB, workspace 140 KB → 13 KB).
The overlap is recorded in proposal.md.

*Alternatives.*
- Application-level gzip: rejected for the reasons D3 gives.
- Compressing only team and workspace messages: rejected, because the chat
  snapshot after `bounded-chat-snapshot` is still up to 512 KiB.

### D2 — A subscription has a scope; Sessions mode uses `attention`

`team-workspace-open` accepts optional `scope: 'full' | 'attention'`
(absent selects full) and `closedRows: boolean` (absent selects open
rows). A full open also accepts an optional opaque `requestId: string`.

- **One subscription per connection and `teamPath`.** It records its scope
  and `closedRows`. A replacement open retires the previous subscription
  immediately. Only the latest still-pending open may register after team
  resolution. Close and disconnect cancel a pending open. Each surviving
  open answers with its own projection, even when its diff key is unchanged.
- **Full open reply.** The direct `team-workspace-snapshot` echoes the
  surviving full open's `requestId` when supplied. The ID belongs to that
  reply envelope. Subscription state, projection diff keys, pushes, and
  attention messages stay independent of it.
- **The `attention` scope.** It is answered, on open and on every publish
  that changes it, by a new server message
  `{ type: 'team-workspace-attention', teamPath, teamId, attention }`.
  It never receives `team-workspace-snapshot` or `team-workspace`.
- **Diff keys.** Each subscription's diff key is computed over its own
  projection, so an attention subscriber's key changes only when its
  attention items do.
- **Shared read.** Each publish reads the team once per resolved identity
  and shares equivalent projections and keys within that read. The variants
  are attention, full with open rows, and full with closed rows. The last
  key sent belongs to each subscription.

On the client:
- `useBackgroundTeamSnapshot` sends `scope: 'attention'`.
- `teamWorkspaceDataStore` keeps `attention` per team view, written by both
  the attention message and the full snapshot and push, through one function
  that runs today's `seen` and toast reconciliation. An attention message
  never sets `snapshot`, so a Team area never renders rows from it.
- `ModeSwitch` reads the per-view `attention`.
- The Team-mode area router gives each foreground full open a fresh request
  ID, including after area changes that reopen the subscription and on
  reconnect. Returning from Sessions retains the attention baseline and
  cached snapshot. The workspace rows, palette, and initial session lookups
  wait until the direct snapshot echoes the pending ID for that team and
  carries a compatible `closedRows` projection. An earlier reply can have
  the same team path, message type, and projection while carrying a
  different request ID. Attention updates can still change the marker
  during the wait.
- An older server's direct full snapshot omits both `requestId` and
  `closedRows`. That exact shape uses the compatibility path. Treat it as
  closed-inclusive and apply the outside-Tasks filter. A snapshot with
  `closedRows` present and no ID leaves the modern open pending.

*Alternatives.*
- A count-only message: rejected, because the toasts need item ids to
  reconcile without duplicates.
- Reusing `team-workspace-snapshot` with empty arrays: rejected, because
  every reader of `snapshot` would show an empty team.

### D3 — Closed rows only for `closedRows: true`

- **Projection.** A full projection keeps a task row whose status is done or
  cancelled only when the subscription has `closedRows: true`. Snapshot and
  push carry `closedRows` so the client knows which projection it holds.
- **One closed predicate.** "Closed" is the single predicate
  `isClosedTaskStatus(status)` in `src/shared/teamWorkspace.ts`. The
  projection, `filterTeamTaskRows`, the Board and the palette use it. This
  avoids the hazard "Several readers disagreeing on derived state".
- **Who asks.** `TeamWorkspaceView` sends `closedRows: true` exactly while
  the Tasks area is shown. Entering or leaving Tasks re-sends open, which
  answers a fresh snapshot.
- **The Board waits for closed rows.** While the matching projection is
  pending, `TeamTasksView` receives `rows` undefined. A group, worktree,
  plan, stage, awaiting-human, or awaiting-acceptance filter shows loading
  until it can verify matches. Status, text search, and explicit ID lookup
  still use the task list where their inputs are available. The ID lookup
  keeps its existing override of other filters.
- **The palette** shows eligible rows from the current full model. The
  active area excludes closed tasks immediately on leaving Tasks, even
  while the retained model still includes them. The same exclusion applies
  to Today and Agents' initial row lookups during that transition.

*Alternatives.*
- Always sending closed rows in Team mode: rejected, because Today, the
  default landing area, would still pay 431 KB.
- A separate closed-rows message: rejected, because two sources for one row
  list need merge rules the Board does not have today.

### D4 — The directory is scoped to the projection

`sessionReferences` moves from `useReferencedSessions.ts` to
`src/shared/sessionReferences.ts`. Server and client share one workspace
reference input consisting of projected task rows, attention items, and
members. The traversal skips keys named `directory` and recognizes the
typed chat links in attention. Summary labels and user-initiated links
continue to use the current Today controls. `autoRequestedBy` names groups.

- **Server.** After projecting (D3), the server keeps only directory entries
  whose `sessionId` is in this reference set. The shared team read can use
  directory names for accountable sessions that were killed.
- **Client.** Today and Agents request the unloaded rows in the same
  reference set. Summary-only links can resolve on click.

The server and client use one function, so the directory and the requested
rows name the same set.

*Alternatives.*
- Trimming the directory on the client: rejected, because the 133 KB would
  still cross the link.

## Risks / Trade-offs

- [Sessions-mode close and Team-mode open race on the same `teamPath`
  during a mode switch] → Keep effect cleanup before setup. S12 controls a
  deferred open, close, and superseding open. S13 holds a replacement open
  pending during a publish. OW3 checks the actual App sends.
- [The palette loses closed tasks outside Tasks] → A deliberate trade
  recorded in the spec. Closed tasks stay reachable through Tasks search.
- [Task filters need workspace rows] → Before they arrive, row-dependent
  filters show loading and exact ID lookup still works.
- [Compression costs server CPU] → Only messages of at least 16 KiB are
  compressed, and terminal output never is. `fast-chat-switching` measured
  22 ms for 2.9 MB.
- [An older client sends no `scope`] → It gets the full scope without
  closed rows. Its Board falls back as described in D3.

## Migration Plan

The wire gains optional open fields, a closed-row marker on full messages,
the optional echo on a direct full snapshot and an attention message. This
change needs no data migration. A revert
rolls back the wire changes. `KAWAI_WS_DEFLATE=false` disables compression
on restart.

## Acceptance oracles

### C — compression (copied from `fast-chat-switching` table C)

| id | mode | negotiated | type | length | Sent |
|---|---|---|---|---|---|
| C1 | off | * | * | * | uncompressed; extension not offered |
| C2 | large/all | no | * | * | uncompressed |
| C3 | all | yes | * | * | compressed |
| C4 | large | yes | terminal type | * | uncompressed |
| C5 | large | yes | non-terminal | ≥ 16,384 encoded bytes | compressed |
| C6 | large | yes | non-terminal | < 16,384 encoded bytes (class: empty, 1 B, 2 KiB, 16,383) | uncompressed |

- **C5 and C6** measure the full serialized message in encoded UTF-8 bytes;
  a 16,384-byte message with non-ASCII text whose code-unit length is below
  16,384 is a C5 case.
- **Mode parsing:** C7 is `false` → off, C8 is `true` → all, C9 is `""`,
  `TRUE` or `1` → large, and C10 is unset → large. Test both spellings,
  precedence, and the warned fallback through the config reader.

### S — subscription projection (`WorkspaceConnections`)

Fixture team: 3 open, 2 active, 1 blocked, 4 done, 2 cancelled tasks;
2 attention items.

| id | open message | event | Sent to that connection |
|---|---|---|---|
| S1 | `scope: 'attention'` | open | `team-workspace-attention` with exactly the 2 items; no `team-workspace-snapshot` |
| S2 | no `scope`, no `closedRows` | open | `team-workspace-snapshot` with the 6 rows that are neither done nor cancelled, `closedRows: false` |
| S3 | `scope: 'full'`, `closedRows: true` | open | snapshot with all 12 rows, `closedRows: true` |
| S4 | `scope: 'attention'` | a row changes stage, attention unchanged | nothing |
| S5 | `scope: 'attention'` | a third item is raised | `team-workspace-attention` with 3 items |
| S6 | full, `closedRows: false` | an open task becomes done | `team-workspace` push without that row |
| S7 | full, `closedRows: false` | a done task's title changes | nothing |
| S8 | full, `closedRows: true` | a done task's title changes | push with the new title |
| S9 | full, `closedRows: false`, then open again with `closedRows: true` | re-open | fresh snapshot with 12 rows |
| S10 | `scope: 'attention'`, then open again with `scope: 'full'` | re-open | `team-workspace-snapshot`; later pushes are full |
| S11 | two connections, one attention and one full | one publish changing a row and an item | the first gets only the attention message, the second only the push; each carries its own projection |
| S12 | close then full open, or deferred open then close then full open | resolve the delayed open last | the last full open answers and owns subsequent pushes; a close after it removes it |
| S13 | full with `closedRows: true`, then full with `closedRows: false` | publish while the new open's resolve is held | no push from the retired scope; after resolve a default snapshot answers |

S7 kills a diff key over the unprojected read. S11 varies the scope across
two connections in one publish; it kills a diff key or projection cached
per team instead of per subscription (hazard "A key input no fixture
varies"). S12 and S13 control the resolver rather than relying on real
socket timing to create a race.

### D — directory (`WorkspaceRead` projection)

| id | directory knows | named by the projection | Directory sent |
|---|---|---|---|
| D1 | 1,071 sessions | 4 of them | exactly those 4 |
| D2 | not the named id | 1 id | no entry for it |
| D3 | X | only by a done row, `closedRows: false` | no entry for X |
| D4 | X | only by a done row, `closedRows: true` | entry for X |
| D5 | X | only by an attention item | entry for X |
| D6 | X | only by a member | entry for X |
| D7 | X and Y | X only in the summary and Y only in `autoRequestedBy` | neither entry |

### R — client references (`sessionReferences`, `useReferencedSessions`)

| id | input | Rows requested |
|---|---|---|
| R1 | a Today payload whose `directory` has 1,071 ids and whose rows, items and members name none | none |
| R2 | rows name 4 ids not loaded, directory has 1,071 | exactly those 4, in one request |
| R3 | rows name an id already in the live or archived store | not requested |
| R4 | only summary links and `autoRequestedBy` name unloaded IDs | none initially; the summary link still opens on click |

R1 kills a walk that still enters `directory`. R2 kills a client that drops
row references along with the directory.

### M — marker store (`teamWorkspaceDataStore`, `ModeSwitch`)

| id | sequence | Observable |
|---|---|---|
| M1 | attention message with 2 human-required items | Team count 2, label "2 items need you" |
| M2 | M1, then a full snapshot with the same 2 items | count 2; no new toast |
| M3 | M1, reconnect, attention message with the same items | no new toast |
| M4 | attention message only | `snapshot` stays unset; Today shows its loading state, not an empty team |
| M5 | attention message with one new item | one toast for that item |
| M6 | cached full snapshot, new attention in Sessions, then Team open with a fresh request ID | current count, and rows and lookups wait for a qualifying direct full snapshot |

M6 varies what arrives while the full open is pending.

| Incoming frame | Effect on the pending open |
|---|---|
| Already-sent full snapshot for the same team and projection with an earlier request ID | Remains pending |
| Untagged full snapshot with `closedRows` present | Remains pending |
| Full snapshot with the current ID and an incompatible `closedRows` projection | Remains pending |
| Full push or attention message | Remains pending |
| New direct full snapshot for the same team with the current ID and compatible `closedRows` | Completes the open and exposes the current rows |
| Legacy direct full snapshot with both fields absent | Completes the open with closed-inclusive rows and applies the outside-Tasks filter |

### K and T — palette and Board

| id | held projection | action | Observable |
|---|---|---|---|
| K1 | `closedRows: false` (Today) | palette query of a done task's title | no Task entry for it |
| K2 | `closedRows: false` | palette query of an open task's title | its Task entry |
| K3 | `closedRows: true` (Tasks) | palette query of a done task's title | its Task entry |
| K4 | `closedRows: true` held after leaving Tasks | palette query before the new open reply | open match only |
| T1 | `closedRows: true` | Board, Status done, group G | exactly the done tasks of G |
| T2 | `closedRows: true` | Board search for a cancelled task's title | that task |
| T3 | matching closed-inclusive projection pending | Board with Status done and a group, worktree, plan, stage, awaiting-human or awaiting-acceptance filter | loading without unverified matches; explicit task ID lookup remains available |

T3 kills a Board that filters or falls back to unverified task matches
before the closed-inclusive projection arrives.

### Size (Z)

- Z1: a fixture team with 800 done tasks, 1,000 directory entries and
  5 attention items. The attention message is at most 8 KiB, and the
  default full snapshot carries no done row and at most the named directory
  entries.

### Production wiring (hazard M1)

- **OW1.** The real app built by `bootstrap` with a real Bun server, reached
  by a WebSocket client:
  - `team-workspace-open` with `scope: 'attention'` yields
    `team-workspace-attention` and no snapshot;
  - a full open with no `closedRows` yields a snapshot without closed rows;
  - a tagged full open echoes its ID on the direct snapshot. An untagged
    open still replies, and subsequent pushes and attention frames carry no
    request ID. Reopen with a different ID and unchanged projection to
    verify a fresh reply and an unchanged diff key;
  - a real task edit pushes only to a full subscriber and a task or approval
    trigger raises an item on both scopes. Same-socket request/reply
    barriers prove the absence of a wrong-scope frame. The fixtures include
    closed rows and both named and unnamed directory entries;
  - a 20 KB `team-workspace-snapshot` arrives with RSV1 set on a client that
    negotiated `permessage-deflate`.

  The witness detects ignored scope, one diff key per team, and compression
  disabled in the production options.
- **OW2.** Through the production hub and Bun handlers, a raw client sees
  compressed large non-terminal frames on broadcast, plain direct send, and
  direct control sent after draining queued terminal output. A 64 KiB
  terminal flush and small non-terminal sends have RSV1 clear in `large`.
  At the socket `send` boundary, each route supplies the explicit second
  boolean argument. Omitting it fails even when the wire bits happen to
  match. Check that a rejected flush stops the ordered control as well as
  later frames, while accepted output precedes that control.
- **OW3.** The client in Sessions mode, mounted through `App` over a fake
  socket, sends `team-workspace-open` with `scope: 'attention'`. In Team mode
  on Today it sends a full open without `closedRows`, and on Tasks a full
  open with `closedRows: true`. The foreground opens carry distinct IDs.
  Drive the queued older reply, matching reply, and legacy fallback through
  the actual message router while asserting the rendered workspace and
  requested session rows. The controls detect old opens and freshness
  gates that accept an arbitrary full snapshot.

## Implementation contract

### Acceptance

- A1: By default, negotiating clients receive compressed non-terminal messages at or above 16,384 encoded UTF-8 bytes. Terminal messages stay uncompressed in that mode. Explicit true and false retain the specified all and off behavior.
- A2: The Sessions-mode Team marker uses attention-only subscriptions, receives exactly the relevant attention items, and sees no push when only non-attention facts change.
- A3: Default team workspace projections omit done and cancelled rows. Tasks requests closed rows and retains its filters, search and task-ID lookup. While the matching rows are pending, a row-only filter does not show unverified matches. Outside Tasks the palette lists only open tasks, including during a scope transition.
- A4: The workspace directory contains the existing entries for session IDs named by the projected task rows, attention items, and members. Summary-only links, directory-only entries and group IDs are outside that initial lookup.
- A5: Today and Agents use the same projected reference input as the server and request only unloaded rows it names. Summary links remain actionable through their existing user-initiated open path.
- A6: Counts, assistive labels and attention toasts preserve behavior through mode switches, updates and reconnects. On returning from Sessions to Team, task rows wait for the full open snapshot that echoes the current full open’s request ID. Only a full snapshot that omits both requestId and closedRows can use the older-server fallback. Earlier replies, attention updates and pushes do not make cached full rows current.

### Invariants

- I1: One predicate determines closed rows across the server projection and client views.
- I2: One session-reference traversal determines directory scope and client lookup and skips directory keys.
- I3: Attention messages never replace a full snapshot. Every surviving open replies with its scope. A new open retires the superseded subscription before resolution, and each subscriber’s diff key reflects its projection. The optional open request ID is ephemeral and independent of push payloads and projection keys.
- I4: Preserve terminal stream ordering, accepted-prefix/first-rejected-send close and liveness through production broadcast, direct sends, ordered control after pending terminal output, and coalescer flush.

### Scope

- `openspec/changes/slow-link-initial-load/**`
- `src/server/config.ts`
- `src/server/env.ts`
- `src/server/ws/**`
- `src/server/team/workspaceConnections.ts`
- `src/server/team/workspaceRead.ts`
- `src/shared/types.ts`
- `src/shared/teamWorkspace.ts`
- `src/shared/sessionReferences.ts`
- `src/client/hooks/useReferencedSessions.ts`
- `src/client/components/shell/useBackgroundTeamSnapshot.ts`
- `src/client/stores/teamWorkspaceDataStore.ts`
- `src/client/protocol/teamMessages.ts`
- `src/client/protocol/teamWorkspaceMessages.ts`
- `src/client/components/team/shell/ModeSwitch.tsx`
- `src/client/components/team/shell/CommandPalette.tsx`
- `src/client/components/team/TeamWorkspaceView.tsx`
- `src/client/components/team/TeamTasksView.tsx`
- `src/server/__tests__/**`
- `src/client/__tests__/**`
- `docs/architecture/**`
- `AGENTS.md`
- `README.md`
- `src/server/bootstrap.ts`
- `src/client/components/shell/TeamShell.tsx`

### Verification

- V1: Run task 1.1 on the pinned Bun and verify tables C, S, D, R, M, K, T and Z with negative controls, including summary-only references, pending reopen, stale full rows and all row-only filter cases.
- V2: Check OW1–OW3 on their production entry points and affected Sessions, Today, Agents and Tasks browser workflows in disposable fixtures. Exercise ordered control through the real hub with pending terminal output, and separate controlled resolve races from wire assertions. Verify the matching ID on the real full-open reply. M6 includes an already-sent same-team and same-projection older reply, the fresh matching reply and the older-server fallback.
- V3: Verify literal citations, clean pinned full check, current verifier, independent exact-result cross-model review and exact-head PR CI before merge.
- V4: After authorized deployment capture the task 4.4 slow-link bytes and no-archive-fetch witnesses and keep the task unchecked until measured.

### Excluded

- X1: Changes to chat history, tool payloads, heartbeat, held resume, memo release, workspace-snapshot contents, team task snapshot, client bundle, held fast-chat-switching artifacts or test writes to live data.
