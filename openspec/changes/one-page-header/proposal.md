# Proposal

## Why

Sessions and Team mode each had their own header. On desktop, Sessions showed the shared top bar (the mode switch and Back to Team) and, below it at the top of the session list, a second navigator header with the context heading, New session, Settings, the update chip and the Tailscale address. Team showed the top bar with the heading, team switcher and ⌘K, but no Settings and no update chip. On phones, Team replaced the top bar with its own compact header, which had no mode switch and put Sessions inside its areas menu. The same controls sat in different places in each mode, and the page spent two rows on chrome in Sessions.

PR #581 (head 5ad10727) gives both modes one page header, on desktop and on phone. This change records that behaviour in the specs and reconciles the main-spec text it contradicts.

## What Changes

- **One page header in both modes.** Its order is: the Sessions | Team switch, the context heading (with the `Kawai v<version>` tooltip), the mode's context control, then on the right the mode's actions, the update chip, Settings, the Tailscale address and the connection state. Sessions fills the slots with Back to Team and New session. Team fills them with the team switcher and the ⌘K palette button.
- **The session navigator has no header of its own.** Its heading, New session, Settings, update chip and Tailscale address move into the page header. The session list starts with its filter row.
- **Team gains Settings and the update chip** on desktop.
- **Phones (below 768 px) show the same header in a compact form.** It is a whole 48 px tall, and its mode switch has 44 px targets. Settings and the Tailscale address are hidden. The update chip shows only its icon, and its accessible name names the target version. In Sessions, New session stays in the terminal pane's own header (a terminal or no selection); a selected chat's pane has none, as before. In Team, the More areas menu sits in the actions slot and no longer has a Sessions entry, because the mode switch replaces it. Team's separate phone header is removed.
- **The team switcher shrinks on phones (fix beyond #581's diff, approved by the Lead).** #581's compact bar adds the mode switch and the update chip to Team's phone header, and the switcher's `select` kept its intrinsic width, so a long team name drew it over the More areas button and the update chip. It now shrinks and truncates like the heading, and no two header controls overlap.
- **Whole-pixel chrome (fix beyond #581's diff, in its stated intent).** Removing the navigator header left the session list's filter row (`h-10`, 32.5 px at the 13 px root size) as the only half-pixel element above the navigator, so the desktop chrome became fractional (101.5 px at 900×600). The filter row and the terminal pane's desktop header beside it become a whole 32 px, as TopBar's header comment intends for page chrome. Each loses half a pixel.
- `tests/e2e/context-heading.spec.ts` measures the page header and the session navigator separately, and names them so.

## Capabilities

### New Capabilities
None.

### Modified Capabilities
- `workspace-navigation`: "The navigator heading shows the context name" is removed and replaced by the added "The page heading shows the context name". The heading now lives in the page header in both modes. It is replaced rather than modified because its scenario "A long name keeps the navigator width" no longer fits and a modified requirement cannot drop a scenario: "A long name truncates in the page header" takes its place, and "Leaving a Team page shows the chat's heading" names the page header's heading. The other three scenarios carry over unchanged.
- `team-workspace`: "Team mode has its own shell" now names the shared page header and drops "session header", which meant the removed navigator header. Two requirements are added: "Sessions and Team share one page header" and "Phones show the compact page header".
- `app-updates`: "Update availability appears as a persistent header chip" now states that the chip is in the page header in both modes, and is icon-only on phones with an accessible name.

### Main-spec text checked
Searched `openspec/specs/` for "navigator heading", "navigator header", "session header", "top bar", "compact header", "phone header", "header chip", "More areas", "Settings", "Tailscale", "New session", "Kawai v", "phone", "768" and "44 px".
- Reconciled here: `workspace-navigation` "The navigator heading shows the context name" (all five scenarios), `team-workspace` "Team mode has its own shell" (requirement text and "Team mode hides the session navigator"), and `app-updates` "Update availability appears as a persistent header chip".
- Checked and still true: `team-workspace` "The workspace supports one-handed list and detail navigation" › "A narrow viewport shows the phone layout" (bottom bar and phone inbox, unchanged). `team-workspace` "Opening a chat from Team offers a way back" (Back to Team now sits in the page header, and the requirement does not say where). `team-workspace` "The mode switch shows where the human is needed" (the switch is unchanged). `workspace-navigation` "Search results fit a narrow navigator" (the list's own width). The `chat-header` requirements concern the chat pane's own header, which this change leaves alone. `chat-sessions`' "session header details" means that chat header too. The `mobile-viewport` requirements (the 768 px boundary of the iOS rules) are unchanged.
- The active changes `extract-agent-runtime` and `fast-chat-switching` touch none of these capabilities.

## Impact

- Client: `src/client/components/team/shell/TopBar.tsx` (the page header), `TeamAreaMenu.tsx` (from `CompactHeader.tsx`), `ModeSwitch.tsx` (compact targets), `src/client/components/shell/SessionsShell.tsx`, `TeamShell.tsx`, `src/client/App.tsx`, `src/client/styles/index.css` (`--shell-top-bar-height: 48px` below 768 px). `src/client/components/Header.tsx` and `CompactHeader.tsx` are removed. The whole-pixel fix touches `SessionList.tsx` and `Terminal.tsx`, and the switcher fix `TeamSwitcher.tsx`.
- Tests: client unit tests (`topBar.test.tsx` replaces `header.test.tsx`), `tests/e2e/context-heading.spec.ts`, and a new `tests/e2e/page-header.spec.ts`.
- No server, protocol, storage or manifest change.
