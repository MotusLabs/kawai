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
