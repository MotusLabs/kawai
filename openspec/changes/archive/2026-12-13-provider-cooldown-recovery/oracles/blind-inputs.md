# Receipt, scope and crash boundary review — inputs only

Task 1.2. Fill in each outcome independently using the delta specs under
`specs/` and the existing profile limit handling and team process metrics
requirements. Read this inputs-only file before any author outputs in the
design, task coverage table or companion oracle reading.

Numeric parameters for the exercise: a missing/unparseable reset implies a
one-hour fallback, and the routing read window includes the event through
24 hours. Final event time is E, the live server receipt is R and a read cutoff
is C. Event times, usage times and providers are synthetic.
`*` is a don't-care for that input. For E, give the unreachable combination
and the total tuple counts. For H and W, give the row counts.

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
| E1 | other | no | * | * | ? |
| E2 | eligible | yes | * | * | ? |
| E3 | eligible | no | unverified | * | ? |
| E4 | eligible | no | different provider | * | ? |
| E5 | eligible | no | wrong window | * | ? |
| E6 | eligible | no | exact | before | ? |
| E7 | eligible | no | exact | tied | ? |
| E8 | eligible | no | exact | expired | ? |
| E9 | eligible | no | exact | invalid | ? |
| E10 | eligible | no | exact | inside | ? |
| E11 | eligible | no | exact | stale pull | ? |
| E12 | eligible | no | exact | unproved pull | ? |

**Table H. Exact eligible evidence after E10.** Headroom is finite usage
from zero to strictly below 100, full is 100, and an unusable meter is
an explicit window with a missing or invalid percentage. If an adapter
drops that window on normalization, the incoming report follows E5.
Non-allowed includes warning, limited, and unproved allowed status.
The reset axis classifies the timestamp comparison alone, so a timestamp
can be elapsed and earlier even when the report fails the headroom test.

| Id | Status | Meter | Reset timestamp | Observable result |
| --- | --- | --- | --- | --- |
| H1 | allowed | headroom | elapsed earlier | ? |
| H2 | allowed | headroom | other | ? |
| H3 | allowed | full | elapsed earlier | ? |
| H4 | allowed | full | other | ? |
| H5 | non-allowed | * | elapsed earlier | ? |
| H6 | non-allowed | * | other | ? |
| H7 | allowed | unusable | * | ? |

**Table W. A currently stored wait at reconciliation.** Anchor is proved
when linked to the recovered event. State is outstanding (current parked
pair with an unclaimed queued or awaiting-request resume, or group-less
direct requeue still waiting on its own target), or other. Due time is
later than R, at or before R, or unreadable.
An absent timestamp can be represented by a legacy or inconsistent row.

| Id | Anchor | State | Due time | Observable result |
| --- | --- | --- | --- | --- |
| W1 | unproved | * | * | ? |
| W2 | proved | other | * | ? |
| W3 | proved | outstanding | later | ? |
| W4 | proved | outstanding | at or before | ? |
| W5 | proved | outstanding | unreadable | ? |

**Table S. Sequence witnesses for routing and history.** These are
instances of the reference model over E/H/W with the event-selection rule,
the existing mail state machine, and interval clipping.

| Id | Stimulus | Observable result |
| --- | --- | --- |
| S1 | Weekly reset well ahead. Live allowed weekly 0% then duplicate receipt | ? |
| S2 | Old weekly headroom survives display merge. Final weekly event, then an allowed status-only frame | ? |
| S3 | Exact weekly receipt, then a later weekly final and an old receipt replay | ? |
| S4 | Two finals of one key at tied times in distinct profiles of the same provider, then a tied receipt | ? |
| S5 | Both model-scoped finals, a sibling receipt for just one key, and a different provider final | ? |
| S6 | Two account windows overlap, first recovery at 09:10 and another final later | ? |
| S7 | At 09:00 final, receipt 09:10, read at 09:05, 09:10 and later, then reopen | ? |
| S8 | A held, capped, owner-affine, selector-restricted or unavailable target also loses a cooldown | ? |
| S9 | Recovery races park creation, re-park, handoff, cancel, resume claim, or a built-in pick awaiting prepare/spawn | ? |
| S10 | A parked holder is busy at recovery and later receives the resume | ? |
| S11 | Original reset, fallback and 24-hour horizon at adjacent milliseconds | ? |
| S12 | Credit baseline, later increase, restart, 429 retry, and Codex capacity followed by success, exhaustion or actual quota failure | ? |
| S13 | Legacy event and legacy or independent due dates, with no recoverable mail anchor | ? |
| S14 | An SDK or live session-cadence pull issues at E−2s, the weekly final records at E, and the 99.5% allowed reply arrives at E+1s. A later pull issues strictly after E. Include shared, worker-only, replayed and real mismatched-endpoint controls | ? |

**Table C. Durable boundaries.** Inject rollback on the write side and a
stop before callbacks on the commit side, then reopen the fixture database
with real startup. Existing mail claim and transcript rules are the
reference for work that was already pushed.

| Id | Boundary | Observable result |
| --- | --- | --- |
| C1 | Final event and park or delayed-release commits | ? |
| C2 | Receipt transaction rolls back with two matching windows | ? |
| C3 | Receipt commits, crash before wake/pass | ? |
| C4 | Schedule transaction aborts between park and resume writes | ? |
| C5 | Schedule commits, crash before dispatch | ? |
| C6 | Claim committed, or push marker committed before a recorded receipt from the recipient | ? |
| C7 | Event ages out of routing, then out of durable retention | ? |
