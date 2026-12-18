// The Metrics tab's wire messages (team-process-metrics design D5), unioned
// into ServerMessage and ClientMessage in `types.ts`. A request names the
// team's directory (`teamPath`), resolved by the shared team-scope resolver;
// the snapshot echoes it beside `teamId`. Values are computed at read time:
// a snapshot is sent on open, on refresh (a fresh computation), and on every
// report or decision commit — never on mail changes, so the tab shows its
// `computedAt` and offers Refresh. One subscription per connection and team
// path; a later open replaces its window and slice. The snapshot also
// carries the team's newest reports plus every older report still holding a
// proposal the human can act on (with each proposal's derived state),
// per-window freshness, and the window's unproposed version changes. Any
// other report is read by id: `process-report-open` subscribes the connection
// to it, answered (and re-sent on every commit) by `process-report-detail`,
// with `report: null` when the team has no such report. The
// human's proposal commands (team-process-metrics D6) carry a command key and
// answer `process-proposal-result`; a committed one re-sends the snapshots.
// A refresh that carries a `requestId` (team-pending-feedback D10) is also
// answered by `process-metrics-refresh-result`, to the sender only.
// The snapshot also carries the team's newest incident recommendations
// (read-only: the human reads advice here; nothing approves or applies it).
import type { MetricSlice, MetricWindow, ProcessMetrics, ToolStreakEntry } from './processMetrics'
import type { ProcessReport, ProposalDecision, ProposalLinkEvent, ReportFreshness, VersionChange } from './processReports'
import type { ProcessRecommendationDetail, WorkflowSnapshot } from './processRecommendations'

export interface ToolDrillPage {
  teamId:string
  window:MetricWindow
  slice:MetricSlice|null
  pageSize:number
  total:number
  entries:ToolStreakEntry[]
  nextCursor:string|null
}

export type MetricsServerMessage = ({ type:'process-tool-drill-page'; teamPath:string; cursor:string|null } & (ToolDrillPage | {
  window:MetricWindow; slice:MetricSlice|null; pageSize:number; error:string
})) | {
  type: 'process-metrics-snapshot'
  teamPath: string
  teamId: string
  window: MetricWindow
  slice: MetricSlice | null
  computedAt: string
  metrics: ProcessMetrics
  /**
   * The newest `REPORTS_IN_SNAPSHOT` reports, then every older one holding an
   * undecided proposal or an accepted one without a link; newest first.
   */
  reports: ProcessReport[]
  freshness: ReportFreshness[]
  /** Version changes in the subscribed window that no accepted proposal's current link names. */
  unproposed: VersionChange[]
  /**
   * The team's newest `RECOMMENDATIONS_IN_SNAPSHOT` incident recommendations
   * (process-quota-history-and-incident-advice D6), newest first, then the
   * subscription's requested `advice` when it is older, each with
   * every assessment version and its frozen evidence; read from the stores,
   * never from Prometheus. Re-sent whenever an assessment is written.
   */
  recommendations: ProcessRecommendationDetail[]
  /**
   * The process workflow (process-workflow-observability 6.4, 7.3, 8.4):
   * schedule, typed system digests with freshness and downtime records, each
   * recommendation's decisions and interventions, and experiments. Null when
   * the server runs without the workflow service.
   */
  workflow?: WorkflowSnapshot | null
} | {
  type: 'process-report-detail'
  teamPath: string
  teamId: string
  reportId: string
  /** Null when the team has no report with this id. */
  report: ProcessReport | null
} | {
  type: 'process-proposal-result'
  teamPath: string
  commandId: string
  /** The proposal commands, then the workflow commands (process-workflow-observability D3, D5, D6). */
  kind: 'decide' | 'link' | WorkflowCommandKind
  /** True when the command key had already committed and its stored outcome was returned. */
  replayed?: boolean
  decision?: ProposalDecision
  link?: ProposalLinkEvent
  error?: string
} | {
  type: 'process-metrics-refresh-result'
  teamPath: string
  requestId: string
  ok: true
} | {
  type: 'process-metrics-refresh-result'
  teamPath: string
  requestId: string
  ok: false
  error: string
  /** The refresh was dropped because a newer open or refresh for the same team path superseded it. */
  superseded?: true
}

export const WORKFLOW_COMMAND_KINDS = ['advice-decide', 'intervention-link', 'workflow-settings', 'experiment'] as const
export type WorkflowCommandKind = (typeof WORKFLOW_COMMAND_KINDS)[number]

export const REPORTS_IN_SNAPSHOT = 20
export const RECOMMENDATIONS_IN_SNAPSHOT = 20

export type MetricsClientMessage =
  | { type:'process-tool-drill-page'; teamPath:string; window:MetricWindow; slice:MetricSlice|null; pageSize:number; cursor:string|null }
  /**
   * `advice`: a recommendation an attention item's advice link opened; the
   * snapshot carries it (team-bound) even when it is not among the newest.
   */
  | { type: 'process-metrics-open'; teamPath: string; window: MetricWindow; slice: MetricSlice | null; advice?: string | null }
  /**
   * A refresh that carries a non-empty `requestId` (team-pending-feedback D10)
   * is answered once by `process-metrics-refresh-result`: right after its
   * snapshot when it sent one, with the refusal's text otherwise. An open or
   * a refresh without the id is answered as before.
   */
  | { type: 'process-metrics-refresh'; teamPath: string; window: MetricWindow; slice: MetricSlice | null; advice?: string | null; requestId?: string }
  | { type: 'process-metrics-close'; teamPath: string }
  /** Read one report by id and keep receiving it after commits, until closed. */
  | { type: 'process-report-open' | 'process-report-close'; teamPath: string; reportId: string }
  | { type: 'process-proposal-decide'; teamPath: string; proposalId: string; decision: 'accepted' | 'rejected'; reason?: string | null; commandId: string }
  /** `changeStartId: null` unlinks. */
  | { type: 'process-proposal-link'; teamPath: string; proposalId: string; changeStartId: string | null; commandId: string }
  /**
   * The human's workflow commands (process-workflow-observability D3, D5,
   * D6), each by command key and answered by `process-proposal-result` with
   * its kind. None dispatches work, edits a file, or touches a chat (I1).
   */
  | { type: 'process-advice-decide'; teamPath: string; recommendationId: string; assessmentVersion: number;
    decision: 'accepted' | 'rejected' | 'deferred'; reason?: string | null; commandId: string }
  | { type: 'process-intervention-link'; teamPath: string; recommendationId: string; decisionId?: string | null;
    targetKind: 'assignment' | 'start' | 'settings' | 'experiment'; targetId: string; note?: string | null; commandId: string }
  | { type: 'process-workflow-settings'; teamPath: string; timeZone: string; localTime: string; cadence: string;
    usageRetentionDays: number; detailRetentionDays: number; commandId: string }
  | ({ type: 'process-experiment'; teamPath: string } & ExperimentCommandMessage)

/** An experiment command as sent: record, revise, stop, complete, or link a member. */
export type ExperimentCommandMessage =
  | { action: 'record'; definition: unknown; recommendationId?: string | null; commandId: string }
  | { action: 'revise'; experimentId: string; definition: unknown; commandId: string }
  | { action: 'stop' | 'complete'; experimentId: string; commandId: string }
  | { action: 'link'; experimentId: string; arm: 'baseline' | 'treatment'; targetKind: 'assignment' | 'start'; targetId: string; commandId: string }

export type WorkflowClientMessage = Extract<MetricsClientMessage, { type: 'process-advice-decide' | 'process-intervention-link' | 'process-workflow-settings' | 'process-experiment' }>
