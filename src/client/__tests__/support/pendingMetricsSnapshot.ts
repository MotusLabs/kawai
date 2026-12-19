// Snapshot fixtures for the Metrics tab's pending-feedback tests
// (team-pending-feedback tables R, P4 and P12): an empty window over every
// metric, carried by the server's `process-metrics-snapshot` frame, with room
// for the reports, the incident advice and the process workflow the view
// renders its command controls from.
import type { ServerMessage } from '@shared/types'
import {
  COVERAGE_CAVEAT, METRIC_DEFS, USAGE_CAVEAT, unknownToolMeasurement,
  type MetricId, type MetricValue, type MetricWindow, type ProcessMetrics,
} from '@shared/processMetrics'

const stat = (value: number | null, n: number) => ({ value, n, insufficient: n < 10 })
const metric = (id: MetricId): MetricValue => ({
  id, ...stat(null, 0), baseline: stat(null, 0), approximate: false, partial: false, drill: { tasks: [], messages: [] },
})

/** One empty window. `publish` computes it fresh (a newer `computedAt`); `publishAll` sends cached numerics (the older one). */
export function windowMetrics(teamPath: string, computedAt: string, window: MetricWindow = '7d'): ProcessMetrics {
  return {
    toolMeasurement: unknownToolMeasurement(), teamId: `${teamPath}/.git`, window, slice: null,
    periodStart: '2026-12-12T12:00:00.000Z', periodEnd: '2026-12-19T12:00:00.000Z', baselineStart: '2026-12-05T12:00:00.000Z',
    computedAt, minSample: 10, metrics: METRIC_DEFS.map(def => metric(def.id)),
    usageCaveat: USAGE_CAVEAT, coverageCaveat: COVERAGE_CAVEAT,
  }
}

type Snapshot = Extract<ServerMessage, { type: 'process-metrics-snapshot' }>
type SnapshotExtra = Partial<Pick<Snapshot, 'window' | 'reports' | 'freshness' | 'unproposed' | 'recommendations' | 'workflow'>>

/** The server's snapshot frame for an empty window, with these reports, advice and workflow. */
export function snapshotFrame(teamPath: string, computedAt: string, extra: SnapshotExtra = {}): Snapshot {
  const window = extra.window ?? '7d'
  const metrics = windowMetrics(teamPath, computedAt, window)
  return { type: 'process-metrics-snapshot', teamPath, teamId: metrics.teamId, window, slice: null, computedAt, metrics,
    reports: [], freshness: [], unproposed: [], recommendations: [], ...extra }
}
