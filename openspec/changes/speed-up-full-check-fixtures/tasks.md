# Tasks

## 1. Confirm the bottleneck

- [ ] 1.1 Pin the current base SHA, Bun, lockfile, case profile, and worker count. In a disposable checkout, time both files with temporary probes as described in D1. Verify that the recorded phase times identify one repeatable cost, then name the selected fixture and remove the probes. If neither cost has a safe optimization, record the findings and stop the patch.

## 2. Optimize and verify one fixture

- [ ] 2.1 Implement the selected D2 change. Run the selected test on both trees in the reduced and full profiles. Verify case identities, ordered inputs, counts, outcomes, production paths, coverage annotations, and lower fixture phase time. For landing, verify O1 by substituting a later same-commit result for the authorizing result in disposable runs of both trees. For Codex, verify O2 by making capacity take the quota-event path on both trees. Confirm that the original oracle catches the intended regression in each run and restore the production source.
- [ ] 2.2 If the Codex wait changes, add table-driven fixture tests for the O3a and O3b event orderings through the actual waiter. Verify O3a with the initial-state check and live observation each removed in turn. Verify O3b with a waiter that accepts any notification and with cleanup that leaves a listener attached. Confirm that each mutant fails its corresponding case and that the restored fixture passes. If the landing fixture is selected, record that O3a and O3b do not apply.

## 3. Verify the full gate

- [ ] 3.1 Run the first paired cold checks in base/candidate order under D3. Verify O4 by comparing their records and dropping a baseline test row from a disposable evidence copy to confirm the comparison fails. Record both wall times, test times, and load observations.
- [ ] 3.2 Run the second paired cold checks in candidate/base order under D3. Verify O4 against fresh records, including the missing-row control. Check both pair gains against A3 and report all valid samples. Include the applicable oracle IDs, test titles and negative-control outcomes, the full test inventory comparison, and the profiles and timings. Keep an optimization only if the required checks pass and the wall-time threshold is met.
