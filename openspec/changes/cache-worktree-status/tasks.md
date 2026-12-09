# Tasks

## 1. Production checkpoint

- [ ] 1.1 Wire scoped Git status selection and retained successes through the default coordinator and repository builder. Verify D01–D03 and D08 with genuine Git and the registered watcher timer. Kill scoped status-all, skipped forced sweep, and failed-as-success controls.
- [ ] 1.2 Pin the first slice and compare all Git starts, scoped and forced pass time, and event-loop p99 and max against the base or bypass on small and representative disposable development cohorts. Verify D01–D03 against the scoped status-all and skipped forced sweep controls. If the forced launch burst remains, measure a bounded or off-thread dispatch option for the checkpoint.

## 2. Broader acceptance

- [ ] 2.1 Verify D04–D07 and D10 across missed untracked changes, shared and ambiguous scopes, changed seeds and listings, replacement and missing checkouts, and stale repository recovery. Kill tracked-only reconciliation, deepest-only or narrow shared scope, ignored listing or identity change, and stale success retention controls.
- [ ] 2.2 Verify D09 and P2 across forced and scoped ordering. Kill lost force and dropped in-flight event controls. Route selected status commands through the shared four-slot FIFO and verify D11 across repositories. Kill unbounded dispatch and early release on output failure.
- [ ] 2.3 Verify P1's read-only parity cases and kill the optional-locks removal control. Update the workspace discovery architecture bullet with the selection and timer behavior.

## 3. Final verification

- [ ] 3.1 Re-run D01–D11 and P1–P2. Verify the scoped status-all and skipped forced sweep controls still fail the intended assertions. Record the oracle-to-test map, mutation evidence, strict OpenSpec validation and clean exact pinned Bun full check.

## Coverage map

| Spec scenario or existing workflow | Planned evidence |
| --- | --- |
| A warm scope has no worktree status inputs | D01 |
| A warm scope affects one worktree | D02 |
| Reconciliation recovers missed nested changes | D03 and D04 |
| A refresh needs a full repository check | D01, D05, D06 and D10 |
| A status probe fails | D08 |
| A worktree disappears or returns at the same path | D07 |
| A refresh arrives during a pass | D09 and P2 |
| Concurrent repository refresh keeps the live-child cap | D11 |
| Output failure before exit retains the slot | D11 |
| Existing snapshot, seed, branch, read-only status, and OpenSpec behavior | D05–D10 and P1 plus the existing coordinator, watcher, snapshot, status and OpenSpec composition suites |

## Workflow follow-up

- Lead obtains the counted independent review on the implementation result and checks required PR CI on the reviewed head before a guarded merge.
