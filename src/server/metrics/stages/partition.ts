// The task-time partition (process-workflow-observability D2, Table P): each
// instant of a task's elapsed time belongs to exactly one primary cause, the
// highest-priority cause active at that instant — hold > dependency > review
// queued > review running > fix > execution — and `unknown` when none is
// known (never zero). Every other cause active at the instant is kept as
// detail. Two reviewers running at once count once in elapsed time; the
// accumulated agent time of running causes sums their raw intervals, so it
// may exceed the elapsed time. Pure: callers build intervals from canonical
// facts (`stageFacts.ts`).

export const PRIMARY_CAUSES = ['hold', 'dependency', 'review-queued', 'review-running', 'fix', 'execution', 'unknown'] as const
export type PrimaryCause = (typeof PRIMARY_CAUSES)[number]
export type KnownCause = Exclude<PrimaryCause, 'unknown'>
/** Causes that are agent execution: their raw durations add up as accumulated agent time. */
export const RUNNING_CAUSES: readonly KnownCause[] = ['review-running', 'fix', 'execution']

const PRIORITY: Record<KnownCause, number> = {
  hold: 0, dependency: 1, 'review-queued': 2, 'review-running': 3, fix: 4, execution: 5,
}

export interface CauseInterval {
  cause: KnownCause
  /** Epoch ms, inclusive. */
  start: number
  /** Epoch ms, exclusive; an interval with end ≤ start is ignored. */
  end: number
}

export interface PartitionSegment {
  cause: PrimaryCause
  start: number
  end: number
  /** The other causes active throughout the segment, by priority. */
  detail: KnownCause[]
}

export interface TaskPartition {
  /** Contiguous, non-overlapping, covering [from, to). */
  segments: PartitionSegment[]
  /** Milliseconds per primary cause; sums to `to − from`. */
  elapsed: Record<PrimaryCause, number>
  /** Raw milliseconds per known cause inside [from, to), overlaps counted each time (agent time: `RUNNING_CAUSES`). */
  accumulated: Record<KnownCause, number>
}

export function emptyCauseTotals(): Record<PrimaryCause, number> {
  return { hold: 0, dependency: 0, 'review-queued': 0, 'review-running': 0, fix: 0, execution: 0, unknown: 0 }
}

/** The primary cause among `active` causes (Table P). */
export function primaryOf(active: Iterable<KnownCause>): PrimaryCause {
  let best: KnownCause | null = null
  for (const cause of active) if (best === null || PRIORITY[cause] < PRIORITY[best]) best = cause
  return best ?? 'unknown'
}

export function partitionTask(intervals: readonly CauseInterval[], from: number, to: number): TaskPartition {
  const elapsed = emptyCauseTotals()
  const { unknown: _unknown, ...accumulated } = emptyCauseTotals()
  const segments: PartitionSegment[] = []
  if (!(to > from)) return { segments, elapsed, accumulated }
  const clipped = intervals
    .map(i => ({ cause: i.cause, start: Math.max(from, i.start), end: Math.min(to, i.end) }))
    .filter(i => i.end > i.start)
  for (const i of clipped) accumulated[i.cause] += i.end - i.start
  const bounds = [...new Set([from, to, ...clipped.flatMap(i => [i.start, i.end])])].sort((a, b) => a - b)
  for (let k = 0; k + 1 < bounds.length; k++) {
    const start = bounds[k]!, end = bounds[k + 1]!
    const active = new Set(clipped.filter(i => i.start <= start && i.end >= end).map(i => i.cause))
    const cause = primaryOf(active)
    const detail = [...active].filter(c => c !== cause).sort((a, b) => PRIORITY[a] - PRIORITY[b])
    const last = segments[segments.length - 1]
    if (last && last.cause === cause && last.end === start && last.detail.join() === detail.join()) last.end = end
    else segments.push({ cause, start, end, detail })
    elapsed[cause] += end - start
  }
  return { segments, elapsed, accumulated }
}
