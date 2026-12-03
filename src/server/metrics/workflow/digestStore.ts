// Digest records (process-workflow-observability D5): immutable typed system
// digests, one per team and local date, the missed-interval records written
// with a startup catch-up, and the scheduler's checkpoints. Inserts are
// idempotent (`INSERT OR IGNORE` on the unique date); rows are never updated
// (the schema's triggers refuse it), so a schedule edit or later pruning
// leaves every dated digest as written (DG-6, I2).
import type { Database } from 'bun:sqlite'
import type { DigestContent, DigestMiss, ProcessDigest } from '../../../shared/processRecommendations'

export type { DigestContent }
type Row = Record<string, unknown>

export class DigestStore {
  constructor(private readonly db: Database) {}

  state(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM process_workflow_state WHERE key = ?').get(key) as Row | null
    return row ? String(row.value) : null
  }

  setState(key: string, value: string): void {
    this.db.prepare('INSERT INTO process_workflow_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value)
  }

  /** Writes the date's digest unless one exists; true when written. */
  insertDigest(teamId: string, localDate: string, kind: 'scheduled' | 'catch-up', scheduledAt: number, generatedAt: number,
    timeZone: string, localTime: string, content: DigestContent): boolean {
    return this.db.prepare(`INSERT OR IGNORE INTO process_digests (id, team_id, local_date, kind, scheduled_at, generated_at,
      time_zone, local_time, evidence_hash, no_change, content_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      `digest-${crypto.randomUUID()}`, teamId, localDate, kind, new Date(scheduledAt).toISOString(), new Date(generatedAt).toISOString(),
      timeZone, localTime, content.evidenceHash, content.noChange ? 1 : 0, JSON.stringify(content),
    ).changes === 1
  }

  digestIdFor(teamId: string, localDate: string): string | null {
    const row = this.db.prepare('SELECT id FROM process_digests WHERE team_id = ? AND local_date = ?').get(teamId, localDate) as Row | null
    return row ? String(row.id) : null
  }

  insertMiss(teamId: string, downFrom: number, downUntil: number, skipped: string[], digestId: string | null, at: number): void {
    this.db.prepare(`INSERT INTO process_digest_misses (id, team_id, down_from, down_until, skipped_dates_json, catch_up_digest_id, recorded_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(`digest-miss-${crypto.randomUUID()}`, teamId, new Date(downFrom).toISOString(),
      new Date(downUntil).toISOString(), JSON.stringify(skipped), digestId, new Date(at).toISOString())
  }

  private toDigest(row: Row): ProcessDigest {
    return {
      id: String(row.id), teamId: String(row.team_id), localDate: String(row.local_date),
      kind: String(row.kind) as ProcessDigest['kind'], source: 'system',
      scheduledAt: String(row.scheduled_at), generatedAt: String(row.generated_at),
      timeZone: String(row.time_zone), localTime: String(row.local_time), noChange: Number(row.no_change) === 1,
      content: JSON.parse(String(row.content_json)) as DigestContent,
    }
  }

  /** The team's digests, newest date first. */
  digests(teamId: string, limit = 50): ProcessDigest[] {
    return (this.db.prepare('SELECT * FROM process_digests WHERE team_id = ? ORDER BY local_date DESC LIMIT ?')
      .all(teamId, limit) as Row[]).map(row => this.toDigest(row))
  }

  digest(teamId: string, id: string): ProcessDigest | null {
    const row = this.db.prepare('SELECT * FROM process_digests WHERE team_id = ? AND id = ?').get(teamId, id) as Row | null
    return row ? this.toDigest(row) : null
  }

  /** The digest written before `localDate`, for change detection. */
  previous(teamId: string, localDate: string): ProcessDigest | null {
    const row = this.db.prepare('SELECT * FROM process_digests WHERE team_id = ? AND local_date < ? ORDER BY local_date DESC LIMIT 1')
      .get(teamId, localDate) as Row | null
    return row ? this.toDigest(row) : null
  }

  misses(teamId: string, limit = 20): DigestMiss[] {
    return (this.db.prepare('SELECT * FROM process_digest_misses WHERE team_id = ? ORDER BY down_until DESC, rowid DESC LIMIT ?')
      .all(teamId, limit) as Row[]).map(row => ({
      id: String(row.id), teamId: String(row.team_id), downFrom: String(row.down_from), downUntil: String(row.down_until),
      skippedDates: JSON.parse(String(row.skipped_dates_json)) as string[],
      catchUpDigestId: row.catch_up_digest_id === null ? null : String(row.catch_up_digest_id),
    }))
  }
}
