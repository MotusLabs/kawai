// Canonical stage and wait boundaries (process-workflow-observability D2,
// 5.2; adapters 10.1): turns a task's committed rows into the partition's
// cause intervals. Every boundary is a stored fact, never transcript
// inference:
// - hold: a revision-control hold naming the task's plan change (from its
//   creation to the change's or the hold's release) and a pause targeting
//   it (creation to the owner's decision on that target, else the pause's
//   close; a withdrawn target never waited) — intentional waiting. A stall
//   alert is not a wait and changes no cause (`planFacts.ts`);
// - dependency: the task's `blocked` status spans;
// - review-queued / review-running: a review or QA handoff from its creation
//   until its instruction mail is delivered (else claimed), then running
//   until its own findings (matched by handoff id), its supersession, the
//   next result superseding the result it reviews, or the task's first
//   acceptance or close;
// - fix / execution: a fix handoff, or any other assignment, running from
//   delivery until the next result after it (else supersession, acceptance
//   or close); its queue before delivery is not a known cause.
// Open spans run to the read's end. Pure over rows `loadStageRows` reads in
// the caller's transaction.
import type { Database } from 'bun:sqlite'
import type { CauseInterval } from './partition'

export interface StageAssignment {
  id: string
  taskId: string
  handoffKind: string | null
  createdAt: string
  /** The instruction mail's delivery, else the claim; null while queued. */
  startedAt: string | null
  supersededAt: string | null
  /** For a review of a named result: the next result's submission, which supersedes the one under review. */
  resultSupersededAt?: string | null
}

export interface StageTaskRows {
  taskId: string
  createdAt: string
  status: string
  planId: string | null
  planChange: string | null
}

export interface StageRows {
  tasks: Map<string, StageTaskRows>
  assignments: StageAssignment[]
  /** Hold and pause spans per `planId\0change`. */
  holds: Map<string, Array<{ start: string; end: string | null }>>
  /** Each finding's assignment (handoff) and time. */
  findings: Array<{ assignmentId: string | null; taskId: string; at: string }>
}

export interface StageTask {
  statusEvents: ReadonlyArray<{ fromStatus: string | null; toStatus: string; at: string }>
  results: ReadonlyArray<{ createdAt: string; acceptedAt: string | null }>
}

const CHUNK = 500
const ms = (iso: string) => Date.parse(iso)

function chunks(ids: readonly string[]): string[][] {
  const out: string[][] = []
  for (let i = 0; i < ids.length; i += CHUNK) out.push(ids.slice(i, i + CHUNK))
  return out
}

/** The stage rows of `taskIds`, all history (holds by their plan change). */
export function loadStageRows(db: Database, taskIds: Iterable<string>): StageRows {
  const ids = [...new Set(taskIds)]
  const tasks = new Map<string, StageTaskRows>()
  const assignments: StageAssignment[] = []
  const findings: StageRows['findings'] = []
  for (const chunk of chunks(ids)) {
    const p = chunk.map(() => '?').join(',')
    for (const row of db.prepare(`SELECT id, created_at, status, plan_id, plan_change FROM team_tasks WHERE id IN (${p})`)
      .all(...chunk) as Array<Record<string, string | null>>) {
      tasks.set(row.id!, { taskId: row.id!, createdAt: row.created_at!, status: row.status!, planId: row.plan_id, planChange: row.plan_change })
    }
    for (const row of db.prepare(`SELECT a.id, a.task_id, a.handoff_kind, a.created_at,
        COALESCE(m.delivered_at, a.claimed_at) AS started_at, s.created_at AS superseded_at,
        (SELECT MIN(n.created_at) FROM team_task_results n WHERE n.task_id = a.task_id AND n.created_at > r.created_at) AS result_superseded_at
      FROM team_task_assignments a
      LEFT JOIN team_messages m ON m.id = a.message_id
      LEFT JOIN team_task_assignments s ON s.id = a.superseded_by
      LEFT JOIN team_task_results r ON r.id = a.result_id
      WHERE a.task_id IN (${p}) ORDER BY a.created_at, a.id`).all(...chunk) as Array<Record<string, string | null>>) {
      assignments.push({
        id: row.id!, taskId: row.task_id!, handoffKind: row.handoff_kind, createdAt: row.created_at!,
        startedAt: row.started_at, supersededAt: row.superseded_at, resultSupersededAt: row.result_superseded_at,
      })
    }
    for (const row of db.prepare(`SELECT handoff_id, task_id, created_at FROM team_task_findings WHERE task_id IN (${p})`)
      .all(...chunk) as Array<Record<string, string | null>>) {
      findings.push({ assignmentId: row.handoff_id, taskId: row.task_id!, at: row.created_at! })
    }
  }
  const holds = new Map<string, Array<{ start: string; end: string | null }>>()
  const changes = new Set([...tasks.values()].flatMap(t => (t.planId && t.planChange ? [`${t.planId}\0${t.planChange}`] : [])))
  for (const key of changes) {
    const [planId, change] = key.split('\0') as [string, string]
    const spans = (db.prepare(`SELECT h.created_at AS start, COALESCE(c.released_at, h.released_at) AS end
      FROM plan_hold_changes c JOIN plan_holds h ON h.id = c.hold_id WHERE h.plan_id = ? AND c.change = ?`)
      .all(planId, change) as Array<{ start: string; end: string | null }>)
    for (const row of db.prepare(`SELECT p.created_at AS start,
        CASE WHEN t.decided_at IS NULL THEN p.closed_at WHEN p.closed_at IS NULL OR t.decided_at < p.closed_at THEN t.decided_at ELSE p.closed_at END AS end
      FROM plan_pause_targets t JOIN plan_pauses p ON p.id = t.pause_id WHERE p.plan_id = ? AND t.change = ? AND t.withdrawn = 0`)
      .all(planId, change) as Array<{ start: string; end: string | null }>) {
      spans.push(row)
    }
    holds.set(key, spans)
  }
  return { tasks, assignments, holds, findings }
}

const REVIEW_KINDS = new Set(['review', 'qa'])

/** The cause intervals of one task up to `end` (epoch ms). */
export function stageIntervals(rows: StageRows, taskId: string, task: StageTask, end: number): CauseInterval[] {
  const row = rows.tasks.get(taskId)
  if (!row) return []
  const out: CauseInterval[] = []
  const push = (cause: CauseInterval['cause'], start: number, stop: number) => {
    const clippedEnd = Math.min(stop, end)
    if (clippedEnd > start) out.push({ cause, start, end: clippedEnd })
  }
  const firstAcceptance = task.results.map(r => r.acceptedAt).filter((a): a is string => a !== null).sort()[0]
  const closes = task.statusEvents.filter(e => e.toStatus === 'done' || e.toStatus === 'cancelled').map(e => ms(e.at))
  const settled = Math.min(firstAcceptance ? ms(firstAcceptance) : Infinity, ...closes, end)

  if (row.planId && row.planChange) {
    for (const span of rows.holds.get(`${row.planId}\0${row.planChange}`) ?? []) push('hold', ms(span.start), span.end ? ms(span.end) : end)
  }
  let blockedSince: number | null = null
  for (const event of task.statusEvents) {
    if (event.toStatus === 'blocked' && blockedSince === null) blockedSince = ms(event.at)
    else if (event.toStatus !== 'blocked' && blockedSince !== null) {
      push('dependency', blockedSince, ms(event.at))
      blockedSince = null
    }
  }
  if (blockedSince !== null) push('dependency', blockedSince, end)

  const resultTimes = task.results.map(r => ms(r.createdAt)).sort((a, b) => a - b)
  for (const a of rows.assignments) {
    if (a.taskId !== taskId) continue
    const created = ms(a.createdAt)
    const superseded = a.supersededAt ? ms(a.supersededAt) : Infinity
    const started = a.startedAt ? ms(a.startedAt) : null
    if (REVIEW_KINDS.has(a.handoffKind ?? '')) {
      const finding = rows.findings.filter(f => f.assignmentId === a.id).map(f => ms(f.at)).sort((x, y) => x - y)[0] ?? Infinity
      const reviewedSuperseded = a.resultSupersededAt ? ms(a.resultSupersededAt) : Infinity
      const stop = Math.min(finding, superseded, reviewedSuperseded, settled)
      push('review-queued', created, Math.min(started ?? Infinity, stop))
      if (started !== null) push('review-running', started, stop)
      continue
    }
    if (started === null) continue
    const nextResult = resultTimes.find(t => t > started) ?? Infinity
    push(a.handoffKind === 'fix' ? 'fix' : 'execution', started, Math.min(nextResult, superseded, settled))
  }
  return out
}
