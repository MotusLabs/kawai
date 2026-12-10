// Bottleneck assessment rules (process-workflow-observability 5.4), read
// from the window's Table P elapsed time by primary cause:
// - review queueing (queued review ≥ 25% of known elapsed time) → a queue
//   investigation (reviewer staffing, caps, routing), never faster-model
//   advice: no model makes a handoff arrive sooner;
// - holds and dependencies (≥ 25%) → intentional waiting, never
//   faster-model advice;
// - execution and fixes (≥ 50%) → a model comparison is meaningful only on
//   time to acceptance with its guards (first-pass yield, fix iterations),
//   never on turn speed alone;
// - unknown time (≥ 50% of elapsed) → insufficient coverage, no advice.
// Below `MIN_SAMPLE` tasks an assessment is marked insufficient. The rules
// read the prepared input's active tasks (rework-loop-metrics D2,
// `activeView.ts`): their elapsed hours by primary cause and their count; with
// no active task they produce nothing. `rework` (D4) reads accumulated agent
// hours over the active tasks, F fix, E execution, R review-running: in the
// execution form (nE ≥ the floor, or nF below it) it fires when F > 0 and
// F ≥ ½(F + E), over the union of fix and execution tasks; in the
// all-agent-time form (nE below the floor, nF at or above it) when F > 0 and
// F ≥ ½(F + E + R), over nF. Beside them, `idle-backlog` (D3)
// names the population's idle tasks: their count, elapsed hours in the
// window, that time's share of the population's, and their nearest-rank
// median age at the window's end; never insufficient, never faster-model
// advice, absent with no idle task. `assessStageBottlenecks` keeps the
// base's reading of the stage metric's breakdown and drill total, for the
// control that compares the two; no reader calls it. A model
// comparison (`compareModels`) calls an alternative an improvement only when
// it accepts sooner without worse fix iterations or first-pass yield
// ("Fast model causes rework"). Pure.
import { MIN_SAMPLE, nearestRank, type BottleneckAssessment, type MetricValue, type ModelComparison } from '../../../shared/processMetrics'
import type { PreparedBottlenecks } from './activeView'

export const BOTTLENECK_SHARE = { queue: 0.25, wait: 0.25, execution: 0.5, unknown: 0.5 } as const
/** Rework fires when fix time is at least this share of its form's agent time (D4, proposed by the author). */
export const REWORK_SHARE = 0.5

const sum = (rows: Map<string, number>, keys: string[]) => keys.reduce((a, k) => a + (rows.get(k) ?? 0), 0)

/** The assessment of the prepared input: the four rules over P's active tasks, judged independently. */
export function assessBottlenecks(prepared: PreparedBottlenecks): BottleneckAssessment[] {
  const out = prepared.activeCount === 0 ? [] : judge(new Map(Object.entries(prepared.elapsed)), prepared.activeCount)
  const rework = assessRework(prepared)
  if (rework) out.push(rework)
  const { idle } = prepared
  if (idle.count > 0) {
    const population = Object.values(prepared.elapsed).reduce((a, b) => a + b, 0) + idle.hours
    out.push({
      rule: 'idle-backlog', causes: [], share: population > 0 ? idle.hours / population : 0, hours: idle.hours, tasks: idle.count,
      insufficient: false, fasterModel: 'none', ageP50Hours: nearestRank(idle.ageHours, 50)!,
      advice: 'Open tasks with no activity in the window: close, unblock, or reassign them. They are not slow execution, so no faster-model advice follows.',
    })
  }
  return out
}

/** The rework entry of D4, or null when it does not fire. */
function assessRework({ agent, nF, nE, union }: PreparedBottlenecks): BottleneckAssessment | null {
  const F = agent.fix
  const executionForm = nE >= MIN_SAMPLE || nF < MIN_SAMPLE
  const denominator = executionForm ? F + agent.execution : F + agent.execution + agent['review-running']
  if (!(F > 0 && F >= REWORK_SHARE * denominator)) return null
  const tasks = executionForm ? union : nF
  return {
    rule: 'rework', causes: ['fix'], share: F / denominator, hours: F, tasks, insufficient: tasks < MIN_SAMPLE, fasterModel: 'none',
    form: executionForm ? 'execution' : 'all-agent-time',
    advice: 'Fixing costs at least as much agent time as writing: read first-pass review yield and fix iterations before acting. A faster model would not reduce rework.',
  }
}

/** The base rule: the stage metric's breakdown by primary cause and its drill total (the B2 control only). */
export function assessStageBottlenecks(elapsed: MetricValue | undefined): BottleneckAssessment[] {
  const rows = new Map((elapsed?.breakdown ?? []).map(r => [r.key, r.value ?? 0]))
  return judge(rows, elapsed?.drill.tasksTotal ?? elapsed?.drill.tasks.length ?? 0)
}

/** The four rules over elapsed hours by primary cause and a task count. */
function judge(rows: Map<string, number>, tasks: number): BottleneckAssessment[] {
  const total = [...rows.values()].reduce((a, b) => a + b, 0)
  if (total <= 0) return []
  const insufficient = tasks < MIN_SAMPLE
  const out: BottleneckAssessment[] = []
  const unknown = rows.get('unknown') ?? 0
  const known = total - unknown
  const share = (keys: string[]) => (known > 0 ? sum(rows, keys) / known : 0)
  const make = (rule: BottleneckAssessment['rule'], causes: string[], s: number, advice: string,
    fasterModel: BottleneckAssessment['fasterModel']): BottleneckAssessment => ({
    rule, causes, share: s, hours: sum(rows, causes), tasks, insufficient, advice, fasterModel,
  })
  if (unknown / total >= BOTTLENECK_SHARE.unknown) {
    out.push(make('insufficient-coverage', ['unknown'], unknown / total,
      'Most elapsed time has no known stage or wait; record more canonical facts before acting.', 'none'))
  }
  if (known > 0) {
    const queue = share(['review-queued'])
    if (queue >= BOTTLENECK_SHARE.queue) {
      out.push(make('queue-investigation', ['review-queued'], queue,
        'Review handoffs wait before a reviewer starts: investigate reviewer staffing, caps and routing. A faster model would not shorten this wait.', 'none'))
    }
    const wait = share(['hold', 'dependency'])
    if (wait >= BOTTLENECK_SHARE.wait) {
      out.push(make('intentional-wait', ['hold', 'dependency'], wait,
        'Holds and dependency waits are intentional; they are not slow model execution, so no faster-model advice follows.', 'none'))
    }
    const execution = share(['execution', 'fix', 'review-running'])
    if (execution >= BOTTLENECK_SHARE.execution) {
      out.push(make('execution', ['execution', 'fix', 'review-running'], execution,
        'Agent execution dominates: compare models only on time to acceptance with first-pass yield and fix iterations, never on turn speed alone.', 'guarded'))
    }
  }
  return out
}

export interface ModelEvidence {
  profile: string
  turnMinutes: number | null
  acceptanceHours: number | null
  fixIterations: number | null
  firstPassYield: number | null
  /** Accepted tasks behind the acceptance and guard values. */
  n: number
}

/** Whether `alternative` improves on `current`: sooner acceptance with no worse guards, on enough tasks. */
export function compareModels(current: ModelEvidence, alternative: ModelEvidence): ModelComparison {
  const base = { current: current.profile, alternative: alternative.profile }
  if (current.n < MIN_SAMPLE || alternative.n < MIN_SAMPLE || current.acceptanceHours === null || alternative.acceptanceHours === null) {
    return { ...base, verdict: 'undetermined', reason: `Fewer than ${MIN_SAMPLE} accepted tasks on a side, or no acceptance time.` }
  }
  const fasterTurns = current.turnMinutes !== null && alternative.turnMinutes !== null && alternative.turnMinutes < current.turnMinutes
  const worseFixes = (alternative.fixIterations ?? 0) > (current.fixIterations ?? 0)
  const worseYield = (alternative.firstPassYield ?? 1) < (current.firstPassYield ?? 1)
  if (alternative.acceptanceHours < current.acceptanceHours && !worseFixes && !worseYield) {
    return { ...base, verdict: 'improvement', reason: 'Sooner acceptance with no worse fix iterations or first-pass yield.' }
  }
  const why = [
    alternative.acceptanceHours >= current.acceptanceHours ? 'acceptance is not sooner' : null,
    worseFixes ? 'more fix iterations' : null,
    worseYield ? 'lower first-pass yield' : null,
  ].filter(Boolean).join(', ')
  return { ...base, verdict: 'not-an-improvement', reason: `${fasterTurns ? 'Shorter turns, but ' : ''}${why}.` }
}
