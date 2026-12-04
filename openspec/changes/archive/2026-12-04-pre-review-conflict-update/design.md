# Design

## Context

See [the proposal](proposal.md) for the PR #474 incident. In the archived [plan-execution design](../archive/2026-10-18-plan-execution/design.md), D10 decides CI from checks and statuses for one commit, D12 defines stops and owner Retry, and D13 first checks for a base conflict after a round passes. A conflicted pull request can report empty CI and never reach D13. The executor already knows how to give an update attempt back to the implementing group and replay an owed update handoff.

## Goals / Non-Goals

- Return a confirmed conflict from an ordinary pre-review CI poll, using the exact pushed round and the execution's base.
- Make the conflict decision durable and keep its dispatch subject to ownership, task revision, and the hold and pause gate.
- Keep carried-round CI, post-landing CI, promotions, and automatic branch updates in their existing stages. The change uses the existing database rows, commands, and landing slot.

## Decisions

### D1. Conflict proof runs before the ordinary CI decision

Use the ordinary CI stage after the push and pull request have settled, for a `gating` change with a numbered PR and its newest open round. The round has a pushed commit and has yet to dispatch review. A carried or re-gated round and a round with a live rerun follow their existing paths. Once both D10 evidence reads succeed, the executor can check for a conflict before applying `evaluateCi`. A conclusive conflict disposition under D4 has precedence even when some checks report results or the original CI deadline has arrived. If either CI evidence read fails, the normal read retry remains due.

1. Read the recorded PR in the canonical repo through `gh`. Validate the PR number, `OPEN` state, source repo and ref, target ref, and full head/base SHA fields. The branch and base ref names must match the change's branch and `execution.baseBranch`. The head must equal `round.commitSha` (H). Only `CONFLICTING` starts the Git proof. Step 2 takes B from origin. The PR view's `baseRefOid` is the base GitHub recorded at the PR's last synchronization, so it can trail the base branch and never pins B.
2. Read origin's head ref, which must be at H, and its base ref for the validated base name, whose head is B. Fetch their objects through the existing Git adapters, and run the same `mergeTree` prediction used in D13, with H first and B second. Require a successful prediction with at least one conflicting path. For an integration execution B is the current integration head. The promotion target and Start's base snapshot have no part in this proof.
3. Re-read PR identity and both origin refs after the prediction. They must still describe the same open PR, H, and B. These are the last observed remote pins. A GitHub or origin change after the final reads can race any local transaction, so the handoff names the observed base and the normal push and landing guards still govern later writes.

A nonmatching PR, mergeable or unknown state, failed or malformed response, clean merge prediction, unreadable Git data, or moved pin is inconclusive. A still-current local round goes through D10 with its original CI evidence and clock, including the missing, uncovered floor, pending, and rerun rules. The pull-request stage still owns `pr-closed`. A stale local stage yields to a new planner pass before applying either the conflict or ordinary CI. This protects a Stop or a newer result even when the extra read returns an inconclusive answer.

A single team tick can revisit a poll over ten planner passes. Spend at most one mergeability lookup for a given repo, PR, round and head in a tick. Only an exact conflict indication can incur one Git proof and one final PR identity lookup, so the bound is two GitHub PR reads for that key, including the recheck. Use the existing command timeouts. The tick remembers whether to fall through to ordinary CI or defer another conflict read until the next tick. It never uses an earlier positive proof to perform a later transaction. The next tick starts with a fresh budget and fresh observations.

### D2. One guarded transaction records the update

Gather the remote proof and manifest Git facts outside the transaction. In the transaction re-read the running execution and its revision/content, ownership, change state, generation and PR/branch identity, newest open round and newest submitted result, open task and its revision, and newest attempt. Compare with the authority captured before the asynchronous reads. Check the newest submitted result as well as the newest round because submission can commit before the planner creates its round. A Stop, task close, newer result, or revision that invalidates the stage wins. A revision arriving before this commit follows D9's normal revision path. This is a CI read, so it has no in-flight GitHub update whose outcome D9 must settle.

When D4 selects the update path on a current conclusive proof, retain any real CI evidence read for the round, supersede it, cancel its live round-only effects, clear its active waiting step and pass marker, and insert one owed `kind: update` attempt in the same commit. The immutable manifest answers the superseded round and result and carries `update: { base: B, files }`. The superseded round records the pre-review origin of that update so its lineage can be distinguished from D13. Reuse `commitAttemptInsert` for the current route and revision pins, with the additional guards above in the outer transaction. A refused insert rolls back the round and attempt changes. If the round still stands, it can try a fresh proof on the next tick without applying a CI stop as a consequence of the refused mint.

Keep the existing gating/no-step representation for an owed update. Supervision already derives an out update as agent-held work. A superseded round's CI evidence is history and cannot remain the change's active CI wait. Under D12, supersession spends no failed fix round, emits no CI stop, and requires no owner Retry. Under D13, this step takes no landing slot and creates no branch-update effect, candidate, or landing fact. An update result starts a new fix round with the usual push, PR reuse, CI and independent review before it can land.

### D3. Send the owed handoff through the existing keyed path

Dispatch from the stored attempt using the existing update renderer and attempt key. Re-read that the execution owns the change, the task is open, the target is still the current owed attempt for the same governing result, and the live hold/pause gate is open in the send transaction. Mail, assignment, and the attempt's stamp commit together. A covered change keeps the owed row until release. A newer result or a replacement attempt that already took over makes the old handoff ineligible. When a publication preserves the same owed work, use the owed successor rule to pin the current plan/task revision and route, keeping the conflict facts and sending only the current row. Apply Adapt, Restart, and removal follow their own existing replacement rules.

An interruption before the mint commit leaves the old round eligible for fresh evaluation on the next tick. An interruption after mint or before the send commit leaves an owed row for the normal tick, including the boot wake. After the send commits, the keyed assignment and stamp show that it was sent. A dispatch refusal follows the existing `instruction-failed` path. This reuses the round, attempt and assignment rows and the existing boot replan. It introduces no recovery mechanism or exclusive holder requiring a recovery-matrix row.

The pre-review transaction mints the owed update under a hold. D13's held `failedUpdate` continues to re-derive its landing update on release.

### D4. A proved conflict on an incomplete update consumes the existing fix budget

After D1 proves a conflict for result H against current base B, identify the governing attempt by the round's attempt ID and its immutable answer lineage. A first conflict with no governing pre-review update follows D2. For a result answering a pre-review update, or a correction carrying that same obligation, let B0 be the base named by that update. Read ancestry on exact Git commits. If H is proved to omit B0, take the D12 failed-fix-round path even if B advanced in the meantime. If H contains B0 and B is a strict descendant of B0, the proved conflict belongs to newer base work and follows D2 with B as the new named base. A missing or inconsistent lineage, unreadable ancestry, or a base whose advancement cannot be proved leaves ordinary D10 evidence and its original window in force. The pre-review origin is required for this rule. D13 landing updates continue on their existing path.

Apply D2's authority guards to the classification, including the answering attempt and its original update. On omission, decide the current open fix round failed once and persist its reason with the proof (H, B and paths), B0, and the update and answering attempt identities in the same transaction. Store the structured evidence in round metadata on the existing round row, keeping the CI evidence and its conclusions intact. The failure has no review verdict and cannot be re-gated by rejecting review findings. A poll whose authority moved before commit writes nothing. A committed failure remains due for D12 accounting before a later result can bypass that accounting. Recovery consumes the committed decision through the existing failed-round stage.

D12 accounts for one failed fix round and sends the existing correction below the configured limit, subject to its normal holds and keyed dispatch. The correction's answer lineage keeps B0 and names the pinned conflict evidence separately from any CI failures. A correction that still answers this obligation, including a replay or an existing diagnosis decision to continue the fix, retains that lineage. Repeated omissions therefore continue to count even when the correction is a `kind: fix` attempt. At the execution's existing limit the backstop opens one diagnosis without dispatching another correction. Existing diagnosis and owner decisions govern any continuation. The new decision uses the existing round row and D12 recovery, with no new stop reason, SQL schema or landing slot.

## Risks / Trade-offs

- **Identity can drift during a read.** Recheck remote pins after prediction and verify local authority immediately before the commit and the handoff. A late positive response cannot revive stopped, replaced, or closed work.
- **GitHub and Git can disagree or lag.** Require both the exact PR's signal and conflicting paths. An inconclusive read keeps the current round's CI deadline.
- **The team tick is single-flight.** A bounded lookup per key and Git work only after a matching conflict signal limit additional latency. A delayed read is not grounds for extending the CI window.

## Acceptance oracles

The tables are the expected outcomes for table-driven tests. `*` means the input is immaterial. Run the first positive row through `composePlanServices` with the real executor and Git adapters and a private `gh` stub. The stub also asserts which repo, PR, and commit were read. Its `baseRefOid` keeps GitHub's shape: the base recorded at the PR's last synchronization, which differs from origin's base head once the base advances. Test the other rows with controlled adapter or transaction seams and the real state transitions.

### Conflict read

| ID | Stage eligible | Both CI reads succeed | PR indication | Git proof and final pins | Observable outcome |
| --- | --- | --- | --- | --- | --- |
| P1 | yes | yes | exact open conflict | paths and pins match | Conflict decision is eligible before any ordinary CI outcome. One lookup, one proof, one identity recheck. |
| P2 | yes | yes | exact open conflict | inconclusive | Ordinary CI. At most one lookup, one proof and one identity recheck. |
| P3 | yes | yes | other | * | Ordinary CI. One lookup, zero Git proofs. |
| P4 | yes | no | * | * | Current stage stays due. Zero conflict lookups. |
| P5 | no | * | * | * | Existing stage decides. Zero conflict lookups. |

For P1, run empty CI before 30 minutes in the composed regression. Also cross the 30-minute boundary and test reported pending, failing, and green checks with a confirmed conflict. Run direct and integration bases with different heads. P2 covers no paths, missing objects/ref, Git failure, or a changed PR state/number/head/base or origin head/base in the recheck. P3 covers `MERGEABLE`, `UNKNOWN`, malformed or failed reads, closed PR, fork, SHA mismatch, and wrong source or base. P5 covers an unpushed round, no PR, a review already dispatched, a live rerun, carried CI, post-landing CI, and promotion CI. A Git proof result is reachable only after a matching conflict indication and successful CI reads on an eligible stage. Repeated passes on the same key exercise the lookup count in P1–P4. A different round or a new tick has its own budget.

### Ordinary CI on the current round

The rows below apply when ordinary CI has successful evidence reads. Classify evidence by the existing D10 order: empty evidence, final failure, pending, rerunnable failure, uncovered floor, then pass. A final failure means a check that cannot be rerun or failed again after its one rerun. The pending class includes a round waiting for fresh rerun results.

| ID | CI evidence | Time since window opened | Observable outcome |
| --- | --- | --- | --- |
| C1 | empty | less than 30 minutes | CI waits on the same round. |
| C2 | empty | at least 30 minutes | `ci-missing` with the window intact until owner Retry. |
| C3 | final failure | * | Existing failed-round path. |
| C4 | pending | less than 3 hours | CI waits on the same round. |
| C5 | pending | at least 3 hours | `ci-timeout` with pending checks named. |
| C6 | rerunnable failure | * | One rerun for the same commit. |
| C7 | uncovered floor | * | `ci-missing` with the uncovered floor named. |
| C8 | pass | * | Existing review path, with flaky history where applicable. |

### Commit and dispatch

For a round that reached P1, classify its next decision before attempting a write.

| ID | Governing pre-review update | Ancestry of its named base B0 | Observable outcome |
| --- | --- | --- | --- |
| L1 | known absent | * | Ordinary no-cost update against B. |
| L2 | known, including a correction carrying it | H omits B0 | D12 conflict failure carrying B0, H, B, paths and the governing attempts. Zero free updates. |
| L3 | known, including a correction carrying it | H contains B0 and B is a strict descendant of B0 | Ordinary no-cost update naming B. |
| L4 | known, including a correction carrying it | unreadable ancestry, or H contains B0 and B is not proved strictly newer | Ordinary D10 evidence and original window. |
| L5 | indeterminate | * | Ordinary D10 evidence and original window. |

| ID | Local authority | Selected decision | Transaction | Observable outcome |
| --- | --- | --- | --- | --- |
| M1 | replaced or stopped | * | * | Stale poll writes nothing. The newer result, revision, task close or Stop governs. |
| M2 | current | mint or failure | interrupted or refused | Round and attempt rows remain as before. A fresh proof can run next tick. |
| M3 | current | mint | committed | Superseded round and one owed update with H's round/result, B and files. Same failed fix count, zero CI stops, zero landing slots taken. |
| M4 | current | failure | committed | One failed fix round and pinned conflict evidence, with D12 due. Actual CI remains separately recorded. Zero new update attempts or landing slots. |

| ID | D12 standing for committed conflict failure | Count including this round | Observable outcome |
| --- | --- | --- | --- |
| B1 | due | below limit | Count one failure. One correction carrying B0 and the proof is due, held when covered. |
| B2 | due | at limit | Account for the failure in the backstop and open one diagnosis for the round. Zero corrections or free updates before an existing diagnosis decision. |
| B3 | already accounted | * | Replay adds no count, correction or diagnosis. |

| ID | Stored handoff standing | Gate | Send transaction | Observable outcome |
| --- | --- | --- | --- | --- |
| H1 | none, answered, superseded, or already out | * | * | Zero additional handoffs. |
| H2 | current owed | covered | * | Zero new mail. The attempt stays owed. |
| H3 | current owed | open | interrupted before commit | Zero new mail. The attempt stays owed. |
| H4 | current owed | open | committed | One implementing-group handoff and stamp for the stored update with its base and paths. |
| H5 | current owed | open | refused | Existing `instruction-failed` stop. Zero new mail. |
| H6 | current owed with replaced pins and the same work | * | * | A successor carries the same conflict facts with current pins. Its send follows H2–H5. Zero handoffs for the stale row. |

| ID | Restart boundary | Observable outcome after boot and eligible ticks |
| --- | --- | --- |
| R1 | mint not committed | A still-current conflict is proved anew, then one update is recorded and sent when eligible. |
| R2 | mint committed, send not committed | The original update stays owed under a gate or is sent once with the recorded pins when the gate opens. |
| R3 | send committed | Repeated wakes find the existing assignment and stamp. No second handoff. |

**Completeness.** Stage and read outcomes partition into P1–P5, with CI evidence partitioning C1–C8 by D10 precedence. After P1, L1–L5 partition the governing lineage and ancestry facts. L4 and L5 return to D10, while L1–L3 select a mint or failure transaction. A stale authority permits only M1. A current one follows M2 on rollback or M3/M4 on commit according to its selection. B1–B3 cover the first accounting below or at the limit and replay after accounting. The count cannot exceed the limit before a diagnosis decision. H1 exhausts ineligible update sends. Covered owed work follows H2, and open owed work takes exactly one of H3–H5. H6 selects the current owed row before applying those cases. Send attempts are unreachable under a closed gate or on an answered or displaced row. R1–R3 cover restarts around mint and send, while M2/M4 and B1–B3 cover restarts around conflict failure and accounting. The model uses these rows for seeded sequences of probe, result, revision, hold/pause, release, Stop, close, tick, refusal, replay, and restart. Inject interruption before and after each commit, including during a transaction before commit. Hold a read across a superseding write to exercise M1 on the production path.

### Properties

| Property | Invariant under generation | Generator and test seam | Seed | Cases |
| --- | --- | --- | --- | --- |
| I1 | Only proof of the current round and base can issue an update. | Vary PR/ref changes and local authority across awaited proof reads. Assert P1–P5 and M1 against the executor and real task/store rows. | `0x4741` | 40 |
| I2 | The ordinary update decision and mint commit together and spend neither a failure nor a landing slot. | Vary interrupted/refused writes at the mint boundary and replay over the same store. Assert M2–M3 and R1. | `0x4742` | 40 |
| I3 | The governing update is mailed at most once while eligible. | Interleave hold, pause, release, later result, revision, interruption, and boot around the mail transaction. Compare attempt and mail rows to H1–H6 and R2–R3. | `0x4743` | 40 |
| I4 | Inconclusive proof preserves ordinary CI and the per-tick read bound. | Generate evidence classes, elapsed times around both boundaries, and repeated passes per round and tick. Assert C1–C8 and P2–P5 against executor outputs and recorded adapter calls. | `0x4744` | 40 |
| I5 | Each committed omitted-base failure is counted once and consecutive incomplete corrections reach diagnosis at the configured limit. A proved new-base update remains free only once the named base is contained. | Generate limits 2–20, head/base ancestry pairs, correction sequences across holds, supersessions and restarts, and replays at failure and D12 commit boundaries. Use the real round, attempt, and diagnosis store seams and compare L1–L5, M1–M4 and B1–B3. | `0x4745` | 40 |

## Implementation contract

### Acceptance
- A1: A confirmed conflict that qualifies for the ordinary update path supersedes the current round and owes one update naming the base SHA and Git conflict paths. With the gate open and dispatch available, the implementing group receives its handoff on that tick without waiting for `ci-missing` or owner Retry.
- A2: The resolved result is a new fix round on the same PR. Its own CI and independent review gate it. An integration execution proves the conflict against its integration branch head.
- A3: Inconclusive proof follows ordinary CI with its original clock. Hold, pause, and restart preserve the governing update and its single keyed handoff.
- A4: A confirmed conflict on a result that omits its governing pre-review update's base fails the round through D12. At the configured limit this opens one diagnosis. A result containing the named base can get a no-cost update for a proved conflict against a strictly newer base.

### Invariants
- I1: A matching positive GitHub indication and conclusive Git proof on the rechecked head/base pins are required. A superseding local write prevents a stale decision or handoff.
- I2: Supersession, cancellation of live round-only effects, and the ordinary update mint commit together. That mint spends no failed fix round. Neither conflict disposition takes a slot or writes a remote ref.
- I3: The handoff and stamp commit together. A live gate defers mail and a later wake or restart sends only the eligible owed update.
- I4: The existing CI window and evidence rules govern inconclusive reads. Each eligible key has at most one mergeability lookup and at most one follow-up PR identity read per tick.
- I5: The failed-round decision and its pinned evidence commit together. One failed round consumes the fix budget once through D12. Each continuation of the same correction retains its named-base obligation and keeps conflict evidence separate from actual CI and review.

### Scope
- `src/server/plans/execution/**`
- `src/server/plans/landing/github.ts`
- `src/server/plans/landing/gitRemote.ts`
- `src/server/plans/planComposition.ts`
- `src/server/__tests__/execution*.test.ts`
- `src/server/__tests__/execution*Harness.ts`
- `src/server/__tests__/helpers/execution*.ts`
- `docs/architecture/plan-execution.md`

### Verification
- V1: The production-composed regression exercises P1, M3 and H4 through normal submission and verifies a fresh fix round, CI and review on the resolved result.
- V2: The fallback, lineage and integration tests exercise P2–P5, L1–L5 and C1–C8, checking arguments, deadlines and the bounded read counts.
- V3: The transactional tests and seeded model exercise M1–M4, B1–B3, H1–H6, R1–R3 and properties I1–I5.

### Excluded
- X1: Automatic merging before review, changes to owner Retry rights, changes to landing or promotion behavior, and database schema changes are outside scope.

## Migration Plan

Deploy with the existing round and attempt schema. Existing stopped changes use established owner Retry. Running, eligible rounds can take the new edge on a later poll. An already recorded update uses the same owed handoff and manifest shape as a landing update.
