// Last known identity of each team's chat sessions (team-message-threads D3).
// `chat_sessions` is authoritative while a session lives; this table answers
// after it is killed, so history can still name the participant. Upserted on
// create and rename only — kill and archive never write here. `upsert` is the
// table's only writer, which keeps the per-session index exact.
import type { Database } from 'bun:sqlite'
import type { SessionDirectoryEntry } from '../../shared/team'

const CREATE_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS team_session_directory (
  team_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  name TEXT NOT NULL,
  group_id TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (team_id, session_id)
);
`

const nowIso = () => new Date().toISOString()

/** Create the table; part of the frozen baseline step (execution-safety-recovery D13): the baseline step calls this, never the store. */
export function ensureSessionDirectory(db: Database): void {
  db.exec(CREATE_TABLE_SQL)
}

/** One recorded team of a session, in the order `recordedTeams` reads. */
interface RecordedTeam { teamId: string; updatedAt: string; rowid: number }

export class SessionDirectory {
  /** Each session's recorded teams, newest first; built by one scan on first use, then kept by `upsert`. */
  private bySession: Map<string, RecordedTeam[]> | null = null

  constructor(private readonly db: Database) {}

  /** Record (or re-record) a session's name and group for its team. */
  upsert(teamId: string, entry: SessionDirectoryEntry, now = nowIso()): void {
    this.db.prepare(`INSERT INTO team_session_directory (team_id, session_id, name, group_id, updated_at)
      VALUES ($teamId, $sessionId, $name, $group, $updatedAt)
      ON CONFLICT (team_id, session_id) DO UPDATE SET
        name = excluded.name, group_id = excluded.group_id, updated_at = excluded.updated_at`)
      .run({
        $teamId: teamId,
        $sessionId: entry.sessionId,
        $name: entry.name,
        $group: entry.group,
        $updatedAt: now,
      })
    if (this.bySession) this.index(teamId, entry.sessionId, now)
  }

  /** One recorded participant of a team, or null. */
  get(teamId: string, sessionId: string): SessionDirectoryEntry | null {
    const row = this.db.prepare(
      'SELECT session_id, name, group_id FROM team_session_directory WHERE team_id = ? AND session_id = ?'
    ).get(teamId, sessionId) as Record<string, unknown> | null
    return row ? mapRow(row) : null
  }

  /**
   * Every team recorded for a session, newest first (by `updated_at`, then
   * row order). Path teams are included: which of them is a repository is
   * git's answer, not a name's (`recoverRepositoryTeam`). A restore asks for
   * hundreds of sessions and the table has no index on `session_id`, so the
   * first call reads the table once and later calls are map lookups.
   */
  recordedTeams(sessionId: string): string[] {
    if (!this.bySession) {
      this.bySession = new Map()
      const rows = this.db.prepare(
        'SELECT team_id, session_id, updated_at, rowid AS row FROM team_session_directory ORDER BY updated_at DESC, rowid DESC'
      ).all() as Array<{ team_id: string; session_id: string; updated_at: string; row: number }>
      for (const row of rows) {
        const list = this.bySession.get(row.session_id) ?? []
        list.push({ teamId: row.team_id, updatedAt: row.updated_at, rowid: row.row })
        this.bySession.set(row.session_id, list)
      }
    }
    return (this.bySession.get(sessionId) ?? []).map(recorded => recorded.teamId)
  }

  /** Re-place one upserted row in the index, read back by primary key for its rowid. */
  private index(teamId: string, sessionId: string, updatedAt: string): void {
    const row = this.db.prepare('SELECT rowid AS row FROM team_session_directory WHERE team_id = ? AND session_id = ?')
      .get(teamId, sessionId) as { row: number } | null
    if (!row || !this.bySession) return
    const list = (this.bySession.get(sessionId) ?? []).filter(recorded => recorded.teamId !== teamId)
    const entry = { teamId, updatedAt, rowid: row.row }
    const at = list.findIndex(recorded => recorded.updatedAt < updatedAt || (recorded.updatedAt === updatedAt && recorded.rowid < entry.rowid))
    list.splice(at === -1 ? list.length : at, 0, entry)
    this.bySession.set(sessionId, list)
  }

  /** Every recorded participant of a team, oldest first. */
  list(teamId: string): SessionDirectoryEntry[] {
    return (this.db.prepare(
      'SELECT session_id, name, group_id FROM team_session_directory WHERE team_id = ? ORDER BY updated_at, rowid'
    ).all(teamId) as Record<string, unknown>[]).map(mapRow)
  }
}

function mapRow(row: Record<string, unknown>): SessionDirectoryEntry {
  return {
    sessionId: String(row.session_id),
    name: String(row.name),
    group: row.group_id === null || row.group_id === undefined ? null : String(row.group_id),
  }
}
