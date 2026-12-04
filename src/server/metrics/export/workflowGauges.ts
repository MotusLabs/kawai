// The 9.6 export families read at scrape time (process-workflow-observability
// D7), inside the snapshot's read transaction:
// - provider-account quota from the quota history, one series per account
//   alias, provider and window — never per team (I3): an observation fanned
//   out to several teams is one sample. For one alias and window the routed
//   account wins over a host login, then the window's newest observation;
//   a status-only or failed report carries no windows, so it neither replaces
//   a value nor freshens it. Freshness is the window's own age against the
//   headroom bound. The account scope is never a label;
// - canonical incidents: one per incident recommendation (episode);
// - open, blocked and oldest-age task gauges by each open task's current
//   cause (the Table P partition), replacing the old `unknown` stage.
import type { Database } from 'bun:sqlite'
import { HEADROOM_FRESH_MS } from '../observations/headroom'
import { currentCauses } from '../stages/currentStages'

type Gauge = (family: string, values: Record<string, string | null | undefined>, value: number, combine?: 'sum' | 'max') => void
type Row = Record<string, unknown>

interface QuotaSample { alias: string; provider: string; window: string; routed: boolean; percent: number; observedAt: string; resetsAt: string | null }

/** The winning sample per account alias, provider and window (I3). */
export function quotaSamples(db: Database): QuotaSample[] {
  const best = new Map<string, QuotaSample>()
  for (const row of db.prepare(`SELECT account_alias, provider_id, account_basis, windows_json FROM process_quota_observations`).all() as Row[]) {
    const windows = JSON.parse(String(row.windows_json)) as Array<{ key: string; percentUsed: number; resetsAt: string | null; observedAt: string }>
    for (const w of windows) {
      if (typeof w.percentUsed !== 'number' || !Number.isFinite(w.percentUsed)) continue
      const sample: QuotaSample = { alias: String(row.account_alias), provider: String(row.provider_id), window: w.key, routed: row.account_basis === 'routed',
        percent: w.percentUsed, observedAt: w.observedAt, resetsAt: w.resetsAt }
      const key = `${sample.alias}\0${sample.provider}\0${sample.window}`
      const old = best.get(key)
      if (!old || (sample.routed && !old.routed) || (sample.routed === old.routed && sample.observedAt > old.observedAt)) best.set(key, sample)
    }
  }
  return [...best.values()]
}

export function workflowGauges(db: Database, now: number, gauge: Gauge): void {
  for (const q of quotaSamples(db)) {
    const values = { account: q.alias, provider: q.provider, window: q.window }
    const observed = Date.parse(q.observedAt)
    gauge('provider_quota_used_ratio', values, q.percent / 100, 'max')
    gauge('provider_quota_observed_timestamp_seconds', values, observed / 1000, 'max')
    if (q.resetsAt) gauge('provider_quota_reset_timestamp_seconds', values, Date.parse(q.resetsAt) / 1000, 'max')
    gauge('provider_quota_fresh', values, now - observed <= HEADROOM_FRESH_MS ? 1 : 0, 'max')
  }
  for (const row of db.prepare(`SELECT team_id, provider_id, kind, count(*) n FROM process_recommendations GROUP BY team_id, provider_id, kind`).all() as Row[]) {
    gauge('limit_incidents_total', { team: String(row.team_id), provider: row.provider_id === null ? null : String(row.provider_id), kind: String(row.kind) }, Number(row.n))
  }
  const open = db.prepare(`SELECT id, team_id, status, created_at FROM team_tasks WHERE status NOT IN ('done','cancelled')`).all() as Row[]
  const causes = currentCauses(db, open.map(r => String(r.id)), now)
  for (const row of open) {
    const team = String(row.team_id)
    const stage = causes.get(String(row.id)) ?? 'unknown'
    gauge('tasks_open', { team, stage }, 1)
    gauge('tasks_oldest_age_seconds', { team, stage }, Math.max(0, (now - Date.parse(String(row.created_at))) / 1000), 'max')
    if (row.status === 'blocked') gauge('tasks_blocked', { team, reason: stage === 'hold' || stage === 'dependency' ? stage : 'unknown' }, 1)
  }
}
