// Export snapshot (process-observability D9): one consistent read
// transaction renders the accumulated totals plus current gauges — source
// availability, collection health and horizons, open and blocked tasks,
// queued mail, series budget, and the 9.6 quota, incident and stage gauges
// (`workflowGauges.ts`) — cached for five seconds. Scraping never polls
// a provider or starts an agent.
import type { ProcessObservationService } from '../observations/service'
import { DEFINITION_VERSION, TOOL_FAMILIES } from './registry'
import { renderMetrics, type Sample } from './renderer'
import { workflowGauges } from './workflowGauges'

import { canonicalToolMeasurement } from '../toolMeasurementStatus'

const CACHE_MS = 5000

const QUEUED_MAIL = `SELECT team_id,state,count(*) n FROM team_messages
  WHERE state IN ('queued','scheduled','awaiting-request','spawning') GROUP BY team_id,state`

type Values = Record<string, string | null | undefined>

export class MetricsSnapshot {
  private cached: { at: number; statusKey:string; text: string } | null = null

  constructor(private readonly service: ProcessObservationService) {}

  read(): string {
    const { store } = this.service
    const now = store.now()
    const status=this.service.toolStatus(),statusKey=canonicalToolMeasurement(status)
    if (this.cached && this.cached.statusKey===statusKey && now - this.cached.at < CACHE_MS) return this.cached.text
    const text = store.db.transaction(() => {
      const bounds = this.service.toolExport.bounds
      const gauges = new Map<string, Sample>()
      const gauge = (family: string, values: Values, value: number, combine: 'sum' | 'max' = 'sum') => {
        if (!Number.isFinite(value)) return
        const labels = bounds.labels(family, values)
        if(!labels)return
        const key = family + JSON.stringify(labels)
        const old = gauges.get(key)
        const combined = old ? (combine === 'sum' ? old.value + value : Math.max(old.value, value)) : value
        gauges.set(key, { family, labels, bucket: 'value', value: combined })
      }
      const health = this.service.health()
      for (const [source, state] of Object.entries(health.sources)) {
        gauge('measurement_source_available', { source }, state === 'available' ? 1 : 0)
        const observed = store.checkpoint(`observed:${source}`)
        if (observed) {
          gauge('measurement_source_last_observed_timestamp_seconds', { source }, Date.parse(observed) / 1000)
        }
      }
      gauge('measurement_definition_info', { version: String(DEFINITION_VERSION) }, 1)
      gauge('observation_gap', { collector: 'observations' }, health.gapSince ? 1 : 0)
      gauge('observation_errors_total', { collector: 'observations' }, health.failures)
      const horizons = [
        ['observation_recording_start_timestamp_seconds', health.recordingStart, {}],
        ['observation_detail_retained_since_timestamp_seconds', health.retainedSince, {}],
        ['observations_last_success_timestamp_seconds', health.lastSuccess, { collector: 'observations' }],
      ] as const
      for (const [family, date, values] of horizons) {
        if (date) gauge(family, values, Date.parse(date) / 1000)
      }
      // Quota per account alias, canonical incidents, and task gauges by current cause (process-workflow-observability D7).
      workflowGauges(store.db, now, gauge)
      const mail = store.db.prepare(QUEUED_MAIL).all() as { team_id: string; state: string; n: number }[]
      for (const row of mail) gauge('mail_queued', { team: row.team_id, reason: row.state }, row.n)
      gauge('export_series', {}, bounds.expandedSeries())
      gauge('export_series_budget', {}, bounds.maxSeries)
      const totals = (
        store.db
          .prepare("SELECT t.family,t.labels,t.bucket,t.value FROM process_export_totals t WHERE EXISTS (SELECT 1 FROM process_export_totals a WHERE a.family=t.family AND a.labels=t.labels AND a.bucket='admitted') AND t.bucket!='admitted'")
          .all() as { family: string; labels: string; bucket: string; value: number }[]
      ).filter(row=>status.export.state==='active'||!(TOOL_FAMILIES as readonly string[]).includes(row.family))
        .map(row => ({ ...row, labels: JSON.parse(row.labels) }))
      const metadata='# kawai_tool_measurement export='+status.export.state+' recovery='+status.recovery.status+
        ' quarantined='+String(status.recovery.quarantinedCount??'unknown')+' pending='+String(status.recovery.pendingCount??'unknown')+
        ' reason='+String(status.export.reason??'none')+' available_since='+String(status.export.availableSince??'unknown')+
        ' checked_at='+String(status.recovery.checkedAt??'unknown')+'\n'
      return metadata+renderMetrics([...totals, ...gauges.values()])
    })()
    this.cached = { at: now, statusKey, text }
    return text
  }
}
