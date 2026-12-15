// The morning summary's Lead plan actions (plan-lead-delegation D9): what a
// plan's Lead role did under its delegation, in a window, from three durable
// sources — validation decisions an agent recorded (`actor_kind = 'agent'`,
// only `plan_validation_decide` writes one), and `approved` and
// `execution-started` events with an agent actor (only the Lead's
// publication and Start record one). Owner decisions, human approvals, and
// human Starts carry the human actor and are never listed.
import type { Database } from 'bun:sqlite'

export type LeadPlanAction = 'decision' | 'publication' | 'start'

export interface LeadPlanActionRow {
  /** The decision or event id. */
  id: string
  planId: string
  planTitle: string
  action: LeadPlanAction
  /** The acting Lead session. */
  sessionId: string
  revision: number
  /** The decision's kind and target; null for a publication or Start. */
  decision: { kind: string; target: string } | null
  at: string
}

export class LeadPlanActionReads {
  constructor(private readonly db: Database) {}

  /** The team's Lead plan actions at or after `since`, oldest first. */
  leadPlanActionsSince(teamId: string, since: string): LeadPlanActionRow[] {
    const decisions = this.db.prepare(`SELECT d.id, d.plan_id, p.title, d.actor_session, d.revision, d.kind, d.target, d.created_at
      FROM plan_validation_decisions d JOIN plans p ON p.id = d.plan_id
      WHERE p.team_id = ? AND d.actor_kind = 'agent' AND d.actor_session IS NOT NULL AND d.created_at >= ?
      ORDER BY d.created_at, d.rowid`).all(teamId, since) as Array<Record<string, string | number>>
    const events = this.db.prepare(`SELECT e.id, e.plan_id, p.title, e.actor_session, e.revision, e.kind, e.created_at
      FROM plan_events e JOIN plans p ON p.id = e.plan_id
      WHERE p.team_id = ? AND e.kind IN ('approved', 'execution-started') AND e.actor_kind = 'agent' AND e.actor_session IS NOT NULL AND e.created_at >= ?
      ORDER BY e.created_at, e.rowid`).all(teamId, since) as Array<Record<string, string | number>>
    const rows: LeadPlanActionRow[] = [
      ...decisions.map(row => ({
        id: String(row.id), planId: String(row.plan_id), planTitle: String(row.title), action: 'decision' as const,
        sessionId: String(row.actor_session), revision: Number(row.revision),
        decision: { kind: String(row.kind), target: String(row.target) }, at: String(row.created_at),
      })),
      ...events.map(row => ({
        id: String(row.id), planId: String(row.plan_id), planTitle: String(row.title),
        action: row.kind === 'approved' ? 'publication' as const : 'start' as const,
        sessionId: String(row.actor_session), revision: Number(row.revision), decision: null, at: String(row.created_at),
      })),
    ]
    // One timeline: a stable sort keeps each source's insertion order on ties.
    return rows.sort((a, b) => a.at.localeCompare(b.at))
  }
}

/** The item label: `Lead <session> <action> on "<plan>"` (D9). */
export function leadPlanActionLabel(row: LeadPlanActionRow): string {
  const action = row.action === 'decision'
    ? `recorded ${row.decision!.kind} on ${row.decision!.target} of revision ${row.revision}`
    : row.action === 'publication' ? `published revision ${row.revision}` : `started revision ${row.revision}`
  return `Lead ${row.sessionId} ${action} on "${row.planTitle}"`
}
