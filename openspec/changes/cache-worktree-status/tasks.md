# Tasks

## 1. Production slice

- [ ] 1.1 Wire the worktree-scoped status cache through the default coordinator repository builder. Keep Git's result and command arguments, cover the ordinary checkout and its local and shared inputs, and retain the direct path for unvalidated inputs. Verify D01–D03 and D08 with the real Git process recorder. Kill the cache-wiring bypass, the top-level/HEAD/index-only evidence, and the failed-as-clean-success mutants.
- [ ] 1.2 Pin that slice for the production checkpoint and compare the process counts, pass wall time, and event-loop delay of the warmed path and the cache-wiring bypass (D01–D03). Verify the base or wiring bypass fails the warm count and the shallow-evidence control fails the missed-watch dirty flag. Record evidence for the applicable Git installation and the remaining scope before expanding.

## 2. Git inputs, failure isolation and lifecycle

- [ ] 2.1 Verify the untracked add and removal, stage and HEAD inputs, and shared and external Git inputs in D04–D06. Kill the tracked-only scan, dropped index or checkout proof, and dropped shared or external input stamp mutants. Include changed contents and missing-to-present transitions for optional shared inputs.
- [ ] 2.2 Complete the ineligible and budget paths in D07. Verify Git parity for unsupported settings and layouts and for the first over-budget entry. Kill the uncertainty-as-match and limit-bypass mutants.
- [ ] 2.3 Verify eviction and existing navigator behavior through prunable paths, replacements, discovery failure, dropped seeds and a fresh coordinator (D09, D10, D13, D14). Kill path-only identity, retained retired entries, retained status successes for stale repositories, and cache lifetime beyond the coordinator.

## 3. Probe ordering and integration

- [ ] 3.1 Verify that the status answer is admitted only with stable before and after evidence, and that an invalidation delivered during the probe survives coalescing (D11, D12, P2). Kill the store-under-after-state and lost-in-flight-invalidation mutants.
- [ ] 3.2 Verify read-only command and navigator parity over the seeded P1 cases and the D07 budget boundaries. Kill the optional-locks removal and bounded-walk bypass controls. Update the workspace discovery architecture bullet with the measured reuse boundary and fallback.
- [ ] 3.3 Re-run D01–D14 and P1–P2 through the final composition. Verify the final warm and missed-watch witnesses still kill the production wiring and shallow-evidence controls. Record each oracle's exact test title, its control and result, strict OpenSpec validation, the exact Bun full-check receipt and the result coverage map.

## Coverage map

These rows are planned until their tests run. Test the decision rows on the production coordinator over real Git at the process boundary. Use the affected coordinator, watcher, snapshot, status and OpenSpec composition suites as regression checks alongside the new oracles.

| Spec scenario or existing behavior | Planned evidence |
| --- | --- |
| An unchanged repository rebuild starts no status checks | D01, production status count and Git parity |
| One worktree changes during normal editing | D02 and D03, counted scoped and timer refreshes |
| Reconciliation recovers missed nested changes | D03 and D04, real timer callback with watches withheld |
| Git status inputs change or cannot be validated | D05–D07 and P1, process counts and direct Git across input regimes |
| A status probe fails | D08, failed child, fallback flag, retry and reuse |
| A worktree disappears or returns at the same path | D09 and D10, the real worktree registration and root transitions |
| An input changes while status is running | D11, D12 and P2, child barrier and queued invalidation |
| Existing branch and worktree discovery, error isolation and seed changes | D05, D09, D13 and D14 plus `workspaceCoordinator.test.ts` and `workspaceSnapshot.test.ts` |
| Existing invalidation scheduling and OpenSpec discovery | D01–D04 and D12 plus `workspaceWatcher.test.ts` and `workspaceOpenspecComposition.integration.test.ts` |
| Existing read-only dirty checks | P1 plus `worktreeStatus.test.ts` |

## Workflow follow-up

- Lead obtains the independent review on the submitted implementation commit and verifies required PR checks on the reviewed head before merge.
