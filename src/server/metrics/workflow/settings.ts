// Per-team workflow settings (process-workflow-observability D5, 7.1): the
// digest schedule — IANA time zone, local HH:MM time, cadence `daily` —
// and collection retention: completed usage and fact observations for at
// least 90 days (never less), intra-turn detail for at least 14. Defaults
// (09:00 UTC, 90 and 14 days) apply to a team with no row. An update is the
// human's command (replay key, `process_commands`); an invalid zone, time,
// cadence, or retention is refused and stores nothing (DG-7). Editing the
// schedule never touches a stored digest (DG-6): each digest keeps the zone
// and time it was written under.
import type { Database } from 'bun:sqlite'
import type { WorkflowSettings } from '../../../shared/processRecommendations'
import { DEFAULT_LOCAL_TIME, DEFAULT_TIME_ZONE, DIGEST_CADENCES, validLocalTime, validTimeZone } from './digestTime'
import { workflowCommand, type WorkflowCommandResult } from './decisions'

export const MIN_USAGE_RETENTION_DAYS = 90
export const MAX_USAGE_RETENTION_DAYS = 365
export const MIN_DETAIL_RETENTION_DAYS = 14
export const MAX_DETAIL_RETENTION_DAYS = 90

export const DEFAULT_SETTINGS: Omit<WorkflowSettings, 'teamId'> = {
  timeZone: DEFAULT_TIME_ZONE, localTime: DEFAULT_LOCAL_TIME, cadence: 'daily',
  usageRetentionDays: MIN_USAGE_RETENTION_DAYS, detailRetentionDays: MIN_DETAIL_RETENTION_DAYS, version: 0, updatedAt: null,
}

export interface SettingsInput {
  timeZone: string
  localTime: string
  cadence: string
  usageRetentionDays: number
  detailRetentionDays: number
  commandId: string
}

type Row = Record<string, unknown>

const intIn = (value: unknown, min: number, max: number) => Number.isInteger(value) && (value as number) >= min && (value as number) <= max

/** Why `input` is refused, or null when valid. */
export function settingsProblem(input: Omit<SettingsInput, 'commandId'>): string | null {
  if (!validTimeZone(input.timeZone)) return `Unknown time zone "${String(input.timeZone)}": name an IANA zone such as Europe/Berlin or UTC.`
  if (!validLocalTime(input.localTime)) return `Invalid local time "${String(input.localTime)}": use HH:MM between 00:00 and 23:59.`
  if (!(DIGEST_CADENCES as readonly string[]).includes(input.cadence)) return `Invalid cadence "${String(input.cadence)}": only daily is supported.`
  if (!intIn(input.usageRetentionDays, MIN_USAGE_RETENTION_DAYS, MAX_USAGE_RETENTION_DAYS)) {
    return `Completed usage retention must be a whole number of days from ${MIN_USAGE_RETENTION_DAYS} to ${MAX_USAGE_RETENTION_DAYS}.`
  }
  if (!intIn(input.detailRetentionDays, MIN_DETAIL_RETENTION_DAYS, MAX_DETAIL_RETENTION_DAYS)) {
    return `Detail retention must be a whole number of days from ${MIN_DETAIL_RETENTION_DAYS} to ${MAX_DETAIL_RETENTION_DAYS}.`
  }
  return null
}

export class WorkflowSettingsStore {
  constructor(private readonly db: Database, private readonly now: () => number = Date.now,
    private readonly onCommit?: (teamId: string) => void) {}

  get(teamId: string): WorkflowSettings {
    const row = this.db.prepare('SELECT * FROM process_workflow_settings WHERE team_id = ?').get(teamId) as Row | null
    if (!row) return { teamId, ...DEFAULT_SETTINGS }
    return {
      teamId, timeZone: String(row.time_zone), localTime: String(row.local_time), cadence: 'daily',
      usageRetentionDays: Number(row.usage_retention_days), detailRetentionDays: Number(row.detail_retention_days),
      version: Number(row.version), updatedAt: String(row.updated_at),
    }
  }

  update(teamId: string, input: SettingsInput): WorkflowCommandResult<WorkflowSettings> {
    const { commandId, ...fields } = input
    const result = workflowCommand(this.db, teamId, commandId, 'workflow-settings', { ...fields }, () => {
      const problem = settingsProblem(fields)
      if (problem) throw new Error(`${problem} Nothing was stored.`)
      const version = this.get(teamId).version + 1
      const at = new Date(this.now()).toISOString()
      this.db.prepare(`INSERT INTO process_workflow_settings (team_id, time_zone, local_time, cadence, usage_retention_days,
        detail_retention_days, version, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(team_id) DO UPDATE SET time_zone = excluded.time_zone, local_time = excluded.local_time, cadence = excluded.cadence,
        usage_retention_days = excluded.usage_retention_days, detail_retention_days = excluded.detail_retention_days,
        version = excluded.version, updated_at = excluded.updated_at`)
        .run(teamId, fields.timeZone, fields.localTime, fields.cadence, fields.usageRetentionDays, fields.detailRetentionDays, version, at)
      return this.get(teamId)
    }, this.now)
    if (!result.replay) this.onCommit?.(teamId)
    return result
  }
}
