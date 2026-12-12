# Receipt, scope and crash boundary review — reconciliation

Task 1.2 for implementation contract `r1#ad0ef06e23b0`.

- Inputs commit `e5c9b662d583e8775465e2637cdf01386b712f04`
- Author output commit `38d8cdd45b6da8a72cabd741f46bac769be54aa4`
- Blind reading by the Claude Opus advisor on advisory task `task-6c3c9bee`. The six journal notes run from `note-a880e180-9675-4b3e-b54d-b1b85c13b1dd` to `note-5bf57ab2-3289-422e-892d-8c408fe28fac`.
- Design challenge notes run from `note-23cb4199-9a26-4229-968e-7b37ffc4f21e` to `note-c91bc0dd-da10-485b-9132-ffb238a869d0`.

The readings agree on the other outcomes. The table resolves the differences
and qualifies the readings where a stimulus can exercise multiple branches.

| Oracle | Difference or ambiguity | Reconciled output and witness |
| --- | --- | --- |
| E1, E6, U1 | The blind reader included the unreachable combinations in E1's raw count and asked whether a before-event receipt is reachable. | U1 is classified separately. Of 112 tuples, 28 are U1, 28 E1, 28 E2, seven each E3–E5, and one each E6–E12. A delayed publication of a pre-event live receipt exercises E6. No recovery or wake applies. |
| H1–H2, E11–E12 | The blind reader reads the stale or invalid timing veto as including the reported reset. | D1 distinguishes the reading's issue/observation proof from its reset estimate. A pre-event, malformed, missing, equal or future reset supplies no corroboration. With proven fresh allowed headroom, H2 still ends at R. A known stale or invalid *issue or observation* stamp vetoes the pull regardless of reset. |
| H2, H5–H6, S6 | The advisor proposes withholding inferred allowed from a severity-less report when another window is full. | Apply D1 to the exact reading. Qualifying headroom ends the named event; a recorded final of any other applicable window still blocks the worker. The report cannot add a new final for a different window. S6 exercises the residual cooldown. H5/H6 covers missing proof when the source schema requires an explicit status or recognized severity. |
| W5 | Repair an unreadable schedule or leave it as found. | Reconciliation requires a readable current due time later than R. An unreadable time is unchanged. No mail or recovery transition is added. |
| S4 | Tie ordering across profiles when a key is model scoped. | The cross-profile tie witness uses a provider-scoped exact key. For scoped keys, filter to the original profile first, then use recording order among its applicable tied finals. Include the tied receipt and assert matching current, cutoff and metrics projections. |
| S7 | The blind reading did not address already frozen data. | Earlier cutoff reads see cooling, and existing advice versions and stored report snapshots retain their recorded inputs. Fresh live and historical calculations can use R at or after R. |
| S9 | Whether a park created after receipt should wait until its reset or use reconciliation time, and whether a stale pick can complete. | A late-linked wait advances to the original R on the next pass if it is still current. The past due time leaves it immediately eligible under the existing rules. A built-in pick invalidated by a renewed cooldown is refused at claim or before push, with normal claim/reservation cleanup. |
| S11 | The blind reading used E + 24h as an exclusive endpoint. | The event is still in the routing read window at E + 24h. The endpoint is E + 24h + 1ms unless reset or fallback is earlier. Probe the adjacent milliseconds, including at natural expiry. |
| S13 | The blind reading treats legacy events as necessarily missing a provider or window. | A pre-migration event with a known provider and exact key can recover from a live receipt. Missing identity remains ineligible. Legacy or unrelated schedules without a matching anchor keep their original due times. |
| S14, E3–E5 | Display attribution, worker and session identity, or a similarly labelled endpoint key could be mistaken for authority. | Require positive catalog identity and a matching admitted route and process at publication. The known host-login provider may use its admitted stored login; a gateway's fallback report and a profile-id fallback lack that authority. Worker-only and history paths still publish as before without recovery; a live session joining a worker request uses the request's original issue and receipt times. The real Z.AI key is an exact-key mismatch regardless of display attribution. |
| C1 | The blind reading initially grouped the limit record and the park in one atomic write. | A recorded limit can stand alone. The current wait's anchor, park and resume link commit together in the later mailbox write; a group-less direct requeue writes its anchor with its schedule. Rollback of either write leaves its own state unchanged. |
| C7 | The blind spec reader could not infer receipt retention. | R is a nullable value on the event row. It lasts through durable event retention and disappears with that row. The routing read boundary changes eligibility for this row before retention removes it. |

For the source proof challenge, retain the package parsers' display defaults
and carry explicit status, exact meter provenance and timing separately into
the server admission. For current-versus-historical ordering, compare
`(at, rowid)` after scope selection and feed the same order to limit tax. For
the restart challenge, use the held startup boundary after claim recovery
and repeat only the still-owed reconciliation at dispatch-cycle start.

Quota History keeps its existing episode membership and normal evaluation
triggers. A normal evaluation uses the persisted receipt when its cutoff
reaches R. Changing incident formation or refresh policy is a separate
change from returning current cooling and limit tax.
