# Tasks

This change only ADDS a requirement, so it has no archive-order constraint.

## 1. Setting and message

- [x] 1.1 `src/server/plans/landing/updateMerge.ts`: trailer validation, the message, and the command fields. Verify T1–T9, M1–M2 and C1–C2. These must kill three mutants: a newline accepted inside a value (T7), a single newline before the trailers (M1), and fields added when there are no trailers (C1).
- [x] 1.2 `src/server/team/teamCaps.ts`: `planExecution.updateMergeTrailers`, where the team's list overrides the top level's and a malformed one is logged. Verify S1–S8. These must kill two mutants: an empty team list that falls back to the top level (S4), and a malformed team list that is kept (S5).

## 2. The update

- [x] 2.1 `executionLanding.ts`, `promotionPlanner.ts` and `promotionRunner.ts`: the update-branch command carries the fields when the team lists trailers, and the executor and promotion runner read them live. Verify C1–C4. These must kill the mutant where a promotion ignores trailers (C3).
- [x] 2.2 `updateBranchAdapter`: the trailer path (D3). Verify O1–O7. These must kill four mutants: no pin check (O4), no state check (O3), a 409 treated as an error (O6), and the trailer path taken for a command without trailers (O1).
- [x] 2.3 `ghMergeBranch`: the stub gh records `-X POST repos/<repo>/merges` and the three fields, and the gh contract test finds every option documented.
- [x] 2.4 End to end over the landing matrix. Verify E1. It must kill the mutant where a trailer merge skips the clean-merge check.

## 3. Docs

- [x] 3.1 `docs/architecture/plan-execution.md` and the header of `src/server/team/teamCaps.ts`.

## 4. Correct the reviewed pin, proof, and production coverage

- [x] 4.1 Pin a configured direct update to its passed round. Verify C2, P1 and P6 with a push before scheduling and an older persisted pin that differs from the round.
- [x] 4.2 Select the ordered-parent guard from the persisted command in both paths. Verify P2–P7 over a bare origin, including reversed parents, a wrong tree, second-parent containment, and recovery with changed settings. Check that the existing legacy proof still applies to legacy commands.
- [x] 4.3 Prove E1 and E2 through `composePlanServices` with private `teams.json` settings. Observe the commands and GitHub calls. Verify each witness fails when its settings wiring is removed.
- [x] 4.4 Decode the entire persisted trailer list. Verify O1 and O5 with missing fields, mixed-invalid lists, and the eight-entry and nine-entry boundaries.
- [x] 4.5 Verify the corrected artifacts with strict validation, the regression and legacy workflows, and a full check on the submitted commit.
