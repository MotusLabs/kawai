# Retirement record — bounded-metrics-and-task-get

Written 2026-12-11 at archive time by the retirement task
(task-0e76c02e-94d6-4cea-8162-62544260baa1, r1#2dd643b58284) under the owner
decisions D2 and D3 of 2026-12-11. This is a **historical, unsynced
retirement**: the umbrella directory moved here verbatim (all six artifacts
byte-identical, including `.openspec.yaml`, the two delta specs and the
16-item checklist whose boxes stay as recorded), with **no spec sync**. Its
work landed elsewhere — in `bounded-task-list`, PR #396,
`bounded-task-reads` and `bounded-metrics-reads` — and its named-metrics
expansion was deliberately replaced. The deltas below live on only as
historical evidence. No file under `openspec/specs/` changed for this
retirement.

## Authority

- **Owner decision D2** (2026-12-11), journaled as
  note-8149792b-91a2-45c4-a7a6-a677b0729e24 on the retirement task and
  recorded there as human-approved (chat-7620990d-e391-4f8b-ba77-e8985505133c,
  message 79b67e7c-2124-4d40-ac8a-9d17f37862e6): "Retire
  process-observability and bounded-metrics-and-task-get as dated unsynced
  archives with a retirement.md each, following d241abb4. No main-spec
  change; reconcile @covers and openspec/coverage.json as d241abb4 did."
- **Owner decision D3** (same note): "bounded-metrics-and-task-get's held
  lineage stays unadopted: branch
  land/bounded-metrics-and-task-get-20261105 and result-d18090f6 untouched;
  held tasks 931742d5, 49405e3d, 0f818563 cancelled (lead)."
- **The reconciliations this umbrella already records** — its `proposal.md`
  ("Reconciliation status", 2026-11-17) for the `task_get` half, and
  `../2026-11-25-bounded-metrics-reads/design.md` ("Scope inventory") for
  the metrics half. That inventory's closing note leaves retirement and the
  held lineage to the owner; D2 and D3 are that decision.
- **Retirement contract** — A2 and A3 of the task above. The artifacts in
  this directory are historical evidence, not active direction.

## Original umbrella (historical)

- Pinned content: umbrella tree
  **4bd84bcfce9474a5eb629bf85658310b0b7fa44f**, identical at the retirement
  base fb8c922f and in the moved directory above (all six files rename
  R100). The last commit to touch it before the retirement is 4bd3a5fa
  (2026-11-17, #422).
- Artifacts: `proposal.md`, `design.md`, `tasks.md`, `.openspec.yaml` (schema
  spec-driven, created 2026-11-03), and two delta specs:
  `specs/process-reports/` and `specs/team-process-metrics/`.
- The checklist (`tasks.md`) is **historical**: 3 boxes are ticked (0.1, 3.3
  and 4.1) and 13 are not. The task map below says where each landed.
  Nothing here re-opens or re-scopes it.

## Where the work landed

| Work | PR | Landed as | Archive under `openspec/changes/archive/` |
| --- | --- | --- | --- |
| `bounded-task-list`, the prerequisite | #358 | merged 01361118 (2026-11-03) | `2026-11-03-bounded-task-list/` |
| Revision reads of `task_get` | #396 | squash commit 64447fda (2026-11-15) | requirements in the main `team-tasks` spec, reconciled by #422 (4bd3a5fa) |
| `bounded-task-reads` | #419 | merged e2f3ce8a (2026-11-17) | `2026-11-17-bounded-task-reads/`, archive commit 775787a2 |
| `bounded-metrics-reads` (BMR below) | #460 | merged ba955e3e (2026-11-25) | `2026-11-25-bounded-metrics-reads/`, archive commit b85dac57 (archive PR #463, merged 9d95a89e) |

## Task map

| Task | Landed by |
| --- | --- |
| 0.1 | Ticked here: `bounded-task-list`, PR #358 (merged 01361118). |
| 1.1, 1.2 | BMR tasks 1.1 and 1.2 (PR #460): the end-keyed reader and the cursor codec and pager. The compact projection itself had landed as `detail: compact \| full`; BMR task 2.1 fixes it with rows T1, T1a and T1b. |
| 2.1, 2.2 | BMR tasks 2.1 and 2.2: `team_metrics_drill` registered and the report tools projected. The `metrics` argument that 2.1 names is the delta BMR replaced (see below). |
| 2.3 | BMR task 2.4: the tool descriptions and `docs/architecture/metrics.md`. |
| 3.1 | `bounded-task-reads` task 1.1 (PR #419). |
| 3.2, 3.2a | `bounded-task-reads` task 1.2. |
| 3.3 | Ticked here: PR #396 (64447fda), with the revision part of 3.6. |
| 3.4 | `bounded-task-reads` task 2.1. |
| 3.4a | `bounded-task-reads` task 2.2. |
| 3.5 | `bounded-task-reads` task 3.1. |
| 3.6 | PR #396 for `revisions_before` and `revision`; `bounded-task-reads` task 3.2 for the other names. |
| 4.1 | Ticked here; historical. Done in the proposal PR, and its edit of the held `delivery-outcome-metrics` stays. |
| 5.1 | BMR task 3.1: the clean-head check and its deterministic fixture sizes. The live-database measurement it also names was never run (BMR task 3.2 records "not measured"); it is retired with this change, not measured. |

## Delta scenarios (22)

One delta was **deliberately replaced**, not delivered. The ADDED
requirement "The agent tool expands named metrics", and the `metrics`
argument it gives `team_metrics` and `process_report_get`, were withdrawn by
BMR's design D6 "in favor of D1 and D2": a `detail: compact | full` argument
and one paged `team_metrics_drill` path over live windows and frozen
reports. BMR's archive synced that path into the main `team-process-metrics`
and `process-reports` specs. "Expand one metric" therefore names behavior
the product does not have; its need is served by BMR's "Paging a message
list to the end".

In the table, BMR is `../2026-11-25-bounded-metrics-reads/specs/`, and a
quoted title is that delta's scenario, which the main spec of the same
capability now carries.

| Delta › requirement | Scenario | Carried by |
| --- | --- | --- |
| process-reports › Agents read report snapshots compactly (ADDED) | Reading a 7d report | BMR, same title |
| process-reports › Agents read report snapshots compactly (ADDED) | Expanding a metric of a report | BMR "Paging a report drill list" |
| process-reports › Agents read report snapshots compactly (ADDED) | Paging a report after new activity | BMR, same title |
| process-reports › Agents read report snapshots compactly (ADDED) | Submit echoes a compact snapshot | BMR, same title |
| process-reports › Agents read report snapshots compactly (ADDED) | Stored snapshot unchanged | BMR, same title |
| process-reports › Reports are listed with their freshness (MODIFIED) | Missed daily report | BMR, same title |
| process-reports › Reports are listed with their freshness (MODIFIED) | Listing without snapshots | BMR, same title |
| process-reports › Reports are listed with their freshness (MODIFIED) | Tab keeps whole snapshots | BMR, same title |
| team-process-metrics › The agent tool expands named metrics (ADDED) | Expand one metric | Replaced: need served by BMR "Paging a message list to the end" |
| team-process-metrics › The agent tool expands named metrics (ADDED) | Short list needs no cursor | BMR "Short list ends on its first page" |
| team-process-metrics › The agent tool expands named metrics (ADDED) | Unknown metric id | BMR "Unknown metric or list" |
| team-process-metrics › Drill lists are paged by cursor (ADDED) | Paging to the end | BMR "Paging a message list to the end" |
| team-process-metrics › Drill lists are paged by cursor (ADDED) | Live pages keep their window end | BMR, same title, under “Agents page metric drill lists” |
| team-process-metrics › Drill lists are paged by cursor (ADDED) | Malformed cursor | BMR "Cursor bound to its request" |
| team-process-metrics › Drill lists are paged by cursor (ADDED) | Limit out of range | BMR "Cursor bound to its request" |
| team-process-metrics › Drill lists are paged by cursor (ADDED) | Another team's report | BMR, same title, under “Agents page metric drill lists” |
| team-process-metrics › The Metrics tab reads metrics whole (ADDED) | Tab keeps the whole drill list | BMR, same title |
| team-process-metrics › Agents read metrics through a read-only tool (MODIFIED) | Lead reads its team | BMR, same title |
| team-process-metrics › Agents read metrics through a read-only tool (MODIFIED) | Same values as the tab | BMR, same title |
| team-process-metrics › Agents read metrics through a read-only tool (MODIFIED) | Flags survive compaction | BMR "Compact marks shortened lists" and its property P2 |
| team-process-metrics › Agents read metrics through a read-only tool (MODIFIED) | Sliced compact read | BMR "Full detail is lossless" and its row T4 |
| team-process-metrics › Agents read metrics through a read-only tool (MODIFIED) | Unknown window | BMR, same title |

## Held lineage (unadopted)

D3 keeps the held lineage unadopted. Nothing of it is adopted, and this
retirement touched none of it.

- **Branch** `land/bounded-metrics-and-task-get-20261105` at 8011e25e
  (2026-11-06), the held landing attempt.
- **Result** `result-d18090f6-0260-4e1d-8456-f38931cd3f33` on
  task-931742d5-e1b3-468b-8d70-589681afc045: not accepted.
- **Tasks** 931742d5 (land the change on current main), 49405e3d (a fresh
  assessment of the budget, seals and pagination) and 0f818563 (provision
  the reviewer for that landing): cancelled by owner decision D3 of
  2026-12-11, which the Lead carried out. Each one reads cancelled in the
  team's task list on 2026-12-11.
- **Design material**: BMR's scope inventory retargeted D1–D4, D10, Table T
  and P1, P2 and P4 (its Table T part) to itself, as D1–D7, Table T, P1, P2
  and P4. D5–D9, Table G, P3, P5 and P4 (its task part) landed outside this
  change, in the main `team-tasks` spec.

The main specs are the baseline for everything this umbrella planned. Work
that is still wanted returns through a fresh owner-approved change authored
against them, not through this archive.

## Coverage effects (why the exemption exists)

Reproduced at the retirement base fb8c922f with the repository's own guard
parser (`scripts/lib/specCoverage.ts`):

1. **No annotation to retire.** No `@covers` annotation in the scanned test
   corpus resolves to this change alone. Of its 22 scenarios, 11 are also
   main-spec scenarios under the same requirement and title, and all 11
   carry the annotations BMR's closeout placed. The other 11 exist in main
   only under BMR's replacement titles, or not at all. Nothing was removed
   or repointed, and no test file changed.
2. **The named exemption.** `openspec/coverage.json` now lists
   `bounded-metrics-and-task-get`, as d241abb4 listed
   `provider-relay-setup`. Those same 11 scenarios are the only ones a dated
   archive could require, and each is annotated, so the guard passes with
   or without the entry. The entry records that this archive is unsynced:
   its other 11 scenario names were deliberately replaced and must not be
   annotated as main-spec behavior.
