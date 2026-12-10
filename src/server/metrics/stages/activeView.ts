// The bottleneck assessment's prepared input (rework-loop-metrics D1, D2):
// one function both readers (the Metrics read and, through it, the digest)
// call. From the population rows (`populationFacts.ts`), clipped to this
// context's own `to`:
// - each task's open spans (creation or a move out of done/cancelled, to a
//   move into them, else `to`); the migration's synthetic close bounds an
//   unplaced prefix instead. P is the tasks whose spans overlap [from, to);
// - activity in [from, to): a status change, an assignment's creation, a
//   visible claim or delivery of its instruction, a result, a finding, a turn
//   end for the task. Active and idle partition P;
// - each assignment's proved segments (`attempts.ts`), cut at its stops: the
//   stage metrics' semantic stop read before `to` (review: its first
//   findings, its supersession, the reviewed result's replacement — the
//   visible result linked to it by `supersedes_result_id`, equal time
//   included, else the first strictly later result; fix and execution: the
//   next result after the attempt first ran, its supersession), the close of
//   the open span holding the segment's proving event (a waiting segment's
//   own event; a running or paused segment's run-starting delivery, through
//   any park and unpark — a reopen alone revives nothing), and `to`; waiting starts no earlier than creation;
// - elapsed hours by primary cause over active tasks (the Table P partition
//   inside each open span), the idle tasks' count, hours and ages, both
//   unplaced counts, and accumulated agent hours over active tasks, from
//   proved running segments only, with nF, nE, and their union.
// Pure: identical inputs and bounds give identical output.
import type { MetricsInputs } from '../metricsQuery'
import { walkHistory, type SegmentState } from './attempts'
import { emptyCauseTotals, partitionTask, type CauseInterval, type PrimaryCause } from './partition'
import { CLOSED, type PopulationAssignment, type PopulationFacts, type PopulationStatusEvent, type PopulationTask } from './populationFacts'

const HOUR = 3_600_000
const REVIEW_KINDS = new Set(['review', 'qa'])
type RunningCause = 'fix' | 'execution' | 'review-running'

export interface PreparedSegment { state: SegmentState; start: number; end: number }

export interface PreparedAssignment {
  id: string
  taskId: string
  attempts: number
  coverage: 'complete' | 'partial' | 'none'
  /** Proved segments after the stops, clipped to `to` (not to the window). */
  segments: PreparedSegment[]
}

export interface PreparedTask {
  id: string
  active: boolean
  /** Open spans `[start, end)` before `to`, unclipped by the window's start. */
  spans: Array<[number, number]>
}

export interface PreparedBottlenecks {
  from: number
  to: number
  /** P, in creation order. */
  tasks: PreparedTask[]
  activeCount: number
  /** Elapsed hours by primary cause over active tasks, inside [from, to). */
  elapsed: Record<PrimaryCause, number>
  idle: { count: number; hours: number; ageHours: number[] }
  unplaced: { tasks: number; assignments: number }
  /** Accumulated agent hours over active tasks, from proved running segments only. */
  agent: Record<RunningCause, number>
  nF: number
  nE: number
  union: number
  assignments: PreparedAssignment[]
}

/** A task's open spans before `to`, and its unplaced prefix (null without a synthetic close). */
export function taskSpans(task: PopulationTask, events: readonly PopulationStatusEvent[], to: number) {
  const spans: Array<[number, number]> = []
  const synthetic = events.find(e => e.fromStatus === null)
  const prefix: [number, number] | null = synthetic ? [task.createdAt, synthetic.at] : null
  let openSince: number | null = synthetic ? null : task.createdAt
  for (const event of events) {
    if (event.fromStatus === null || event.at >= to) continue
    if (CLOSED.has(event.toStatus)) {
      if (openSince !== null) spans.push([openSince, event.at])
      openSince = null
    } else if (openSince === null) openSince = event.at
  }
  if (openSince !== null && to > openSince) spans.push([openSince, to])
  return { spans: spans.filter(([a, b]) => b > a), prefix }
}

const overlaps = (start: number, end: number, from: number, to: number) => Math.min(end, to) - Math.max(start, from) > 0

/** The review's reviewed-result replacement: the visible linked successor (equal time included), else the first strictly later result. */
function replacementOf(facts: PopulationFacts, resultId: string | null, to: number): number {
  if (!resultId) return Infinity
  const visible = facts.results.filter(r => r.createdAt < to)
  const linked = visible.filter(r => r.supersedesResultId === resultId).map(r => r.createdAt)
  if (linked.length > 0) return Math.min(...linked)
  const reviewed = visible.find(r => r.id === resultId)
  if (!reviewed) return Infinity
  return Math.min(...visible.filter(r => r.taskId === reviewed.taskId && r.createdAt > reviewed.createdAt).map(r => r.createdAt))
}

function prepareAssignment(facts: PopulationFacts, a: PopulationAssignment, spans: Array<[number, number]>, to: number) {
  const events = a.messageId ? facts.messageEvents.get(a.messageId) ?? [] : []
  const walk = walkHistory(events, to)
  const review = REVIEW_KINDS.has(a.handoffKind ?? '')
  const common = Math.min(a.supersededAt !== null && a.supersededAt < to ? a.supersededAt : Infinity, to)
  // Each segment is bounded by the open span its proving event lies in: a close ends that proof, and a reopen
  // alone (or an unpark of mail delivered before the close) revives nothing; a fresh delivery inside the reopened
  // span proves its own run.
  const spanEnd = (at: number) => spans.find(([s, e]) => at >= s && at < e)?.[1] ?? at
  const reviewStop = review ? Math.min(
    ...facts.findings.filter(f => f.handoffId === a.id && f.at < to).map(f => f.at),
    replacementOf(facts, a.resultId, to),
  ) : Infinity
  const results = facts.results.filter(r => r.taskId === a.taskId && r.createdAt < to).map(r => r.createdAt)
  const segments: PreparedSegment[] = []
  for (const segment of walk.segments) {
    let stop = Math.min(common, reviewStop)
    if (!review && segment.attempt !== null) {
      const ran = walk.attempts[segment.attempt]!.firstRunning
      if (ran !== null) stop = Math.min(stop, ...results.filter(t => t > ran))
    }
    const start = segment.state === 'waiting' ? Math.max(segment.start, a.createdAt) : segment.start
    // Waiting is proved by its own event; running and paused time by the delivery that began the run, so a close
    // ends it even when a park and unpark carry the same mail across a reopen.
    const end = Math.min(segment.end, stop, spanEnd(segment.state === 'waiting' ? start : segment.proof))
    if (!(end > start)) continue
    // Queued then claimed is one waiting stretch.
    const last = segments[segments.length - 1]
    if (last && last.state === segment.state && last.end === start) last.end = end
    else segments.push({ state: segment.state, start, end })
  }
  const coverage = a.messageId === null ? 'none' as const : walk.coverage
  // The assignment's own extent, for the unplaced count: from its creation to its stops, within its task's spans.
  const stop = Math.min(common, reviewStop, Math.max(...spans.map(([, e]) => e), a.createdAt))
  return { prepared: { id: a.id, taskId: a.taskId, attempts: walk.attempts.length, coverage, segments }, activity: walk.activity, stop }
}

function causeOf(a: PopulationAssignment, state: SegmentState): CauseInterval['cause'] | null {
  if (REVIEW_KINDS.has(a.handoffKind ?? '')) return state === 'waiting' ? 'review-queued' : 'review-running'
  if (state === 'waiting') return null
  return a.handoffKind === 'fix' ? 'fix' : 'execution'
}

export function prepareBottlenecks(inputs: MetricsInputs, from: number, to: number): PreparedBottlenecks {
  const facts = inputs.population
  const out: PreparedBottlenecks = {
    from, to, tasks: [], activeCount: 0, elapsed: emptyCauseTotals(), idle: { count: 0, hours: 0, ageHours: [] },
    unplaced: { tasks: 0, assignments: 0 }, agent: { fix: 0, execution: 0, 'review-running': 0 }, nF: 0, nE: 0, union: 0, assignments: [],
  }
  if (!facts) return out
  const inWindow = (at: number) => at >= from && at < to
  const byTask = new Map<string, PopulationAssignment[]>()
  for (const a of facts.assignments) if (a.createdAt < to) byTask.set(a.taskId, [...(byTask.get(a.taskId) ?? []), a])
  const tasks = [...facts.tasks.values()].filter(t => t.createdAt < to).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
  for (const task of tasks) {
    const events = facts.statusEvents.get(task.id) ?? []
    const { spans, prefix } = taskSpans(task, events, to)
    if (prefix && overlaps(prefix[0], prefix[1], from, to)) out.unplaced.tasks++
    if (!spans.some(([s, e]) => overlaps(s, e, from, to))) continue
    const intervals: CauseInterval[] = []
    const running: Array<{ cause: RunningCause; start: number; end: number }> = []
    let active = events.some(e => e.fromStatus !== null && inWindow(e.at))
      || facts.results.some(r => r.taskId === task.id && inWindow(r.createdAt))
      || facts.findings.some(f => f.taskId === task.id && inWindow(f.at))
      || facts.turns.some(t => t.taskId === task.id && inWindow(t.at))
    for (const a of byTask.get(task.id) ?? []) {
      const { prepared, activity, stop } = prepareAssignment(facts, a, spans, to)
      out.assignments.push(prepared)
      if (inWindow(a.createdAt) || activity.some(inWindow)) active = true
      if (prepared.coverage !== 'complete' && overlaps(a.createdAt, stop, from, to)) out.unplaced.assignments++
      for (const s of prepared.segments) {
        const cause = causeOf(a, s.state)
        if (cause) intervals.push({ cause, start: s.start, end: s.end })
        if (s.state === 'running' && cause && cause !== 'review-queued') running.push({ cause: cause as RunningCause, start: s.start, end: s.end })
      }
    }
    if (task.planId && task.planChange) {
      for (const h of facts.holds.get(`${task.planId}\0${task.planChange}`) ?? []) intervals.push({ cause: 'hold', start: h.start, end: h.end ?? to })
    }
    let blockedSince: number | null = null
    for (const e of events) {
      if (e.fromStatus === null || e.at >= to) continue
      if (e.toStatus === 'blocked' && blockedSince === null) blockedSince = e.at
      else if (e.toStatus !== 'blocked' && blockedSince !== null) { intervals.push({ cause: 'dependency', start: blockedSince, end: e.at }); blockedSince = null }
    }
    if (blockedSince !== null) intervals.push({ cause: 'dependency', start: blockedSince, end: to })

    out.tasks.push({ id: task.id, active, spans })
    const elapsed = emptyCauseTotals()
    let total = 0
    for (const [s, e] of spans) {
      const a = Math.max(s, from), b = Math.min(e, to)
      if (!(b > a)) continue
      total += b - a
      const part = partitionTask(intervals, a, b)
      for (const cause of Object.keys(elapsed) as PrimaryCause[]) elapsed[cause] += part.elapsed[cause]
    }
    if (!active) {
      out.idle.count++
      out.idle.hours += total / HOUR
      out.idle.ageHours.push((to - task.createdAt) / HOUR)
      continue
    }
    out.activeCount++
    for (const cause of Object.keys(elapsed) as PrimaryCause[]) out.elapsed[cause] += elapsed[cause] / HOUR
    const agent = { fix: 0, execution: 0, 'review-running': 0 }
    for (const r of running) {
      for (const [s, e] of spans) {
        const a = Math.max(s, from, r.start), b = Math.min(e, to, r.end)
        if (b > a) agent[r.cause] += b - a
      }
    }
    for (const cause of Object.keys(agent) as RunningCause[]) out.agent[cause] += agent[cause] / HOUR
    if (agent.fix > 0) out.nF++
    if (agent.execution > 0) out.nE++
    if (agent.fix > 0 || agent.execution > 0) out.union++
  }
  return out
}
