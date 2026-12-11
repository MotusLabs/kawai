# Retirement record — process-observability

Written 2026-12-11 at archive time by the retirement task
(task-0e76c02e-94d6-4cea-8162-62544260baa1, r1#2dd643b58284) under the owner
decisions of 2026-12-11. This is a **historical, unsynced retirement**: the
umbrella directory moved here verbatim (all twelve artifacts byte-identical,
including `.openspec.yaml`, the seven delta specs and the 45-item checklist
whose boxes stay as recorded), with **no spec sync**. The work was carried
out by three slices, each of which synced and archived on its own; the
deltas below live on only as historical evidence. No file under
`openspec/specs/` changed for this retirement.

## Authority

- **Owner decision D2** (2026-12-11), journaled as
  note-8149792b-91a2-45c4-a7a6-a677b0729e24 on the retirement task and
  recorded there as human-approved (chat-7620990d-e391-4f8b-ba77-e8985505133c,
  message 79b67e7c-2124-4d40-ac8a-9d17f37862e6): "Retire
  process-observability and bounded-metrics-and-task-get as dated unsynced
  archives with a retirement.md each, following d241abb4. No main-spec
  change; reconcile @covers and openspec/coverage.json as d241abb4 did."
- **The partition** this umbrella's `proposal.md` records ("Partition
  status", 2026-11-18): the change is carried out by the three slices below
  and then retired by an owner decision, never archived itself. Plan
  plan-2eb5f292-a41f-4b63-b5d4-2dbc623b5f59, revision 2 (approved
  2026-11-18), lists them in that order.
- **Retirement contract** — A1 and A3 of the task above. The artifacts in
  this directory are historical evidence, not active direction.

## Original umbrella (historical)

- Pinned content: umbrella tree
  **02cffaaef24fca93c5e391a7b019c9163f12d1fd**, identical at the retirement
  base fb8c922f and in the moved directory above (all twelve files rename
  R100). The last commit to touch it before the retirement is d4b4ae6c
  (2026-11-18, #428).
- Artifacts: `proposal.md`, `design.md`, `implementation-notes.md`,
  `tasks.md`, `.openspec.yaml` (schema spec-driven, created 2026-10-18), and
  seven delta specs: `specs/chat-turn-usage/`, `specs/chat-usage-limits/`,
  `specs/process-observations/`, `specs/process-recommendations/`,
  `specs/process-reports/`, `specs/prometheus-export/` and
  `specs/team-process-metrics/`.
- The checklist (`tasks.md`) is **historical**: 14 boxes are ticked (1.1–1.5,
  2.1–2.4, 9.1–9.5) and 31 are not. Each unticked box is work a slice below
  carried out under the same number. Nothing here re-opens or re-scopes it.

## Landed slices

| Slice | Archive under `openspec/changes/archive/` | Archive commit | Umbrella task groups |
| --- | --- | --- | --- |
| **F** `process-observability-foundation` | `2026-11-18-process-observability-foundation/` | 65121bed (PR #434, merged e7b221c0) | 1.1–1.5, 2.1–2.4, 9.1–9.5 |
| **Q** `process-quota-history-and-incident-advice` | `2026-12-04-process-quota-history-and-incident-advice/` | fd92d627 (PR #497, merged b346af14) | 3.1–3.5, 4.1–4.6 |
| **W** `process-workflow-observability` | `2026-12-04-process-workflow-observability/` | e690b721 (PR #497, merged b346af14) | 5.1–5.4, 6.1–6.4, 7.1–7.3, 8.1–8.4, 9.6, 10.1–10.4 |

## Task groups

Each umbrella task is carried by the slice task of the same number, and Q's
and W's checklists tick every one of theirs. F's own checklist is four
closeout tasks over the landed behavior (annotations and candidate tests),
which name the umbrella boxes 1.1–1.5, 2.1–2.4 and 9.1–9.5 as ticked here.

| Umbrella task group | Tasks | Carried by |
| --- | --- | --- |
| 1. Contracts and observation persistence | 1.1–1.5 (ticked here) | F |
| 2. Managed turn and context measurements | 2.1–2.4 (ticked here) | F |
| 3. Provider quota history and eligible alternatives | 3.1–3.5 | Q 3.1–3.5 |
| 4. First useful incident recommendations | 4.1–4.6 | Q 4.1–4.6 |
| 5. Acceptance and process bottleneck measurements | 5.1–5.4 | W 5.1–5.4 |
| 6. Human choices, interventions and report compatibility | 6.1–6.4 | W 6.1–6.4 |
| 7. Daily reassessment and durable digests | 7.1–7.3 | W 7.1–7.3 |
| 8. Human-scoped model and compaction experiments | 8.1–8.4 | W 8.1–8.4 |
| 9. Optional Prometheus export | 9.1–9.5 (ticked here); 9.6 | F for 9.1–9.5; W 9.6 |
| 10. Cross-change adapters and end-to-end verification | 10.1–10.4 | W 10.1–10.4 |

Q adds its own task group 0 (oracles before code) and 5 (integration). No
umbrella task is held: every one is carried by an archived slice.

## Delta scenarios (84)

Every scenario of the seven deltas maps to exactly one place, as the
proposal's partition table records. A slice letter names the archived slice
delta (`specs/<capability>/spec.md` in that slice's directory) that carries
the same scenario title; ADDED or MODIFIED is its section there, and
"under" marks a scenario the slice carries beneath another requirement.
"Main baseline" marks a scenario no slice restates, because the main spec
already carries it. 83 of the 84 exist in the main spec of their capability
under the same requirement and scenario title. The exception is "Detail
pruned", which main carries as `process-observations › Recommendation
evidence outlives observation detail › Detail pruned`.

The 24 `chat-usage-limits` rows are the delta this proposal calls obsolete:
main has carried its text since `providers-and-workers` archived
(2026-10-19, commit 86b8c3fe). Q implemented the four rows the proposal
marks "Q implements main".

#### `chat-turn-usage` (delta `specs/chat-turn-usage/spec.md`)

RENAMED “Usage rows are retained for 60 days” → “Usage rows are retained
for 90 days”.

| Requirement | Scenario | Carried by |
|---|---|---|
| Usage rows are retained for 90 days | A killed session's usage | F, MODIFIED |
| Usage rows are retained for 90 days | Restart | F, MODIFIED |
| Usage rows are retained for 90 days | Extended history | F, MODIFIED |
| Usage rows are retained for 90 days | Older pruned history cannot be restored | F, MODIFIED |

#### `chat-usage-limits` (delta `specs/chat-usage-limits/spec.md`)

| Requirement | Scenario | Carried by |
|---|---|---|
| Usage is refreshed when no report has arrived | Windows appear before the first message | main baseline |
| Usage is refreshed when no report has arrived | Session whose agent has not started | main baseline |
| Usage is refreshed when no report has arrived | One pull per provider | main baseline |
| Usage is refreshed when no report has arrived | Gateway-routed profile with an account login | main baseline |
| Usage is refreshed when no report has arrived | Gateway-routed profile whose provider serves the quota endpoint | main baseline |
| Usage is refreshed when no report has arrived | Session without plan limits | main baseline |
| Usage is refreshed when no report has arrived | Stale data is not downgraded | main baseline |
| Usage is refreshed when no report has arrived | Eligible alternative without a live chat | main baseline; implemented by Q |
| Provider plan usage is pulled from the provider quota endpoint | API-key gateway profile shows provider usage | main baseline |
| Provider plan usage is pulled from the provider quota endpoint | Shared plan pulled once | main baseline |
| Provider plan usage is pulled from the provider quota endpoint | Non-matching response records no data | main baseline |
| Provider plan usage is pulled from the provider quota endpoint | Provider report is marked | main baseline |
| Provider plan usage is pulled from the provider quota endpoint | Default route is never probed | main baseline |
| Provider plan usage is pulled from the provider quota endpoint | Model API path does not prefix the quota endpoint | main baseline |
| Provider plan usage is pulled from the provider quota endpoint | Scheme and port are preserved while unrelated URL parts are discarded | main baseline |
| Provider plan usage is pulled from the provider quota endpoint | Background provider configuration | main baseline; implemented by Q |
| Provider usage stays fresh while sessions are live | Reset appears without a turn | main baseline |
| Provider usage stays fresh while sessions are live | Pulls stop without live sessions | main baseline |
| Provider usage stays fresh while sessions are live | A session on another profile keeps it fresh | main baseline |
| Provider usage stays fresh while sessions are live | Restart starts empty | main baseline |
| Provider usage stays fresh while sessions are live | Older data never downgrades | main baseline |
| Provider usage stays fresh while sessions are live | Shutdown stops refreshes | main baseline |
| Provider usage stays fresh while sessions are live | Unused alternative stays observable | main baseline; implemented by Q |
| Provider usage stays fresh while sessions are live | No standalone reader | main baseline; implemented by Q |

#### `process-observations` (delta `specs/process-observations/spec.md`)

| Requirement | Scenario | Carried by |
|---|---|---|
| Observations cover managed work only | Task-less coordination | F, ADDED |
| Observations cover managed work only | External terminal activity | F, ADDED |
| Observation ingestion is idempotent and non-blocking | Duplicate completion | F, ADDED |
| Observation ingestion is idempotent and non-blocking | Recording fails | F, ADDED |
| Primary completion is recorded result acceptance | Integration acceptance | F, ADDED |
| Primary completion is recorded result acceptance | Task reopened | F, ADDED |
| Stage and execution state are independent | Review queue | W, ADDED |
| Stage and execution state are independent | Intentional hold | W, ADDED |
| Parallel execution does not inflate task elapsed time | Concurrent reviewers | W, ADDED |
| Parallel execution does not inflate task elapsed time | Long-running incomplete task | W, ADDED |
| Turn timing includes non-completing outcomes | Interrupted turn | F, ADDED |
| Context and compaction are structured observations | Boundary without post size | F, ADDED |
| Context and compaction are structured observations | Approximate threshold | F, ADDED |
| Quota observations preserve identity and freshness | Host-login fallback | Q, ADDED |
| Quota observations preserve identity and freshness | Failed refresh | Q, ADDED |
| Incident alternatives use facts available at the time | Capacity arrives later | Q, ADDED |
| History has bounded retention and visible coverage | Detail pruned | Q, ADDED (under “Recommendation evidence outlives observation detail”) |
| History has bounded retention and visible coverage | Interval detail ages out first | F, ADDED |
| History has bounded retention and visible coverage | Existing history | F, ADDED |
| Source availability is explicit during staged delivery | Independent foundation | F, ADDED |

#### `process-recommendations` (delta `specs/process-recommendations/spec.md`)

| Requirement | Scenario | Carried by |
|---|---|---|
| Recommendations optimize acceptance time with guardrails | Fast model causes rework | W, ADDED |
| Incident advice is available before statistical baselines | First quota incident | Q, ADDED |
| Incident advice is available before statistical baselines | No usable alternative | Q, ADDED |
| Switch comparisons respect all eligibility and quota constraints | Another model on the same account | Q, ADDED |
| Switch comparisons respect all eligibility and quota constraints | Empty writer slot required | Q, ADDED |
| Assessments are immutable and versioned | New evidence reverses advice | Q, ADDED |
| Incident advice reuses existing episodes | Restart during a plan stall | Q, ADDED |
| Human decisions and interventions are separate records | Recommendation accepted | W, ADDED |
| Human decisions and interventions are separate records | Revised action | W, ADDED |
| Outcomes distinguish observations from causal claims | Small compaction sample | W, ADDED |
| Experiments require an explicit human scope | Compaction experiment proposed | W, ADDED |
| Each team receives one daily reassessment digest | Restart after scheduled time | W, ADDED |
| Each team receives one daily reassessment digest | No new evidence | W, ADDED |
| Recommendations share the existing Metrics and report surfaces | Agent reads advice | Q, ADDED; W, MODIFIED |

#### `process-reports` (delta `specs/process-reports/spec.md`)

RENAMED “Window roles bound what a report may propose” → “Report windows
do not delay proposals”.

| Requirement | Scenario | Carried by |
|---|---|---|
| Report windows do not delay proposals | 1d report proposes a prompt edit | W, MODIFIED |
| Report windows do not delay proposals | 3d revert | W, MODIFIED |
| Report windows do not delay proposals | 3d change | W, MODIFIED |
| Reports reference immutable recommendation assessments | Recommendation later changes | W, ADDED |
| Recommendation updates preserve proposal decisions | Already approved prompt edit | W, ADDED |
| Daily digests complement agent reports | Lead unavailable | W, ADDED |

#### `prometheus-export` (delta `specs/prometheus-export/spec.md`)

| Requirement | Scenario | Carried by |
|---|---|---|
| Prometheus integration is optional | No Prometheus | F, ADDED; W, MODIFIED |
| Prometheus integration is optional | Scraper unavailable | F, ADDED; W, MODIFIED |
| Export is a protected read-only scrape endpoint | Repeated scrape | F, ADDED |
| Export uses bounded labels and shared definitions | Many tasks | F, ADDED |
| Export uses bounded labels and shared definitions | Unknown quota | F, ADDED |
| Export distinguishes counters histograms and current gauges | Completion distribution | F, ADDED; W, MODIFIED |
| Cumulative exports survive restart and pruning | Crash and replay | F, ADDED |
| Cumulative exports survive restart and pruning | Retention cleanup | F, ADDED |
| Historical gaps remain explicit | Missed scrape interval | F, ADDED |
| Supported metrics can be exported before dependent integrations | Quota adapter has not landed | F, ADDED |

#### `team-process-metrics` (delta `specs/team-process-metrics/spec.md`)

| Requirement | Scenario | Carried by |
|---|---|---|
| Acceptance time is the primary optimization metric | Done without acceptance | W, ADDED |
| Acceptance time is the primary optimization metric | Reaccepted task | W, ADDED |
| Stage measurements distinguish turnaround and execution | Review handoff still queued | W, ADDED |
| Unfinished work is visible beside completion metrics | Completion bias | W, ADDED |
| Early advice does not waive evidence sufficiency | One handoff | Q, ADDED |
| Observation definitions are shared across surfaces | Different percentile methods | F, ADDED |

## Coverage effects (why the exemption exists)

Reproduced at the retirement base fb8c922f with the repository's own guard
parser (`scripts/lib/specCoverage.ts`):

1. **No annotation to retire.** No `@covers` annotation in the scanned test
   corpus resolves to this change alone: 83 of its 84 scenario names are
   also main-spec scenarios under the same requirement, and 78 of those carry
   annotations the slices' closeouts placed; "Detail pruned" carries none
   under the umbrella's name. Nothing was removed or repointed, and no test
   file changed.
2. **The named exemption.** `openspec/coverage.json` exempts
   `process-observability`, as it has since the guard landed (ee2849e7,
   2026-10-25). Without it, this dated archive would impose 83 required
   scenarios (every ADDED or MODIFIED delta row whose name still exists in
   main): 78 are annotated, and the remaining **five are main-baseline
   `chat-usage-limits` scenarios** of "Provider usage stays fresh while
   sessions are live": "Reset appears without a turn", "Pulls stop without
   live sessions", "A session on another profile keeps it fresh", "Restart
   starts empty" and "Older data never downgrades". They were archived with
   `providers-and-workers` on 2026-10-19, before the coverage window opens
   (`since` 2026-10-25), and no slice restates them, so this umbrella's
   archive is not the place to require them. With the exemption the guard
   requires nothing of this archive and passes with no failure.
