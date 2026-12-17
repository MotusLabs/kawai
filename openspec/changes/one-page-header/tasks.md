# Tasks

## 1. The shared page header (PR #581)

- [ ] 1.1 Render one `TopBar` from `App` in both modes, with `TopBarSlots` filled by `SessionsShell` and `TeamShell`, and remove `Header.tsx` and `CompactHeader.tsx` (D1). Verify with `appTeamMode.test.tsx`'s PH tests: the slot order in both modes, Back to Team after the heading, and one heading, New session and Settings on the page.
- [ ] 1.2 Give the bar its compact form below 768 px, and move the areas menu into `TeamAreaMenu` without its Sessions entry (D2). Let the team switcher's select shrink and truncate (`min-w-0`, D2). Verify with `topBar.test.tsx`, `appTeamMode.test.tsx`'s N test and `updateSurface.test.tsx`'s compact chip test, and with `tests/e2e/page-header.spec.ts`'s no-overlap check at 390 and 360 px with a long team name.

## 2. Whole-pixel chrome

- [ ] 2.1 Make the session list's filter row and the terminal pane's desktop header a whole 32 px (D3). Verify with `tests/e2e/workspace-panes.spec.ts` passing unchanged and the 1280 px test of `tests/e2e/page-header.spec.ts` measuring the filter row at 32 px.

## 3. Browser tests

- [ ] 3.1 Make `tests/e2e/context-heading.spec.ts` measure the page header and the session navigator separately, under the scenario that replaces "A long name keeps the navigator width" (D4).
- [ ] 3.2 Add `tests/e2e/page-header.spec.ts`: both modes at 1280, 390 and 360 px with a routed Tailscale address and update target, one screenshot each (D4).

## 4. Checks

- [ ] 4.1 Annotate every ADDED or MODIFIED scenario with `@covers` on a test that asserts its THEN. Keep the annotations of the removed requirement "The navigator heading shows the context name" beside the new ones while the main spec still holds it (the coverage guard requires its archived scenarios); the archive of this change removes them. Run `openspec validate one-page-header --strict`, the real `parseContract` on `design.md`, the bare `readsGuard` and `specCoverageGuard` tests, `bun run check`, and the full Playwright suite in a disposable checkout (V1–V3).
