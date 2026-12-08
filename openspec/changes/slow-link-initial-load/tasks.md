# Tasks

## 1. Compression (D1)

- [ ] 1.1 In a scratch script under `~/.cache`, run the compression half of `fast-chat-switching` probe 1.1 on the pinned Bun (`.bun-version`). Use a real `Bun.serve` with `perMessageDeflate: true` and a raw TCP client. Record RSV1 with `compress` omitted, `true` and `false`, both with and without negotiation. Verify a negotiated client can send a compressed inbound text frame.
  - Verify the journal and D1 record the pinned Bun, outbound bits and inbound decoding. The explicit-true arm discriminates against an omitted compression argument.
- [ ] 1.2 Parse the effective `KAWAI_WS_DEFLATE` setting with Rename's warned `AGENTBOARD_WS_DEFLATE` fallback in `config.ts`. Add `compressFor(mode, type, encodedLength)` in `src/server/ws/compression.ts`, measured on the full serialized message's encoded UTF-8 length.
  - Verify C1–C10, including precedence and fallback. C5 and C6 catch the exclusive threshold and code-unit length. C4 catches compressed terminal output in large mode. C7–C10 catch case-insensitive `true` and unset values interpreted as off.
- [ ] 1.3 Give the hub the mode from bootstrap and set `perMessageDeflate` from it. Pass `compressFor(...)` explicitly as the second argument of `ws.send` in `sendFrame`, reached by broadcast, plain direct send, ordered hub control after queued terminal output and terminal flush. Preserve the accepted prefix and first-rejected-send behavior.
  - Verify OW2 observes both the explicit flag and wire bits on each route. OW1's RSV1 check detects compression disabled at Bun. The backpressure regressions cover the rejection paths.
- [ ] 1.4 Update current compression guidance in `AGENTS.md`, the README's environment variables, and architecture docs that describe either setting name.
  - Verify: that grep shows no "opt-in" wording left.

## 2. Subscription scope and closed rows (D2, D3)

- [ ] 2.1 Add `scope`, `closedRows`, and optional full-open `requestId` to `team-workspace-open`. Add `closedRows` to the snapshot and push, optional `requestId` to the direct full snapshot, and the `team-workspace-attention` server message in `src/shared/types.ts`. Add `isClosedTaskStatus` in `src/shared/teamWorkspace.ts` and use it in `filterTeamTaskRows`.
  - Verify: `bun run typecheck`; the existing `filterTeamTaskRows` tests pass unchanged. Mutant caught: a second closed predicate (I1, checked by T1 and S2 together).
- [ ] 2.2 In `WorkspaceConnections`, record each subscription's scope and `closedRows`; project each subscriber's payload from the shared per-team read; compute the diff key over that projection; answer an attention open and its changes with `team-workspace-attention`. Echo a supplied request ID only on its surviving full open's direct snapshot.
  - Verify S1–S13 with the real `WorkspaceConnections` and `WorkspaceRead`. S4 and S7 catch a key over the unprojected read. S11 catches a projection or last-sent key shared across scopes. S9–S10 check fresh reopen replies. Controlled delayed resolve in S12–S13 catches old replies or publishes persisting through close and reopen. Show a pinned OW1 subscriber pair through bootstrap before expansion. Verify the direct echo through that entry point and the ID-free subsequent push and attention paths.
- [ ] 2.3 Client: `useBackgroundTeamSnapshot` sends `scope: 'attention'`; `teamWorkspaceDataStore` keeps per-view `attention`, written by both message kinds through the existing toast reconciliation; `ModeSwitch` reads it; the protocol router handles `team-workspace-attention`.
  - Verify M1–M6, including the unchanged baseline across scopes, replays without duplicate toasts, and the pending-open controls for old tagged snapshots, untagged modern snapshots, pushes, attention messages, matching replies and legacy replies.
- [ ] 2.4 `TeamWorkspaceView` uses a fresh ID per foreground full open, asks for `closedRows: true` exactly in Tasks and reopens on entering or leaving it. Gate task rows and initial lookups on the matching full reply when returning to Team. Accept the legacy direct full reply only if both fields are absent. Give Tasks only a closed-inclusive model, keep ID lookup and wait for row-only filters when it is pending. Exclude closed palette results outside Tasks even during a transition.
  - Verify K1–K4 and T1–T3 as component tests, and OW3 through `App` over a fake socket. T3 exercises all row-only filters. OW3 catches the old opens and an already-sent same-scope snapshot satisfying the wrong pending open. Run the affected browser workflows in disposable fixtures.

## 3. Directory and referenced sessions (D4)

- [ ] 3.1 Move `sessionReferences` to `src/shared/sessionReferences.ts` and skip keys named `directory`. Share the workspace input of projected task rows, attention items and members with Today and Agents. Preserve on-click summary navigation.
  - Verify R1–R4, including an unloaded summary-only link and a group ID that add no eager requests. The link still opens on click.
- [ ] 3.2 In `WorkspaceRead`, scope the directory with the same workspace reference input after the task row projection.
  - Verify D1–D7 and Z1. D3–D4 catch looking up the directory before filtering tasks. D7 catches inclusion of the summary or role IDs. Z1 bounds the attention message at 8 KiB and the directory to named entries.

## 4. Close-out

- [ ] 4.1 Update the Team page bullet in `docs/architecture/` (the workspace subscription scope, closed rows, the directory scope) and the `AGENTS.md` mention of compression.
  - Verify: `grep -rn "team-workspace-open" docs/architecture/` names `scope` and `closedRows`.
- [ ] 4.2 Record the overlap with the held `fast-chat-switching` for Lead, as proposal.md lists it: its RENAMED and MODIFIED compression requirement, its D3, its tasks 4.1–4.3 and the compression half of 1.1. Edit no artifact of that change.
  - Verify: `openspec validate --all --strict` on this branch fails exactly the items it fails on a master export, recorded as the baseline.
- [ ] 4.3 Run `bun run check` on the clean committed tree, and map each oracle ID (C1–C10, S1–S13, D1–D7, R1–R4, M1–M6, K1–K4, T1–T3, Z1, OW1–OW3) to its test title and killed mutant in the result.
- [ ] 4.4 After deploy, run the throttled Playwright probe (Pixel 7, 1 s latency, 250 kB/s) against the live server in Sessions mode after Team was shown, and on Team Today. Report bytes per message type beside the proposal's table (V4).
  - Verify: the journal shows no `team-workspace-snapshot` in Sessions mode, no rows request for an unnamed archived chat, and compressed sizes for messages of 16 KiB or more.
