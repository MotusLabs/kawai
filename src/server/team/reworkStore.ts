// The rework alert's stored facts (team-workspace-redesign D5): the team's
// threshold in `team_settings` (one row per team id, absent = the default 3)
// and the human's Let it continue acknowledgements in `rework_acks`, an
// append-only command ledger keyed by (team id, command id) that keeps each
// command's task, rounds, note, time, and original response, so a replay
// answers exactly what the first send answered. Written only by the human's
// Team page commands — no agent tool reaches this store — and read uncached
// by every workspace snapshot. Both tables are schema migration 32
// (`team-rework-settings`); this store never creates them, and the migration
// leaves `team_approval_defaults` alone.
import type { Database } from 'bun:sqlite'
import type { Migration } from '../dbSafety/migrations'
import { DEFAULT_REWORK_ALERT_ROUNDS, validReworkAlertRounds } from '../../shared/flowStrip'

export const CREATE_REWORK_TABLES_SQL = `
CREATE TABLE team_settings (
  team_id TEXT PRIMARY KEY,
  rework_alert_rounds INTEGER NOT NULL CHECK (rework_alert_rounds BETWEEN 2 AND 10),
  updated_at TEXT NOT NULL
);
CREATE TABLE rework_acks (
  team_id TEXT NOT NULL,
  command_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  rounds INTEGER NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL,
  response_json TEXT NOT NULL,
  PRIMARY KEY (team_id, command_id)
);
CREATE INDEX rework_acks_task ON rework_acks (team_id, task_id);
`

/** Additive, no backfill: absent rows are the defaults, so no startup reconciliation exists. */
export const reworkSettingsMigration: Migration = {
  version: 32,
  name: 'team-rework-settings',
  up: db => db.exec(CREATE_REWORK_TABLES_SQL),
}

export interface ReworkAckRow {
  teamId: string
  commandId: string
  taskId: string
  rounds: number
  note: string | null
  createdAt: string
  response: Record<string, unknown>
}

export class ReworkStore {
  constructor(private readonly db: Database, private readonly now: () => number = Date.now) {}

  /** The team's threshold; the default when never set (MG2) or when a stored value is out of range. */
  threshold(teamId: string): number {
    const row = this.db.prepare('SELECT rework_alert_rounds AS rounds FROM team_settings WHERE team_id = ?').get(teamId) as { rounds: number } | null
    return row && validReworkAlertRounds(row.rounds) ? row.rounds : DEFAULT_REWORK_ALERT_ROUNDS
  }

  /** An absolute set, like the approval default; the caller validated the value. */
  setThreshold(teamId: string, rounds: number): void {
    this.db.prepare(`INSERT INTO team_settings (team_id, rework_alert_rounds, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(team_id) DO UPDATE SET rework_alert_rounds = excluded.rework_alert_rounds, updated_at = excluded.updated_at`)
      .run(teamId, rounds, new Date(this.now()).toISOString())
  }

  /** The highest acknowledged round count per task of the team. */
  ackedRounds(teamId: string): Map<string, number> {
    const rows = this.db.prepare('SELECT task_id AS taskId, MAX(rounds) AS rounds FROM rework_acks WHERE team_id = ? GROUP BY task_id')
      .all(teamId) as Array<{ taskId: string; rounds: number }>
    return new Map(rows.map(row => [row.taskId, row.rounds]))
  }

  byCommand(teamId: string, commandId: string): ReworkAckRow | null {
    const row = this.db.prepare('SELECT * FROM rework_acks WHERE team_id = ? AND command_id = ?').get(teamId, commandId) as Record<string, unknown> | null
    if (!row) return null
    return {
      teamId: String(row.team_id), commandId: String(row.command_id), taskId: String(row.task_id), rounds: Number(row.rounds),
      note: row.note === null ? null : String(row.note), createdAt: String(row.created_at),
      response: JSON.parse(String(row.response_json)) as Record<string, unknown>,
    }
  }

  /** Append one acknowledgement with the response its command returns, now and on every replay. */
  record(input: Omit<ReworkAckRow, 'createdAt'>): ReworkAckRow {
    const createdAt = new Date(this.now()).toISOString()
    this.db.prepare(`INSERT INTO rework_acks (team_id, command_id, task_id, rounds, note, created_at, response_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(input.teamId, input.commandId, input.taskId, input.rounds, input.note, createdAt, JSON.stringify(input.response))
    return { ...input, createdAt }
  }
}
