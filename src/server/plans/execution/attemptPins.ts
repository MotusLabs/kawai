// The one scalar projection Table N reads in a fix or update send
// (fix-round-session-affinity D2, contract r2's attempt-read decision): each
// attempt of the change numbered up to the sending attempt, with its facts
// and the plan revision, task revision, and task id its manifest pins, each
// pin extracted under a json_valid guard so a malformed payload reads as
// null. No manifest payload is selected and no row is decoded. The change's
// current incarnation is applied here (changeIncarnation.ts's rule, on the
// task id pin) before any revision is judged, and its rounds are matched
// against these rows rather than through the full readers. A revision pin is
// read only when its JSON type is integer (JSON true would otherwise extract
// as 1), and is usable only as a positive safe integer. Any pin Table N would
// need that is missing or unusable, or a round answering an attempt that is
// not among the projected rows, makes the whole read unusable: the caller
// names nobody.
import type { Database } from 'bun:sqlite'
import { mapRound, type RoundRow } from './executionRows'
import { revisionPin } from './preferredSession'

/** One attempt's facts and pins. */
export interface AttemptPins {
  id: string
  executionId: string
  change: string
  number: number
  assignmentId: string | null
  planRevision: number
  taskRevision: number
}

/** The exact projection: named here so the attempt-read tests admit this statement alone. */
export const ATTEMPT_PINS_SQL = `SELECT id, number, assignment_id, CASE WHEN json_valid(manifest_json) THEN CASE WHEN json_type(manifest_json, '$.plan.revision') = 'integer' THEN json_extract(manifest_json, '$.plan.revision') END END AS plan_revision, CASE WHEN json_valid(manifest_json) THEN CASE WHEN json_type(manifest_json, '$.task.revision') = 'integer' THEN json_extract(manifest_json, '$.task.revision') END END AS task_revision, CASE WHEN json_valid(manifest_json) THEN json_extract(manifest_json, '$.task.id') END AS task_id FROM plan_execution_attempts WHERE execution_id = ? AND change = ? AND number <= ? ORDER BY number`


/**
 * The current incarnation's attempts through attempt `throughNumber`, oldest
 * first, and the rounds answering them; null when a row's pins are
 * unreadable (a skipped row could make a later revision look first) or the
 * sending attempt is not among them.
 */
export function attemptPins(db: Database, input: { executionId: string; change: string; taskId: string; attemptId: string; throughNumber: number }): { attempts: AttemptPins[]; rounds: RoundRow[] } | null {
  const retired = new Set((db.prepare("SELECT task_id FROM plan_execution_publication_changes WHERE execution_id = ? AND change = ? AND class = 'removed' AND task_id IS NOT NULL")
    .all(input.executionId, input.change) as Array<{ task_id: string }>).map(row => row.task_id))
  const rows = db.prepare(ATTEMPT_PINS_SQL).all(input.executionId, input.change, input.throughNumber) as Array<Record<string, unknown>>
  // The durable ordinals 1..throughNumber must all be present, judged on the raw rows before
  // retirement: a missing row could be a Restart of the run, the preceding attempt, or a
  // revision's first occurrence. Numbers are minted densely from 1 and never deleted.
  if (rows.length !== input.throughNumber || rows.some((row, index) => Number(row.number) !== index + 1)) return null
  const attempts: AttemptPins[] = []
  const excluded = new Set<string>()
  for (const row of rows) {
    // A readable task id that proves the row retired excludes it whatever its revisions say.
    const taskId = typeof row.task_id === 'string' ? row.task_id : null
    if (taskId !== null && taskId !== input.taskId && retired.has(taskId)) {
      excluded.add(String(row.id))
      continue
    }
    // Otherwise the row is current (a manifest with no task id names no retired task, as before),
    // or unknowable (no valid manifest): either way Table N needs its JSON-integer revisions.
    if (!revisionPin(row.plan_revision) || !revisionPin(row.task_revision)) return null
    attempts.push({
      id: String(row.id), executionId: input.executionId, change: input.change, number: Number(row.number),
      assignmentId: typeof row.assignment_id === 'string' ? row.assignment_id : null,
      planRevision: row.plan_revision, taskRevision: row.task_revision,
    })
  }
  if (attempts.at(-1)?.id !== input.attemptId) return null
  const rounds = (db.prepare('SELECT * FROM plan_execution_rounds WHERE execution_id = ? AND change = ? ORDER BY number').all(input.executionId, input.change) as Array<Record<string, unknown>>)
    .map(mapRound)
  // Every retained round must answer a projected attempt (a known retired one is then omitted): a
  // round whose attempt id is not among the raw rows names an attempt that is gone, perhaps one a
  // replacement reused the number of, so the predecessor history is unprovable.
  const projected = new Set(rows.map(row => String(row.id)))
  if (rounds.some(round => !projected.has(round.attemptId))) return null
  return { attempts, rounds: rounds.filter(round => !excluded.has(round.attemptId)) }
}
