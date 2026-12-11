# Design

## Context

`bootstrap.ts` builds a `WorkspaceCoordinator` with the default discovery API. `WorkspaceWatcher` sends debounced changed paths to `refreshPaths` and calls `reconcile` every 30 seconds. The coordinator runs one pass at a time, resolves seeds, and rebuilds affected repositories through `buildRepositorySnapshot`. Each rebuild lists worktrees and branches before invoking status. Repository listing failures can retain the last snapshot marked stale, and a status failure currently reports a clean flag for that pass.

In a 36-worktree design probe, a pruned filesystem walk cost 631–690 ms versus 228–280 ms for direct status. The tracked cohort alone exceeded the original per-checkout budget. The revised design uses the refresh scope and makes the forced tick responsible for recovering missed events.

## Decisions

### D1. Select status work from the scope and current listing

Keep seed resolution, Git worktree and branch listing, and the current snapshot publication path. Attribute scope using path boundaries and inspect common directories before treating a path as checkout-local. A path inside one checkout selects that checkout. When known roots nest in one repository, include every containing checkout that may report that path. Ancestor scopes that cover multiple roots, cross-repository overlaps, ambiguous aliases and Git administration or shared metadata paths take the conservative check for the affected repositories. A scope outside all known checkout and common directories leaves their status flags alone. Seed resolution can still discover a repository under that scope.

A cold, forced, seed-changed, topology-changed or previously stale rebuild checks the affected repository in full. Compare the current Git listing with its last successful listing (paths, HEADs, attachments and registration flags). Track the identity of the checkout root and its Git registration, using bounded inspection of the root and Git entry or linked administration directory. Missing or unverified identities are ineligible for retaining their answers. Detection of a replacement, including at the same path with the same HEAD, requires fresh status.

### D2. Retain only successful observations for current registrations

The coordinator owns per-repository observations alongside its snapshot state. Pass the selected scope and previous observations to the production repository builder. Where the listing and identity permit reuse, keep successful flags for unselected worktrees. Otherwise invoke the existing read-only status command. Preserve the clean fallback on status failure without storing it as a success. A failed status or unavailable identity is retried on a later rebuild of that repository. Retire removed worktrees with their registrations and drop the observations when the repository is evicted or rebuilt as stale. Use at most one observation per listed worktree.

### D3. A forced tick takes precedence over scope

The existing 30-second callback calls `reconcile` and selects all known repositories and their listed worktrees. It runs genuine status even if scopes are present and even if the previous flags looked unchanged. Scoped requests arriving during a pass merge into the existing pending queue and are eligible on the next pass. An event after a forced pass begins still reaches the next appropriate pass. The OpenSpec cache stays on its existing path.

### D4. Measure dispatch separately by trigger

The production witness drives the default coordinator through the real watcher and an injected host for scheduling and watch delivery. A wrapper records all Git argv at the executable boundary and delegates to genuine Git. Direct parity checks bypass the recorder. Measure elapsed time and event-loop delay p99 and maximum on the same disposable cohort, with interleaved base or bypass and candidate passes under comparable load. Exercise a small cohort and one representative of development checkouts with roughly 4–5 thousand tracked files and an ignored dependency directory. Report real status and total Git starts separately for scoped and forced triggers. The earlier owner sample counted children by command. Attribute by trigger only where the trace supports it.

Discovery queues each selected status call in one shared four-slot FIFO across repositories. The existing OpenSpec pool is separate. Git starts its timeout at spawn. After an output read fails the timer stays armed and the queue holds the slot through child exit. A timeout kills the child and the slot is released after exit. A spawn failure has no child to wait for. The coordinator publishes the complete pass after every selected status has settled.

In the disposable 36-checkout forced comparison, the FIFO ran all 36 checks and reduced event-loop delay p99/max from 186/469 ms to 22/74 ms. Median sweep time rose from 715 to 1,072 ms. This is the change's only measurement claim (journal notes note-70744a3e-4b8d-4637-b0a4-0ca723005896 and note-a0335838-13a3-45da-b43d-d0c17b8a3e52 on task-197b0029-ec6f-4b48-850b-8d94bfb5f25f, tabled in `mutation-ledger.md`). The scoped-versus-forced cohort comparison of task 1.2 was retired by owner decision 2026-12-11 and has no result.

## Acceptance oracles

Let `N` be the number of listed checkouts in a repository. Compare stable dirty flags to direct Git after each described check. For scopes that intentionally leave unrelated flags alone, check the prior successful flags until a relevant refresh or tick. The rows describe complete trigger and result sequences.

| ID | Inputs and trigger | Counted status | Snapshot |
| --- | --- | --- | --- |
| D01 | Cold discovery, warm no-impact scoped refresh, then timer tick | `N, 0, N` | All flags stay equal to Git, including a dirty observation throughout. |
| D02 | Warm unchanged listing, edit one safely attributable checkout, deliver scoped event | Exactly the affected checkout | Its flag changes to current Git. Peers keep their previous successful flags. |
| D03 | Warm answer, same-size nested tracked edit with no watch event, then timer tick | `N` on the tick | Edited checkout becomes dirty. |
| D04 | Nested untracked addition and removal, a tick after each with no watch | `N` each tick | Clean, dirty, clean. |
| D05 | Scope reaches shared Git metadata or ambiguously covers checkout roots | All listed in the affected repository | Flags match Git and unrelated repositories are isolated. |
| D06 | Seed set, attached ref or worktree listing changes | All listed in the affected repository | Current identities and flags are published. |
| D07 | A listed directory disappears or its registration retires and is replaced | Fresh checks on the affected repository after each change | Missing shows clean, retired is absent, and replacement reflects current Git. |
| D08 | Scoped status is forced to fail, then recovery on a peer-only scoped pass, then a second peer-only pass | Selected checkout, then peer plus failed checkout, then peer alone | Failure reports clean. Recovery publishes the real dirty flag and the next pass retains it. |
| D09 | Hold an in-flight pass, request a force and scope in both orders, deliver another scope after the forced pass starts | Full forced sweep, followed by the additional selected scope | Changes from the force and then the later event become visible. |
| D10 | Warm repository listing fails while a peer repository refreshes, then recover the listing | No status within failed listing and a full sweep on recovery | Prior failed repository marked stale, healthy repository current, and stale indication clears after recovery. |
| D11 | Force two repositories with six status checks, hold live children, reject one output read and deliver a scope during force | At most four live children across both repos, six forced checks, then the scoped check and the failed check on its repository rebuild | Output failure publishes the clean fallback within the complete forced snapshot after child exit. The next pass recovers that flag and applies the scoped edit. |

For D01 a no-impact watch path is outside known checkout and common-directory scopes, so only ordinary seed resolution is needed. A change under a known checkout can affect status even when its name suggests an ignored file. For D08 choose sibling worktrees so the failed checkout is distinguishable from the scope of the recovery pass.

- **P1 (I1).** After cold or forced refresh, dirty flags equal direct Git and discovery leaves the index and fixture files unchanged. Vary file content, name, mode and stage state across generated linked worktrees with seed `0x57445331` and 24 cases using the default coordinator and the Git process recorder. Verify the status argv in every case.
- **P2 (I2).** A force merged with a scope checks every listed worktree, and a relevant event after that pass starts can still refresh its checkout. Vary ordering, write targets and a failed repository across 24 schedules with seed `0x57445332`. Use the default coordinator, a child-process barrier and a controlled watcher host to compare output flags and starts.

### First production checkpoint

Verify D01–D03 and D08 through the actual default coordinator, watcher, repository builder and real Git process. Drive the timer registered at 30,000 ms without delivering a watch for D03. The scoped status-all control selects every worktree and must fail D02's exact count. The skipped forced sweep control must fail D03's dirty assertion. Compare both triggers on the measured small and representative cohorts. Keep the remaining rows and properties available for the subsequent implementation stage.

## Implementation contract
### Acceptance
- A1: With a warm repository and unchanged worktree listing, a safely attributed scoped refresh runs git status only for relevant worktrees and carries the other successfully observed dirty flags forward. A scope with no relevant status inputs runs zero status calls.
- A2: On the normal forced 30-second reconciliation, genuine status checks recover nested tracked edits and untracked additions or removals even when no watcher signaled. Cold, forced, ambiguous, shared-Git, seed and worktree topology changes select the affected worktrees for a fresh check safely.
- A3: Missing or prunable paths, status failures and stale repository discovery retain current observable behavior. Failure is not reusable as a successful observation. Replacement or retirement of a worktree invalidates its previous flag.
- A4: Under comparable disposable workload, production scoped refreshes eliminate redundant status starts and reduce their event-loop impact. The forced refresh retains a measurable correctness pass. Report and address recurring forced-pass launch stalls before requesting final review when the comparison reproduces them.

### Invariants
- I1: Preserve git status --porcelain semantics and --no-optional-locks. Discovery modifies no repository, index or user files and retains only bounded current worktree state.
- I2: Preserve repository failure isolation and the watcher, timer and coalescing entry points. A merged force request takes full precedence, and events arriving during a pass remain eligible for the next appropriate check.

### Scope
- `openspec/changes/cache-worktree-status/**`
- `src/server/git/**`
- `src/server/workspace/**`
- `src/server/bootstrap.ts`
- `src/server/__tests__/**`
- `docs/architecture/chat.md`

### Verification
- V1: Drive the real coordinator and timer with generated worktrees and genuine Git at the executable boundary. Count cold, warm no-impact, single-worktree and forced status starts. Compare results with direct Git and kill a scoped status-all control and a skipped-forced-refresh control.
- V2: Cover common-dir and ambiguous scopes, topology or identity changes, missing and failed status recovery, missed-watch nested tracked or untracked edits, and an event coalesced with a forced pass. For the pinned first production checkpoint, compare all Git starts, warmed scoped and forced elapsed time and event-loop p99/max under the same disposable load on a small and a representative development-worktree cohort.
- V3: Strictly validate the change, map its oracles and controls, verify the clean exact pinned Bun check, and require one counted independent cross-model review and successful required PR checks at the reviewed head.

### Excluded
- X1: Recursive filesystem fingerprints or Git version gating for status reuse, session or team identity, OpenSpec CLI cache changes, live workspace writes, deployment, and unrelated process changes.
