// SDK-free process-metrics model (team-process-metrics design D4/D5) shared by
// the server core, the `team_metrics` tool, report snapshots, and the Metrics
// tab. Every metric is defined once here — family, unit, attribution side,
// role, guard, aggregation, and natural breakdown — and no surface or tool
// can change a definition, a guard pairing, or the sample threshold. Values
// are computed at read time and never stored (report snapshots freeze one).

export const METRIC_WINDOWS = ['1d', '3d', '7d'] as const
export type MetricWindow = (typeof METRIC_WINDOWS)[number]

const DAY_MS = 24 * 60 * 60 * 1000
export const WINDOW_MS: Record<MetricWindow, number> = { '1d': DAY_MS, '3d': 3 * DAY_MS, '7d': 7 * DAY_MS }

/** Below this `n` a value is flagged insufficient. */
export const MIN_SAMPLE = 10

export type MetricFamily = 'flow' | 'quality' | 'coverage' | 'overhead' | 'capacity' | 'tools' | 'stages'
export const METRIC_FAMILIES: readonly MetricFamily[] = ['flow', 'quality', 'coverage', 'overhead', 'capacity', 'tools', 'stages']

/** Whose work a metric measures (D4): slicing is allowed only on that side. */
export type MetricSide = 'author' | 'reviewer' | 'sender' | 'turn' | 'team'

export type MetricUnit = 'hours' | 'minutes' | 'share' | 'count' | 'tokens'

/**
 * How observations become a value: `p50`/`p90` nearest-rank percentiles,
 * `mean`, `sum`, `ratio` (Σ numerators / Σ denominators, `n` = Σ
 * denominators), and `shareOfTotal` (a breakdown row's count over the whole
 * count; the unbroken value is null, as no single group's share stands for
 * the team), and `taskRatio` (Σ numerators / Σ denominators like `ratio`,
 * but `n` counts the observations with a denominator: one per task,
 * rework-loop-metrics D5).
 */
export type MetricAggregation = 'p50' | 'p90' | 'mean' | 'sum' | 'ratio' | 'shareOfTotal' | 'taskRatio'

/** A fixed per-metric breakdown shown whatever slice is chosen. */
export type MetricBreakdown = 'senderGroup' | 'frictionKind' | 'profile' | 'groupProfile' | 'tool' | 'toolClass'
  | 'acceptanceMechanism' | 'stageCause' | 'closeStatus' | 'replacedAfter'

/** `efficiency` metrics always carry a guard; `guard` metrics are someone's guard; `context` metrics neither. */
export type MetricRole = 'efficiency' | 'guard' | 'context'

export const METRIC_IDS = [
  'lead_time_p50', 'lead_time_p90',
  'mail_wait_normal_p50', 'mail_wait_normal_p90', 'mail_wait_urgent_p50', 'mail_wait_urgent_p90',
  'first_pass_yield', 'finding_fail_rate', 'fix_iterations', 'reopen_rate',
  'coverage_result', 'coverage_findings', 'accepted_result_share',
  'mail_share', 'task_mail_per_task', 'friction_total', 'friction_per_task',
  'limit_tax_hours', 'tokens_total', 'tokens_per_task',
  'tool_failure_rate', 'tool_first_attempt_success', 'tool_abandoned_streaks', 'tool_mean_failures_before_recovery',
  // process-workflow-observability D1/D2 (5.1–5.3): appended; the ids above keep their definitions.
  'acceptance_time_p50', 'acceptance_time_p90', 'accepted_first_pass_yield', 'accepted_fix_iterations',
  'tokens_per_accepted_task', 'post_acceptance_rework', 'closed_without_acceptance',
  'stage_elapsed_hours', 'agent_execution_hours', 'unfinished_tasks', 'unfinished_age_p50', 'unfinished_age_p90',
  // 10.1 adapters: plan facts.
  'plan_stall_episodes', 'plan_revisions_applied',
  // rework-loop-metrics D5/D6: the loop metrics, appended.
  'repeat_finding_share', 'writer_sessions_per_reviewed_task', 'reviewer_sessions_per_reviewed_task', 'unreviewed_result_share',
] as const
export type MetricId = (typeof METRIC_IDS)[number]

export interface MetricDef {
  id: MetricId
  label: string
  family: MetricFamily
  unit: MetricUnit
  side: MetricSide
  role: MetricRole
  guard: MetricId | null
  aggregation: MetricAggregation
  breakdown: MetricBreakdown | null
  /** Which way is better, for reading a baseline delta; null when neither. */
  higherIsBetter: boolean | null
}

const def = (d: MetricDef): MetricDef => d

export const METRIC_DEFS: readonly MetricDef[] = [
  def({ id: 'lead_time_p50', label: 'Task lead time (p50)', family: 'flow', unit: 'hours', side: 'team', role: 'efficiency', guard: 'accepted_result_share', aggregation: 'p50', breakdown: null, higherIsBetter: false }),
  def({ id: 'lead_time_p90', label: 'Task lead time (p90)', family: 'flow', unit: 'hours', side: 'team', role: 'efficiency', guard: 'accepted_result_share', aggregation: 'p90', breakdown: null, higherIsBetter: false }),
  def({ id: 'mail_wait_normal_p50', label: 'Mail wait, normal (p50)', family: 'flow', unit: 'minutes', side: 'team', role: 'context', guard: null, aggregation: 'p50', breakdown: null, higherIsBetter: false }),
  def({ id: 'mail_wait_normal_p90', label: 'Mail wait, normal (p90)', family: 'flow', unit: 'minutes', side: 'team', role: 'context', guard: null, aggregation: 'p90', breakdown: null, higherIsBetter: false }),
  def({ id: 'mail_wait_urgent_p50', label: 'Mail wait, urgent (p50)', family: 'flow', unit: 'minutes', side: 'team', role: 'context', guard: null, aggregation: 'p50', breakdown: null, higherIsBetter: false }),
  def({ id: 'mail_wait_urgent_p90', label: 'Mail wait, urgent (p90)', family: 'flow', unit: 'minutes', side: 'team', role: 'context', guard: null, aggregation: 'p90', breakdown: null, higherIsBetter: false }),
  def({ id: 'first_pass_yield', label: 'First-pass review yield', family: 'quality', unit: 'share', side: 'author', role: 'guard', guard: null, aggregation: 'mean', breakdown: null, higherIsBetter: true }),
  def({ id: 'finding_fail_rate', label: 'Finding fail rate', family: 'quality', unit: 'share', side: 'reviewer', role: 'efficiency', guard: 'reopen_rate', aggregation: 'mean', breakdown: null, higherIsBetter: false }),
  def({ id: 'fix_iterations', label: 'Fix iterations per task', family: 'quality', unit: 'count', side: 'author', role: 'efficiency', guard: 'reopen_rate', aggregation: 'mean', breakdown: null, higherIsBetter: false }),
  def({ id: 'reopen_rate', label: 'Reopen rate', family: 'quality', unit: 'share', side: 'team', role: 'guard', guard: null, aggregation: 'ratio', breakdown: null, higherIsBetter: false }),
  def({ id: 'coverage_result', label: 'Done tasks with a result', family: 'coverage', unit: 'share', side: 'team', role: 'context', guard: null, aggregation: 'mean', breakdown: null, higherIsBetter: true }),
  def({ id: 'coverage_findings', label: 'Done tasks with findings', family: 'coverage', unit: 'share', side: 'team', role: 'context', guard: null, aggregation: 'mean', breakdown: null, higherIsBetter: true }),
  def({ id: 'accepted_result_share', label: 'Done tasks with an accepted result', family: 'coverage', unit: 'share', side: 'team', role: 'guard', guard: null, aggregation: 'mean', breakdown: null, higherIsBetter: true }),
  def({ id: 'mail_share', label: 'Mail share by sender group', family: 'overhead', unit: 'share', side: 'sender', role: 'efficiency', guard: 'reopen_rate', aggregation: 'shareOfTotal', breakdown: 'senderGroup', higherIsBetter: null }),
  def({ id: 'task_mail_per_task', label: 'Task mail per done task', family: 'overhead', unit: 'count', side: 'sender', role: 'efficiency', guard: 'reopen_rate', aggregation: 'ratio', breakdown: 'senderGroup', higherIsBetter: false }),
  def({ id: 'friction_total', label: 'Friction events', family: 'overhead', unit: 'count', side: 'team', role: 'context', guard: null, aggregation: 'sum', breakdown: 'frictionKind', higherIsBetter: false }),
  def({ id: 'friction_per_task', label: 'Friction per done task', family: 'overhead', unit: 'count', side: 'team', role: 'efficiency', guard: 'reopen_rate', aggregation: 'ratio', breakdown: 'frictionKind', higherIsBetter: false }),
  def({ id: 'limit_tax_hours', label: 'Limit tax (cooling + parked hours)', family: 'capacity', unit: 'hours', side: 'team', role: 'context', guard: null, aggregation: 'sum', breakdown: 'profile', higherIsBetter: false }),
  def({ id: 'tokens_total', label: 'Tokens', family: 'capacity', unit: 'tokens', side: 'turn', role: 'context', guard: null, aggregation: 'sum', breakdown: 'groupProfile', higherIsBetter: null }),
  def({ id: 'tokens_per_task', label: 'Tokens per done task', family: 'capacity', unit: 'tokens', side: 'author', role: 'efficiency', guard: 'first_pass_yield', aggregation: 'mean', breakdown: null, higherIsBetter: false }),
  def({id:'tool_failure_rate',label:'Tool failure rate',family:'tools',unit:'share',side:'turn',role:'context',guard:null,aggregation:'ratio',breakdown:'toolClass',higherIsBetter:false}),
  def({id:'tool_first_attempt_success',label:'Team tool first-attempt success',family:'tools',unit:'share',side:'turn',role:'context',guard:null,aggregation:'mean',breakdown:'tool',higherIsBetter:true}),
  def({id:'tool_abandoned_streaks',label:'Abandoned tool failure streaks',family:'tools',unit:'count',side:'turn',role:'context',guard:null,aggregation:'sum',breakdown:'tool',higherIsBetter:false}),
  def({id:'tool_mean_failures_before_recovery',label:'Mean failures before tool recovery',family:'tools',unit:'count',side:'turn',role:'context',guard:null,aggregation:'mean',breakdown:'tool',higherIsBetter:false}),
  // First-acceptance cohort (D1): tasks whose first recorded acceptance falls in the window.
  def({ id: 'acceptance_time_p50', label: 'Time to first acceptance (p50)', family: 'flow', unit: 'hours', side: 'team', role: 'efficiency', guard: 'accepted_first_pass_yield', aggregation: 'p50', breakdown: 'acceptanceMechanism', higherIsBetter: false }),
  def({ id: 'acceptance_time_p90', label: 'Time to first acceptance (p90)', family: 'flow', unit: 'hours', side: 'team', role: 'efficiency', guard: 'accepted_first_pass_yield', aggregation: 'p90', breakdown: 'acceptanceMechanism', higherIsBetter: false }),
  def({ id: 'accepted_first_pass_yield', label: 'First-pass yield of accepted tasks', family: 'quality', unit: 'share', side: 'author', role: 'guard', guard: null, aggregation: 'mean', breakdown: null, higherIsBetter: true }),
  def({ id: 'accepted_fix_iterations', label: 'Fix iterations per accepted task', family: 'quality', unit: 'count', side: 'author', role: 'efficiency', guard: 'post_acceptance_rework', aggregation: 'mean', breakdown: null, higherIsBetter: false }),
  def({ id: 'tokens_per_accepted_task', label: 'Tokens per accepted task', family: 'capacity', unit: 'tokens', side: 'author', role: 'efficiency', guard: 'accepted_first_pass_yield', aggregation: 'mean', breakdown: null, higherIsBetter: false }),
  def({ id: 'post_acceptance_rework', label: 'Rework after first acceptance', family: 'quality', unit: 'count', side: 'team', role: 'guard', guard: null, aggregation: 'sum', breakdown: null, higherIsBetter: false }),
  def({ id: 'closed_without_acceptance', label: 'Closed without acceptance', family: 'coverage', unit: 'count', side: 'team', role: 'context', guard: null, aggregation: 'sum', breakdown: 'closeStatus', higherIsBetter: false }),
  // Stage and wait partition (D2, Table P) and unfinished work (5.3).
  def({ id: 'stage_elapsed_hours', label: 'Elapsed task time by primary cause', family: 'stages', unit: 'hours', side: 'team', role: 'context', guard: null, aggregation: 'sum', breakdown: 'stageCause', higherIsBetter: null }),
  def({ id: 'agent_execution_hours', label: 'Accumulated agent execution', family: 'stages', unit: 'hours', side: 'team', role: 'context', guard: null, aggregation: 'sum', breakdown: 'stageCause', higherIsBetter: null }),
  def({ id: 'unfinished_tasks', label: 'Unaccepted open tasks', family: 'stages', unit: 'count', side: 'team', role: 'context', guard: null, aggregation: 'sum', breakdown: 'stageCause', higherIsBetter: false }),
  def({ id: 'unfinished_age_p50', label: 'Unaccepted open task age (p50)', family: 'stages', unit: 'hours', side: 'team', role: 'context', guard: null, aggregation: 'p50', breakdown: null, higherIsBetter: false }),
  def({ id: 'unfinished_age_p90', label: 'Unaccepted open task age (p90)', family: 'stages', unit: 'hours', side: 'team', role: 'context', guard: null, aggregation: 'p90', breakdown: null, higherIsBetter: false }),
  def({ id: 'plan_stall_episodes', label: 'Plan stall episodes (alerts, not waits)', family: 'stages', unit: 'count', side: 'team', role: 'context', guard: null, aggregation: 'sum', breakdown: null, higherIsBetter: false }),
  def({ id: 'plan_revisions_applied', label: 'Plan revisions applied to running executions', family: 'stages', unit: 'count', side: 'team', role: 'context', guard: null, aggregation: 'sum', breakdown: null, higherIsBetter: null }),
  // Loop metrics (rework-loop-metrics D5, D6), read from counted reviews as of the window's end.
  def({ id: 'repeat_finding_share', label: 'Repeat finding share (by contract clause)', family: 'quality', unit: 'share', side: 'author', role: 'efficiency', guard: 'first_pass_yield', aggregation: 'taskRatio', breakdown: null, higherIsBetter: false }),
  def({ id: 'writer_sessions_per_reviewed_task', label: 'Writer sessions per reviewed task', family: 'quality', unit: 'count', side: 'team', role: 'context', guard: null, aggregation: 'mean', breakdown: null, higherIsBetter: null }),
  def({ id: 'reviewer_sessions_per_reviewed_task', label: 'Reviewer sessions per reviewed task', family: 'quality', unit: 'count', side: 'team', role: 'context', guard: null, aggregation: 'mean', breakdown: null, higherIsBetter: null }),
  def({ id: 'unreviewed_result_share', label: 'Results replaced before review', family: 'quality', unit: 'share', side: 'author', role: 'efficiency', guard: 'first_pass_yield', aggregation: 'ratio', breakdown: 'replacedAfter', higherIsBetter: false }),
]

/** The loop metrics (rework-loop-metrics D7): readable everywhere, refused as a proposal's expected effect. */
export const LOOP_METRIC_IDS: readonly MetricId[] = [
  'repeat_finding_share', 'writer_sessions_per_reviewed_task', 'reviewer_sessions_per_reviewed_task', 'unreviewed_result_share',
]

export const METRIC_DEF_BY_ID: ReadonlyMap<MetricId, MetricDef> = new Map(METRIC_DEFS.map(d => [d.id, d]))

export function isMetricId(value: unknown): value is MetricId {
  return typeof value === 'string' && (METRIC_IDS as readonly string[]).includes(value)
}

export function isMetricWindow(value: unknown): value is MetricWindow {
  return typeof value === 'string' && (METRIC_WINDOWS as readonly string[]).includes(value)
}

/** What a metric can be sliced by: the agent start's group, profile, group file hash, or one memory file's hash. */
export type MetricSlice =
  | { kind: 'group' }
  | { kind: 'profile' }
  | { kind: 'groupFileHash' }
  | { kind: 'memoryFile'; file: string }

export const SLICE_KINDS = ['group', 'profile', 'groupFileHash', 'memoryFile'] as const

/** Which slices a side supports (D4): sender mail slices by group only; team metrics by none, limit tax by profile. */
export function sliceAllowed(metric: MetricDef, slice: MetricSlice): boolean {
  switch (metric.side) {
    case 'author': case 'reviewer': case 'turn': return true
    case 'sender': return slice.kind === 'group'
    case 'team': return metric.id === 'limit_tax_hours' && slice.kind === 'profile'
  }
}

export function sliceLabel(slice: MetricSlice | null): string {
  if (!slice) return 'none'
  return slice.kind === 'memoryFile' ? `memory file ${slice.file}` : slice.kind
}

/** Slice keys that are not a recorded value. */
export const UNRECORDED_SLICE = 'unrecorded'
export const NO_RESULT_SLICE = 'no result'

export interface MetricStat {
  value: number | null
  n: number
  insufficient: boolean
}

export interface MetricRow extends MetricStat {
  key: string
  baseline: MetricStat
  /** Author side: owned tasks with a later result from a start whose slice value differs. */
  mixed?: number
}

export interface MetricDrillTask {
  id: string
  title: string
}

export interface MetricDrillMessage {
  id: string
  threadId: string
}

export interface ToolMetricCoverage {pending:number;tainted:number;unrecorded:number;unavailable:number}
export interface ToolStreakEntry {factId:number;tool:string;length:number;sessionId:string;turnId:string;firstCallId:string;firstAt:string;closedAt:string}
export interface ToolStreakDrill {entries:ToolStreakEntry[];total:number;longestRecovered:ToolStreakEntry[]}
export interface MetricValue extends MetricStat {
  toolCoverage?:ToolMetricCoverage
  id: MetricId
  baseline: MetricStat
  /** Some inputs came from backfilled transitions (lead time from approximate `done` times). */
  approximate: boolean
  /** Some cohort history predates usage retention, so token values are incomplete. */
  partial: boolean
  /** The tasks and messages behind the value, for drill-down: each opens its task or its message's thread. */
  drill: { tasks: MetricDrillTask[]; messages: MetricDrillMessage[]; tasksTotal?:number; messagesTotal?:number; toolStreaks?:ToolStreakDrill }
  breakdownTotal?:number
  breakdown?: MetricRow[]
  /** `repeat_finding_share` only: items left out for citing no contract clause (rework-loop-metrics D5). */
  uncited?: number
  /** Present when a slice was requested and the metric supports it. */
  slicesTotal?:number
  slices?: MetricRow[]
  /** A slice was requested that this metric's side does not support. */
  notSliceable?: boolean
}

export interface ToolExportMeasurement {
  state:'unknown'|'active'|'budget-unavailable'
  reason:null|'series-budget'|'family-budget'|'missing-reservation'|'invalid-checkpoint'
  availableSince:string|null
}
export interface ToolRecoveryMeasurement {
  status:'unknown'|'ok'|'pending'|'quarantined'
  quarantinedCount:number|null
  pendingCount:number|null
  checkedAt:string|null
}
export interface ToolMeasurementStatus {export:ToolExportMeasurement;recovery:ToolRecoveryMeasurement}
export function unknownToolMeasurement():ToolMeasurementStatus {
  return {export:{state:'unknown',reason:null,availableSince:null},
    recovery:{status:'unknown',quarantinedCount:null,pendingCount:null,checkedAt:null}}
}

export interface ProcessMetrics {
  projectionTruncated?:boolean
  toolMeasurement:ToolMeasurementStatus
  teamId: string
  window: MetricWindow
  slice: MetricSlice | null
  periodStart: string
  periodEnd: string
  baselineStart: string
  computedAt: string
  minSample: number
  metrics: MetricValue[]
  usageCaveat: string
  coverageCaveat: string
  /** The definition version the values were computed with; absent in snapshots before version 2 (read as 1). */
  definitionVersion?: number
  /** Bottleneck rule outcomes over the window's Table P elapsed time (5.4); absent in older snapshots. */
  bottlenecks?: BottleneckAssessment[]
  /** Which plan fact sources the installed schema provides (10.1); absent in older snapshots. */
  planCapabilities?: PlanCapabilities
}

/** The plan fact sources the stage metrics read (10.1): `absent` when the build lacks the capability, never read as zero. */
export const PLAN_CAPABILITIES = ['holds', 'pauses', 'checkpoints', 'stalls', 'landings', 'integration', 'revisionApply'] as const
export type PlanCapability = (typeof PLAN_CAPABILITIES)[number]
export type PlanCapabilities = Record<PlanCapability, 'available' | 'absent'>

/** A snapshot's definition version: stored snapshots from before versioning read as 1. */
export function definitionVersionOf(metrics: Pick<ProcessMetrics, 'definitionVersion'>): number {
  return metrics.definitionVersion ?? 1
}

export const USAGE_CAVEAT = 'Token counts cover completed chat turns only: usage spent by Task subagents and by turns that never completed is not counted. Tokens only, never currency.'
export const COVERAGE_CAVEAT = 'Quality metrics count submitted results and findings only; work reviewed only by mail is not counted.'

/** Nearest-rank percentile of `values` (unsorted); null when empty. */
export function nearestRank(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length))
  return sorted[rank - 1]!
}

/**
 * The shared observation definition version (process-workflow-observability, 6.3); snapshots without it are version 1.
 * Version 3 (rework-loop-metrics D7): the bottleneck entries read the population's active tasks and add `rework` and
 * `idle-backlog`. Stored snapshots keep their own version and values.
 */
export const METRIC_DEFINITION_VERSION = 3

/**
 * A bottleneck rule's outcome over the window's Table P elapsed time (5.4), read from the population's active tasks
 * (rework-loop-metrics D2). `rework` reads their accumulated agent hours (D4); `idle-backlog` counts the population's
 * idle tasks instead (D3).
 */
export interface BottleneckAssessment {
  rule: 'queue-investigation' | 'intentional-wait' | 'execution' | 'insufficient-coverage' | 'rework' | 'idle-backlog'
  /** The elapsed-time causes the share reads; empty for `idle-backlog`, whose time is every cause of its idle tasks. */
  causes: string[]
  /** The causes' share of known elapsed time (of all elapsed time for coverage; of the population's for idle backlog). */
  share: number
  hours: number
  tasks: number
  insufficient: boolean
  advice: string
  /** `none`: no faster-model advice follows; `guarded`: only on acceptance time with its guards. */
  fasterModel: 'none' | 'guarded'
  /** `rework` only: fix hours over fix and execution (`execution`), or over all agent hours (`all-agent-time`). */
  form?: 'execution' | 'all-agent-time'
  /** `idle-backlog` only: the idle tasks' nearest-rank median age at the window's end, in hours. */
  ageP50Hours?: number
}

export interface ModelComparison {
  current: string
  alternative: string
  verdict: 'improvement' | 'not-an-improvement' | 'undetermined'
  reason: string
}
