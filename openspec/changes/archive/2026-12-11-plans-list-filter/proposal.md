# Proposal

## Why

The Plans list shows every plan the team has ever had, in the order the server
sends them. Completed and cancelled plans pile up and push the plans that need
attention (Draft, Ready, In progress) down the list, and the list has no way to
find a plan by name.

## What Changes

- The Plans list hides closed plans (displayed state **Completed** or
  **Cancelled**) by default and lists only open ones (Draft, Ready, In
  progress).
- A **Show closed plans** toggle above the list shows every plan. Its label
  carries the number of closed plans it would reveal.
- A search input above the list narrows the listed plans by a case-insensitive
  match of the trimmed query against the plan's title or id. The search runs
  in the client over the list snapshot the view already holds; the server and
  the wire protocol are unchanged.
- The toggle and the search are kept per team in the Team page's per-tab view
  state (memory only), so leaving the list for a plan's detail and coming back,
  switching areas, or reconnecting keeps them.
- Empty results say why: no open plans while closed ones are hidden, or no plan
  matching the search. The existing "No plans yet" text stays for a team with
  no plans at all.
- Opening a closed plan directly (URL, attention link, Today) is unaffected:
  the filter applies to the list only, never to the detail.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `plans`: adds a requirement for the Plans list's default filtering of closed
  plans, the show-all toggle, and the client-side search.

## Impact

- Client only: `src/client/components/team/TeamPlansView.tsx` (the list), a
  small pure filter module beside it, and the `plans` slot of
  `src/client/stores/teamWorkspaceStore.ts` (already defined; this change uses
  its `search` and `filters`).
- Tests: unit tests for the filter and the list UI
  (`src/client/__tests__/teamPlansView.test.tsx` or a new file); e2e specs
  that open a plan from the list keep working because they open open plans.
- Docs: the Plans view bullet in `docs/architecture/plans.md`.
- No server, protocol, database, or agent-tool change. The rail's open-plan
  count is unchanged.
