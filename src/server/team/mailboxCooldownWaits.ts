// Retiming touches only the dates of work still waiting on its own recorded
// event. The caller holds the mailbox writer and defers its observations.
import type { Database } from 'bun:sqlite'

interface WaitRow {
  id: string
  parked_until: string | null
  resume_id: string | null
  due: string
  recovered_at_ms: number
}

const OWED_WAITS = `SELECT work.id, work.parked_until, resume.id AS resume_id,
      CASE WHEN work.state = 'parked' THEN resume.deliver_at ELSE work.deliver_at END AS due,
      event.recovered_at_ms
    FROM team_messages work JOIN profile_limit_events event ON event.id = work.cooldown_event_id
    LEFT JOIN team_messages resume ON resume.id = work.resume_message_id AND work.state = 'parked'
    WHERE work.cooldown_event_id IS NOT NULL AND work.state IN ('parked', 'queued', 'awaiting-request')
      AND event.recovered_at_ms <= ? AND event.final = 1
      AND (work.state = 'parked' AND work.claimed_by = event.session_id AND work.parked_until IS NOT NULL
          AND resume.id <> work.id AND resume.team_id = work.team_id AND resume.to_kind = 'session'
          AND resume.to_id = work.claimed_by AND resume.tags LIKE '%"resume"%'
          AND resume.state IN ('queued', 'awaiting-request') AND resume.claimed_by IS NULL AND resume.pushed_at IS NULL
        OR work.state IN ('queued', 'awaiting-request') AND work.to_kind = 'session' AND work.to_id = event.session_id
          AND work.resume_message_id IS NULL AND work.claimed_by IS NULL AND work.pushed_at IS NULL)
      AND due > strftime('%Y-%m-%dT%H:%M:%fZ', event.recovered_at_ms / 1000.0, 'unixepoch')`

export function hasRecoveredWaits(db: Database, now: number): boolean {
  return db.prepare(`${OWED_WAITS} LIMIT 1`).get(now) !== null
}

export function advanceRecoveredWaits(db: Database, now: number): string[] {
  const rows = db.prepare(OWED_WAITS).all(now) as WaitRow[]
  const park = db.prepare('UPDATE team_messages SET parked_until = ? WHERE id = ? AND parked_until = ? AND resume_message_id = ?')
  const schedule = db.prepare('UPDATE team_messages SET deliver_at = ? WHERE id = ? AND deliver_at = ?')
  const changed: string[] = []
  for (const row of rows) {
    const receipt = row.recovered_at_ms
    if (!(Date.parse(row.due) > receipt)) continue
    const at = new Date(receipt).toISOString()
    if (row.resume_id !== null) {
      if (row.parked_until === null || !(Date.parse(row.parked_until) > receipt)) continue
      if (park.run(at, row.id, row.parked_until, row.resume_id).changes !== 1 || schedule.run(at, row.resume_id, row.due).changes !== 1) {
        throw new Error('Could not retime both rows of a parked quota wait')
      }
      changed.push(row.resume_id)
    } else if (schedule.run(at, row.id, row.due).changes !== 1) {
      throw new Error('Could not retime a direct quota wait')
    }
    changed.push(row.id)
  }
  return changed
}
