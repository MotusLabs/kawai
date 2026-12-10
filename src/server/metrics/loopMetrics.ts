// Loop metrics (rework-loop-metrics D5, D6), read from the findings ledger as
// of each window's end. A submission enters when it is structured and the
// ledger counted it; on one result the counted submissions form a chain in
// ledger order (each replaces the one before it, which is what `replaced_by`
// records), so the submission effective at a cutoff is the last in ledger
// order recorded before it. Repeat citations order a task's results by the
// recorded successor links first and by strictly earlier times only where no
// chain connects them; ids never decide. Four metrics:
// - `repeat_finding_share`: per task, cohort items (eligible items of
//   submissions recorded in the window on a result with a proven-earlier
//   reviewed result) and repeats (a cohort item whose clause an eligible item
//   on a proven-earlier reviewed result cited); the sample counts tasks;
// - `writer_sessions_per_reviewed_task` and
//   `reviewer_sessions_per_reviewed_task`: per task with an effective
//   submission recorded in the window, distinct submitters and distinct
//   effective authors before the end (a human is one identity);
// - `unreviewed_result_share`: per result submitted in the window, reviewed
//   or unreviewed at its recorded successor's submission, or at the end with
//   none (pending, left out, when unreviewed then), with the cause
//   `task-revision` or `unknown`. Checks are never read.
// Both shares are owned by `taskOwner` (the installed first-result rule). Pure.
import { taskOwner, within, type MetricsContext } from './metricsContext'
import type { MetricFinding, MetricFindingItem, MetricResult } from './metricsQuery'
import type { Observation } from './slices'

/** Each task's counted structured submissions, in ledger order (D5). */
export function countedByTask(findings: readonly MetricFinding[]): Map<string, MetricFinding[]> {
  const out = new Map<string, MetricFinding[]>()
  for (const finding of findings) {
    if (finding.structured !== true || finding.counted !== true) continue
    const list = out.get(finding.taskId)
    if (list) list.push(finding)
    else out.set(finding.taskId, [finding])
  }
  for (const list of out.values()) list.sort((a, b) => (a.ledgerSeq ?? 0) - (b.ledgerSeq ?? 0))
  return out
}

/** The counted submission on `resultId` effective at `cutoff`: the last in ledger order recorded before it. */
export function effectiveAt(submissions: readonly MetricFinding[], resultId: string, cutoff: string): MetricFinding | null {
  let found: MetricFinding | null = null
  for (const submission of submissions) {
    if (submission.resultId === resultId && submission.createdAt < cutoff) found = submission
  }
  return found
}

/** Whether `ancestor` is reached from `result` through recorded successor links. */
function isAncestor(ancestor: MetricResult, result: MetricResult, byId: ReadonlyMap<string, MetricResult>): boolean {
  const seen = new Set<string>()
  let link = result.supersedesResultId ?? null
  while (link !== null && !seen.has(link)) {
    if (link === ancestor.id) return true
    seen.add(link)
    link = byId.get(link)?.supersedesResultId ?? null
  }
  return false
}

/** D5's repeat-citation order: `x` is proven earlier than `y` by a link chain, else by a strictly earlier time. */
export function provenEarlier(x: MetricResult, y: MetricResult, byId: ReadonlyMap<string, MetricResult>): boolean {
  if (x.id === y.id) return false
  if (isAncestor(x, y, byId)) return true
  if (isAncestor(y, x, byId)) return false
  return x.createdAt < y.createdAt
}

/** A finding the ledger accepted, or a disposition that keeps its finding open (D5's eligible kind, before the clause). */
const keepsOpen = (item: MetricFindingItem) => item.itemKind === 'finding'
  ? item.class === 'accepted'
  : item.disposition === 'still-open' || item.disposition === 'regressed'

const identity = (kind: string, session: string) => (kind === 'human' ? 'human' : `session:${session}`)

interface Reviewed { result: MetricResult; submission: MetricFinding }

/** A task's reviewed results at the window's end, with their effective submissions. */
function reviewedResults(results: readonly MetricResult[], submissions: readonly MetricFinding[], to: string): Reviewed[] {
  return results.flatMap(result => {
    const submission = effectiveAt(submissions, result.id, to)
    return submission ? [{ result, submission }] : []
  })
}

export interface LoopRead {
  observations: Observation[]
  /** Items that would be in the repeat share's cohort but for a missing contract clause. */
  uncited: number
}

/** The four loop metrics' observations over one window, and the repeat share's uncited count. */
export function loopObservations(ctx: MetricsContext): LoopRead {
  const out: Observation[] = []
  let uncited = 0
  const counted = countedByTask(ctx.inputs.findings)
  const items = ctx.inputs.findingItems ?? new Map<string, MetricFindingItem[]>()
  const byId = new Map(ctx.inputs.results.map(result => [result.id, result]))
  const kindItems = (entry: Reviewed) => entry.submission.verdict === 'fail'
    ? (items.get(entry.submission.id) ?? []).filter(keepsOpen) : []
  for (const [taskId, results] of ctx.resultsByTask) {
    if (!ctx.inputs.tasks.has(taskId)) continue
    const submissions = counted.get(taskId) ?? []
    const reviewed = reviewedResults(results, submissions, ctx.to)
    const owner = taskOwner(ctx, taskId)

    // Repeat finding share (D5).
    let num = 0
    let den = 0
    for (const later of reviewed) {
      if (!within(later.submission.createdAt, ctx)) continue
      const earlier = reviewed.filter(entry => provenEarlier(entry.result, later.result, byId))
      if (earlier.length === 0) continue
      const cited = new Set(earlier.flatMap(entry => kindItems(entry).flatMap(item => (item.clauseId === null ? [] : [item.clauseId]))))
      for (const item of kindItems(later)) {
        if (item.clauseId === null) { uncited++; continue }
        den++
        if (cited.has(item.clauseId)) num++
      }
    }
    if (den > 0) out.push({ metric: 'repeat_finding_share', num, den, attribution: owner.attribution, later: owner.later, task: taskId })

    // Sessions per reviewed task (D6): once per task with an effective submission recorded in the window.
    if (reviewed.some(entry => within(entry.submission.createdAt, ctx))) {
      const writers = new Set(results.map(result => identity(result.submitterKind, result.submitterSession)))
      const reviewers = new Set(reviewed.map(entry => identity(entry.submission.authorKind, entry.submission.authorSession)))
      out.push({ metric: 'writer_sessions_per_reviewed_task', value: writers.size, task: taskId })
      out.push({ metric: 'reviewer_sessions_per_reviewed_task', value: reviewers.size, task: taskId })
    }

    // Unreviewed result share (D6): the successor is the exact recorded link, visible before the end.
    for (const result of results) {
      if (!within(result.createdAt, ctx)) continue
      const successor = results.filter(other => other.supersedesResultId === result.id)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))[0]
      const reviewedAt = effectiveAt(submissions, result.id, successor ? successor.createdAt : ctx.to) !== null
      if (!successor && !reviewedAt) continue
      const observation: Observation = {
        metric: 'unreviewed_result_share', num: reviewedAt ? 0 : 1, den: 1,
        attribution: owner.attribution, later: owner.later, task: taskId,
      }
      if (!reviewedAt) observation.key = (successor!.taskRevision ?? 0) > (result.taskRevision ?? 0) ? 'task-revision' : 'unknown'
      out.push(observation)
    }
  }
  return { observations: out, uncited }
}
