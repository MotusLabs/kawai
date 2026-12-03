// Plan facts for the stage metrics (process-workflow-observability D8, 10.1).
// Capabilities are read from the schema actually installed: holds, pauses,
// checkpoints, stall alerts, landings, integration candidates and applied
// revisions each report `available` when their table exists, else `absent`,
// so a build without a capability says so instead of reading as zero.
// Named waits (holds, pauses awaiting the owner after a checkpoint) are stage
// causes (`stageFacts.ts`); a stall is an alert, never a wait: it changes no
// stage. The stall store keeps one row per (execution, change, kind, episode
// key), so each episode counts once however often supervision re-detects it;
// a stopped change's or an accepted P0's alert shares that table but is not a
// stall and is never counted. Applied revisions are the human's revision-apply
// history rows after the first. Integration landings count as acceptance at
// the result's acceptance, before any promotion (`reconcile.ts`).
import type { Database } from 'bun:sqlite'
import type { PlanCapabilities, PlanCapability } from '../../../shared/processMetrics'
import { REVIEW_P0_KIND, STOP_ALERT_KIND } from '../../plans/supervision/stallAlertStore'
import type { Observation } from '../slices'

export const PLAN_CAPABILITY_TABLES: Record<PlanCapability, string> = {
  holds: 'plan_holds', pauses: 'plan_pauses', checkpoints: 'plan_checkpoints', stalls: 'plan_stall_alerts',
  landings: 'plan_change_landings', integration: 'plan_integration_candidates', revisionApply: 'plan_execution_revisions',
}

type Row = Record<string, unknown>

const within = (at: string, w: { from: string; to: string }) => at >= w.from && at < w.to

export function planCapabilities(db: Database): PlanCapabilities {
  const tables = new Set((db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Row[]).map(r => String(r.name)))
  return Object.fromEntries(Object.entries(PLAN_CAPABILITY_TABLES)
    .map(([capability, table]) => [capability, tables.has(table) ? 'available' : 'absent'])) as PlanCapabilities
}

export interface PlanFacts {
  capabilities: PlanCapabilities
  /** One per stall episode, at its alert. */
  stallEpisodes: Array<{ kind: string; change: string; at: string }>
  /** Revision-apply history rows after each execution's first. */
  revisionsApplied: string[]
}

/** The team's plan facts in [from, to). */
export function loadPlanFacts(db: Database, teamId: string, from: string, to: string): PlanFacts {
  const capabilities = planCapabilities(db)
  const stallEpisodes = capabilities.stalls === 'available'
    ? (db.prepare(`SELECT kind, change, raised_at FROM plan_stall_alerts WHERE team_id = ? AND kind NOT IN (?, ?)
        AND raised_at >= ? AND raised_at < ? ORDER BY raised_at, rowid`).all(teamId, STOP_ALERT_KIND, REVIEW_P0_KIND, from, to) as Row[])
      .map(r => ({ kind: String(r.kind), change: String(r.change), at: String(r.raised_at) }))
    : []
  const revisionsApplied = capabilities.revisionApply === 'available'
    ? (db.prepare(`SELECT r.applied_at FROM plan_execution_revisions r JOIN plan_executions e ON e.id = r.execution_id
        WHERE e.team_id = ? AND r.seq > 1 AND r.applied_at >= ? AND r.applied_at < ? ORDER BY r.applied_at`).all(teamId, from, to) as Row[])
      .map(r => String(r.applied_at))
    : []
  return { capabilities, stallEpisodes, revisionsApplied }
}

/** One observation per stall episode and applied revision in the window. */
export function planObservations(facts: PlanFacts | undefined, window: { from: string; to: string }): Observation[] {
  if (!facts) return []
  return [
    ...facts.stallEpisodes.filter(e => within(e.at, window)).map((): Observation => ({ metric: 'plan_stall_episodes', value: 1 })),
    ...facts.revisionsApplied.filter(at => within(at, window)).map((): Observation => ({ metric: 'plan_revisions_applied', value: 1 })),
  ]
}
