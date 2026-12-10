# Process observability foundation

Kawai records managed chats and team tasks in its own SQLite database. External
terminal sessions are excluded. Recording, replay recovery, and existing Metrics
views work without Prometheus. Incident advice, human decisions, daily system
digests, recorded experiments and canonical stage measurements are described in
"Process workflow" below.
The optimization target is time to an accepted result, with tokens and review
quality as guardrails. No recommendation here changes a model or starts work.

## Collection and recovery

Migration 11 adds observation details, team associations, retained source keys,
collection checkpoints, live interval checkpoints, opaque export aliases, and
cumulative export totals; migration 14 indexes `chat_turn_usage.ended_at` and
`profile_limit_events.at` for the reconciler's ordered scans of unrecorded rows.
Schema changes use the normal pre-migration backup path.
Task, status, assignment, result, finding, mailbox-transition, profile-limit and
completed-turn sources reconcile after notifications and every 30 seconds, up to
200 rows per source per pass. Notifications queue work after the operational
transaction: the first arms one pass 250 ms later and the rest join it, so a
burst of commits costs one reconcile. Observation and aggregate writes commit together; a collection
failure cannot undo an acceptance or mailbox settlement. Counters retry from the
same source identity; pruning source rows cannot cause rowid reuse to lose usage
or limit facts. Collection errors are logged without source payloads. Health checkpoint writes
coalesce to at most once per second, with immediate failure/recovery updates.

Live turn IDs are opaque UUIDs, so restarting or restoring a driver never reuses
a usage or interval identity. Legacy sequential IDs and any usage already lost
to their collisions cannot be reconstructed. A managed turn pins the known task, task revision and agent start when it opens;
mail can replace this initial task with its envelope's task (including none).
Later association and catalog edits do not relabel observations. Handoff mail
keeps the assignment and result references. Profile identity is retained, but an
unknown provider or account is **unknown**; profiles do not establish account
sharing. Settings include available effort, configured context window and
threshold provenance; unavailable driver/account version fields remain null.

Activity phases (thinking, requesting, preparing a tool, running tools,
responding, retrying; any other phase as other) are summed per turn and stored
as seconds per phase on the turn's end observation; per-segment order is not
kept. Each tool call and each approval or question is one observation, written
when it completes or, still open, as partial with outcome unavailable when the
turn closes; it carries its start time and duration. Tool intervals have their
own references and can overlap: summed tool work is not elapsed task time.
Approval/question waits are subtracted from tool execution and exclude activity
phases, including overlapping request cards. A request resolution with no open
approval or question (a tool granted by the auto policy) stores nothing and is
counted as `unmatchedResolutions` on the turn end. Background shell/Monitor
roster updates do not extend active work. A heartbeat saves live state every 30
seconds. Restart closes the turn at its last checkpoint as partial, with the
phase totals known then, and records an unknown gap through restart; it never
infers work from old transcript text. A process exit or interruption retains available timing
without inventing final token usage.

Context readings coalesce to at most one ordinary sample per minute, with forced
samples at threshold changes, compaction and turn-end/failure boundaries. These
are sampled distributions, not averages over elapsed time. Structured compaction
records preserve trigger, pre/post sizes and observed start/end; missing post
size or duration stays null. Duration is measured only when the live compacting
status preceded the boundary in the same process. A model/profile window used as
a compaction-threshold fallback stays explicitly approximate. No measured optimum
can be inferred from an approximate threshold or missing compaction costs.

Completed main-loop turn tokens include input, output, cache-read and
cache-creation counts separately. Subagent usage and turns without a final usage
report are excluded. New missing usage reports produce no usage row; legacy rows
already written as zero cannot retrospectively prove a usage report was present.
A successful-looking turn is not the same as an accepted task. The acceptance
histogram measures task creation to **first recorded accepted result**, with the
recorded actor and known landing/manual/creator mechanism. Later reopens and
acceptances never add another first-acceptance sample. A done task with no
accepted result does not enter this histogram.

## Retention and coverage

Fact observations (task, status, assignment, result, finding, acceptance, mail,
limit, usage, turn end, gap, compaction, settings) and completed turn usage default
to 90 days. Intra-turn interval detail (tool, request, context samples,
turn start and attribution) — most of the volume — is kept 14 days. Older
builds also stored per-segment activity rows and separate tool and request start
rows; migration 21 removes them once, leaving totals unchanged. Pruning
deletes at most 500 rows per pass. Hourly scans continue a backlog in later 30-second
collection ticks (usage continues on later completed writes). Detailed observations
age by recording time so newly reconciled historical facts remain inspectable.
Source tasks/results/audits retain their own policies. Durable-source identities
(source rows, completed usage, acceptances), cumulative totals, aliases and
collection checkpoints outlive detail pruning; keys of live chat facts (events,
partial closures, context and settings samples, compactions, gaps) are never
replayed after their turn, so they never enter the key ledger: the observation's
own unique key deduplicates them and leaves with it. Each observation records
its team once, on the row. The database runs in incremental auto-vacuum mode
(converted once at startup), and each pruning pass releases the freed pages, so
the file and its backups shrink. A source row whose fact fails validation is logged and skipped rather
than stalling its source.
Recording start, the conservative detail horizon (the 14-day interval cutoff:
`observation_detail_retained_since_timestamp_seconds`, checkpoint
`detail-retained-since`; facts reach back to checkpoint `facts-retained-since`), latest source observations,
unresolved gaps and error counts expose coverage. Existing rolling token metrics
use the later of the 90-day limit and the team's earliest retained usage: raising
retention cannot restore history that was already pruned. Interrupted usage and
unknown live gaps are never measured zero consumption. Immutable report snapshots
and evidence are not rewritten by retention or reconciliation.

## Background quota observation and incident advice

`QuotaReaderService` (`src/server/chat/quota/`) polls each effective account
configuration — provider, base URL origin, and an in-memory hash of the
credential — of every configured team worker whose profile resolves to a
standalone quota endpoint, whether or not a chat is running. Teams come from
tracked sessions and the durable session directory, re-read on each team
resolution and every minute, so editing a group file or killing the last chat
changes nothing until the configuration does. It polls a new key at once, then
every ten minutes ±10%, backs off 1, 2, 4, 8, 16, then 30 minutes after
consecutive failures, bounds each request at ten seconds, allows one request in
flight per key (live sessions' spawn pulls and cadence join it), and stops a
key with its last worker. Host-login SDK pulls and OpenRouter keep their
session-only behavior: a worker with no standalone reader records one
`unsupported` observation per configuration and starts nothing. No poll starts
an agent, makes a model request or changes a login.

Each settlement and each agent-pushed report writes `process_quota_observations`
per team: provider, the `provider@host` alias, an account scope (an HMAC of the
account key under a per-process salt, so a new credential or a restart never
inherits headroom), whether the data describes the routed account or may be the
host login, the reason, the outcome (`supported`, `unavailable`,
`auth-refused`, `failed`, `unsupported`), and each window with its own
observation time. A status-only or failed update stores no windows and never
freshens older ones. No response body, error text or credential is stored or
logged. Rows are detail: they prune with the 14-day interval retention.

`team_capacity` is unchanged: read-only and fetch-free, it reads the same
in-memory usage store, which worker pulls now also fill.

At a final limit event or a context-exhausted flag, Kawai records one
recommendation per team, kind and episode with the routing facts frozen from
`team_capacity`'s reader (caps, live counts, cooldowns, login sharing), the held
message's worker choice and cross-model restriction, and the worktree's writer
slot as staffing counts it (other holders and pending reservations). A
coalescing queue (one second) evaluates it: alternatives on the limited
account, cooling, restricted, capped, or blocked by another writer or a pending
reservation of a task's worktree are excluded by name; when only the limited
writer holds the slot, the advice says it must release or hand off first. The
rest are listed with headroom known only for a routed window at most ten
minutes old, unreset, unvetoed by a later failure or limit of the account, and
below 100%. The first assessment reads only rows observed and recorded by the
incident time; a reading written later, whatever its observation time, makes a
later version.
Advice is provisional: no numeric saving is claimed while handoff and rework
costs are unknown, and fewer than ten observed handoffs keep the small-sample
flag. Assessments are immutable versions: unchanged evidence writes nothing;
later evidence writes the next version. Context advice attaches to the
`context-exhausted` attention id, quota advice to a stall alert of the task's
plan change when one exists, including a stall raised after the quota episode
opened (attached on the next limit, history write or startup); neither sends
mail or raises another alert. That
attention item gains a **View advice** link that opens the recommendation in
the Metrics tab, even when it is older than the snapshot's newest twenty (the
link's target rides the Metrics subscription); it is the same item, never a
second alert. Advice is never
"demonstrated" here: that needs an outcome baseline this change does not build.
Evaluator failures record a gap in `process_recommendation_gaps`. A limit
event commits before its advice callback runs, so startup (and each session's
team resolution) replays that session's final limit events still cooling and
its context flag; an episode already recorded is not repeated. An episode's
first resolved version is written with its closure witness
(`process_episode_members`, the limit event ids it held then). A closed
episode keeps exactly those members, admits nothing after them, and is never
replayed, whatever the profile's cooldown later; a witness-less resolution
from before witnesses closes at its recorded instant. Each limit an episode
admits is recorded once in `process_episode_admissions` (its id, time, reset,
profile and provider), so 15-day limit retention never splits an open episode
or moves its anchor and cutoff. Each assessment reads the router's cooldown as it
stood at its own cutoff (`LimitEventStore.cooldownAt`). Startup then
re-enqueues every unresolved or unassessed recommendation. The Metrics view
lists the advice from the snapshot (no Prometheus); agents read it through
`process_recommendations_list` and `process_recommendation_get`, and no tool
approves or applies it. The export's `provider-quota` capability stays 0 until
its export family lands.

## Process workflow

Process-workflow-observability adds read-time measurements and human-decided
records on top of the foundation. Nothing here starts, switches, compacts or
interrupts a chat, dispatches mail, or edits a file.

- Acceptance cohorts and stages: acceptance-time, first-pass and rework
  metrics count tasks at their first acceptance. Elapsed task time is
  partitioned by one primary cause at each instant (Table P: hold >
  dependency > review queued > review running > fix > execution > unknown);
  accumulated agent time may exceed it. A plan hold, or a pause until the
  owner decides its target, is a named wait; a stall alert is not a wait and
  changes no cause. `plan_stall_episodes` counts each episode once (stop and
  P0 alerts excluded), and `plan_revisions_applied` counts applied plan
  revisions after an execution's start. Plan fact sources the build lacks are
  reported `absent` (`planCapabilities`), never zero.
- Bottleneck rules read the window's stage time; an insufficient sample says
  so. See "Bottleneck entries and loop metrics" below for the population they
  read.
- Advice decisions: the human accepts, rejects or defers one assessment
  version of an incident recommendation and may link an intervention. A newer
  version marks earlier decisions superseded; accepting dispatches and edits
  nothing. Agents read the same records through the read-only
  `process_workflow_get`.
- Daily digests: at the team's configured local time (time zone and hour in
  the workflow settings), Kawai writes one system digest per date due while it
  runs. After downtime it writes one catch-up digest for the latest due date
  and a missed-interval record naming the skipped dates; skipped dates are
  never backfilled. A digest is typed `system`, generated without a lead, and
  shown beside agent reports, which keep their own freshness.
- Experiments: the human records a comparison of arms (for example a model or
  a compaction threshold) and links tasks; outcomes are observational, report
  insufficient samples, and flag confounded tasks. A compaction suggestion is
  advice only.
- Retention: the workflow settings may lengthen detail and usage retention
  for a team; pruning keeps those rows. Per-turn usage rows in
  `chat_turn_usage` keep their fixed 90 days.

### Bottleneck entries and loop metrics

Rework-loop-metrics (metric definition version 3) changes what the bottleneck
entries read and adds four loop metrics. Stage metrics, the daily digest's
code and change detection, and the Prometheus export are unchanged, and no
table or column is added.

- Population: the entries read every task open at some point in the window,
  from append-only rows dated before its end, so a past window reads the same
  whenever it is read. The stage metrics keep their own cohort, which misses
  tasks open then and closed now; widening it would change past stage values.
  Tasks closed before status changes were recorded, and assignments whose
  mail history has a gap, are counted as unplaced instead of guessed.
- Activity: a task is active in the window when it has a status change, an
  assignment created, its instruction claimed or delivered, a result, a
  finding, or a turn end; otherwise it is idle. A plan pause target's
  `withdrawn` flag is fixed when the pause is placed, so it is read as
  placement evidence. Agent hours need running evidence (a delivery): a claim
  alone makes a task active with no running time.
- Entries: the four earlier rules read active tasks only. `rework` fires
  when fix time is at least half of fix and execution time (`form:
  execution`), or of all agent time when fewer than 10 tasks ran execution
  and at least 10 ran fixes (`form: all-agent-time`). `idle-backlog` appears
  only when the window has idle tasks and gives their count, hours, share,
  and median age; it is never marked insufficient. The digest stores changed
  entries whole; a change in count, age, share, or form alone leaves its hash
  equal.
- Loop metrics (Quality): `repeat_finding_share` is the share of blocking
  review items that cite a contract clause an earlier reviewed result of the
  same task was already failed on; its sample is tasks, not items. Items with
  no contract clause (tasks without a contract) are shown as uncited and
  never count. `writer_sessions_per_reviewed_task` and
  `reviewer_sessions_per_reviewed_task` count distinct sessions per reviewed
  task, a human as one. `unreviewed_result_share` is the share of results
  replaced before any counted review; its cause is `task-revision` when the
  replacement was submitted under a newer task revision, else `unknown`.
  Result checks hold no failed verdict, so they never name a cause.
- Limits: only structured reviews the findings ledger counted are read (text
  verdicts and uncounted plan reviews are not); a review replaced after the
  window still counts in that window. Writer sessions come from results,
  so a session that worked without submitting one is invisible. Per-turn
  usage behind turn-end activity keeps 90 days, so older windows can show
  more idle tasks than they had.
- Proposals: a process report proposal may not name a loop metric as an
  expected effect yet; it is refused and nothing is written. The metrics stay
  readable in the Metrics tab, `team_metrics`, `team_metrics_drill`, and
  report snapshots. A report frozen before version 3 shows its own metrics
  and version, without the loop metrics.

## Optional Prometheus endpoint

Set both server environment variables and restart:

```sh
KAWAI_METRICS_ENABLED=true
KAWAI_METRICS_TOKEN=<nonempty-bearer-secret>
```

`GET /metrics` shares the existing listener and requires
`Authorization: Bearer <secret>`. Configure the scraper's bearer authorization
from its own secret file; never put credentials in URLs. Omitted/false enablement
leaves the route unregistered. Invalid enablement or an empty/whitespace token
logs a diagnostic and leaves it disabled; normal startup and recording continue.
Unauthorized requests return 401 before reading storage. An unavailable snapshot
returns 503 for this endpoint alone. Scrapes use a consistent local snapshot
cached for five seconds, make no network/model calls, and evaluate no advice.
This feature creates no listener, deployment, cluster service or scraper.

Metric names start with `kawai_`. The version-2 registry is
`src/server/metrics/export/registry.ts`. Observed core families are:

| Families | Type and unit |
| --- | --- |
| `task_acceptance_duration_seconds` | First-acceptance histogram, seconds, by team/mechanism |
| `agent_turn_duration_seconds` | Complete observed turn histogram, seconds, by team/group/provider/model/outcome; partial turns excluded |
| `agent_turn_tokens`, `agent_tokens_total` | Completed turn token histogram and lifetime token counter, by team/group/provider/model/token kind |
| `agent_compactions_total`, `agent_compaction_duration_seconds` | Boundary count and known duration histogram; start-only records do not count as completed compactions |
| `agent_context_tokens`, `agent_context_threshold_tokens` | Sampled token histograms with explicit approximation label |
| `task_results_total`, `review_findings_total`, `task_reopens_total` | Result, verdict and reopen counters; no cohort-quality inference |
| `tasks_open`, `tasks_oldest_age_seconds`, `tasks_blocked`, `mail_queued` | Current count/oldest age by each open task's current Table P cause (`stage`); blocked by `hold`, `dependency` or `unknown` |
| `task_stage_duration_seconds` | At a first acceptance, the task's elapsed time per primary cause, by team/stage/state (`accepted`) |
| `provider_quota_used_ratio`, `provider_quota_observed_timestamp_seconds`, `provider_quota_reset_timestamp_seconds`, `provider_quota_fresh` | One series per account alias/provider/window, never per team |
| `limit_incidents_total` | One per incident recommendation (episode), by team/provider/kind |
| `measurement_source_available`, `measurement_source_last_observed_timestamp_seconds` | Installed collector capability and latest actual source observation; no timestamp sample before evidence exists |
| `observation_errors_total`, `observations_last_success_timestamp_seconds`, `observation_gap` | Collection health; errors persist after successful storage recovery |
| `measurement_definition_info`, `observation_recording_start_timestamp_seconds`, `observation_detail_retained_since_timestamp_seconds` | Definition and coverage |
| `export_label_overflow_total`, `export_series`, `export_series_budget` | Label collapses and expanded-series admission budget |

Duration bucket upper bounds are 1, 5, 15, 60, 300, 900, 3600, 14400, 86400,
604800 seconds and +Inf. Token bounds are 1000, 4000, 16000, 64000, 128000,
256000, 1000000 and +Inf. Every histogram exports cumulative buckets, count and
sum with HELP/TYPE. Lifetime totals survive restart, missing scrapes and detail
pruning. A later scrape recovers cumulative counts, not the exact timing of
observations missed during a scraper outage. Estimating a percentile from
histogram buckets in Prometheus is an approximation at bucket resolution and is
not equal to the Metrics view's exact read-time percentiles, which are
nearest-rank over the retained samples. Do not average team percentiles or
compare token kinds as if cache-read tokens were output tokens.

Team/group/provider/model/account/window values use persistent opaque aliases;
paths, task/session/turn IDs, prompts, file hashes and timestamps are never label
values. Unknown identities use `unknown`; excess dimensions/labelsets collapse
to `other`, preserving complete detail in SQLite. Limits include retired aliases:
32 teams, 32 groups per team, 32 providers, 64 models, 64 accounts, 16 windows per
account, 10,000 labelsets per family and 250,000 expanded series across all
families. Reserved overflow sets and bounded diagnostics count toward the budget.
Counters/histograms are observation-based, never repeated rolling summaries.

`task`, `managed-turn`, `structured-context`, `canonical-stage`,
`provider-quota` and `canonical-incident` collectors are available. A family
without data has no sample; availability 1 never fabricates one. Quota series
are one per account alias, provider and window: an observation fanned out to
several teams is exported once, a routed account wins over a host login under
the same alias, then the window's newest observation, and a status-only or
failed report neither replaces a value nor freshens it (`provider_quota_fresh`
is the window's own age against the ten-minute headroom bound). The account
scope is never a label. An availability zero means missing integration, not
zero usage or an idle service.

## Tool measurement

Managed live events add bounded tool measurements without retaining tool input,
output, raw foreign names, or failure text. A successful result counts as a call
with failure class `none`; a failure has exactly one class: `denied`,
`input-invalid`, `blocked`, `unavailable`, `precondition`, `refused`,
`command-failed`, or `other`. Classification follows anchored wrappers and
tool-specific rules. Only an approval denial linked through the host's native
call ID establishes trusted denial. Audit fallbacks, matching input, generic
errors, cancelled requests and successful results cannot establish it.

Built-ins and exact production catalogue members retain bounded canonical
identities. Per turn, foreign tools have at most 96 opaque slots; ambiguous
names and additional names remain unknown. No raw foreign name is persisted.
The turn admits at most 512 first-seen call IDs and 64 approval-request records
with terminal tombstones. Duplicates never replace an owner or free capacity.
Auto-policy grants and questions consume no approval-link capacity. The first
saturating call closes open streaks unknown once and stops tool measurement.

Consecutive failures of one recognized tool within a turn form a streak.
Success closes it recovered, normal turn close abandoned, and a recording
gap, orphan result, restart, replacement or partial close unknown. Unknown
lengths are observed lower bounds, excluded from exact recovered/abandoned
claims. Tool result detail stays 14 days; streak facts and turn-end coverage
scalars stay 90 days. The opening failed call ID stays untruncated in the
existing identity column; detail pruning does not expire a readable anchor.

The Tools family shows result failure rate, closed-cohort first-attempt success
for exact team tools, abandoned streak count, and mean failures before recovery.
First ownership follows call order, never result order or a later retry.
A valid retained turn-end carrier from the same read snapshot must confirm
complete coverage. Live, tainted, legacy, missing-carrier and unavailable history
stays partial or unrecorded, never success or zero. Attribution uses the pinned
agent start and group/profile/file versions. A tool-only session needs no task
or token-usage row to appear.

### Recovery and current status

Startup inventories live rows before tracker admission. Each valid row recovers
in its own transaction; facts, memory maps and row deletion commit together.
Failure leaves the row and admission block for the existing checkpoint tick to
retry. Malformed, unusable or scope-mismatched rows stay byte-identical and
quarantined across restarts; no automatic repair, reset or overwrite occurs.
Quarantine blocks all tracker metrics of that session, including context,
settings and compaction. Repeated status or recovery-write failures may taint
every live turn; this conservative behavior is deliberate.

`toolMeasurement.recovery` carries status `unknown`, `ok`, `pending` or
`quarantined`, nullable pending/quarantined counts and `checkedAt`.
`toolMeasurement.export` separately carries state `unknown`, `active` or
`budget-unavailable`, a bounded reason and nullable `availableSince`.
Both keys are read consistently and masked by this process's verification
gates. Stored healthy bytes from another process need current verification.
A failed write masks the view unknown even when stored bytes did not change;
successful verification can restore it without rewriting those bytes.
Unchanged healthy ticks retain timestamp and bytes and produce no view churn.

Health, the Metrics tab, compact and full `team_metrics`, report numeric
snapshots with current status overlays, and scrapes share this view.
Numeric metrics cache for 30 seconds; reads overlay current status without
mutating those numbers. Text captures status before its five-second cache
lookup. An effective change coalesces one notification to every team's open
Metrics views. Export activation proves neither collection completeness,
Delivery source coverage nor provider-usage continuity.

### Tool exports and admission

Registry definition version 2 adds these families with the `kawai_` prefix:

| Family | Meaning |
| --- | --- |
| `agent_tool_calls_total` | Committed eligible results, by tool/outcome/failure_class |
| `agent_tool_failure_streaks_total` | Closed streaks, by tool/resolution |
| `agent_tool_failure_streak_length` | Histogram of observed failures, by tool/resolution |

Streak buckets are 1, 2, 3, 4, 6, 10 and +Inf; buckets plus count/sum cost nine
expanded series per labelset. Public tool labels have 96 values: 18 built-ins,
up to 76 exact team names in production table order, `other` and `unknown`.
Foreign slots export as coarse `other`, never raw names or unbounded slots.
Failure classes have nine values; resolutions are recovered, abandoned and
unknown. Existing opaque team/group/provider/model labels keep their budgets.

Activation is one transaction under the existing 250,000 expanded-series and
10,000-labelsets-per-family limits. It counts existing weighted series, every
missing required catch-all, diagnostic and planned family row before inserting
all reservations with `tool-export-v2`, or none on refusal.
While unavailable or unknown, already-admitted labels keep committed eligible
increments. New tool labelsets write nothing, including aliases, catch-alls or
overflow increments. All three families are suppressed together on scrape;
non-tool totals continue normally. Reactivation gets a new boundary when
required, never resets, replays or backfills counters. Pruning and status-only
transactions add no tool contribution.

These PromQL expressions are examples for operator-owned alerts; thresholds
and windows need local judgment:

```promql
# Failed eligible results / all results, with enough recent calls.
(
  sum by (tool) (rate(kawai_agent_tool_calls_total{outcome="failed"}[15m]))
  /
  sum by (tool) (rate(kawai_agent_tool_calls_total[15m]))
) > 0.2
and on (tool)
sum by (tool) (increase(kawai_agent_tool_calls_total[15m])) >= 10

# New abandoned streaks, excluding unknown lower bounds.
sum by (tool) (
  increase(kawai_agent_tool_failure_streaks_total{resolution="abandoned"}[1h])
) > 0
```

An absent or suppressed family is unavailable evidence, not an idle tool or
zero failures. Check collection/export status before interpreting an alert or
comparing activation boundaries. These examples configure no alert, scraper,
provider, server or deployment.

### Drill paging and transcript reveal

The inline drill contains at most 50 abandoned entries plus the total and five
longest recovered streaks. **Show all abandoned streaks** continues through
**Load next page** until `nextCursor` is null, with no page-count cap.
Each page has at most 50 entries and the total. Its cursor fixes team, slice,
window/end, page size, high-water sequence and last closed-time/sequence pair.
Later inserts do not shift the cohort. Malformed or mismatched cursors, unknown
teams and page sizes outside 1–50 return a refusal without entries.

Opening a streak selects its chat and reveals `tool:<firstCallId>`, opens the
tool card and highlights its first failed call. It requests older history at
most once per reveal. Missing targets report `not-found`, `archived` or
`unreadable`; an archived but readable target can still reveal.
A reconnect that only resets an in-flight history request does not consume a
pending reveal before its designated host can transfer it.
