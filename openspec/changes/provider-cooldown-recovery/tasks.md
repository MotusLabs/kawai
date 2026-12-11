# Provider cooldown recovery tasks

## 1. Approval and implementation base

- [ ] 1.1 Record the owner's disposition of the proposal's evidence, restart, and control decisions. On the implementation task, pin its base and contract identity. Identify the landed Quota History reader and `LimitEventStore.cooldownAt`, the retained credit and incident regressions, and the landed Codex capacity path.
- [ ] 1.2 Run the named **Receipt, scope and crash boundary review** with the eligible independent advisor the Lead appoints. Record the inputs-only commit, blind other-family reading, author output commit, reconciled E/H/W and S/C oracles, and Lead decision before coding. Challenge the counterexamples behind `TrustDisplayIdentity`, `TrustResetAlone`, `UsePresentAtCutoff` and `SkipBootReconcile`.

## 2. First production path

- [ ] 2.1 Add the minimal limit-event migration and live weekly receipt branch from the real driver through the manager and usage store to the limit store and mailbox wake (D1–D3). Verify S1–S2 through the composed path. Observe the capacity tool and the original direct and worker-selected group mail with a fixed clock and no unrelated dispatcher wake. Prove `DropReceiptWiring`, `DropWakeWiring`, and `UseMergedWindows` each fail its named assertion. Record the exact head, outcomes and remaining scope in the advisory checkpoint, then obtain the Lead's next-scope decision.

## 3. Receipt eligibility and current routing

- [ ] 3.1 Finish live-source qualification and exact key/scope admission (D1–D2). Verify E1–E12, U1, H1–H7, S3–S5, S11, S14 and P1. Commit E/H as table-driven tests and exhaust their axes. Drive delayed and qualifying pulls through the real Claude SDK adapter. For session cadence, return a synthetic exact-key reading at the normalized reader input and exercise the existing `QuotaReaderService` and `publishSessionPull` composition. Check a session joining a worker request uses that request's original issue time. Use the real Z.AI parser for the mismatched-key control. Check worker-only display publication and replay leave cooling in place. Kill `OrderPullByReceipt` by removing the issue/observation gate with receipt ordering intact. Kill `DropSessionCadenceReceipt` by removing that publication's recovery input. Also kill `TrustDisplayIdentity`, `IgnoreProvider`, `IgnoreWindow`, `UseMergedWindows`, `AcceptEqualReceipt`, `TrustResetAlone`, `IgnoreReportStatus`, `IgnoreFullMeter`, `ReuseOldRecovery`, `PickOwnTieFirst`, `BroadenModelScope` and `IgnoreReadBoundary`.
- [ ] 3.2 Keep the wake inside normal dispatch and revalidate current cooldown for built-in picks (D3). Verify S1, S8 and the renewed-limit race in S9, including the plan supervision blocker read. Kill `DropWakeWiring`, `DropNormalGuards` and `ReuseStalePick`. Update the routing architecture bullet with the receipt, read-window and dispatch semantics.
- [ ] 3.3 Exercise the preserved credit, retry and capacity paths through their normal inputs. Verify S12 and P5 with the existing OpenRouter complete/partial-pull, baseline, higher-than-lowest, restart and never-park tests, the 429 retry, the Codex success/exhaustion/actual-quota witnesses and the Quota History cutoff regressions below. Kill `RecoverCreditFromPercent`, `PersistCreditRecovery` and `CoolOnRetry`.

## 4. Linked waits and restart

- [ ] 4.1 Anchor new park/resume pairs and group-less cooldown requeues to the delay's event in their writes. Advance only the existing outstanding schedule on the next pass. Verify W1–W5, S9–S10, S13 and P3 with real ownership, normal priority, alternate blockers, parked-state publication, and park count. Commit the W table and exhaust the axes. Kill `AdvanceUnlinkedWaits`, `SkipCurrentLinkCheck`, `MakeAnotherResume` and `EmitParkOnRetime`.
- [ ] 4.2 Reconcile committed evidence and still-owed waits at startup and cycle start. Verify C1–C7 and P3–P4 with a reopened file-backed database, including rollback between the two schedule writes and a stop after commit before notifications or delivery. Kill `WakeBeforeCommit`, `SplitScheduleWrite`, `SkipBootReconcile`, `ReissueAfterPush` and `LoseRecoveryOnRestart`. Install the design's entry in `docs/recovery-matrix.md` with its exact passing test citation.

## 5. Cutoff reads and limit tax

- [ ] 5.1 Extend `LimitEventStore.cooldownAt` and pass the retained receipt time and recording order through `loadMetricsInputs` into historical limit tax (D4). Verify S4, S6–S7, S10–S11 and P2 through the real store, metrics reader and stored report path, with before/at/after receipt, separate baseline clipping, no overlap double count, actual park time, and unchanged frozen versions. Kill `UsePresentAtCutoff`, `CutAtReportedReset`, `OmitRecoveryFromMetrics`, `DoubleCountWindows` and `EmitParkOnRetime`. Update the metrics architecture bullet and retain the Quota History cutoff regressions below.

## 6. Integration verification

- [ ] 6.1 Run the S1–S14 and C1–C7 witnesses on the final committed head. Re-run the S1–S2, S14 and C3 production probes against `DropReceiptWiring`, `DropWakeWiring`, `UseMergedWindows`, `OrderPullByReceipt`, `DropSessionCadenceReceipt` and `SkipBootReconcile` after any wiring or integration change. Run the preserved tests below and the affected manager usage, routing, wait reasons, limit outcomes/resumes, capacity, metrics reads, Quota History and recovery-matrix suites. Record the mutant edit, failing assertion, source pin and restored blob for every named probe.
- [ ] 6.2 Run strict OpenSpec validation, literal citation and `@covers` checks, the clean committed pinned `bun run check --full-properties` and `scripts/verify-result.ts --commit` with the coverage map. Include E/H/W, S/C and P1–P5 in that map with exact passing titles and named failed mutants from tasks 2–5. The result records the first-path `DropWakeWiring` and restart `SkipBootReconcile` failures and the restored head. Supply the result for exact-commit independent review.

## Scenario coverage for implementation

Rows marked planned name the test and literal title to add. Preserve the
existing cited assertions. Supply the matching `@covers` annotations for
these delta scenarios in the implementation change. Table, property and
mutation coverage are additional checks from tasks 2–6.

### profile-limit-handling

| Requirement and scenario | Oracle and test |
| --- | --- |
| Profiles cool down after a final limit event / Only the limited profile cools | Existing `src/server/__tests__/teamRouting.integration.test.ts` › `a glm limit forwards progressed work to the default member, and later mail skips the cooling profile` |
| Profiles cool down after a final limit event / Profiles of one provider cool together | Existing `src/server/__tests__/teamRouting.integration.test.ts` › `a glm limit keeps juniors mail off glm-flash while its provider cools` |
| Profiles cool down after a final limit event / A model-scoped window cools one profile | Existing `src/server/__tests__/limitEvents.test.ts` › `a model-scoped window cools one profile` and `src/server/__tests__/routingRouterProviders.test.ts` › `a forward from a model-scoped limit may reach the provider's other model` |
| Profiles cool down after a final limit event / A short later window does not release a weekly one | Existing `src/server/__tests__/limitEvents.test.ts` › `a short later window does not release a weekly one` |
| Profiles cool down after a final limit event / Events recorded before providers | Existing `src/server/__tests__/limitEvents.test.ts` › `events recorded before providers cool their profile alone` |
| Profiles cool down after a final limit event / Transient retry | S12, existing `src/server/__tests__/limitEvents.test.ts` › `retried attempts alone never cool` with a real retry/success control in task 3.3 |
| Profiles cool down after a final limit event / Fresh weekly usage wakes queued work | S1, planned `src/server/__tests__/providerCooldownRecovery.integration.test.ts` › `a live weekly receipt recovers capacity and dispatches already queued mail once` |
| Profiles cool down after a final limit event / Independent routing constraints still apply after recovery | S8, planned `src/server/__tests__/providerCooldownRecovery.integration.test.ts` › `recovery recomputes waiting reasons while independent dispatch constraints stand` |
| Limit failures on claimed messages are resolved / Close reset parks | Existing `src/server/__tests__/limitOutcomes.test.ts` › `close reset with progress parks on the same agent with a resume at the reset` |
| Limit failures on claimed messages are resolved / Far reset forwards | Existing `src/server/__tests__/limitOutcomes.test.ts` › `far reset with progress forwards to the group with a handoff package excluding the profile` |
| Limit failures on claimed messages are resolved / No progress releases | Existing `src/server/__tests__/limitOutcomes.test.ts` › `no progress releases the message to its group queue` |
| Limit failures on claimed messages are resolved / Released direct work retries early on the same target | W3, planned `src/server/__tests__/providerCooldownWaits.integration.test.ts` › `a group-less quota requeue advances on its existing direct target` |
| Parked work resumes on the same agent / Resume after reset | Existing `src/server/__tests__/limitOutcomes.test.ts` › `the resume turn continues the parked work; success unparks it` plus normal-time dispatch in the W3 test |
| Parked work resumes on the same agent / Resume goes before other direct mail, Parked agent skipped, Recovery advances the existing parked resume | W3 and S9, planned `src/server/__tests__/providerCooldownWaits.integration.test.ts` › `same-holder resumes win normal direct priority at reset or earlier recovery` |
| Parked work resumes on the same agent / Human message to parked agent | Existing `src/server/__tests__/limitOutcomes.test.ts` › `a successful human turn cancels the scheduled resume and unparks` |
| Parked work resumes on the same agent / Recovery cannot revive replaced or in-flight work | W1–W2 and S9, planned `src/server/__tests__/providerCooldownWaits.integration.test.ts` › `recovery respects the winning link, ownership and in-flight resume` |
| Parked work resumes on the same agent / A durable recovery repairs a missed resume wake | C3, planned `src/server/__tests__/providerCooldownRestart.integration.test.ts` › `a committed quota recovery advances the same waiting resume once after restart` |
| Fresh time-window usage qualifies for early recovery / An earlier reset and usable headroom corroborate recovery, Full or non-allowed usage takes precedence over an earlier reset, Future reset estimates do not decide recovery | H1–H7, planned `src/server/__tests__/providerCooldownEvidence.test.ts` › `headroom decides recovery with or without an elapsed earlier reset` |
| Fresh time-window usage qualifies for early recovery / An elapsed reset without a usable window cannot recover cooling | E5, H7 and S2, planned `src/server/__tests__/providerCooldownRecovery.integration.test.ts` › `status-only receipts cannot recover a new final from carried-forward usage` and the H table for the reset-only variant |
| Fresh time-window usage qualifies for early recovery / Old or simultaneous receipts do not clear cooling, Recovery requires the exact provider and window, Unsupported and missing event identities retain their cooldown, A receipt at the natural expiry does not recover the event | E1–E12 and S11, planned `src/server/__tests__/providerCooldownEvidence.test.ts` › `only a timely exact receipt for an identified time-window final can end cooling` with a matching source-attribution control through task 3.1's live adapter |
| Fresh time-window usage qualifies for early recovery / Late replies to pre-limit pulls preserve cooling, An unproven pull cannot supply fresh headroom, A post-limit pull recovers at server receipt, Worker-only observations and replay leave cooling in place | E10–E12, H1–H2, S14 and P1, planned `src/server/__tests__/providerCooldownRecovery.integration.test.ts` › `only proven post-limit live pulls recover cooling at receipt` |
| Fresh time-window usage qualifies for early recovery / A model-scoped receipt ends only the scoped event | S5, planned `src/server/__tests__/providerCooldownEvidence.test.ts` › `an exact scoped receipt recovers only the event's originating profile` |
| Recovered time windows keep their receipt cutoff / Recovered windows leave other cooling in place, A new final limit supersedes a recovered event, Latest final event wins a tie | S3–S4 and S6, planned `src/server/__tests__/providerCooldownEvidence.test.ts` › `each window keeps its own final event at ties, recovery and renewal` |
| Recovered time windows keep their receipt cutoff / Recovery evidence survives restart, An event recorded before restart can recover | C3, C5 and S13, planned `src/server/__tests__/providerCooldownRestart.integration.test.ts` › `an upgraded or reopened limit can recover and its cutoff survives a second reopen` |

### team-process-metrics

| Requirement and scenario | Oracle and test |
| --- | --- |
| Cooling time follows the routing rule / A shorter reset supersedes a longer one | Existing `src/server/__tests__/limitEvents.test.ts` › `a five-hour reset superseded a minute later by a one-minute reset counts about two minutes` |
| Cooling time follows the routing rule / A short later window does not shorten a weekly one | Existing `src/server/__tests__/metricsFamilies.test.ts` › `capacity: the tax follows the router — a weekly window outlives a later sibling window` |
| Cooling time follows the routing rule / Event outside the read cutoff | S11, existing `src/server/__tests__/limitEvents.test.ts` › `a 30-hour reset is cut when the router read window drops it, and clipping to a window` |
| Cooling time follows the routing rule / A sibling model's provider-scoped event counts | Existing calculator test `src/server/__tests__/metricsFamilies.test.ts` › `capacity: a provider event spreads the tax to its silent sibling; a model-scoped window does not`. Extend S5 through the real metrics input in 5.1 with both profiles represented in the existing query population |
| Cooling time follows the routing rule / A fresh receipt cuts off historical cooling at receipt, A later receipt leaves a frozen report alone | S7, planned `src/server/__tests__/providerCooldownMetrics.integration.test.ts` › `a durable receipt clips cooling at the cutoff without rewriting frozen advice or reports` |
| Cooling time follows the routing rule / Overlap and renewed limits use their own intervals | S6, planned `src/server/__tests__/providerCooldownMetrics.integration.test.ts` › `overlap and renewal contribute their union to each metric window` |
| Cooling time follows the routing rule / Recovery and actual park time are counted separately | S10, planned `src/server/__tests__/providerCooldownMetrics.integration.test.ts` › `parked hours follow actual settlement after a receipt shortens cooling` |

### Landed regression controls

| Behavior | Existing test |
| --- | --- |
| S12, partial and complete credit pulls | `src/server/__tests__/chatSessionManager.provider-usage-cadence.test.ts` › `a pull whose credits meter dropped out does not end a credit cooldown (probe B)` |
| S12, process-local credit lifetime | `src/server/__tests__/limitEvents.test.ts` › `Restart during a credit cooldown: a fresh store applies only the hour, whatever later pulls report` |
| S12, Codex capacity success | `src/server/__tests__/codexCapacityManager.test.ts` › `W1: delivered mail through a capacity failure then success keeps its claim and receipt, completes once and cools nothing` |
| S12, Codex capacity exhaustion | `src/server/__tests__/codexCapacityManager.test.ts` › `W2: delivered mail through an exhausted capacity window ends in one ordinary failure with no quota mailbox resolution or cooldown` |
| S12, actual Codex quota failure after capacity | `src/server/__tests__/codexCapacityManager.test.ts` › `W3: a retry that ends on an actual usage limit records the quota event, cools the home and resolves the mail exactly as without capacity` |
| S13, separate unheld human resume | `src/server/__tests__/limitResume.integration.test.ts` › `the incident: a limited human chat is paused, then resumed at the reset naming both lost agents` |
| D4, advice restart reconciliation | `src/server/__tests__/adviceEpisodeBoundaries.test.ts` › `R5: a restart after a resolved episode and a crash-gap limit anchors advice at the episode and the new limit only` |
| D4, past-cutoff credit evidence | `src/server/__tests__/adviceEpisodeBoundaries.test.ts` › `R5: an assessment made after a credit return reads the router cooldown at its own cutoff, first new then resolved` |
