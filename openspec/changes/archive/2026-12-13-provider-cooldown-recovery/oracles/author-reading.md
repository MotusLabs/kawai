# Receipt, scope and crash boundary review — author reading

Task 1.2. The inputs-only commit is `e5c9b662d583e8775465e2637cdf01386b712f04`.
The expected outputs below come verbatim from the reviewed baseline design
(`8320d4099034d0fbfb128ab2ca4e2c4ddc929ae8`).

## Table E

| Id | Observable result |
| --- | --- |
| E1 | No receipt saved; retain prior routing behavior |
| E2 | First receipt and result stand; no new wake |
| E3 | Same cooldown, no recovery wake |
| E4 | Same cooldown, no recovery wake |
| E5 | Same cooldown, no recovery wake |
| E6 | Same cooldown, no recovery wake |
| E7 | Same cooldown, no recovery wake |
| E8 | Natural expiry, no receipt saved |
| E9 | Same cutoff behavior, no receipt saved |
| E10 | Use Table H, including a proven post-limit pull |
| E11 | A late reply cannot end cooling or wake dispatch |
| E12 | Same cooldown, no recovery wake |

## Table H

| Id | Observable result |
| --- | --- |
| H1 | Ends at receipt, corroborated reset |
| H2 | Ends at receipt, including when an earlier reported reset is still in the future |
| H3 | Full-window control, original cooling stands |
| H4 | Original cooling stands |
| H5 | Status control, original cooling stands |
| H6 | Original cooling stands |
| H7 | Reset-only or invalid-meter control, original cooling stands |

## Table W

| Id | Observable result |
| --- | --- |
| W1 | Same schedule and holder |
| W2 | Same rows, no new mail |
| W3 | Existing due time advances to R; state, priority, holder, count and linked resume id stand |
| W4 | Earlier or equal schedule stands |
| W5 | Same rows, no new mail |

## Table S

| Id | Observable result |
| --- | --- |
| S1 | Capacity before and after agrees with routing. The due, eligible mail is delivered once. No unrelated mail is sent |
| S2 | Display can still show the old meter. No recovery, no push, same cooling reason |
| S3 | First event stays ended. New end and waiting reason return until a receipt strictly after the second final |
| S4 | Last committed final wins the tie in current and as-of reads. Tied receipt leaves it cooling |
| S5 | Only the matched originating profile loses that wait. Independent provider-scope and other-model waits remain |
| S6 | Current end uses the residual window. Historical union splits at the applicable limits and clips baseline separately |
| S7 | Cutoff query is cooling before 09:10 and clear at and after. Historical totals are five, ten and ten minutes in the single-window fixture. Frozen advice/report remain unchanged |
| S8 | Other blockers survive, with fresh waiting reasons; no bypass, ownership change or spurious push |
| S9 | A late-created matching park advances. Current anchors and guarded claims win; each eligible resume is pushed once and to its holder |
| S10 | Park count and pause lifecycle stand. Parked hours run until the actual closing transition |
| S11 | Natural expiry and read scope apply. No early end at the boundary. An eligible receipt just inside can recover |
| S12 | Credit rules, credit wording and no-park policy and the non-final retry retain their outcomes. `serverOverloaded` never cools or resolves mail as a quota failure. A real quota failure still takes the quota path |
| S13 | Eligible persisted event can recover. Legacy, explicit future schedule, and unheld human limit-resume dates stand |
| S14 | The delayed or mismatched reply and worker-only settlement can show usage while cooling and queued mail stand. Only the qualifying live pull ends cooling at its original receipt and can deliver the waiting mail |

## Table C

| Id | Observable result |
| --- | --- |
| C1 | Only committed limit data is visible. An aborted schedule write leaves no detached resume or anchor. A committed linked wait is discoverable after reopen |
| C2 | Neither recovery applies, prior waits remain, and no recovery wake fires. A later qualifying receipt can recover both |
| C3 | Recovery and prior cutoff survive; startup advances the same owed wait and dispatches normally |
| C4 | Both dates retain the prior value. Retry from the durable receipt advances both together |
| C5 | First pass uses the advanced due time. Repeated passes and a second reopen add no resume or new transition |
| C6 | Reopen follows existing claim/receipt reconciliation. No reschedule of an in-flight or uncertain resume and no duplicate push |
| C7 | Current routing forgets it after the read window. History within retention sees its receipt. Pruning the event also removes its recovery time |

## Completeness

E has 112 tuples. U1 (other event with valid saved recovery) is unreachable
and takes 28. E1 and E2 take 28 each, E3–E5 seven each, and E6–E12 one each.
H and W each partition their 12 tuples.
