// The morning summary's Lead publications (plan-lead-task-publication D5):
// revisions an agent authored on a task Kawai created, in a window. No other
// path lets an agent author such a revision — a prepared handoff is
// published by its publisher (the human), a card approval is the human's,
// Apply and pause Adapt are the human's, and Kawai never publishes — so the
// filter is exact without a stored authority. A new path that lets an agent
// author a Kawai task's revision must keep that true or add an authority column.
import type { Database } from 'bun:sqlite'

export interface LeadRevisionRow {
  taskId: string
  taskTitle: string
  revision: number
  /** The publishing session. */
  author: string | null
  publishedAt: string
}

export class LeadRevisionReads {
  constructor(private readonly db: Database) {}

  /** The team's Lead publications at or after `since`, oldest first. */
  leadRevisionsSince(teamId: string, since: string): LeadRevisionRow[] {
    const rows = this.db.prepare(`SELECT r.task_id AS taskId, t.title AS taskTitle, r.revision AS revision, r.author_session AS author, r.created_at AS publishedAt
      FROM team_task_revisions r JOIN team_tasks t ON t.id = r.task_id
      WHERE t.team_id = ? AND t.creator_kind = 'system' AND r.author_kind = 'agent' AND r.created_at >= ?
      ORDER BY r.created_at, r.rowid`).all(teamId, since) as LeadRevisionRow[]
    return rows.map(row => ({ ...row, revision: Number(row.revision) }))
  }
}
