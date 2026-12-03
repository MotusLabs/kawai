// Acceptance, stage, and unfinished-work observations
// (process-workflow-observability D1/D2, 5.1–5.3), beside the foundation's
// families and with the same windows and baselines:
// - first-acceptance cohort: tasks whose first-ever recorded acceptance falls
//   in the window (a task first accepted earlier never re-enters; a done task
//   with no acceptance never enters), its creation-to-acceptance hours keyed
//   by mechanism, and its guards — first-pass yield and fix iterations up to
//   that acceptance, tokens of all its turns up to it;
// - rework after acceptance: a task first accepted earlier that gets a
//   result, a later acceptance, or a reopen in the window;
// - closed without acceptance: tasks first closed in the window, a coverage
//   gap keyed by close status (accepted closures count in `n` only);
// - stages: each loaded task's Table P partition from creation to its first
//   acceptance (else its close, else now), clipped to the window, as elapsed
//   hours per primary cause, and the raw running intervals as accumulated
//   agent hours, which may exceed elapsed time;
// - unfinished: tasks open and unaccepted at the window's end, one each,
//   keyed by the cause of their last instant, with their ages.
// Pure.
import { tokenCount } from '../capacity'
import { hoursBetween, taskOwner, within, type MetricsContext } from '../metricsContext'
import type { MetricResult, MetricStatusEvent } from '../metricsQuery'
import type { Observation } from '../slices'
import { partitionTask, RUNNING_CAUSES, type CauseInterval, type TaskPartition } from './partition'
import { stageIntervals } from './stageFacts'

const CLOSED = new Set(['done', 'cancelled'])
const HOUR = 3_600_000

/** Each task's results and status events over its whole loaded history. */
export interface TaskHistory {
  results: MetricResult[]
  statusEvents: MetricStatusEvent[]
}

export function taskHistories(ctx: MetricsContext): Map<string, TaskHistory> {
  const out = new Map<string, TaskHistory>()
  const of = (id: string) => {
    let entry = out.get(id)
    if (!entry) out.set(id, (entry = { results: [], statusEvents: [] }))
    return entry
  }
  for (const id of ctx.inputs.tasks.keys()) of(id)
  for (const result of ctx.inputs.results) if (ctx.inputs.tasks.has(result.taskId)) of(result.taskId).results.push(result)
  for (const event of ctx.inputs.statusEvents) if (ctx.inputs.tasks.has(event.taskId)) of(event.taskId).statusEvents.push(event)
  return out
}

/** The first recorded acceptance of a task's whole history. */
export function firstAcceptance(history: TaskHistory): MetricResult | null {
  let first: MetricResult | null = null
  for (const r of history.results) {
    if (r.acceptedAt === null) continue
    if (!first || r.acceptedAt < first.acceptedAt! || (r.acceptedAt === first.acceptedAt && r.id < first.id)) first = r
  }
  return first
}

/** The task's status at `at`: the last transition before it, else its stored status when it has none. */
export function statusAt(history: TaskHistory, fallback: string, at: string): string {
  let status: string | null = null
  for (const e of history.statusEvents) if (e.at < at) status = e.toStatus
  if (status !== null) return status
  return history.statusEvents.length > 0 ? 'open' : fallback
}

/** The partition of one task from creation to its first acceptance, else its close, else `toMs`, with its intervals. */
export function taskPartition(ctx: MetricsContext, taskId: string, history: TaskHistory, toMs: number): TaskPartition & { intervals: CauseInterval[] } {
  const task = ctx.inputs.tasks.get(taskId)!
  const created = Date.parse(task.createdAt)
  const accepted = firstAcceptance(history)
  let end = toMs
  if (accepted && Date.parse(accepted.acceptedAt!) < end) end = Date.parse(accepted.acceptedAt!)
  else if (CLOSED.has(statusAt(history, task.status, new Date(toMs).toISOString()))) {
    const lastClose = history.statusEvents.filter(e => CLOSED.has(e.toStatus) && Date.parse(e.at) < toMs).pop()
    if (lastClose) end = Date.parse(lastClose.at)
  }
  const rows = ctx.inputs.stageRows
  const intervals = rows ? stageIntervals(rows, taskId, history, end) : []
  return { ...partitionTask(intervals, created, end), intervals }
}

export function acceptanceObservations(ctx: MetricsContext, histories = taskHistories(ctx)): Observation[] {
  const out: Observation[] = []
  for (const [taskId, history] of histories) {
    const task = ctx.inputs.tasks.get(taskId)!
    const first = firstAcceptance(history)
    if (first && within(first.acceptedAt, ctx)) {
      const at = first.acceptedAt!
      const hours = hoursBetween(task.createdAt, at)
      const key = ctx.inputs.acceptanceMechanisms?.get(first.id) ?? 'unknown-legacy'
      for (const metric of ['acceptance_time_p50', 'acceptance_time_p90'] as const) out.push({ metric, value: hours, key, task: taskId })
      const owner = taskOwner(ctx, taskId)
      const upTo = history.results.filter(r => r.createdAt <= at)
      const firstResult = upTo[0]
      const findings = firstResult ? (ctx.findingsByResult.get(firstResult.id) ?? []).filter(f => f.createdAt <= at) : []
      if (findings.length > 0) {
        out.push({ metric: 'accepted_first_pass_yield', value: findings.some(f => f.verdict === 'fail') ? 0 : 1,
          attribution: owner.attribution, later: owner.later, task: taskId })
      }
      out.push({ metric: 'accepted_fix_iterations', value: Math.max(0, upTo.length - 1), attribution: owner.attribution, later: owner.later, task: taskId })
      let sum = 0
      for (const row of ctx.inputs.usage) {
        if (row.taskId === taskId && row.endedAt <= at) sum += tokenCount(row.usage)
      }
      out.push({ metric: 'tokens_per_accepted_task', value: sum, attribution: owner.attribution, later: owner.later, task: taskId,
        partial: Date.parse(task.createdAt) < ctx.inputs.usageHorizon })
    }
    if (first && first.acceptedAt! < ctx.to) {
      const after = first.acceptedAt!
      const rework = history.results.some(r => r.createdAt > after && within(r.createdAt, ctx))
        || history.results.some(r => r.id !== first.id && r.acceptedAt !== null && r.acceptedAt > after && within(r.acceptedAt, ctx))
        || history.statusEvents.some(e => e.at > after && within(e.at, ctx) && e.fromStatus !== null && CLOSED.has(e.fromStatus) && !CLOSED.has(e.toStatus))
      if (rework) out.push({ metric: 'post_acceptance_rework', value: 1, task: taskId })
    }
    const firstClose = history.statusEvents.find(e => CLOSED.has(e.toStatus))
    if (firstClose && within(firstClose.at, ctx)) {
      const accepted = first !== null && first.acceptedAt! < ctx.to
      out.push(accepted
        ? { metric: 'closed_without_acceptance', value: 0, task: taskId }
        : { metric: 'closed_without_acceptance', value: 1, key: firstClose.toStatus, task: taskId })
    }
  }
  return out
}

export function stageObservations(ctx: MetricsContext, histories = taskHistories(ctx)): Observation[] {
  const out: Observation[] = []
  for (const [taskId, history] of histories) {
    const task = ctx.inputs.tasks.get(taskId)!
    if (task.createdAt >= ctx.to) continue
    const whole = taskPartition(ctx, taskId, history, ctx.toMs)
    const elapsed = new Map<string, number>()
    for (const s of whole.segments) {
      const overlap = Math.min(s.end, ctx.toMs) - Math.max(s.start, ctx.fromMs)
      if (overlap > 0) elapsed.set(s.cause, (elapsed.get(s.cause) ?? 0) + overlap)
    }
    for (const [cause, ms] of elapsed) out.push({ metric: 'stage_elapsed_hours', value: ms / HOUR, key: cause, task: taskId })
    // Accumulated agent time: the raw running intervals inside the window.
    const windowed = partitionTask(whole.intervals, ctx.fromMs, ctx.toMs)
    for (const cause of RUNNING_CAUSES) {
      const ms = windowed.accumulated[cause]
      if (ms > 0) out.push({ metric: 'agent_execution_hours', value: ms / HOUR, key: cause, task: taskId })
    }
    const status = statusAt(history, task.status, ctx.to)
    const first = firstAcceptance(history)
    if (!CLOSED.has(status) && !(first && first.acceptedAt! < ctx.to)) {
      const last = whole.segments.at(-1)
      out.push({ metric: 'unfinished_tasks', value: 1, key: last?.cause ?? 'unknown', task: taskId })
      const age = hoursBetween(task.createdAt, ctx.to)
      for (const metric of ['unfinished_age_p50', 'unfinished_age_p90'] as const) out.push({ metric, value: age, task: taskId })
    }
  }
  return out
}
