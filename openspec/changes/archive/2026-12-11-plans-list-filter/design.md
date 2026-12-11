# Design

## Context

`TeamPlansView` renders `PlanList` over `view.plans` (`PlanSummary[]` from
`team-plans-snapshot`, every plan of the team, each with a derived `state`:
`draft`, `ready`, `in-progress`, `completed`, `cancelled`). The list unmounts
while a plan's detail is shown, so component state would reset on every
**← All plans**. `teamWorkspaceStore` already defines a `plans` slot with
`search: string` and `filters: Record<string, string | boolean>` per team key
(memory only, surviving area switches, chat visits, and reconnects) — the
same mechanism the Tasks area uses for its search and layout.

## Goals / Non-Goals

**Goals:**
- Hide closed plans by default, a toggle to show them, and a search, all
  derived in the client from the snapshot the view already holds.

**Non-Goals:**
- No server-side filtering or paging, no protocol change, no persistence
  beyond the browser tab, no sorting change.
- No search over plan content (goal, change names): `PlanSummary` carries no
  content, and adding it to the snapshot is out of scope.
- The rail's open-plan count and the task form's plan pickers are unchanged.

## Decisions

### D1. Closed means `completed` or `cancelled`

The human chose to hide both closed states, not only Completed. "Closed" is
the displayed state, which follows the stored lifecycle, so a reopened plan
reappears with the next snapshot.

### D2. One pure filter function

`filterPlanList(plans, { showClosed, query })` in
`src/client/components/team/planListFilter.ts` returns
`{ listed, closedCount }`:
- `closedCount`: closed plans in the whole snapshot (the toggle label's
  number, independent of the query, so the label does not jump while typing).
- `listed`: plans in input order that pass the state filter and the query.
- The query is `query.trim().toLowerCase()`; empty matches all; otherwise a
  plan matches when `title.toLowerCase()` or `id.toLowerCase()` contains it.

Alternative: filter inline in `PlanList`. Rejected: a pure function gets a
table-driven test without rendering.

### D3. State lives in the `plans` slot of `teamWorkspaceStore`

`search` holds the query (`setSearch(teamKey, 'plans', …)`) and
`filters.showClosed` the toggle (`setFilters(teamKey, 'plans',
{ showClosed: true | undefined })`; off drops the key, so the default is the
absent key). Alternative: new fields on `teamPlanStore`'s `PlanView`.
Rejected: that store mirrors server state and resets per subscription; view
preferences belong in the workspace store by the team-workspace rule.

### D4. Controls and empty states

Above the list, only when `plans.length > 0`: a search input labelled
**Search plans** (`data-testid="plans-search"`) and a checkbox
**Show closed plans (N)** (`data-testid="plans-show-closed"`), N =
`closedCount`; the checkbox renders even when N is 0 (disabled then) so the
layout does not shift. Neither control is disabled while disconnected: they
read local data and send nothing. Messages (`data-testid="plans-filter-empty"`)
when `listed` is empty — see table T rows.

### Acceptance oracles

Table T — list outcome (`*` = don't care). Plans in the snapshot are
described by how many are open (O) and closed (C); "match" counts plans the
query matches among those the toggle admits.

| id | O+C | showClosed | query | match | listed | message |
|----|-----|-----------|-------|-------|--------|---------|
| T1 | 0 | * | * | * | none | existing `plans-empty` "No plans yet…"; no controls |
| T2 | >0 | false | empty | * | the O open plans | none if O>0; if O=0: "No open plans. Show closed plans to see N." |
| T3 | >0 | true | empty | * | all plans, input order | none |
| T4 | >0 | * | non-empty | ≥1 | matching admitted plans, input order | none |
| T5 | >0 | * | non-empty | 0 | none | "No plans match “<trimmed query>”." |

Unreachable: T3 with an empty list (O+C>0 and every plan admitted).

Property P1 (filter algebra), over 200 generated snapshots (seed 1210, 0–12
plans, states drawn uniformly from the five, titles and ids from a small
alphabet with mixed case and spaces; queries from substrings of titles/ids
with random case and padding, plus random strings), driven by a mulberry32
generator (as in `src/server/__tests__/helpers/digestHarness.ts`) looped to
`propertyCases(200)`, no new dependency:
- `listed` is a subsequence of the input (order kept);
- with `showClosed` false, no listed plan is closed;
- `listed(showClosed=false) ⊆ listed(showClosed=true)` for the same query;
- the listed set equals the set of admitted plans whose title or id contains
  the normalized query, and an empty or whitespace query lists every admitted
  plan;
- `closedCount` equals the number of closed plans and does not depend on the
  query or the toggle.

## Risks / Trade-offs

- [A human looks for a just-completed plan and does not see it] → the toggle
  label shows the hidden count, and the empty-state text names the toggle.
- [Large lists re-filter on each keystroke] → plan counts are small (tens);
  the filter is linear and memoized on `(plans, showClosed, query)`.

## Implementation contract

### Acceptance

- A1. With the toggle off, the Plans list renders only plans whose state is
  `draft`, `ready`, or `in-progress`, in snapshot order.
- A2. With the toggle on, the list renders every plan in snapshot order.
- A3. The toggle label is `Show closed plans (N)` with N the number of closed
  plans in the snapshot, independent of the search.
- A4. The search narrows the list to plans whose title or id contains the
  trimmed query case-insensitively; an empty or whitespace-only query
  narrows nothing.
- A5. Table T rows T1–T5 hold, each with its message text.
- A6. The toggle and the query are stored in `teamWorkspaceStore`'s `plans`
  slot per team key, survive opening a plan and returning with
  **← All plans**, and are never sent to the server.
- A7. A closed plan named by the URL or a reveal opens its detail regardless
  of the toggle.
- A8. `docs/architecture/plans.md`'s Plans view bullet describes the default
  filter, the toggle, and the search.

### Invariants

- I1. The filter sends no WebSocket message and changes no store but
  `teamWorkspaceStore`.
- I2. P1 holds.
- I3. The detail pane, the rail count, and the task-form plan pickers render
  the same as before for the same inputs.

### Scope

- `src/client/components/team/TeamPlansView.tsx`
- `src/client/components/team/planListFilter.ts`
- `src/client/__tests__/teamPlansView.test.tsx`
- `src/client/__tests__/planListFilter.test.ts`
- `src/client/__tests__/planViewFixtures.ts`
- `tests/e2e/chat-plans.spec.ts`
- `docs/architecture/plans.md`
- `openspec/changes/plans-list-filter/**`

### Verification

- V1. `planListFilter.test.ts` runs table T (T1–T5 at the function level:
  listed and counts) verbatim as a table-driven test; it must kill mutants
  M1 (treat `cancelled` as open) and M2 (drop `.trim()`).
- V2. `planListFilter.test.ts` runs P1 under `propertyCases`; it must kill
  M3 (match title only, not id) and M4 (`closedCount` counted after the
  query).
- V3. `teamPlansView.test.tsx` renders the list for the spec scenarios
  (each annotated `// @covers: plans › …`), including the empty-state
  messages of T2 and T5 and the toggle surviving select → back (A6); it must
  kill M5 (toggle held in component state).
- V4. `teamPlansView.test.tsx` asserts a URL-selected Completed plan opens its
  detail with the toggle off (A7) and that toggling and typing send no
  message (I1).
- V5. `chat-plans.spec.ts`, after completing Wave C, returns to the list and
  sees it hidden, then turns on **Show closed plans** and sees it listed;
  `bun run build` precedes the e2e run.
- V6. `bun run check` passes on the committed tree.

### Excluded

- X1. Server-side filtering, paging, or any protocol, schema, or agent-tool
  change.
- X2. Searching plan content (goal, changes, roles).
- X3. Persisting the toggle or query beyond the browser tab.
- X4. Changing list order or the rail's open-plan count.
