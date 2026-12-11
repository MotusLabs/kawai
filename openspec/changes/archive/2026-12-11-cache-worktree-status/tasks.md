# Tasks

## 1. Production checkpoint

- [x] 1.1 Wire scoped Git status selection and retained successes through the default coordinator and repository builder. Verify D01–D03 and D08 with genuine Git and the registered watcher timer. Kill scoped status-all, skipped forced sweep, and failed-as-success controls.
  - Evidence: PR #533 (merged as `6ac84ec7` on the reviewed head `df5b12aa`); `src/server/__tests__/worktreeStatusComposition.integration.test.ts` › D01, D02, D03 and D08. The scoped status-all, skipped forced sweep and failed-as-success controls were killed at the implementation (task-197b0029-ec6f-4b48-850b-8d94bfb5f25f, result-44fd63fd-5fa5-4a86-b3c6-fefe6eeb0263) and again at the closeout as M1, M2 and M3 of `mutation-ledger.md`.
- [ ] 1.2 **Retired by owner decision 2026-12-11, not measured.** The scoped-versus-forced cohort comparison this task asked for is retired: the box stays unticked and no such result is claimed. The change's only measurement is the recorded forced comparison of 36 disposable checkouts (design D4, `mutation-ledger.md`): journal notes note-70744a3e-4b8d-4637-b0a4-0ca723005896 and note-a0335838-13a3-45da-b43d-d0c17b8a3e52 on task-197b0029-ec6f-4b48-850b-8d94bfb5f25f. The controls named in its second sentence are M1 and M2 of `mutation-ledger.md`. Original text: Pin the first slice and compare all Git starts, scoped and forced pass time, and event-loop p99 and max against the base or bypass on small and representative disposable development cohorts. Verify D01–D03 against the scoped status-all and skipped forced sweep controls. If the forced launch burst remains, measure a bounded or off-thread dispatch option for the checkpoint.

## 2. Broader acceptance

- [x] 2.1 Verify D04–D07 and D10 across missed untracked changes, shared and ambiguous scopes, changed seeds and listings, replacement and missing checkouts, and stale repository recovery. Kill tracked-only reconciliation, deepest-only or narrow shared scope, ignored listing or identity change, and stale success retention controls.
  - Evidence: PR #533; the same file › D04, both D05 tests, D06, D07 and D10. The tracked-only, deepest-only, narrow shared scope, ignored listing, ignored identity and stale retention controls were killed at the implementation (result-44fd63fd-5fa5-4a86-b3c6-fefe6eeb0263); the independent review's identity mutant was killed by D07 (findings-dbe4657e-8083-4b9e-89fb-c217796c5396).
- [x] 2.2 Verify D09 and P2 across forced and scoped ordering. Kill lost force and dropped in-flight event controls. Route selected status commands through the shared four-slot FIFO and verify D11 across repositories. Kill unbounded dispatch and early release on output failure.
  - Evidence: PR #533; the same file › D09/P2 and D11. The queued force loss and dropped in-flight event controls were killed at the implementation (result-44fd63fd-5fa5-4a86-b3c6-fefe6eeb0263); the independent review's force-selection mutant was killed by D09/P2 (findings-dbe4657e-8083-4b9e-89fb-c217796c5396). The unbounded dispatch and early release on output failure controls were killed there and again at the closeout as M5 and M4 of `mutation-ledger.md`.
- [x] 2.3 Verify P1's read-only parity cases and kill the optional-locks removal control. Update the workspace discovery architecture bullet with the selection and timer behavior.
  - Evidence: PR #533; the same file › P1. The optional-locks removal control was killed at the implementation (result-44fd63fd-5fa5-4a86-b3c6-fefe6eeb0263) and is not re-run at the closeout. The Workspace discovery bullet in `docs/architecture/chat.md` carries the selection and four-slot dispatch behavior (commit `df5b12aa`).

## 3. Final verification

- [x] 3.1 Re-run D01–D11 and P1–P2. Verify the scoped status-all and skipped forced sweep controls still fail the intended assertions. Record the oracle-to-test map, mutation evidence, strict OpenSpec validation and clean exact pinned Bun full check.
  - Evidence (closeout, 2026-12-11): all 13 tests of the same file pass under Bun 1.4.5; the oracle-to-test map and the five controls (M1–M5) are in `mutation-ledger.md`; `openspec validate --specs --strict` passed and `bun run check` recorded a full pass on the committed head, both stated in the closeout task result.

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

- Lead obtains the counted independent review on the implementation result and checks required PR CI on the reviewed head before a guarded merge. Done: the counted review passed (findings-dbe4657e-8083-4b9e-89fb-c217796c5396) and PR #533 merged as `6ac84ec7`.
