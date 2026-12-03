// Canonical stages read straight from the database for the export
// (process-workflow-observability D7, 9.6): the same Table P partition the
// Metrics view computes (`stageIntervals` + `partitionTask`), for a task's
// span from creation to its first acceptance, and for open tasks up to now —
// whose current cause is their last segment's (hold, dependency, queued
// review, running work, or unknown).
import type { Database } from 'bun:sqlite'
import { partitionTask, type PrimaryCause, type TaskPartition } from './partition'
import { loadStageRows, stageIntervals, type StageTask } from './stageFacts'

type Row = Record<string, unknown>

function stageTasks(db: Database, taskIds: readonly string[]): Map<string, StageTask & { createdAt: string }> {
  const out = new Map<string, StageTask & { createdAt: string }>()
  for (const id of taskIds) {
    const task = db.prepare('SELECT created_at FROM team_tasks WHERE id = ?').get(id) as Row | null
    if (!task) continue
    out.set(id, {
      createdAt: String(task.created_at),
      statusEvents: (db.prepare('SELECT from_status, to_status, at FROM team_task_status_events WHERE task_id = ? ORDER BY at, id').all(id) as Row[])
        .map(e => ({ fromStatus: e.from_status === null ? null : String(e.from_status), toStatus: String(e.to_status), at: String(e.at) })),
      results: (db.prepare('SELECT created_at, accepted_at FROM team_task_results WHERE task_id = ? ORDER BY created_at, id').all(id) as Row[])
        .map(r => ({ createdAt: String(r.created_at), acceptedAt: r.accepted_at === null ? null : String(r.accepted_at) })),
    })
  }
  return out
}

/** The partition from creation to first acceptance; null before acceptance or for an unknown task. */
export function acceptedPartition(db: Database, taskId: string): TaskPartition | null {
  const task = stageTasks(db, [taskId]).get(taskId)
  const accepted = task?.results.map(r => r.acceptedAt).filter((a): a is string => a !== null).sort()[0]
  if (!task || !accepted) return null
  const end = Date.parse(accepted)
  return partitionTask(stageIntervals(loadStageRows(db, [taskId]), taskId, task, end), Date.parse(task.createdAt), end)
}

/** Each open task's current primary cause, as of `now`. */
export function currentCauses(db: Database, taskIds: readonly string[], now: number): Map<string, PrimaryCause> {
  const rows = loadStageRows(db, taskIds)
  const out = new Map<string, PrimaryCause>()
  for (const [id, task] of stageTasks(db, taskIds)) {
    const created = Date.parse(task.createdAt)
    if (!(now > created)) { out.set(id, 'unknown'); continue }
    const partition = partitionTask(stageIntervals(rows, id, task, now), created, now)
    out.set(id, partition.segments.at(-1)?.cause ?? 'unknown')
  }
  return out
}
