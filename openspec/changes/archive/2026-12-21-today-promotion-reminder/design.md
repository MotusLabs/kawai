# Design

## Context

Read at origin/master 8a2bc877.

- plan-completes-on-promotion (archived 2026-12-17) derives one reading per
  plan, `PlanStore.delivery(planId)`, and `planStore.summary` passes it to
  `planDisplayState` (`src/shared/plans.ts:345-357`), so a `PlanSummary`'s
  `state` is `'awaiting-promotion'` for an open plan with an approved revision
  whose last execution ran the current revision on an integration branch,
  completed, and left a landed candidate unpromoted (its table T4). Its X1
  excluded any Today, attention or rail item for that state.
- `promotedThrough` counts merged Kawai promotions only, so a cancelled or
  failed promotion leaves the plan awaiting promotion; a running promotion does
  too (the archive rejected `somethingToPromote` as the reading because it is
  false while a promotion runs).
- The debt spans every integration branch of the plan:
  `src/server/plans/execution/planDelivery.ts:29-39` passes `unpromoted` as
  true while any branch holds a landed increment above its promoted `seq`
  (`branchUnpromoted`). Archive row C4 keeps a plan open and Awaiting
  promotion when a merged promotion leaves landed work on another branch, and
  row C3a leaves a delivered plan open (In progress) when its completion
  replays.
- Today already holds the plan list subscription
  (`today/TodayView.tsx:86-93`: `useTeamPlanStore.open(teamKey)` and
  `team-plans-open`) and renders "Plans in flight" from `state ===
  'in-progress'` (`:138-157`). The phone layout (`today/PhoneToday.tsx`)
  receives the same `plans`.
- The server re-sends the whole list (`team-plans-snapshot`) to every list
  subscriber of the team on every committed plan write, execution write, and
  candidate, promotion or promotion-effect write
  (`src/server/chat/ChatSessionManager.ts:1493-1504`,
  `src/server/plans/planConnections.ts:60-78`). Every transition that changes
  the derived state therefore reaches Today without a new push.
- Attention (`src/server/team/planAttention.ts:281-300`) raises
  `plan-promotion` (**Promote again**) for a plan's newest failed promotion
  from its own attention facts, suppressed while a correction task is open,
  expanding on Today to the plan's execution section
  (`today/todayControlKind.ts:26`). It does not read the plan list.
- The Promote control is `PlanPromoteDialog`'s opener **Promote to
  <target>…** (`data-testid="plan-promote-open"`), rendered by
  `PlanIntegrationPanel` per branch while `somethingToPromote(view)` holds and
  no execution of the plan runs (`PlanIntegrationPanel.tsx:58-61`).
  `somethingToPromote` is false for a branch whose promotion is running
  (`src/shared/planIntegration.ts:193-196`). The opener is disabled while
  disconnected or while any `promote` request of the team's plan view waits
  (`PlanPromoteDialog.tsx:25-27`, `:85`).
- Plans view reveals: `useTeamPlanStore.requestReveal(teamKey, planId,
  anchor)` sets a one-shot target that `TeamPlansView` consumes; a child marked
  `revealed` scrolls and focuses itself, and when `revealTargetRendered` says
  the target is not rendered, focus goes to the plan title
  (`TeamPlansView.tsx:237-263`, `:329-344`). Anchors today are
  `plan-change-<change>` and `decision-card-<id>`. The reveal follows the team
  on a key move (`teamPlanStore.ts:222-237`).
- Active changes: none touches Today, the plan list or the Plans reveal.

## Goals / Non-Goals

**Goals:**

- Today names every plan of the shown team that awaits promotion, with one
  action that lands the owner on its Promote control.
- The list appears and leaves exactly when the displayed state does.

**Non-Goals:**

- No attention kind, toast, rail count or morning summary bucket.
- No server, protocol or plan-state change.
- No promotion from Today itself: Promote opens the existing dialog's place.

## Decisions

### D1 — The data is the plan list Today already reads

The section lists `plans.filter(plan => plan.state === 'awaiting-promotion')`
from the shown team's plan view, in the list's order. The state is the
server's single derivation, so Today, the Plans list, the detail header and
the Complete reason rule never disagree. No new subscription is opened.

*Alternative rejected:* a server attention kind (`plan-promotion-owed`). It
would toast once per plan, count on the rail and in Needs you, and sit beside
the failed-promotion item for one plan. An owed promotion is a timing choice
the owner makes, not a blocker, and the owner asked for a list of plans with a
link. The plan-attention facts would also need the delivery reader, which the
list already carries.

### D2 — When it shows

- Rendered only when the plan list has loaded and holds at least one such
  plan; otherwise absent (Plans in flight keeps its loading line).
- Desktop: a section titled **Awaiting promotion** (`data-testid=
  "today-awaiting-promotion"`) placed before "Plans in flight" in the same
  grid. Phone: the same rows in a section after the attention lists.
- Each row: the plan title and a **Promote** button
  (`data-testid="today-promote"`), with an accessible name naming the plan.
- Disconnected: the last list stays shown and Promote still navigates; the
  Plans area handles its own disconnected state.

### D3 — The link target

**Promote** calls `requestReveal(teamKey, planId, 'plan-promote')` and
navigates to `{ teamKey, tab: 'plans', id: planId }` (one history entry, like
every Today link). The Plans view gains the anchor `plan-promote`, whose target
is the first *enabled* Promote opener:

- One predicate decides whether a branch's opener is enabled, shared by
  `PlanPromoteDialog` and the reveal (no second derivation), in a new
  `src/client/components/team/promoteOpener.ts`:
  `promoteOpenerEnabled(view, { connected, promoteBusy, executionRunning })`
  is `somethingToPromote(view) && !executionRunning && connected &&
  !promoteBusy`, where `promoteBusy` is the plan view's pending `promote`
  request, as the dialog reads it today.
- `revealTargetRendered('plan-promote', detail, state)` is true when some
  integration view of the detail satisfies the predicate. `TeamPlansView`
  passes the connection and the plan store's pending state.
- `PlanIntegrationPanel` takes `revealAnchor` (passed by
  `PlanExecutionSection`) and marks only the first branch, in the panel's
  order, whose opener is enabled; that opener scrolls into view within its
  container and takes focus, once per reveal.
- When no opener is enabled (disconnected with a cached detail, a promote
  request waiting, every owed branch's promotion running, integration views
  not loaded), the existing fallback focuses the plan title. Being connected
  with no request waiting does not by itself enable an opener: a running
  promotion makes `somethingToPromote` false (`planIntegration.ts:193-195`).
- **Detail not loaded (finding F11).** Today lists plans from the plan list,
  and the detail of a plan never opened may not be cached
  (`teamPlanStore.ts:241-249` drops another plan's detail on select). Base
  then renders only "Loading plan…", focuses nothing and keeps the reveal
  pending until the detail loads (`TeamPlansView.tsx:230-267`). The loading
  state therefore renders the plan's title from its `PlanSummary` in the
  list, as the same `plan-title` heading (`tabIndex=-1`) above "Loading
  plan…", and the title-focus effect focuses it on entry. The reveal stays
  pending, because it is consumed only once the detail loads, as at base.
  When the detail arrives, the reveal applies: focus moves to the first
  enabled opener, or stays on the title when none is enabled. The heading
  keeps one element across the loading and loaded states, so focus never
  drops to the body. With no summary for the plan (not in the list), the
  loading state stays as at base.

### D4 — When it leaves

The row leaves on the first list snapshot whose `state` for the plan is not
`'awaiting-promotion'`; nothing on the client remembers it. Table L below maps
each lifecycle event to its observable result.

## Acceptance oracles

### L — appearance and departure

Rows assert the rendered section given the plan list frame the event produces;
the `state` column is the server's derivation (`planDelivery` over every
branch). L4 asserts the reminder only: the failed-promotion attention item
comes from separate facts and is not part of this oracle. Rows L5a, L5b and
L4's wording come from finding F8.

| Id | Plan and event | Plan list `state` | Today |
|---|---|---|---|
| L1 | integration plan, last change landed, unpromoted | `awaiting-promotion` | listed with Promote |
| L2 | L1, then a promotion starts and runs | `awaiting-promotion` | still listed |
| L3 | L2, then the promotion is cancelled | `awaiting-promotion` | still listed |
| L4 | L2, then the promotion fails | `awaiting-promotion` | still listed (the reminder only) |
| L5a | L2, the promotion merges and no branch of the plan holds unpromoted landed work (archive C3) | `completed` | not listed |
| L5b | two branches B1 and B2 owe promotion; B1's promotion merges, B2 still owes (archive C4, T4) | `awaiting-promotion` | still listed |
| L6 | L2, the merge leaves the plan open and delivered (archive C3a) | `in-progress` | not listed; shown under Plans in flight |
| L7 | L1, then the owner completes with a reason or cancels | `completed` / `cancelled` | not listed |
| L8 | L1, then the owner approves a newer revision | `in-progress` | not listed; shown under Plans in flight |
| L9 | a `direct` plan | never `awaiting-promotion` | never listed |
| L10 | no plan awaits promotion | — | section absent |
| L11 | plan list not loaded (`plans` null) | — | section absent |
| L12 | two plans awaiting promotion | both | both listed in list order |
| L13 | team A has one, team B none; Today switches from A to B | — | section absent; A's plan not listed |
| L14 | L1 | — | no attention item, toast or rail count added |

### R — the Promote link

Rows R6–R9 come from finding F7 and rows R10–R13 from finding F11.

| Id | Detail when the Plans view consumes the reveal | Focused element |
|---|---|---|
| R1 | one branch with something to promote; connected; no promote request waiting; no running execution | that branch's Promote to <target>… opener |
| R2 | two branches, both with something to promote | the first branch's opener (panel order) |
| R3 | the only owed branch has a running promotion (no opener rendered) | the plan title |
| R4 | integration views absent from the detail | the plan title |
| R5 | the reveal was consumed, then the detail re-renders | focus unchanged (one-shot) |
| R6 | as R1, but disconnected with the detail cached | the plan title |
| R7 | as R1, but a `promote` request of the plan view waits | the plan title |
| R8 | two branches: the first's promotion runs, the second has something to promote | the second branch's opener |
| R9 | two branches: the first has nothing to promote, the second has | the second branch's opener |
| R10 (F11) | none: the plan was never opened, the list was loaded, then the connection dropped before Promote | the plan title from the list summary, above "Loading plan…"; the reveal still pending |
| R11 (F11) | R10, then the connection returns and the detail loads with one branch that has something to promote | that branch's opener (the reveal applies once) |
| R12 (F11) | R10, then the detail loads with the only owed branch's promotion running | the plan title (the same element; focus not on the body) |
| R13 (F11) | none (never opened), connected; the detail loads as in R1 | the title while loading, then the R1 opener |

Unreachable: an awaiting-promotion plan with a running execution (the state
requires the last execution completed; Start then makes it In progress).

### Production wiring

- W1: L1, L5a, L5b and L13 run against the mounted `TodayView` fed through the
  protocol router's `team-plans-snapshot` handling, not a store call.
- W2: R1, R6, R7, R10 and R11 run by clicking Today's mounted Promote button, then rendering the
  mounted `TeamPlansView` at the location it navigated to, asserting
  `document.activeElement`; `PlanExecutionSection` passes the reveal anchor to
  `PlanIntegrationPanel`.
- W3: `tests/e2e/plan-integration.spec.ts` asserts, after the landing, that
  Today lists the plan under Awaiting promotion, that Promote opens the plan
  with the Promote to <target>… opener focused, and, after the promotion
  merges, that the section is gone. It runs with the fixture webServer in a
  disposable checkout and database on a spare port, never against a live
  server.

## Risks / Trade-offs

- [A plan can sit awaiting promotion for a long time] → The section stays as
  long as the work is owed, by design; it raises no toast, so it never nags.
- [A failed promotion shows twice on Today] → The Needs you item asks to
  Promote again; the section reminds that the work is owed. They answer
  different questions and both lead to the same control.
- [A running promotion still reads as owed] → True by the derivation: the work
  is not on the default branch yet. Promote then focuses another branch's
  enabled opener, else the title, and the plan's promotion row shows its
  progress.

## Migration Plan

Client only; no stored data. Rollback is reverting the commit.

## Implementation contract
### Acceptance
- A1: Today shows an Awaiting promotion section (`today-awaiting-promotion`) listing, in plan list order, every plan of the shown team whose PlanSummary state is awaiting-promotion, each with a Promote button (`today-promote`) whose accessible name names the plan (L1, L12).
- A2: The section is absent while the plan list is not loaded or holds no such plan, and a plan leaves on the first list snapshot whose state for it is anything else; it stays through a running, cancelled or failed promotion and through a merged promotion that leaves another branch owing (table L, L2–L11, L5a, L5b).
- A3: Switching Today to another team lists only that team's plans awaiting promotion (L13).
- A4: Promote requests the plans store reveal `plan-promote` for the plan and navigates to the plan in the Plans area; the Plans view focuses the first enabled Promote to <target>… opener, judged by the one predicate PlanPromoteDialog also uses (something to promote, no running execution, connected, no promote request waiting), else the plan title; while the detail is not loaded, the loading state shows the plan's title from the list summary and focuses it, and the reveal applies once the detail loads (table R, R1–R13).
- A5: The phone layout of Today shows the same rows and Promote action.
- A6: No attention item, toast, rail count, server message or plan-state change is added (L14).
### Invariants
- I1: Today never lists a plan whose current PlanSummary state is not awaiting-promotion, nor a plan of another team.
- I2: The reveal stays one-shot: a consumed plan-promote reveal moves focus at most once.
- I3: A plan-promote reveal never leaves focus on a disabled or absent element: it lands on an enabled opener or the plan title.
### Scope
- `src/client/components/team/today/TodayView.tsx`
- `src/client/components/team/today/PhoneToday.tsx`
- `src/client/components/team/today/PromotionReminder.tsx`
- `src/client/components/team/TeamPlansView.tsx`
- `src/client/components/team/PlanExecutionSection.tsx`
- `src/client/components/team/PlanIntegrationPanel.tsx`
- `src/client/components/team/PlanPromoteDialog.tsx`
- `src/client/components/team/promoteOpener.ts`
- `src/client/__tests__/**`
- `tests/e2e/plan-integration.spec.ts`
- `docs/architecture/team-page.md`
### Verification
- V1: `src/client/__tests__/todayPromotionReminder.test.tsx` runs table L as a table against the mounted TodayView fed through the router (W1), covering A1–A3, A6 and I1.
- V2: `src/client/__tests__/teamPlansView.test.tsx` runs table R (R1–R13) as a table through the mounted TeamPlansView with the real reveal (W2), asserting document.activeElement and that it is not disabled, covering A4, I2 and I3.
- V3: `src/client/__tests__/phoneToday.test.tsx` covers A5.
- V4: `tests/e2e/plan-integration.spec.ts` covers W3 in a real browser after `bun run build`, in a disposable checkout on a spare port.
- V5: `bun run check` passes on the clean committed tree, and `openspec validate today-promotion-reminder --strict` passes.
### Excluded
- X1: No attention kind, toast, rail count or morning summary bucket for an owed promotion.
- X2: No promotion command on Today; Promote only navigates to the existing dialog.
- X3: No server or protocol change.
