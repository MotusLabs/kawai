## 1. Slice 1 — the task view merge on a team-key move

- [ ] 1.1 Add `detached` to `TaskView` and grow `commandRequests` values to `{ slot, requestKey, payload }`; update `command()`, `applyResult`, `applyPreviewResult`, `reconnected` and `taskActionPending` per design D3 and D4.
  - Verify: RK15–RK21 and RK23 in `src/client/__tests__/teamTaskRekey.test.ts`. Mutants to kill: `command()` ignoring non-lead entries (RK15, RK17 fail); a success deleting the lead whatever its key (RK21 fails); a mint keeping released entries (RK19 fails).
- [ ] 1.2 Implement the merge in `rekey(from, to, movedShown)` (in `src/client/stores/taskViewMerge.ts` if `teamTaskStore.ts` would pass 500 lines) per D1–D3.
  - Verify: RK1–RK14 in `teamTaskRekey.test.ts`, committed verbatim as the table. Mutants to kill: base's drop of the moved view (RK3, RK5 fail); the presentation always K's (RK7 fails); an empty form replacing a typed one (RK9, RK10 fail); a detached create applying base create rules (RK12 fails).
- [ ] 1.3 Read the Team location before the rewrite in `teamViewMigration.ts` and pass `movedShown` (the Tasks area showed the old key) to the task store's rekey (D2).
  - Verify: W1 in `src/client/__tests__/teamTaskRekeyMounted.test.tsx` through `rekeyTeamViewsForTests` with `TeamTasksView` mounted: rendered buttons and the outbound `team-task-create` and `team-task-publish` `requestKey`. Mutant to kill: reading the location after the rewrite (RK7 through W1 fails).
- [ ] 1.4 Assert routing after the move through the router (D5).
  - Verify: RK22 (W2) through `handleTeamMessage` in `teamTaskRekeyMounted.test.tsx`. Mutant to kill: `routed` skipped for `team-task-result` (RK22 fails).
- [ ] 1.5 Add the properties P1 (seed 0x7a5c) and P2 (seed 0x7a5d) at 200 declared cases through `propertyCases`.
  - Verify: `src/client/__tests__/teamTaskRekeyProperty.test.ts`. Mutants to kill: union replaced by K's `pending` (P1 fails); a detached success clearing the draft (P2 fails).
- [ ] 1.6 Annotate the tests with `@covers` for the scenarios of "A team-key move keeps the task view's waits", and update `docs/architecture/team-page.md` ("Team command feedback") and the task view text in `docs/architecture/tasks.md`.
  - Verify: `scripts/__tests__/specCoverageGuard.test.ts` and `scripts/__tests__/readsGuard.test.ts` pass; V4 regressions pass; `bun run check` passes on the clean committed tree.

## 2. Slice 2 — pending labels in the task detail's child sections

- [ ] 2.1 Add the pending values of design table C to `TaskAction`, pass a `working(value)` reader from `TeamTaskDetail` to the six sections, and render each C row through `PendingButton` with "Working…".
  - Verify: table C × PS1–PS6 as one table in `src/client/__tests__/taskSectionPending.test.tsx` through the mounted `TeamTaskDetail`. Mutants to kill: a section still sending its bare value (PS4 fails for C2, C4, C7); `working` ignoring the record id (PS4 fails); a C row rendered as a plain button (PS1 fails).
- [ ] 2.2 Keep the label across collapse and selection moves, and skip detached requests.
  - Verify: PS7, PS8 and PS10 in `taskSectionPending.test.tsx`. Mutants to kill: the request id held in component state instead of the store's pending value (PS7 fails); a pending value without the task id for C13 (PS8 fails); `taskActionPending` counting detached ids (PS10 fails).
- [ ] 2.3 Disable the Accept confirm's Cancel, the handoff form's Close, the release confirm's Cancel and the replace question's Keep my draft while their own request waits (D7).
  - Verify: PS11 in `taskSectionPending.test.tsx`. Mutant to kill: Cancel left enabled (PS11 fails).
- [ ] 2.4 On Today, pass `working` to `TaskResultsSection` in `AcceptanceControl` and call `reconnected(teamPath)` on the reconnect transition (D8).
  - Verify: C1–C3 × PS1 and PS9 in `src/client/__tests__/todayControls.test.tsx`. Mutant to kill: no reconnect release on Today (PS9 fails).
- [ ] 2.5 Add the browser spec `tests/e2e/task-detail-pending.spec.ts` (W3): C1, C7 (with a collapse and expand) and C13, each with the server's result held through `page.routeWebSocket`.
  - Verify: the spec passes after `bun run build` with the fixture webServer in a disposable checkout and database on a spare port; never `bun run test:e2e` against a live server. Mutant to kill: C7 rendered as a plain button (the "Working…" assertion fails).
- [ ] 2.6 Annotate the tests with `@covers` for the scenarios of "Task detail sections show their own request in flight", and update `docs/architecture/team-page.md` and `docs/architecture/tasks.md`.
  - Verify: the spec coverage and reads guards pass; V4 regressions pass; `bun run check` passes on the clean committed tree.
