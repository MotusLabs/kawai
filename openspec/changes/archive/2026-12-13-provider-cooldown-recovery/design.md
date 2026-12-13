# Provider cooldown recovery design

## Context

The base is `7fe23b2cf0224ac708f133d9a6bc854a623d01d0`. *Profiles cool
down after a final limit event* in `profile-limit-handling` defines
provider and model scope. The driver's `onLimitEvent` callback in
`src/server/chat/ChatSessionManager.ts` records the failure, finality,
provider, window and reset in `SessionMailbox.limits`.
`src/server/team/routing/limitEvents.ts` backs group routing, direct
recipient eligibility and `team_capacity`. `SessionMailbox.start()`
already subscribes to limit recording to wake dispatch. `UsageLimitStore`
holds display reports and can carry old windows forward on a status-only
update. It currently has no recovery input. For limit tax,
`loadMetricsInputs` in `src/server/metrics/metricsQuery.ts` reads the event
rows and `capacityObservations` uses `coolingTimeline`.

Quota History landed `QuotaReaderService`, `ManagerQuota` and the read-only
`LimitEventStore.cooldownAt` used by `managerAdvice.ts` in `48a0bcbb`
(archived in `b346af14`). The cutoff query already handles in-process
credit returns, and the timeline already unions windows and clips them to
the read horizon. Extend those paths with the receipt and tie order for
the four recoverable keys.

Codex capacity recovery landed in `a94d92fb` and was archived in `4b9cc4fb`.
The *Codex capacity recovery* entry in `docs/architecture/chat.md` describes
the bounded in-turn retry of `serverOverloaded`. It emits no limit event,
keeps delivered mail claimed while retrying, and has no persisted retry
state. Exhaustion ends as an ordinary failure. A later actual quota failure
still records a limit event. Both are regression controls.

## Goals / Non-Goals

**Goals.** Give current routing and historical readers one event-specific
recovery cutoff. Make the existing mailbox retry promptly while preserving
its ownership and eligibility checks.

**Non-goals.** Manual clear controls, new polls, account aliasing, new window
key inference, and changes to credit semantics or standalone human
limit-resume scheduling are outside this contract. Owner choices are listed
in the proposal.

## Decisions

### D1. Admit evidence from the live receipt

Attach the recovery input at the `ChatSessionManager` publications to
`UsageLimitStore`. The existing entry points are `recordProviderReport`
for agent callbacks, `claimProviderUsagePull` for the spawn-time endpoint
read and `publishSessionPull` for live session cadence. Use the accepted
**incoming** report before window carry-forward or publication. The store's
older-report rejection applies even when the display would render the same
value. A failed, status-only, no-data, ambiguous or replayed report cannot
supply fresh evidence. Use the original server receipt timestamp from the
live source, including when an in-flight result is shared or redelivered.

A pull also needs timing independent of response completion. Capture the
issue time at the actual SDK control invocation or provider request and
carry it with that reply. If issuance is unavailable, use a trustworthy
provider observation time bound to the exact returned window. Receipt
time, a reset schedule and a cached observation cannot stand in for either.
Use the server clock for issuance and receipt. A provider sample time must
be comparable on that same time basis. The reader already exposes
`QuotaSettlement.startedAt` and `settledAt` to history. Carry proof from
the actual invocation through the live reply, including when a session
joins an already-issued worker pull. Proven timing must be in `(E, R]`,
with final event time `E` and server receipt time `R`.
Known issuance or observation at or before `E` vetoes recovery even if
another stamp is newer. Missing proof or invalid timing also vetoes it.
For raw unsolicited pushes the existing receipt-order rule applies. A
qualifying pull still ends cooling at `R`.

Bind the report to a known provider at the source. For a Claude callback,
require the current admitted process and verified quota provenance. For
host-login reports or pulls, use `hostLoginProvider` on the selected
provider and verify the admitted route uses its stored login
(`credentialsPathFor`). For an endpoint read, require its actual
request target and a matching live session account at publication. The
reader's `isCurrentAccount` also admits a sole worker account for display,
so that check by itself gives insufficient recovery provenance. Decline
recovery from a retired launch, a target superseded during a pull, an
unverified account, a gateway's unrelated host-login fallback, or
`providerOf`'s fallback to a profile key. `sharesLoginWith` stays diagnostic.
Worker-only settlements may still publish through `ManagerQuota.settled`
for the current account. They and replay supply no recovery input. A shared
result can qualify through its live session publication, using its original
timing. Recovery adds no poll or observation-side dispatch.

Require one fresh, usable normalized reading for the exact key. Only
`five_hour`, `seven_day`, `seven_day_opus`, and `seven_day_sonnet` are admitted
in this change. A Claude push needs explicit `allowed` status. For a
structured usage report, require recognized severity on its normalized
meters (`normal`, `warning`, `critical`) and an `allowed` aggregate.
A successful, correctly bound SDK or own-endpoint reading can establish
allowed under its existing schema when that schema has no severity and the
reading proves headroom. Preserve the usage display's compatibility
defaults. Add internal provenance through `claudeRuntimeViews.ts` and
`runtimeEvents.ts` where host display projection currently loses the
package report's source or status proof. Match normalized keys literally.
Claude SDK pulls already emit the four exact keys. A structured key such
as `weekly_all` or `weekly_scoped:Opus`, a Z.AI `zai:<type>` key from
`zaiQuotaLimit.ts`, or an OpenRouter meter cannot stand in for one. Codex
home quota failures record `window: null`, and their reports use
`codex:primary` and `codex:secondary`. Session-budget, windowless gateway,
unknown-window and credit events stay on their existing paths.

For a match at receipt `R`, use finite `0 <= percentUsed < 100` and allowed
status as the availability proof. An observed earlier reset in this
draft is corroborated only when the event has a valid announced reset
`S`, the matching report has usable headroom, and its valid reset instant
`T` satisfies `E < T <= R` and `T < S`, with `E` the limit event time.
A future earlier timestamp is a revised schedule. An equal, expired
before-event, missing or malformed timestamp conveys no reset evidence.
An elapsed earlier timestamp can accompany full, warning or limited
usage. In that case the current usage wins and there is no recovery.
Even with corroboration, cooling ends at `R`. Table H covers the
contradictory-report controls.

### D2. Keep recovery with the event

`LimitEventStore` owns admission and the effective end. Add a nullable
recovery receipt time to the durable limit event. Keep its provider, profile,
window, finality, original reset and payload as recorded. A qualifying
receipt can mark any still-nominally-active final event of that exact
provider and key, each by its own event id. Selecting the latest applicable
event remains a read rule. This permits the same receipt to cover two
events of one scope without making a new cooldown or copying a
provider-wide “clear” flag. A closed event stays closed, including when a
later report is full. Only a later final event or another existing limit
can make an affected worker cool again.

Compare event time and receipt in server milliseconds. Require
`E < R < naturalEnd`, with `naturalEnd = min(valid original reset or E + 1h,
E + 24h + 1ms)`. The last term reflects the inclusive 24-hour event
selection. Same-millisecond receipts cannot end a final event even if
their callbacks run afterwards. A future or invalid receipt cannot recover
an event. For a pull also apply D1's timing proof to each candidate event.
Use the latest relevant final of a window, including recovered ones,
before examining its end. For the four keys use `(at, rowid)` in
every projection, in global recording order at a tie, with the event
deduplicated by id. A receipt between two finals can recover the first
only. A retry cannot replace either. The effective wait is the latest
remaining end across windows. The advertised reset or fallback for an
active, unrecovered event retains its existing meaning even if it is
outside the read horizon.

Provider-wide keys cover applicable sibling profiles under D8.
`seven_day_opus` and `seven_day_sonnet` each cool only the profile that
recorded the event. A report may carry an exact scoped key even when
received from a sibling driver. It can end the event for its originating
profile only. The provider's cooldown excludes both scoped keys. A
missing stored provider or window keeps the old cooling scope and end.

Write matching events' first recovery times in one transaction. Use a
conditional update on unrecovered rows. Publish a distinct notice after
commit if any row changed. Do not send a synthetic limit event to
`LimitOutcomes`. An unsuccessful write leaves the previous cooldown and
mail state in force. Report the failure through the existing internal
error path and allow subsequent fresh evidence. The usage display can
still record the incoming report.

The in-memory approach used by credit would restore a resolved weekly
wait after a restart and lose its end in limit tax. The Quota History
observation store owns a different retention and purpose, with account
aliases and replayed observations. The time-window event needs only the
timestamp of its committed recovery, which shares its existing 15-day
retention. The receipt is the only new durable usage evidence, and the
stored provider id remains the routing scope. After restart, a new receipt
can recover an eligible stored event and committed recoveries are already
visible. Credit keeps its baseline and higher-than-lowest rule in memory,
with a one-hour bound for events loaded after restart.

### D3. Wake dispatch and reconcile waits by their cause

Subscribe `SessionMailbox` to committed recovery when it starts and remove
the subscription on teardown. Wake its coalescing dispatcher via
`notify()`, even when all mail is already queued. The pass reads fresh `cooldownFor` and
`providerCooldownUntil`, recalculates built-in wait reasons and timers,
publishes reason changes, and checks the existing handoff recovery
notes. `TeamCapacity` reads the same store without writes or fetches.
`supervisionRuntime` reads these same blockers via `waitingFor` and reads
the holder's cooldown and parked time from the stores. A recovery
creates no assignment, plan retry, alert, or release of a holder.
The same pass honors rule holds, owner affinity, plan ownership and
holds, worktree and worker restrictions, caps including pending spawns,
and busy, card or unavailable recipients. For built-in picks, recheck
applicable time-window cooling at claim and before push after any await,
including the first push after a reserved spawn. Preserve the stale-pick
and reservation cleanup paths when a new limit invalidates a pick.
Explicit routing rule overrides and credit follow their existing policies.
Recheck an affected cooling constraint at its actual read-window expiry
if earlier than its advertised reset.

Ordinary due group and direct mail need no schedule write. A
cooldown-generated future schedule does. Make the new link to the exact
delay-causing event atomic with the park and its resume in `LimitOutcomes`,
including parks from an agent-started turn and replaced resumes. Likewise
make the link atomic with the delayed requeue of group-less direct work.
Preserve `onLimit` choices and park limits.
A receipt may commit while the turn is resolving or awaiting `onLimit`.
The next pass also sees any park or delayed release committed after
that receipt. Older parks and independent scheduled mail lack a
provable anchor and keep their original schedule.

Reconcile during held startup after claim recovery, and in the existing
dispatcher's `beginCycle` before recipient selection. Read only current
outstanding linked waits with durable recovery and an advance still owed.
For a valid parked pair, advance `parkedUntil` and the resume's `deliverAt` to the
earlier receipt in one conditional transaction, with committed
mailbox notifications for the changed work and resume. The manager's
existing `refreshParked` subscriber publishes the new badge and schedule
from the work row. Keep the holder, claim, resume id, parked state,
count and priority. A group-less released direct row only changes its
due time. Re-read the current state, holder or target, anchor and resume
link inside that transaction. Missing, in-flight, cancelled, forwarded,
settled or replaced work cannot be retimed by stale evidence. A re-park
that schedules a new wait writes its own anchor. The schedule is when
the mail becomes due. Delivery still waits for other cooldowns and
normal constraints. A due parked resume has its existing priority over
other normal direct mail. Make the link and schedule updates without a
new `parked` event or synthetic end of the existing park episode.

A crash between receipt and wake leaves a durable receipt and an
identifiable schedule to advance. Reuse `SessionMailbox.start()`'s held
startup boundary and ordinary claim and transcript reconciliation.
If a schedule write rolls back, the linked wait remains owed and a
subsequent dispatch pass or restart retries it from the same facts.
Normal startup creates no extra mail and successful retiming publishes
no duplicate. Keep the scan bounded to affected active links using the
event identity and waiting state, with no new polling loop or exclusive
slot.

### D4. Read the event as of the requested cutoff

Extend the landed `LimitEventStore.cooldownAt`. At cutoff `C`, a time-window
event participates when recorded at or before `C` and within routing's
read window for `C`. The saved receipt applies if `R <= C`. Take one now
value for the current routing view. Both paths select the same event
per window, then apply reset, fallback and recovery. Keep the underlying
limit event timestamps and Quota History's separate credit evidence and
cutoff logic. A past assessment cut before `R` must still see cooling even
when it is computed after `R`. Any subsequent normal evaluation at or
after `R` can see the early end. Stored assessments and frozen reports
keep their recorded evidence.

Pass the retained recovery time and recording order through
`loadMetricsInputs` into `capacityObservations` and `coolingTimeline`.
For each relevant final time-window event the
half-open span starts at `E` and ends at the earliest of natural expiry,
the next applicable final of its window, or its own recovery.
Union spans once per profile, then clip to the metric's `[from, end)` and
baseline separately. At `end = R` the duration includes the time
leading up to receipt; at `C = R` the instantaneous query no longer
sees that event cooling. A receipt beyond a requested end cannot change
its total. Keep the existing population from `loadMetricsInputs`, provider
attribution, catalog-free proposal-outcome reads, live cache periods and
report snapshot boundaries. Apply the provider's intervals to profiles in
that population. Parked hours use actual park transitions. Credit
contributes only its existing durable limit tax evidence.

## Risks / Trade-offs

Status-only frames can refresh a display that still contains an old meter.
The live witness pairs that case with the same receipt path carrying a new
meter. Per-event timestamps isolate renewed limits and other windows.
Schedule writes recheck current anchors and the delivery path rechecks
eligibility when recovery races park creation, cancellation or first push.
Historical cutoffs can only be reconstructed from retained records.

## Migration Plan

Add nullable internal fields in the next numbered migration on the
implementation base. Existing rows start with nulls. Use keyed matching
and bounded scans. Verify a pre-feature event, legacy park and credit
event on an upgraded fixture. Follow the existing database backup,
migration and newer-schema refusal rules.

## Acceptance oracles

Times and provider ids below are synthetic. In the tables, `*` means any
value in the named axis. The reference model derives outcomes from commands,
its own event list and linked wait ids, without calling the production
eligibility function or calculating expected results from the rows it checks.

**Table E. An incoming receipt and a single event.** Event is an eligible
final with valid time, provider and supported key, or other. Saved means a
previous valid recovery. Identity is exact, unverified, different provider,
or wrong window (other, absent, inherited or ambiguous key). An explicit
exact key can still have an unusable meter. A supplied
unverified source takes that bucket. Order first classifies the receipt as
invalid (malformed, future or rejected as older), before, tied, expired
(at or after the natural end), or timely. For a timely receipt in
`(E, naturalEnd)`, a pull with known issuance or observation at or before
`E` is **stale pull**. Otherwise a pull that lacks valid timing proof is
**unproved pull**. The **inside** bucket is a timely push or a timely pull
with valid post-event proof.
For an otherwise ineligible event, independent axes can still be varied
with a timed test fixture, for example a non-final or windowless event.

| Id | Event | Saved | Identity | Order | Observable result |
| --- | --- | --- | --- | --- | --- |
| E1 | other | no | * | * | No receipt saved; retain prior routing behavior |
| E2 | eligible | yes | * | * | First receipt and result stand; no new wake |
| E3 | eligible | no | unverified | * | Same cooldown, no recovery wake |
| E4 | eligible | no | different provider | * | Same cooldown, no recovery wake |
| E5 | eligible | no | wrong window | * | Same cooldown, no recovery wake |
| E6 | eligible | no | exact | before | Same cooldown, no recovery wake |
| E7 | eligible | no | exact | tied | Same cooldown, no recovery wake |
| E8 | eligible | no | exact | expired | Natural expiry, no receipt saved |
| E9 | eligible | no | exact | invalid | Same cutoff behavior, no receipt saved |
| E10 | eligible | no | exact | inside | Use Table H, including a proven post-limit pull |
| E11 | eligible | no | exact | stale pull | A late reply cannot end cooling or wake dispatch |
| E12 | eligible | no | exact | unproved pull | Same cooldown, no recovery wake |

U1 is event other with a valid saved recovery. Only an eligible final can
have that fact. The E product has 112 tuples. U1 takes 28. E1 and E2 take
28 each, E3–E5 take seven each and E6–E12 take one each.

**Table H. Exact eligible evidence after E10.** Headroom is finite usage
from zero to strictly below 100, full is 100, and an unusable meter is
an explicit window with a missing or invalid percentage. If an adapter
drops that window on normalization, the incoming report follows E5.
Non-allowed includes warning, limited, and unproved allowed status.
The reset axis classifies the timestamp comparison alone, so a timestamp
can be elapsed and earlier even when the report fails the headroom test.
All 12 tuples have exactly one row.

| Id | Status | Meter | Reset timestamp | Observable result |
| --- | --- | --- | --- | --- |
| H1 | allowed | headroom | elapsed earlier | Ends at receipt, corroborated reset |
| H2 | allowed | headroom | other | Ends at receipt, including when an earlier reported reset is still in the future |
| H3 | allowed | full | elapsed earlier | Full-window control, original cooling stands |
| H4 | allowed | full | other | Original cooling stands |
| H5 | non-allowed | * | elapsed earlier | Status control, original cooling stands |
| H6 | non-allowed | * | other | Original cooling stands |
| H7 | allowed | unusable | * | Reset-only or invalid-meter control, original cooling stands |

**Table W. A currently stored wait at reconciliation.** Anchor is proved
when linked to the recovered event. State is outstanding (current parked
pair with an unclaimed queued or awaiting-request resume, or group-less
direct requeue still waiting on its own target), or other. Due time is
later than R, at or before R, or unreadable. All 12 tuples have one row.
An absent timestamp can be represented by a legacy or inconsistent row.

| Id | Anchor | State | Due time | Observable result |
| --- | --- | --- | --- | --- |
| W1 | unproved | * | * | Same schedule and holder |
| W2 | proved | other | * | Same rows, no new mail |
| W3 | proved | outstanding | later | Existing due time advances to R; state, priority, holder, count and linked resume id stand |
| W4 | proved | outstanding | at or before | Earlier or equal schedule stands |
| W5 | proved | outstanding | unreadable | Same rows, no new mail |

**Table S. Sequence witnesses for routing and history.** These are
instances of the reference model over E/H/W with the event-selection rule,
the existing mail state machine, and interval clipping.

| Id | Stimulus | Observable result |
| --- | --- | --- |
| S1 | Weekly reset well ahead. Live allowed weekly 0% then duplicate receipt | Capacity before and after agrees with routing. The due, eligible mail is delivered once. No unrelated mail is sent |
| S2 | Old weekly headroom survives display merge. Final weekly event, then an allowed status-only frame | Display can still show the old meter. No recovery, no push, same cooling reason |
| S3 | Exact weekly receipt, then a later weekly final and an old receipt replay | First event stays ended. New end and waiting reason return until a receipt strictly after the second final |
| S4 | Two finals of one key at tied times in distinct profiles of the same provider, then a tied receipt | Last committed final wins the tie in current and as-of reads. Tied receipt leaves it cooling |
| S5 | Both model-scoped finals, a sibling receipt for just one key, and a different provider final | Only the matched originating profile loses that wait. Independent provider-scope and other-model waits remain |
| S6 | Two account windows overlap, first recovery at 09:10 and another final later | Current end uses the residual window. Historical union splits at the applicable limits and clips baseline separately |
| S7 | At 09:00 final, receipt 09:10, read at 09:05, 09:10 and later, then reopen | Cutoff query is cooling before 09:10 and clear at and after. Historical totals are five, ten and ten minutes in the single-window fixture. Frozen advice/report remain unchanged |
| S8 | A held, capped, owner-affine, selector-restricted or unavailable target also loses a cooldown | Other blockers survive, with fresh waiting reasons; no bypass, ownership change or spurious push |
| S9 | Recovery races park creation, re-park, handoff, cancel, resume claim, or a built-in pick awaiting prepare/spawn | A late-created matching park advances. Current anchors and guarded claims win; each eligible resume is pushed once and to its holder |
| S10 | A parked holder is busy at recovery and later receives the resume | Park count and pause lifecycle stand. Parked hours run until the actual closing transition |
| S11 | Original reset, fallback and 24-hour horizon at adjacent milliseconds | Natural expiry and read scope apply. No early end at the boundary. An eligible receipt just inside can recover |
| S12 | Credit baseline, later increase, restart, 429 retry, and Codex capacity followed by success, exhaustion or actual quota failure | Credit rules, credit wording and no-park policy and the non-final retry retain their outcomes. `serverOverloaded` never cools or resolves mail as a quota failure. A real quota failure still takes the quota path |
| S13 | Legacy event and legacy or independent due dates, with no recoverable mail anchor | Eligible persisted event can recover. Legacy, explicit future schedule, and unheld human limit-resume dates stand |
| S14 | An SDK or live session-cadence pull issues at E−2s, the weekly final records at E, and the 99.5% allowed reply arrives at E+1s. A later pull issues strictly after E. Include shared, worker-only, replayed and real mismatched-endpoint controls | The delayed or mismatched reply and worker-only settlement can show usage while cooling and queued mail stand. Only the qualifying live pull ends cooling at its original receipt and can deliver the waiting mail |

**Table C. Durable boundaries.** Inject rollback on the write side and a
stop before callbacks on the commit side, then reopen the fixture database
with real startup. Existing mail claim and transcript rules are the
reference for work that was already pushed.

| Id | Boundary | Observable result |
| --- | --- | --- |
| C1 | Final event and park or delayed-release commits | Only committed limit data is visible. An aborted schedule write leaves no detached resume or anchor. A committed linked wait is discoverable after reopen |
| C2 | Receipt transaction rolls back with two matching windows | Neither recovery applies, prior waits remain, and no recovery wake fires. A later qualifying receipt can recover both |
| C3 | Receipt commits, crash before wake/pass | Recovery and prior cutoff survive; startup advances the same owed wait and dispatches normally |
| C4 | Schedule transaction aborts between park and resume writes | Both dates retain the prior value. Retry from the durable receipt advances both together |
| C5 | Schedule commits, crash before dispatch | First pass uses the advanced due time. Repeated passes and a second reopen add no resume or new transition |
| C6 | Claim committed, or push marker committed before a recorded receipt from the recipient | Reopen follows existing claim/receipt reconciliation. No reschedule of an in-flight or uncertain resume and no duplicate push |
| C7 | Event ages out of routing, then out of durable retention | Current routing forgets it after the read window. History within retention sees its receipt. Pruning the event also removes its recovery time |

**Properties.** Use fixed seeds and `propertyCases(200)` for each. Expand
the E, H and W products independently of generated cases, pin tuple and row
counts including U1, and use S and C fixtures to hit rare boundaries in
both profiles. Record any counterexample as a named row. The command
family interleaves final/non-final limits, duplicate and conflicting
reports, cutoff and capacity reads, park/claim/cancel/handoff, scheduler
passes, and crash/reopen across C1–C7.

| Id | Invariant and reference observation | Generator, seam and seed |
| --- | --- | --- |
| P1 | I1. Only reports matching E/H alter a particular event and its original scope | Provider ids, four keys, alias variants, status, percent, reset and time boundaries. Generate pull issue and observation times independently of receipt, including late replies to pre-limit/tied requests, missing or invalid proof, a stale sample, and both valid proof paths. Real receipt and limit store. `0xC00101` |
| P2 | I2. Earlier cutoff reads stay independent of later recovery and renewal. Every visible time-window interval matches the as-of reference over the same population | Cross-window interleavings, tie order, replays, cutoff and retention edges. Real cutoff query and metrics reader before/after reopen. `0xC00102` |
| P3 | I3. Only the current W3 wait advances. Delivery keeps holder, ids, park count, claims, eligibility and policy | Mail interleavings, held and capped fixtures, and crashes at each write boundary. Production dispatcher with controlled driver, DB, and clock. `0xC00103` |
| P4 | I4. Each successful transaction records only one time per recovered event. Failed writes have no operational effect | Replays, multi-window rollback, no-data and closed-process callbacks with synthetic distinguishing input. Inspect persisted event and mailbox changes, wake calls and history. `0xC00104` |
| P5 | I5. Credit readings and retry signals never take the time-window transition | Interleave complete/partial pulls, non-final 429, Codex capacity, final and recoverable windows; compare legacy outcomes using real event store, capacity and turn paths. `0xC00105` |

### Independent challenge and production checkpoint

**Receipt, scope and crash boundary review.** Before runtime coding, the
Lead records a named, eligible advisor from another model family and the
task revision. For this recovery state machine, commit an inputs-only copy
of E/H/W and the S/C stimuli with outputs marked `?`. Give an advisor who
has not seen the author's output predictions the spec and the inputs.
Commit the author's outputs separately, compare the two readings, and
resolve disagreements in the tables under a recorded Lead decision.
The advisor challenges provider attribution, timestamp/status conflicts,
as-of reads and the two transaction boundaries. Journal any availability
wait by name. The current planning result's independent spec verification
is a separate review.

**First production path.** After implementation approval, exercise
the real manager built with its driver callbacks, `UsageLimitStore`,
`SessionMailbox`, `LimitEventStore`, `TeamCapacity` and dispatcher. Inject
synthetic frames/transport and a controlled clock at the external boundary.
Through the live driver, record the terminal weekly limit, queue direct and
worker-selected group mail, and establish the cooling constraint. On a later
allowed, exact weekly report, observe the durable timestamp, null cooldown
for the provider and otherwise unblocked workers, and delivery of the
original queued work without manually calling the dispatcher. In its paired
failure witness feed a status-only allowed frame after an old weekly reading
and a new final. Check the merged display can show the old meter and no
recovery or dispatch occurred. Kill `DropReceiptWiring`, `DropWakeWiring`
and `UseMergedWindows` on this path. Journal paths, exact head, assertions
and any failure before expanding adapters, schedule reconciliation or
metrics. Send the Lead the advisory checkpoint by ordinary mail and
await its decision before dependent implementation. Repeat the same
witness on the final commit.

### Recovery matrix entry for implementation

| Fault | Mechanism | Owning change | Contract | Test |
| --- | --- | --- | --- | --- |
| Time-window recovery commits before dispatch wake or linked schedule update | Per-event durable receipt, bounded startup and cycle reconciliation of the current anchored wait, ordinary mailbox claim recovery | provider-cooldown-recovery | D2–D4 / A3–A4, I2–I4, C1–C7 | `src/server/__tests__/providerCooldownRestart.integration.test.ts` › `a committed quota recovery advances the same waiting resume once after restart` |

## Implementation contract

### Acceptance
- A1: Tables E and H decide exact-provider and exact-window recovery at the first qualifying receipt. E11–E12 reject stale or unproved pulls. S14 covers live SDK and session-endpoint timing, distinct worker publication and keys that cannot match.
- A2: S1–S6 and S8 show the live receipt affecting only applicable cooldowns. `team_capacity` and the normal dispatcher reflect the new state without a manual wake, and S9 guards against renewed limits at claim and push.
- A3: Tables W and C advance only the current, linked resume or group-less direct requeue and recover a missed schedule update after reopen. The original work and resume IDs, holder, park count and priority persist.
- A4: `LimitEventStore.cooldownAt` and limit tax apply the durable receipt at their respective cutoffs as in S6–S7 and S10–S11. Frozen historical results retain their inputs.
- A5: S12–S13 and the cited regressions preserve the credit overlay, retry-only events, Codex capacity and actual quota handling, unheld human limit-resumes, display publication and unrelated schedules.

### Invariants
- I1: Recovery affects only final events with the exact verified provider and window and never broadens their routing scope.
- I2: Evidence never changes a cutoff before receipt, and a newer final never inherits an older final's recovery time.
- I3: Recovery changes no mailbox ownership, routing hold, reservation, park count or eligibility rule.
- I4: Only the committed recovery time is new durable usage evidence. An aborted write cannot end a wait or emit a recovery wake.
- I5: The existing credit overlay, capacity recovery and retry-only paths are disjoint from time-window recovery.

### Scope
- `packages/agent-runtime/src/usage/**`
- `packages/agent-runtime/src/claude/usageFacts.ts`
- `packages/agent-runtime/src/claude/usageControls.ts`
- `packages/agent-runtime/__tests__/*Usage*.test.ts`
- `src/server/chat/ChatSessionManager.ts`
- `src/server/chat/usageLimits.ts`
- `src/server/chat/quota/QuotaReaderService.ts`
- `src/server/chat/quota/managerQuota.ts`
- `src/server/chat/zaiUsage.ts`
- `src/server/chat/*CooldownRecovery*.ts`
- `src/server/chat/provider/**`
- `src/server/team/routing/**`
- `src/server/team/cooldowns.ts`
- `src/server/team/sessionMailbox.ts`
- `src/server/team/dispatcher.ts`
- `src/server/team/TeamMailbox.ts`
- `src/server/team/mailbox*.ts`
- `src/server/metrics/capacity.ts`
- `src/server/metrics/metricsQuery.ts`
- `src/server/dbSafety/migrations.ts`
- `src/server/dbSafety/*CooldownRecovery*.ts`
- `src/server/__tests__/**`
- `docs/architecture/routing.md`
- `docs/architecture/metrics.md`
- `docs/recovery-matrix.md`
- `openspec/changes/provider-cooldown-recovery/**`
- `src/shared/routing.ts`
- `src/server/team/messageSchema.ts`
- `src/server/team/messageRow.ts`
- `packages/agent-runtime/__tests__/usage.test.ts`
- `src/server/metrics/computeMetrics.ts`
- `src/server/team/teamCapacity.ts`

### Verification
- V1: Commit E, H and W verbatim as table-driven tests, expand each axis product and U1, and run S, C and P1–P5 with the stated seeds and full case counts.
- V2: The blind readings and Lead decision precede code. The live success and rejection witness fail the named wiring mutants and pass again on the submitted head.
- V3: Each delta scenario cites a passing literal test title and each applicable oracle cites its killed mutant. The recovery-matrix row cites the reopen witness.
- V4: Run affected legacy suites, strict OpenSpec validation, citation preflight, the pinned clean full check and exact-commit result verification.

### Excluded
- X1: Manual cooldown clear, new routing actions, provider probes, cadence changes and live provider calls in tests.
- X2: Quota History observation intake or frozen assessments, the credit overlay, Codex capacity and quota classification, legacy schedule backfill, and unheld human limit-resume policy.
- X3: Window aliases or inference from vendor labels, reset schedules or periods, and new durable account identifiers.
