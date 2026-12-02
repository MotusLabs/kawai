# Design

## Context

See [the proposal](proposal.md) for the PR #474 incident. In the archived [plan-execution design](../archive/2026-10-18-plan-execution/design.md), D10 decides CI from checks and statuses for one commit, D12 defines stops and owner Retry, and D13 first checks for a base conflict after a round passes. A conflicted pull request can report empty CI and never reach D13. The executor already knows how to give an update attempt back to the implementing group and replay an owed update handoff.

## Goals / Non-Goals

- Return a confirmed conflict from an ordinary pre-review CI poll, using the exact pushed round and the execution's base.
- Make the conflict decision durable and keep its dispatch subject to ownership, task revision, and the hold and pause gate.
- Keep carried-round CI, post-landing CI, promotions, and automatic branch updates in their existing stages. The change uses the existing database rows, commands, and landing slot.

## Decisions

### D1. Conflict proof runs before the ordinary CI decision

Use the ordinary CI stage after the push and pull request have settled, for a `gating` change with a numbered PR and its newest open round. The round has a pushed commit and has yet to dispatch review. A carried or re-gated round and a round with a live rerun follow their existing paths. Once both D10 evidence reads succeed, the executor can check for a conflict before applying `evaluateCi`. A confirmed conflict has precedence even when some checks report results, or when the poll falls at the original CI deadline. If either CI evidence read fails, the normal read retry remains due.

1. Read the recorded PR in the canonical repo through `gh`. Validate the PR number, `OPEN` state, source repo and ref, target ref, and full head/base SHA fields. The branch and base ref names must match the change's branch and `execution.baseBranch`. The head must equal `round.commitSha` (H). Only `CONFLICTING` starts the Git proof. The PR view supplies the base commit B to pin for that proof.
2. Confirm the two origin refs at H and B, fetch their objects through the existing Git adapters, and run the same `mergeTree` prediction used in D13, with H first and B second. Require a successful prediction with at least one conflicting path. For an integration execution B is the current integration head. The promotion target and Start's base snapshot have no part in this proof.
3. Re-read PR identity and both origin refs after the prediction. They must still describe the same open PR, H, and B. These are the last observed remote pins. A GitHub or origin change after the final reads can race any local transaction, so the handoff names the observed base and the normal push and landing guards still govern later writes.

A nonmatching PR, mergeable or unknown state, failed or malformed response, clean merge prediction, unreadable Git data, or moved pin is inconclusive. A still-current local round goes through D10 with its original CI evidence and clock, including the missing, uncovered floor, pending, and rerun rules. The pull-request stage still owns `pr-closed`. A stale local stage yields to a new planner pass before applying either the conflict or ordinary CI. This protects a Stop or a newer result even when the extra read returns an inconclusive answer.

A single team tick can revisit a poll over ten planner passes. Spend at most one mergeability lookup for a given repo, PR, round and head in a tick. Only an exact conflict indication can incur one Git proof and one final PR identity lookup, so the bound is two GitHub PR reads for that key, including the recheck. Use the existing command timeouts. The tick remembers whether to fall through to ordinary CI or defer another conflict read until the next tick. It never uses an earlier positive proof to perform a later transaction. The next tick starts with a fresh budget and fresh observations.

### D2. One guarded transaction records the update

Gather the remote proof and manifest Git facts outside the transaction. In the transaction re-read the running execution and its revision/content, ownership, change state, generation and PR/branch identity, newest open round and newest submitted result, open task and its revision, and newest attempt. Compare with the authority captured before the asynchronous reads. Check the newest submitted result as well as the newest round because submission can commit before the planner creates its round. A Stop, task close, newer result, or revision that invalidates the stage wins. A revision arriving before this commit follows D9's normal revision path. This is a CI read, so it has no in-flight GitHub update whose outcome D9 must settle.

On a current conclusive proof, commit together: retain any real CI evidence read for the round, supersede the round, cancel its live round-only effects, clear its active waiting step and pass marker, and insert one owed `kind: update` attempt. The immutable manifest answers the superseded round and result and carries `update: { base: B, files }`. Reuse `commitAttemptInsert` for the current route and revision pins, with the additional guards above in the outer transaction. A refused insert rolls back the round and attempt changes. If the round still stands, it can try a fresh proof on the next tick without applying a CI stop as a consequence of the refused mint.

Keep the existing gating/no-step representation for an owed update. Supervision already derives an out update as agent-held work. A superseded round's CI evidence is history and cannot remain the change's active CI wait. Under D12, supersession spends no failed fix round, emits no CI stop, and requires no owner Retry. Under D13, this step takes no landing slot and creates no branch-update effect, candidate, or landing fact. An update result starts a new fix round with the usual push, PR reuse, CI and independent review before it can land.

### D3. Send the owed handoff through the existing keyed path

Dispatch from the stored attempt using the existing update renderer and attempt key. Re-read that the execution owns the change, the task is open, the target is still the current owed attempt for the same governing result, and the live hold/pause gate is open in the send transaction. Mail, assignment, and the attempt's stamp commit together. A covered change keeps the owed row until release. A newer result or a replacement attempt that already took over makes the old handoff ineligible. When a publication preserves the same owed work, use the owed successor rule to pin the current plan/task revision and route, keeping the conflict facts and sending only the current row. Apply Adapt, Restart, and removal follow their own existing replacement rules.

An interruption before the mint commit leaves the old round eligible for fresh evaluation on the next tick. An interruption after mint or before the send commit leaves an owed row for the normal tick, including the boot wake. After the send commits, the keyed assignment and stamp show that it was sent. A dispatch refusal follows the existing `instruction-failed` path. This reuses the round, attempt and assignment rows and the existing boot replan. It introduces no recovery mechanism or exclusive holder requiring a recovery-matrix row.

## Risks / Trade-offs

- **Identity can drift during a read.** Recheck remote pins after prediction and verify local authority immediately before the commit and the handoff. A late positive response cannot revive stopped, replaced, or closed work.
- **GitHub and Git can disagree or lag.** Require both the exact PR's signal and conflicting paths. An inconclusive read keeps the current round's CI deadline.
- **The team tick is single-flight.** A bounded lookup per key and Git work only after a matching conflict signal limit additional latency. A delayed read is not grounds for extending the CI window.

## Acceptance oracles

The tables are the expected outcomes for table-driven tests. `*` means the input is immaterial. Run the first positive row through `composePlanServices` with the real executor and Git adapters and a private `gh` stub. The stub also asserts which repo, PR, and commit were read. Test the other rows with controlled adapter or transaction seams and the real state transitions.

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

| ID | Local authority after a positive proof | Mint transaction | Observable outcome |
| --- | --- | --- | --- |
| M1 | replaced or stopped | * | Stale poll writes nothing. The newer result, revision, task close or Stop governs. |
| M2 | current | interrupted or refused | Round and attempt rows remain as before. A fresh proof can run next tick. |
| M3 | current | committed | Superseded round and one owed update with H's round/result, B and files. Same failed fix count, zero CI stops, zero landing slots taken. |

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

**Completeness.** Stage and read outcomes partition into P1–P5, with CI evidence partitioning C1–C8 by D10 precedence. A current successful proof permits exactly one of M2 or M3. A stale authority permits only M1. A transaction cannot commit from stale authority. H1 exhausts ineligible sends. Covered owed work follows H2, and open owed work takes exactly one of H3–H5. H6 selects the current owed row before applying those cases. Send attempts are unreachable under a closed gate or on an answered or displaced row. The two commit points partition restart into R1–R3. The model uses these rows as its reference for seeded sequences of probe, result, revision, hold/pause, release, Stop, close, tick, refusal, replay, and restart. Inject interruption before and after both commits, including during a transaction before commit. Hold a read across a superseding write to exercise M1 on the production path.

### Properties

| Property | Invariant under generation | Generator and test seam | Seed | Cases |
| --- | --- | --- | --- | --- |
| I1 | Only proof of the current round and base can issue an update. | Vary PR/ref changes and local authority across awaited proof reads. Assert P1–P5 and M1 against the executor and real task/store rows. | `0x4741` | 40 |
| I2 | A conflict decision commits together with its update and spends neither a failure nor a landing slot. | Vary interrupted/refused writes at the mint boundary and replay over the same store. Assert M2–M3 and R1. | `0x4742` | 40 |
| I3 | The governing update is mailed at most once while eligible. | Interleave hold, pause, release, later result, revision, interruption, and boot around the mail transaction. Compare attempt and mail rows to H1–H6 and R2–R3. | `0x4743` | 40 |
| I4 | Inconclusive proof preserves ordinary CI and the per-tick read bound. | Generate evidence classes, elapsed times around both boundaries, and repeated passes per round and tick. Assert C1–C8 and P2–P5 against executor outputs and recorded adapter calls. | `0x4744` | 40 |

## Implementation contract

### Acceptance
- A1: A confirmed conflict during ordinary pre-review CI supersedes the current round and owes one update naming the base SHA and Git conflict paths. With the gate open and dispatch available, the implementing group receives its handoff on that tick without waiting for `ci-missing` or owner Retry.
- A2: The resolved result is a new fix round on the same PR. Its own CI and independent review gate it. An integration execution proves the conflict against its integration branch head.
- A3: Inconclusive proof follows ordinary CI with its original clock. Hold, pause, and restart preserve the governing update and its single keyed handoff.

### Invariants
- I1: A matching positive GitHub indication and conclusive Git proof on the rechecked head/base pins are required. A superseding local write prevents a stale decision or handoff.
- I2: Supersession, cancellation of live round-only effects, and the update mint commit together. The conflict decision spends no failed fix round, takes no slot, and writes no remote ref.
- I3: The handoff and stamp commit together. A live gate defers mail and a later wake or restart sends only the eligible owed update.
- I4: The existing CI window and evidence rules govern inconclusive reads. Each eligible key has at most one mergeability lookup and at most one follow-up PR identity read per tick.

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
- V2: The fallback and integration tests exercise P2–P5 and C1–C8, checking arguments, deadlines and the bounded read counts.
- V3: The transactional tests and seeded model exercise M1–M3, H1–H6, R1–R3 and properties I1–I4.

### Excluded
- X1: Automatic merging before review, changes to owner Retry rights, changes to landing or promotion behavior, and database schema changes are outside scope.

## Migration Plan

Deploy with the existing round and attempt schema. Existing stopped changes use established owner Retry. Running, eligible rounds can take the new edge on a later poll. An already recorded update uses the same owed handoff and manifest shape as a landing update.
