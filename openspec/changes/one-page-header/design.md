# Design

## Context

PR #581 (head 5ad10727) replaced the two headers of Sessions mode and the separate phone header of Team mode with one page header, `TopBar`, which `App` builds once per mode. Each shell fills two slots of `TopBarSlots`: `start`, after the heading, and `end`, before the controls both modes share. The PR left two things undone: the spec wording, and `tests/e2e/context-heading.spec.ts`, which still measured the first `header` on the page and called it the navigator. Its CI e2e job also failed in `tests/e2e/workspace-panes.spec.ts`, because the desktop chrome above the session navigator became a fractional pixel count. This change records the header as #581 built it, fixes that chrome at its source, and brings the tests in line.

## Goals / Non-Goals

Goals:
- The main specs state where every header control sits, in both modes, on desktop and on phone.
- Page chrome above the session navigator is a whole number of pixels again.
- Every ADDED or MODIFIED scenario has a test that checks its THEN.

Non-Goals:
- No change to the header's behaviour beyond #581, apart from D3's half-pixel heights and D2's shrinking team switcher.
- No change to the chat pane's own header (`chat-header`) or to the Team rail, bottom bar and phone inbox.
- No server, protocol or storage change.

## Decisions

### D1 — One header, two slots

`TopBar` lays out `[Sessions | Team] [heading] [start] … [end] [update chip] [Settings] [Tailscale] [connection]`. The heading is the context name (chat-context-name D3) with `Kawai v<version>` as its tooltip. It truncates on one line (`min-w-0 max-w-[20rem] shrink truncate`), and the right side does not shrink, so a long name never pushes the shared controls out of the bar.

| Mode | `start` | `end`, desktop | `end`, below 768 px |
|---|---|---|---|
| Sessions | Back to Team, while `returnTo` is set and the pane is not a chat | New session | nothing; the terminal pane's header (a terminal or no selection) keeps its own New session, and a selected chat's pane offers none, as before #581 |
| Team | the team switcher | the ⌘K palette button | the More areas menu (`TeamAreaMenu`) |

The update chip, Settings, the Tailscale address and the connection state are the same in both modes. Team therefore gains Settings and the update chip, which it lacked before #581.

### D2 — The compact bar

Below 768 px (`useIsMobileLayout`) the bar is compact. It is a whole `h-[48px]` tall, and its mode switch buttons are `min-h-[44px]` (team-workspace-redesign N1). Settings and the Tailscale address are not rendered. The connection state keeps its dot, with its text `sr-only`. The update chip is a 44 px icon button whose `aria-label` is `Update available: <base>`. `.sessions-shell` declares `--shell-top-bar-height: 48px` below 768 px, which the iOS terminal overlay subtracts. `TeamAreaMenu` lists Strategy, Agents, Insights and Outbound audit (`MENU_AREAS`). Its Sessions entry is gone, because the compact bar keeps the mode switch.

The compact bar holds more than the old phone header did (the mode switch and the update chip), so a long team name must give way. The heading already truncates (`min-w-0 shrink truncate`). #581 left the team switcher's `select` at its intrinsic width (`max-w-[14rem]` without `min-w-0`), and a name of about 24 characters drew it over the More areas button and the update chip at 390 and 360 px. The select gains `min-w-0` (approved by the Lead on 2026-12-17, task revision r2 A5), so it shrinks and truncates inside its slot, and no two header controls overlap. Hiding the switcher on phones was rejected because it removes a phone function the old header had.

### D3 — Whole-pixel chrome

The app's root font size is 13 px, so Tailwind's `h-10` (2.5rem) is 32.5 px. Before #581 the desktop column above the session navigator held two `h-10` rows: the navigator header and the session list's filter row. Together they were a whole 65 px. #581 removed the navigator header, which left the filter row as the only half-pixel row. At a 900×600 viewport the chrome measured by `workspace-panes.spec.ts` became 101.5 px, and `page.setViewportSize` rejected `chrome + 184` = 285.5 as a non-integer height.

The fix is at the source: the filter row (`SessionList.tsx`) becomes `h-[32px]`. The terminal pane's desktop header (`Terminal.tsx`, `md:h-10`), which sits beside it at the same top, becomes `md:h-[32px]` as well, so the two bottom borders stay on one line. Each row loses half a pixel, and nothing else moves. The test keeps measuring the chrome and still requires an integer, so a future half-pixel row above the navigator fails it again. `tests/e2e/page-header.spec.ts` also measures the filter row at exactly 32 px. No test measures the terminal header's height; it only keeps the two borders on one line.

A test-side `Math.round` was rejected. It would hide the drift the `TopBar` header comment says to avoid, and it would leave the navigator's measured height half a pixel off its target.

### D4 — Tests

- `tests/e2e/context-heading.spec.ts` measures the page header (`top-bar-sessions`) and the session navigator (the session list's `aside`) as two named elements. The navigator keeps its width and the connection state stays inside the page header while a long name truncates.
- A new `tests/e2e/page-header.spec.ts` drives the built client at 1280, 390 and 360 px in both modes. It routes `/api/server-info` to add a Tailscale address and an update target, so the hidden and icon-only rules are checked against values that would otherwise show. It saves one screenshot per mode and width.
- Unit tests (`appTeamMode.test.tsx`, `topBar.test.tsx`, `updateSurface.test.tsx`, `app.test.tsx`) cover the slot order, Back to Team, the More areas entries and the chip's text and accessible name.

## Risks / Trade-offs

- The terminal header's desktop height changes by half a pixel. Its content (28 px buttons) fits either way.
- The update checker could push a real `update-state` during an e2e run and replace the routed target. The spec asserts only that a chip is shown and how it renders, so a real target passes the same checks.

## Implementation contract

### Acceptance
- A1: Both modes render one page header in D1's order. Sessions fills the slots with Back to Team (when `returnTo` is set and the pane is not a chat) and New session; Team fills them with the team switcher and the ⌘K button. The session navigator has no header of its own.
- A2: Below 768 px the header is a whole 48 px tall with mode targets at least 44 px tall. It hides Settings and the Tailscale address and shows the update chip as an icon named `Update available: <base>`. Sessions shows no New session in it. Team's More areas menu lists Strategy, Agents, Insights and Outbound audit and no Sessions. No two header controls overlap at 390 or 360 px, even with a long team name; the team switcher shrinks and truncates.
- A3: The chrome above the session navigator is a whole number of pixels (D3), and `tests/e2e/workspace-panes.spec.ts` passes unchanged.
- A4: `tests/e2e/context-heading.spec.ts` names and measures the page header and the session navigator separately.

### Invariants
- I1: Apart from D3's two half-pixel heights and D2's shrinking team switcher, user-visible behaviour is #581's.
- I2: The chat pane's header, the Team rail, the bottom bar and the phone inbox are unchanged.

### Scope
- `src/client/**`
- `tests/e2e/**`
- `openspec/changes/one-page-header/**`

### Verification
- V1: `bun run check` passes on the committed tree.
- V2: The full Playwright suite, including `tests/e2e/page-header.spec.ts`, passes in a disposable checkout with a built client, the fixture webServer, an empty HOME and a spare port.
- V3: Every ADDED or MODIFIED scenario has a `@covers` annotation above a test that asserts its THEN, and the spec coverage and `@reads` guards pass.

### Excluded
- X1: Server code, manifests, lockfiles and the main specs, which sync at archive.
