# Proposal

## Why

Since plan-completes-on-promotion (archived 2026-12-17), an integration plan
whose work has landed on its integration branch stays open and shows
**Awaiting promotion** until a promotion carries that work to the default
branch. That change excluded, as X1, any Today item reminding the owner that a
promotion is owed, so such a plan appears nowhere on Today: "Plans in flight"
lists In progress plans only. The owner wants the reminder (decision 6 on
parent task task-f8f47477): Today lists the plans awaiting promotion, each
with a link to Promote.

## What Changes

- Today gains an **Awaiting promotion** section, shown while the team has at
  least one open plan in that state. It lists each plan by title with a
  **Promote** button.
- **Promote** opens the plan in the Plans area and focuses its first enabled
  **Promote to <target>…** control in the Integration panel, through the plans
  store's existing one-shot reveal. When no such control is enabled (offline,
  a promote request waiting, every owed branch's promotion running), focus
  falls back to the plan title, as for every reveal. While a plan's detail
  is not loaded (never opened, perhaps offline), the loading state shows the
  title from the plan list and focuses it; the reveal applies once the detail
  loads.
- The rows come from the plan list Today already subscribes to; a plan leaves
  when its displayed state stops being Awaiting promotion (nothing landed left
  unpromoted on any branch, closed, or a newer approved revision), and stays
  through a running, cancelled or failed promotion and through a promotion of
  one branch while another still owes. Only the shown team's plans appear.
- The phone layout of Today shows the same section.
- No attention item, toast, rail count or server change.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `team-workspace`: one ADDED requirement, Today's reminder of plans awaiting
  promotion.

## Impact

- Client: `src/client/components/team/today/TodayView.tsx`,
  `today/PhoneToday.tsx`, a new `today/PromotionReminder.tsx`,
  `TeamPlansView.tsx` (the reveal target), and `PlanIntegrationPanel.tsx` with
  `PlanPromoteDialog.tsx` (focusing the revealed Promote control), and a new
  `promoteOpener.ts` (the one enabled-opener predicate both use).
- Tests: Today, phone Today and Plans view unit tests, and the browser spec
  `tests/e2e/plan-integration.spec.ts`.
- Docs: the Today bullet in `docs/architecture/team-page.md`.
- No server, protocol, schema or dependency change.
