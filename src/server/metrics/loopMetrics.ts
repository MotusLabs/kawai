// Loop metrics (rework-loop-metrics D5, D6), read from the findings ledger as
// of each window's end. A submission enters when it is structured and the
// ledger counted it. At a cutoff it is effective when it was recorded before
// the cutoff and its recorded replacement (`replaced_by`) was not: each
// submission is judged by its own dated replacement, so a result can have
// more than one effective submission when the clock receded between writes.
// Repeat citations order a task's results by the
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

/** Each task's counted structured submissions, in ledger order (D5's order of a task's submissions). */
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

/** Every finding row by id, for the replacements' times. */
export type FindingIndex = ReadonlyMap<string, MetricFinding>

/** The counted submissions on `resultId` effective at `cutoff` (D5), in ledger order: each recorded before it, with no
 * replacement recorded before it. A replacement the read cannot find proves nothing, so its submission is not effective. */
export function effectiveAt(submissions: readonly MetricFinding[], resultId: string, cutoff: string, index: FindingIndex): MetricFinding[] {
  return submissions.filter(submission => {
    if (submission.resultId !== resultId || !(submission.createdAt < cutoff)) return false
    if (!submission.replacedBy) return true
    const replacement = index.get(submission.replacedBy)
    return replacement !== undefined && !(replacement.createdAt < cutoff)
  })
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

interface Reviewed { result: MetricResult; effective: MetricFinding[] }

/** A task's reviewed results at the window's end, with their effective submissions. */
function reviewedResults(results: readonly MetricResult[], submissions: readonly MetricFinding[], to: string, index: FindingIndex): Reviewed[] {
  return results.flatMap(result => {
    const effective = effectiveAt(submissions, result.id, to, index)
    return effective.length > 0 ? [{ result, effective }] : []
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
  const index: FindingIndex = new Map(ctx.inputs.findings.map(finding => [finding.id, finding]))
  const kindItems = (submission: MetricFinding) => submission.verdict === 'fail'
    ? (items.get(submission.id) ?? []).filter(keepsOpen) : []
  for (const [taskId, results] of ctx.resultsByTask) {
    if (!ctx.inputs.tasks.has(taskId)) continue
    const submissions = counted.get(taskId) ?? []
    const reviewed = reviewedResults(results, submissions, ctx.to, index)
    const owner = taskOwner(ctx, taskId)

    // Repeat finding share (D5).
    let num = 0
    let den = 0
    for (const later of reviewed) {
      const recorded = later.effective.filter(submission => within(submission.createdAt, ctx))
      if (recorded.length === 0) continue
      const earlier = reviewed.filter(entry => provenEarlier(entry.result, later.result, byId))
      if (earlier.length === 0) continue
      const cited = new Set(earlier.flatMap(entry => entry.effective.flatMap(kindItems)).flatMap(item => (item.clauseId === null ? [] : [item.clauseId])))
      for (const item of recorded.flatMap(kindItems)) {
        if (item.clauseId === null) { uncited++; continue }
        den++
        if (cited.has(item.clauseId)) num++
      }
    }
    if (den > 0) out.push({ metric: 'repeat_finding_share', num, den, attribution: owner.attribution, later: owner.later, task: taskId })

    // Sessions per reviewed task (D6): once per task with an effective submission recorded in the window.
    const effective = reviewed.flatMap(entry => entry.effective)
    if (effective.some(submission => within(submission.createdAt, ctx))) {
      const writers = new Set(results.map(result => identity(result.submitterKind, result.submitterSession)))
      const reviewers = new Set(effective.map(submission => identity(submission.authorKind, submission.authorSession)))
      out.push({ metric: 'writer_sessions_per_reviewed_task', value: writers.size, task: taskId })
      out.push({ metric: 'reviewer_sessions_per_reviewed_task', value: reviewers.size, task: taskId })
    }

    // Unreviewed result share (D6): the successor is the exact recorded link, visible before the end.
    for (const result of results) {
      if (!within(result.createdAt, ctx)) continue
      const successor = results.filter(other => other.supersedesResultId === result.id)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))[0]
      const reviewedAt = effectiveAt(submissions, result.id, successor ? successor.createdAt : ctx.to, index).length > 0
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
