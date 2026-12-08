# Design

## Context

`bootstrap.ts` constructs a `WorkspaceCoordinator` with the default discovery API. It gives `WorkspaceWatcher` a scoped refresh callback and a 30-second full reconciliation callback. Watches are debounced and non-recursive. The coordinator serializes passes, resolves session seeds and rebuilds affected repositories through `buildRepositorySnapshot`. That function lists worktrees and branches with Git, then runs `isWorktreeDirty` for every listed worktree. Git listing failures can keep the last repository snapshot marked stale. An individual status failure maps to a clean flag for that pass.

## Goals / Non-Goals

- Remove redundant status spawns from both scoped rebuilds and full reconciliation for ordinary linked worktrees.
- Preserve the Git command, watch and timer entry points, snapshot shape, and stale repository behavior.
- Keep session and team identity, OpenSpec CLI caching, mutation commands, and deployment outside this change.

## Decisions

### D1. The coordinator owns reusable status successes

The default repository builder receives the coordinator's in-memory status cache. It still discovers the live worktree list and branch metadata on every repository rebuild. The stateless snapshot builder can keep using the same uncached status probe. Keep one dirty result and one evidence digest per admitted worktree, keyed by canonical common directory and worktree root. The digest binds the actual registration, root and Git directory identities as well as their paths. No data is persisted.

Every rebuild evicts retired/unvalidated paths for that repository. A failed listing or repository build evicts its status successes even if stale navigator rows remain visible. A pass drops entries for repositories removed from the seed set. Cap the number of retained entries independently of the number of discovered worktrees, and keep any worktree that exceeds capacity on the direct path. This gives a replacement at the same pathname a fresh status check, including replacement before a listing ever sees the path absent.

### D2. Reconciliation checks inputs independently of watches

Use bounded asynchronous filesystem evidence with explicit eligibility. Sample the local and shared inputs below on every rebuild that can reuse. Fingerprints use unambiguous relative path records and nanosecond modification and change times, plus device, inode, type, mode, owner and size as applicable. Record absence explicitly for known optional inputs. Refuse unreadable, ambiguous, unsupported or over-budget evidence and use the Git fallback.

| Input | Reuse boundary |
| --- | --- |
| Worktree files, untracked names and per-directory ignore or attribute files | Walk the worktree below its root, excluding its root Git administration entry from this walk and validating it separately. Record files as well as directories so an in-place nested edit changes the evidence. Inspect links without following worktree symlink targets, and bypass nested Git repositories, submodules, ambiguous paths and special files. A directory being named `node_modules` or looking ignored is insufficient to exclude it. |
| Checkout and per-worktree Git data | Validate the root and Git registration against the discovered common directory, using the root `.git` entry and, for linked worktrees, the administration directory, back-reference and `commondir`. Observe the actual `HEAD`, its selected ref and known packed-ref fallback, and compare its revision and attachment to the listing. Observe the index and the per-worktree Git inputs that can change status. Bypass unverified ref layouts, split/shared or sparse indexes, and unsupported checkout or operation state. |
| Common Git state | Share evidence across the repository for `info/exclude`, `info/attributes`, shared status data and the local object store. Bound the object inventory separately, covering loose and packed files and their inventory changes. Bypass alternate or promisor object stores, object replacement, and unsupported repository extensions or layouts. A shared input change can invalidate every linked worktree that depends on it. |
| Git settings and external inputs | Use Git's bounded, read-only configuration query to classify the common/system/user configuration. Inspect with includes disabled so an include directive is visible and makes the affected scope ineligible. Keep the positive boundary to ordinary local checkouts with common configuration and understood status options. Bypass worktree-specific configuration, unknown overrides, configured helpers that can affect status, and other behavior with dependencies outside the evidence. Resolve the actual default or explicitly configured ignore and attributes files using the Git installation and command environment, and observe those files and the Git configuration sources, including missing candidates. An unverified installation, configuration source or input path takes the direct path. |

The index includes worktree metadata, stage information and attribute fallback. Use a bounded read-only Git index inspection when the index identity changes if the layout cannot be classified from already validated inputs. For example, a cached entry must be ineligible if a gitlink can take Git into a submodule, or if an external filter can be activated by a worktree, indexed or external attributes file. Configured Git LFS defaults alone need not disqualify a checkout when all attributes sources are provably inactive for those filters. Keep Git in charge of parsing configuration, ignore rules, and computing the result.

Share the configuration classification and input stamps across a repository. Reuse the classification only while every known source, including missing sources, keeps the same stamp and Git invocation environment. Recheck those stamps after Git when admitting a fresh result. The stable warm path starts no per-worktree Git helper. Conditional includes, unknown Git environment overrides, and input paths that cannot be established reliably are direct-status cases. Git versions that can report their system attribute path can supply that evidence themselves. The design challenge should establish whether the older packaged Git has a reliably identifiable default layout or requires the direct path. The test fixture uses explicitly isolated config and attributes inputs. [Git configuration](https://git-scm.com/docs/git-config) · [Git installation paths](https://git-scm.com/docs/git-var)

The 30-second pass rebuilds every known repository and resamples this evidence. A no-watch edit with unchanged top-level directory, HEAD, and index stamps still changes a nested record. A forced status sweep on every tick would preserve correctness and leave recurring status bursts in place. A recursive watcher would add persistent watches and would still require a recovery path for missed events.

### D3. Admit freshly observed results only after validation

1. Sample repository evidence and then per-worktree evidence before lookup or spawn. If the complete key matches a prior success, reuse its dirty flag.
2. On a miss or uncertain sample, run the current status command. Preserve its exact arguments, timeout behavior and fallback. Retain success/failure separately from the dirty flag, so a failed command and a successful clean answer have different reuse eligibility.
3. To admit a success, resample the relevant repository and worktree evidence after Git and require equality with the pre-run evidence. Keep the pre-run key as the key for that answer. An unstable/unavailable after sample, a Git warning indicating incomplete observation, or an overlapping invalidation observed by the coordinator discards any reusable entry for that worktree. An invalidation arriving during a pass must also fence admission when a forced request coalesces with it. A shared Git invalidation applies to the dependent worktrees. Tracked changes without such an event are covered by the before/after observation.
4. The current pass still reports the answer it observed from Git, or the existing clean fallback on command failure. An observed race leaves the affected worktree due for a fresh status on the next queued rebuild or reconciliation. Pending scopes continue through the existing drain loop. Reconciliation runs regardless of whether another event arrives. Publish through the same structural snapshot comparison as today.

These are observations of a live filesystem. A change after the last completed observation is seen on a later pass, as it is with a direct status call. A worktree with unreliable metadata, unsupported inputs or unresolved identity has no reusable result.

### D4. Bound cost and measure the whole pass

Use explicit caps for enumerated entries and depth, bytes of control data, concurrent evidence work and status children, and retained entries. Start the production slice with at most 4,096 working-tree entries per checkout, 32,768 entries across a pass including resampling and shared inputs, and four concurrent worktree observations and four concurrent status children. Use lazy directory enumeration that can stop at either limit. Sample shared evidence once per repository before status, and only resample after a fresh candidate for admission. Keep asynchronous filesystem work separate from process launches. Expensive or ineligible candidates receive the existing status result even after the evidence budget is spent. Preserve per-repository error isolation and keep OpenSpec's own pool and cache independent.

Counts in verification come from a wrapper around real Git that recognizes the full status argv and records its worktree. Measure all Git invocations separately, including any config or index checks, and compare warmed pass wall time and event-loop delay to the cache-bypassed control on the same disposable small, medium and over-budget cohorts. A status count reduction alone cannot establish that a recursive proof reduces main-thread latency. Choose limits from the measured evidence cost before expanding the first production slice. If the evidence cost erases the benefit for the representative cohort, revisit the admitted boundary before expansion.

### Proposal evidence

On Bun 1.4.5 and Git 2.39.5, a disposable repository with 12 checkouts ran through the default coordinator and the 30-second watcher callback with all watch events withheld. The baseline started 12 status processes on each of the cold, unchanged, and one-edit passes. The direct result changed on a same-size nested write and a nested untracked add or removal while root, HEAD, and index stamps stayed equal. Editing only `info/exclude` changed the dirty answers of two linked worktrees. A shared `status.showUntrackedFiles` setting also changed the answer. In the process failure and delayed-success cases, the next direct probe recovered the current dirty answer.

With 12 generated worktrees, a standalone asynchronous walk of file metadata and a digest had median costs of 1.7 ms with 32 additional entries per checkout, 11.4 ms with 256, and 81.5 ms with 2,048. The baseline coordinator pass took 8.6–8.9 ms in the same samples. The walk reached its 4,096-entry limit in every checkout of the 8,192-entry fixture and spent 181 ms before falling back. These are prototype wall times. They support a strict pass budget and an explicit cost comparison at the first production checkpoint. They do not establish a latency benefit for a full tree walk.

When those entries were tracked files, 11 repeated samples at each size gave the following results. The walk measurement excludes coordinator listing, configuration classification, and cache handling. It measures the candidate evidence cost in isolation.

| Tracked files added per checkout | Median walk | Median baseline pass | Event-loop delay p99, walk | Event-loop delay p99, baseline |
| --- | ---: | ---: | ---: | ---: |
| 256 | 11.6 ms | 12.2 ms | 0.54 ms | 4.70 ms |
| 2,048 | 111.5 ms | 102.5 ms | 7.93 ms | 46.10 ms |

## Acceptance oracles

### Repository rebuilds

Start with a real repository and comparable linked worktrees, with room in the scan budget. `N` is the number of listed worktrees and `k` the number whose affected evidence is supplied in that row. Git parity is based on direct Git with the exact read-only status arguments, outside the counted wrapper. Rows are observable sequences from left to right. `*` means the values for unrelated worktrees are immaterial to that row.

| ID | Inputs and action | Counted status calls | Published result |
| --- | --- | --- | --- |
| D01 | Cold rebuild, then unchanged scoped rebuild and timer reconciliation | `N, 0, 0` | All dirty flags equal Git, including at least one successful dirty flag. |
| D02 | Validated answers, then one same-size tracked content edit and one scoped path refresh | Exactly the edited worktree | That flag changes to dirty. Other flags stay equal to Git. |
| D03 | Validated answers, then nested same-size tracked write in place, no watch, tick | Exactly the edited worktree | Changed flag equals Git even though top-level, index and HEAD stamps are equal. |
| D04 | Validated clean answers, untracked nested add then removal, with a tick after each and no watch | One for the edited worktree on each tick | Clean, dirty, clean. |
| D05 | Validated answers, then stage/unstage or change HEAD/attachment in one worktree | At least that worktree | Dirty flags equal Git. The worktree's branch, revision and detached state reflect the checkout. |
| D06 | Validated answers, then change a shared exclude, effective Git setting or supported external ignore source | All `k` dependent worktrees | Each affected flag equals Git. An unrelated repository's results are independent. |
| D07 | Unsupported settings or layout, missing evidence, or budget exceeded, then repeat rebuild | One per ineligible worktree on each rebuild | Current direct Git answer, including when untracked visibility differs by settings. |
| D08 | Relevant input change, then nonzero/failed status, then restore Git with inputs unchanged and tick twice | `1, 1, 0` for that worktree | Clean fallback, real dirty answer on recovery, then reuse. |
| D09 | Remove a warmed directory (still prunable), prune its registration, and recreate at the same path, with a rebuild at each boundary | `*, 0, 1` for that path | Listed clean, absent, replacement flag equals Git. |
| D10 | Replace a warmed root or Git registration at the same pathname between listings | One for the replacement | Replacement flag equals Git even though discovery never saw the pathname absent. |
| D11 | Make a worktree due for status, hold success after Git captured its old answer, then write a relevant input without a watch | One for that worktree now and one on the next tick | First result is Git's earlier observation. Next result equals current Git. |
| D12 | Hold a due status probe and deliver an overlapping scoped invalidation, then coalesce a forced pass | One for the affected worktree in each pass | The second check reaches Git even if evidence values stayed equal. |
| D13 | Fail one repository listing after warming while another repository refreshes successfully, then restore the failed listing | Zero for the failed listing and fresh checks on its recovery | Last snapshot marked stale for the failing repository, current Git flags for the other, stale state clears on recovery. |
| D14 | Remove the last seed for a warmed repository and later rediscover it, or construct a new coordinator | Fresh checks when the repository returns | Snapshot matches Git and no earlier lifetime supplied results. |

D01–D14 describe selectable histories and use the real result and process boundary. A hit and a failed probe are unreachable on the same worktree in the same rebuild, because no status child starts for a hit. An absent worktree cannot produce a new status success for its retired registration. Uncertain evidence and a published pass result can coexist, but a second unchanged pass must still use Git.

### Properties

- **P1 (I1).** Each stable pass has the same dirty flags as direct Git at the observed checkout. Discovery leaves index bytes and tracked and untracked fixture files unchanged, and every status invocation uses the read-only command. A seeded generator varies clean files, tracked edits and removals, tracked mode, stage state, ignored and untracked paths, and checked-out revisions over temporary worktrees. It drives the default coordinator, compares to uncached Git, and uses the same process recorder as D01. Use seed `0x57445331` and 32 cases. Dedicated budget-boundary rows exercise the accepted limit and first refused size.
- **P2 (I2).** After a raced or failed probe, the next rebuild with stable valid evidence answers from a fresh Git call, and a subsequent unchanged rebuild reuses that successful answer. Set up a small warmed cohort and vary whether a write affects file, index or shared exclude evidence and whether it occurs before status, after the Git observation but before the child exits, or after the pass. Include histories with an overlapping invalidation and with a Git failure. Use child-process barriers, fake watcher scheduling and direct Git parity, with seed `0x57445332` and 24 cases. Verify cold and restart histories through D01 and D14. The cache has no persisted transition or recovery transaction.

### First production checkpoint

Follow the construction from `bootstrap.ts` to the default `WorkspaceCoordinator`, its Git repository builder and the status process. Exercise the actual coordinator constructor with no injected discovery API. Attach the real `WorkspaceWatcher` with a fake host for the clock and event boundary, or invoke the exact callback paths that bootstrap wires to it. In the timer case register the real default 30-second interval and deliver no watch events. Use one main and multiple linked worktrees with generated files, and delegate to genuine Git at the executable boundary. The wrapper records phase, status argv and path before executing Git. Direct parity checks bypass the recorder.

The first slice proves D01, D02 and the missed-watch nested tracked edit in D03. Include D08's status failure and recovery on that same path. Run the warm oracle with production cache wiring bypassed (or on the base) and require nonzero repeated status calls. Run the no-watch edit oracle with nested evidence replaced by a root/HEAD/index-only key and require it to fail its dirty assertion. Later slices exercise the remaining affected rows, including a write after Git observed the old answer and an explicit invalidation during a held successful check.

## Risks / Trade-offs

- **Scan cost.** A full tree walk consumes I/O and scheduling even when no Git starts. Bound it, keep the shared inputs amortized, and compare against the bypassed production path. Large trees always retain a correct direct Git path.
- **Git input coverage.** Git configuration and linked-worktree layout can select inputs beyond the checked-out directory. Review concrete unsupported cases and vary them at the process boundary. Avoid using matches from opaque helper behavior or unsupported installations.
- **Refresh and write races.** A stored post-run stamp can attach old output to new inputs. Require matching observations and account for invalidations during the probe. Retain the next forced pass as independent recovery.

## Migration Plan

The cache is in server memory and starts empty. Removing the cache wiring restores direct status on repository rebuilds without a migration.

## Implementation contract

### Acceptance
- A1: A warmed discovery pass over unchanged ordinary linked worktrees reuses the prior successful dirty answers with zero git status invocations. An isolated relevant change in one comparable worktree checks that worktree alone and publishes the new answer.
- A2: The forced 30-second reconciliation continues to detect real changes, including an in-place nested tracked edit and an untracked add or removal with no watch signal. Git index, checkout identity, shared ignore or Git settings and other unsafe-to-fingerprint cases either invalidate the affected entries or take a fresh check.
- A3: Missing or prunable worktrees and Git failures retain the existing navigator behavior. Failed or uncertain probes never populate the reusable-success cache. Removing or reusing a worktree path cannot inherit a stale dirty value.

### Invariants
- I1: Preserve the dirty semantics of git status --porcelain and the read-only --no-optional-locks policy. No repository, index or user file is changed by discovery. Work and cached state remain bounded.
- I2: A write or invalidation racing the probe cannot be treated as validated by a successful older answer. Preserve per-repository failure isolation and the existing watch and reconciliation entry points.

### Scope
- `openspec/changes/cache-worktree-status/**`
- `src/server/git/**`
- `src/server/workspace/**`
- `src/server/bootstrap.ts`
- `src/server/__tests__/**`
- `docs/architecture/chat.md`

### Verification
- V1: Exercise real discovery with generated linked worktrees, count actual status invocations on cold, unchanged warm, and one-worktree edit passes, and compare dirty values to Git. Include one production checkpoint and a control that restores redundant checks.
- V2: Verify nested tracked and untracked changes after missed watches, stage/HEAD changes, ignore input changes, path retirement or recreation, probe failure and an edit during a check. Include a control that misses nested edits when only top-level stamps are consulted.
- V3: Strictly validate the change, cite the oracle tests and clean exact pinned Bun check, and require one counted independent cross-model review and green required PR checks at the reviewed head.

### Excluded
- X1: Session/team identity, OpenSpec CLI fingerprint behavior, deployment, live workspace writes, and unrelated background-process changes.
