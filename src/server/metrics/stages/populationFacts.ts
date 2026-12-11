// The bottleneck assessment's own rows (rework-loop-metrics D1), loaded in
// the metrics read's transaction beside, and apart from, the stage metrics'
// inputs: no task id is added to their cohort. Only append-only facts dated
// before the read's end are loaded: tasks by creation, their status events
// (and the migration's synthetic close rows, null `from_status`, whatever
// their time), assignments by creation with their instruction message's
// events, results with their `supersedes_result_id` link, findings, turn ends
// for the task, and the team's plan holds (changes-scoped by their change
// rows, whole-plan ones for every change of the plan) and pause targets with
// their own times (`withdrawn` is fixed when the pause is placed). The mutable
// copies (`accepted_at`, `claimed_at`, `delivered_at`, a message's state) are
// never read. Every consumer still clips to its own `to`, so one load serves
// any earlier cutoff (`activeView.ts`). Tasks whose open spans and unplaced
// prefix all end before the load's start are dropped before their rows load.
import type { Database } from 'bun:sqlite'
import type { HistoryEvent } from './attempts'

export interface PopulationTask {
  id: string
  title: string
  createdAt: number
  planId: string | null
  planChange: string | null
}

export interface PopulationStatusEvent {
  taskId: string
  fromStatus: string | null
  toStatus: string
  at: number
}

export interface PopulationAssignment {
  id: string
  taskId: string
  handoffKind: string | null
  createdAt: number
  messageId: string | null
  /** The result a review names. */
  resultId: string | null
  /** The replacing assignment's creation (a pause supersession names no assignment: null, as the stage metrics read it). */
  supersededAt: number | null
}

export interface PopulationResult {
  id: string
  taskId: string
  createdAt: number
  supersedesResultId: string | null
}

export interface PopulationFacts {
  end: number
  tasks: Map<string, PopulationTask>
  /** Per task, in record order (`id`). */
  statusEvents: Map<string, PopulationStatusEvent[]>
  assignments: PopulationAssignment[]
  /** Per instruction message, in `seq` order. */
  messageEvents: Map<string, HistoryEvent[]>
  results: PopulationResult[]
  findings: Array<{ taskId: string; handoffId: string | null; at: number }>
  /** Turn ends recorded for each task, from the load's start. */
  turns: Array<{ taskId: string; at: number }>
  /** Hold and pause spans per `planId\0change`; an end at or after the load's end is null. */
  holds: Map<string, Array<{ start: number; end: number | null }>>
}

const CHUNK = 500
const ms = (value: unknown) => Date.parse(String(value))
const text = (value: unknown) => (value === null || value === undefined ? null : String(value))
export const CLOSED = new Set(['done', 'cancelled'])

function byIds(db: Database, sql: (p: string) => string, ids: Iterable<string>, leading: unknown[] = []): Record<string, unknown>[] {
  const list = [...new Set(ids)]
  const out: Record<string, unknown>[] = []
  for (let i = 0; i < list.length; i += CHUNK) {
    const chunk = list.slice(i, i + CHUNK)
    out.push(...(db.prepare(sql(chunk.map(() => '?').join(','))).all(...(leading as never[]), ...chunk) as Record<string, unknown>[]))
  }
  return out
}

/** Whether a task's open spans or unplaced prefix reach past `from` (a cheap superset of `taskSpans`' overlap). */
function reaches(task: PopulationTask, events: readonly PopulationStatusEvent[], from: number): boolean {
  if (task.createdAt >= from) return true
  let open = true
  for (const event of events) {
    if (event.fromStatus === null) { if (event.at > from) return true; open = false; continue }
    if (event.at > from) return true
    open = !CLOSED.has(event.toStatus)
  }
  return open
}

export function loadPopulation(db: Database, teamId: string, loadFrom: number, end: number): PopulationFacts {
  const to = new Date(end).toISOString()
  const all = new Map<string, PopulationTask>()
  for (const row of db.prepare('SELECT id, title, created_at, plan_id, plan_change FROM team_tasks WHERE team_id = ? AND created_at < ?')
    .all(teamId, to) as Record<string, unknown>[]) {
    all.set(String(row.id), { id: String(row.id), title: String(row.title), createdAt: ms(row.created_at), planId: text(row.plan_id), planChange: text(row.plan_change) })
  }
  const allEvents = new Map<string, PopulationStatusEvent[]>()
  for (const row of db.prepare(`SELECT task_id, from_status, to_status, at FROM team_task_status_events
    WHERE team_id = ? AND (at < ? OR from_status IS NULL) ORDER BY id`).all(teamId, to) as Record<string, unknown>[]) {
    const taskId = String(row.task_id)
    if (!all.has(taskId)) continue
    const list = allEvents.get(taskId) ?? []
    list.push({ taskId, fromStatus: text(row.from_status), toStatus: String(row.to_status), at: ms(row.at) })
    allEvents.set(taskId, list)
  }
  const tasks = new Map<string, PopulationTask>()
  const statusEvents = new Map<string, PopulationStatusEvent[]>()
  for (const task of all.values()) {
    const events = allEvents.get(task.id) ?? []
    if (!reaches(task, events, loadFrom)) continue
    tasks.set(task.id, task)
    statusEvents.set(task.id, events)
  }
  const ids = [...tasks.keys()]

  const assignments = byIds(db, p => `SELECT a.id, a.task_id, a.handoff_kind, a.created_at, a.message_id, a.result_id, s.created_at AS superseded_at
    FROM team_task_assignments a LEFT JOIN team_task_assignments s ON s.id = a.superseded_by AND s.created_at < ?
    WHERE a.created_at < ? AND a.task_id IN (${p})`, ids, [to, to]).map((row): PopulationAssignment => ({
    id: String(row.id), taskId: String(row.task_id), handoffKind: text(row.handoff_kind), createdAt: ms(row.created_at),
    messageId: text(row.message_id), resultId: text(row.result_id), supersededAt: row.superseded_at === null ? null : ms(row.superseded_at),
  })).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))

  const messageEvents = new Map<string, HistoryEvent[]>()
  for (const row of byIds(db, p => `SELECT message_id, seq, kind, prev_state, created_at FROM team_message_events
    WHERE created_at < ? AND message_id IN (${p}) ORDER BY message_id, seq`, assignments.flatMap(a => (a.messageId ? [a.messageId] : [])), [to])) {
    const id = String(row.message_id)
    const list = messageEvents.get(id) ?? []
    list.push({ seq: Number(row.seq), kind: String(row.kind), prevState: text(row.prev_state), at: ms(row.created_at) })
    messageEvents.set(id, list)
  }

  const results = byIds(db, p => `SELECT id, task_id, created_at, supersedes_result_id FROM team_task_results WHERE created_at < ? AND task_id IN (${p})`, ids, [to])
    .map((row): PopulationResult => ({ id: String(row.id), taskId: String(row.task_id), createdAt: ms(row.created_at), supersedesResultId: text(row.supersedes_result_id) }))
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
  const findings = byIds(db, p => `SELECT task_id, handoff_id, created_at FROM team_task_findings WHERE created_at < ? AND task_id IN (${p})`, ids, [to])
    .map(row => ({ taskId: String(row.task_id), handoffId: text(row.handoff_id), at: ms(row.created_at) }))
  const turns = byIds(db, p => `SELECT task_id, ended_at FROM chat_turn_usage WHERE ended_at >= ? AND ended_at < ? AND task_id IN (${p})`,
    ids, [new Date(loadFrom).toISOString(), to]).map(row => ({ taskId: String(row.task_id), at: ms(row.ended_at) }))

  const holds = new Map<string, Array<{ start: number; end: number | null }>>()
  const changes = new Set([...tasks.values()].flatMap(t => (t.planId && t.planChange ? [`${t.planId}\0${t.planChange}`] : [])))
  const until = (value: unknown) => (value === null || value === undefined || ms(value) >= end ? null : ms(value))
  for (const key of changes) {
    const [planId, change] = key.split('\0') as [string, string]
    const spans: Array<{ start: number; end: number | null }> = []
    // A changes-scoped hold covers the change through its row; a whole-plan hold has no change rows and covers every
    // change of the plan (holdGate), from its creation to its whole release.
    for (const row of db.prepare(`SELECT h.created_at AS start, COALESCE(c.released_at, h.released_at) AS end
      FROM plan_hold_changes c JOIN plan_holds h ON h.id = c.hold_id WHERE h.team_id = ? AND h.plan_id = ? AND c.change = ? AND h.created_at < ?`)
      .all(teamId, planId, change, to) as Record<string, unknown>[]) spans.push({ start: ms(row.start), end: until(row.end) })
    for (const row of db.prepare(`SELECT created_at AS start, released_at AS end FROM plan_holds
      WHERE team_id = ? AND plan_id = ? AND scope = 'plan' AND created_at < ?`)
      .all(teamId, planId, to) as Record<string, unknown>[]) spans.push({ start: ms(row.start), end: until(row.end) })
    for (const row of db.prepare(`SELECT p.created_at AS start,
        CASE WHEN t.decided_at IS NULL THEN p.closed_at WHEN p.closed_at IS NULL OR t.decided_at < p.closed_at THEN t.decided_at ELSE p.closed_at END AS end
      FROM plan_pause_targets t JOIN plan_pauses p ON p.id = t.pause_id WHERE p.team_id = ? AND p.plan_id = ? AND t.change = ? AND t.withdrawn = 0 AND p.created_at < ?`)
      .all(teamId, planId, change, to) as Record<string, unknown>[]) spans.push({ start: ms(row.start), end: until(row.end) })
    holds.set(key, spans)
  }
  return { end, tasks, statusEvents, assignments, messageEvents, results, findings, turns, holds }
}
