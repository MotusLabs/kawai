// Store dispatch for process-metrics snapshots (team-process-metrics D5),
// proposal command results (D6), reports opened by id, and the result of a
// keyed Refresh (team-pending-feedback D10), which settles the view's
// `refresh` entry by its request id. A snapshot or result for a moved team
// key goes to the view's new key (teamKeyAliases).
import { useMetricsStore } from '../stores/metricsStore'
import { routedTeamPath } from '../utils/teamKeyAliases'
import type { ServerMessage } from '@shared/types'

export function handleMetricsMessage(message: Extract<ServerMessage, { type: 'process-metrics-snapshot' | 'process-proposal-result' | 'process-report-detail' | 'process-tool-drill-page' | 'process-metrics-refresh-result' }>): void {
  const metrics = useMetricsStore.getState()
  const teamPath = routedTeamPath(message.teamPath, metrics.views)
  if (message.type === 'process-metrics-refresh-result') metrics.applyRefreshResult({ ...message, teamPath })
  else if(message.type==='process-tool-drill-page')metrics.applyToolPage({...message,teamPath})
  else if (message.type === 'process-proposal-result') metrics.applyResult({ ...message, teamPath })
  else if (message.type === 'process-report-detail') metrics.applyReport({ ...message, teamPath })
  else metrics.applySnapshot({ ...message, teamPath })
}
