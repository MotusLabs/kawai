# Tasks

Commits `ee3f1df9`, `36a344ac`, `041b043b`, and `efd67523` contain an earlier
implementation of 1.1–4.1. Reuse it only after re-verifying it against the
current `master`, including the landed handoff and decision-bound publication
paths.

## 1. Shared plan lookup and bounds function

- [ ] 1.1 Share task-plan lookup with a new `planOfTask` helper in `src/server/plans/decisions/decisionScope.ts`. Retain `taskScope`'s linked-task guard and `cardScope`'s distinct linked and fix paths (D1). Verify the existing decision ask, dispute and decision-publication scope tests (I3).
- [ ] 1.2 Add the pure `leadBoundsViolations(base, next)` in `src/shared/leadPublication.ts` with the deterministic violation order of design D2. Commit bounds rows B1–B16 verbatim as a table-driven test against it, and P1 (`propertyCases(200)`, seed `0x1ead`, reference from the generator's recorded edit kind). Verify that the test kills mutant M-b (skip the Verification-removal rule, row B6) and M-d (set comparison, row B12).

## 2. Publish rights through the production tool

- [ ] 2.1 Add `leadAuthority`, the rationale check, the bounds check and the base pin to the ordinary Lead path in `TaskService.publish` (D1–D4). Verify R1–R12 through the production `task_amend` handler, R1 and R3 through `SessionMailbox` composition, and R13 through the existing human publish action (I1, I2). Each refusal must assert the same error envelope as R3 and no revision, notice, or revision-published fact. R8 kills M-a (drop the creator check).
- [ ] 2.2 Run bounds rows B1–B17 again through `task_amend` (hazard M1). Exercise B17's single notice from the Lead to the holder plus the existing prepared-publication refusal and stale-handoff transition (D1). Run the handoff publication and decision-bound publication regressions.
- [ ] 2.3 Add a test seam between the bounds check and `store.publish`, and commit stale rows S1–S3. Verify that S1 kills M-c (drop the base pin).
- [ ] 2.4 Add P2 (`propertyCases(64)`, seed `0x1ead2`) over the R-table axes through the production tool and existing human publish action, with the always-allow negative control. Verify that the control fails the property.
- [ ] 2.5 Update the `task_amend` description in `src/server/team/taskTools.ts` and the task publication guidance in `src/server/team/teamPrompt.ts` (D6). Verify the ordinary Lead bounds and existing prepared-publication rule in the prompt and tool-description tests.
- [ ] 2.6 Add the Lead right, its bounds, the base pin, and D5's authoring-path note to `docs/architecture/tasks.md`. Verify that `bun run test` (the `@reads` guards) passes.

## 3. Morning summary bucket

- [ ] 3.1 Add the durable `leadRevisionsSince(teamId, since)` read and wire the `leadRevisions` bucket through the manager and workspace summary to `MorningSummary` (D5). Commit summary rows Y1–Y5 over a real task store. Verify that Y3 kills M-e (filter by author kind only).
- [ ] 3.2 Render the `leadRevisions` bucket in `src/client/components/team/TeamMorningSummary.tsx` and update `docs/architecture/team-page.md`. Verify the item and task link with a client component test and an isolated Playwright run of `tests/e2e/chat-team-workspace.spec.ts` after `bun run build`.

## 4. Integration

- [ ] 4.1 Add `// @covers:` annotations for every ADDED and MODIFIED scenario of this change's delta specs. Verify that `scripts/__tests__/specCoverageGuard.test.ts` passes and `openspec validate plan-lead-task-publication --strict` exits 0 (V4).
- [ ] 4.2 Run `bun run check --full-properties` on the clean committed head (V1, V2). Record the result's map from each oracle id (R1–R13, B1–B17, S1–S3, Y1–Y5, P1, P2) to its test title, and from each mutant M-a–M-e to the test that killed it (V3).

## Workflow follow-up

- Archive the change after review passes. Annotate the archived scenarios as `openspec/coverage.json` requires.
