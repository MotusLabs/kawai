// Metrics tab subscriptions over the chat connection (team-process-metrics
// D5). A request names the team's directory (`teamPath`); the shared
// team-scope resolver turns it into the team, and an unknown path is refused
// as `unknown-team` with no data. A subscription holds one window and slice
// per connection and team path: open answers with a snapshot (through the
// shared 30 s read cache, so a tool call in the same moment shares it),
// refresh answers with a fresh computation, close ends it, and `publish`
// re-sends every subscriber of a team after a report or decision commit.
// A report outside the snapshot is opened by id (`process-report-open`):
// the connection holds it until `process-report-close` and gets it again,
// through `process-report-detail`, on every commit of its team.
// Nothing here listens to mail: values change only when asked or published.
// The human's proposal commands (D6) — decide, and link/replace/unlink — run
// through the report service as the human for the resolved team, answered by
// `process-proposal-result`; the service's commit hook does the re-send.
// A refresh that carries a `requestId` (team-pending-feedback D10) is also
// answered once by `process-metrics-refresh-result`, to its sender only.
import { isMetricWindow, type MetricSlice, type MetricWindow } from '../../shared/processMetrics'
import { RECOMMENDATIONS_IN_SNAPSHOT, REPORTS_IN_SNAPSHOT, type MetricsClientMessage, type WorkflowClientMessage } from '../../shared/metricsMessages'
import { unknownTeamError } from '../../shared/team'
import type { ChatConnection } from '../chat/ChatConnections'
import type { ChatSessionManager } from '../chat/ChatSessionManager'
import { parseSlice } from './metricsTools'
import type { ProcessWorkflow } from './workflow/processWorkflow'
import { runWorkflowCommand, workflowCommandKind } from './workflow/workflowCommands'

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error)
/** The `error` of a superseded refresh's result (D10): the client shows no alert for it. */
const SUPERSEDED = 'Superseded by a newer metrics request'

interface OpenReport {
  teamId: string
  teamPath: string
  reportId: string
}

interface Subscription {
  teamId: string
  window: MetricWindow
  slice: MetricSlice | null
  /** A recommendation an advice link asked for, carried even outside the newest (D6). */
  advice: string | null
}

export class MetricsConnections {
  private readonly subscriptions = new Map<ChatConnection, Map<string, Subscription>>()
  /** Latest request per connection and team path; a later one supersedes a pending open. */
  private readonly pending = new Map<ChatConnection, Map<string, object>>()
  /** Reports each connection opened by id, keyed by team path and report id. */
  private readonly openReports = new Map<ChatConnection, Map<string, OpenReport>>()

  constructor(private readonly manager: Pick<ChatSessionManager, 'teamScopes' | 'metrics' | 'reports'> & Partial<Pick<ChatSessionManager, 'advice'>>
    & { readonly workflow?: Pick<ProcessWorkflow, 'snapshot' | 'decisions' | 'settings' | 'experiments'> | null }) {}

  disconnect(connection: ChatConnection) {
    this.subscriptions.delete(connection)
    this.pending.delete(connection)
    this.openReports.delete(connection)
  }

  /** A committed report or decision of the team: every subscriber gets a fresh snapshot. */
  publish(teamId: string) {
    for (const [connection, views] of this.subscriptions) {
      for (const [teamPath, subscription] of views) {
        if (subscription.teamId === teamId) this.send(connection, teamPath, subscription, true)
      }
    }
    for (const [connection, reports] of this.openReports) {
      for (const open of reports.values()) if (open.teamId === teamId) this.sendReport(connection, open)
    }
  }

  /** Database-wide tool status changes overlay cached numerics for every team. */
  publishAll() {
    for(const [connection,views]of this.subscriptions)for(const [teamPath,subscription]of views)
      this.send(connection,teamPath,subscription,false)
    for(const [connection,reports]of this.openReports)for(const open of reports.values())this.sendReport(connection,open)
  }

  private sendReport(connection: ChatConnection, open: OpenReport) {
    connection.send({
      type: 'process-report-detail', teamPath: open.teamPath, teamId: open.teamId, reportId: open.reportId,
      report: this.manager.reports.report(open.teamId, open.reportId),
    })
  }

  /** Open (or close) one report by id: answered now and after every commit of its team. */
  async handleReport(connection: ChatConnection, message: Extract<MetricsClientMessage, { type: `process-report-${string}` }>) {
    const key = `${message.teamPath}\0${message.reportId}`
    if (message.type === 'process-report-close') {
      this.openReports.get(connection)?.delete(key)
      return
    }
    const team = await this.manager.teamScopes.resolve(message.teamPath)
    if (!team) {
      connection.send({ type: 'error', message: unknownTeamError(message.teamPath) })
      return
    }
    const open = { teamId: team.teamId, teamPath: message.teamPath, reportId: message.reportId }
    const reports = this.openReports.get(connection) ?? new Map<string, OpenReport>()
    this.openReports.set(connection, reports)
    reports.set(key, open)
    this.sendReport(connection, open)
  }

  private send(connection: ChatConnection, teamPath: string, subscription: Subscription, fresh: boolean) {
    const { teamId, window } = subscription
    const metrics = this.manager.metrics.read(teamId, window, subscription.slice, { fresh })
    const { reports, freshness } = this.manager.reports.list(teamId, REPORTS_IN_SNAPSHOT, { keepActionable: true })
    const recommendations = this.recommendations(teamId, subscription.advice)
    connection.send({
      type: 'process-metrics-snapshot', teamPath, teamId, window, slice: subscription.slice, computedAt: metrics.computedAt, metrics,
      reports, freshness, unproposed: this.manager.reports.unproposed(teamId, window),
      recommendations, workflow: this.manager.workflow?.snapshot(teamId, recommendations) ?? null,
    })
  }

  /**
   * The team's newest recommendations with their versions (empty without the
   * advice service), plus the requested one when it is older. The read is
   * team-bound: another team's id adds nothing (R7).
   */
  private recommendations(teamId: string, advice: string | null) {
    const store = this.manager.advice?.store
    if (!store) return []
    const newest = store.list(teamId, RECOMMENDATIONS_IN_SNAPSHOT).flatMap(rec => store.get(teamId, rec.id) ?? [])
    if (advice === null || newest.some(rec => rec.id === advice)) return newest
    const requested = store.get(teamId, advice)
    return requested ? [...newest, requested] : newest
  }

  /** A human proposal command: decide, or link/replace/unlink, by command key. */
  async handleCommand(connection: ChatConnection, message: Extract<MetricsClientMessage, { type: `process-proposal-${string}` }>) {
    const kind: 'decide' | 'link' = message.type === 'process-proposal-decide' ? 'decide' : 'link'
    const base = { type: 'process-proposal-result' as const, teamPath: message.teamPath, commandId: message.commandId, kind }
    const team = await this.manager.teamScopes.resolve(message.teamPath)
    if (!team) {
      connection.send({ ...base, error: unknownTeamError(message.teamPath) })
      return
    }
    try {
      if (message.type === 'process-proposal-decide') {
        const { replay, outcome } = this.manager.reports.decide(team.teamId, message)
        connection.send({ ...base, replayed: replay, decision: outcome })
      } else {
        const { replay, outcome } = this.manager.reports.linkByHuman(team.teamId, message)
        connection.send({ ...base, replayed: replay, link: outcome })
      }
    } catch (error) {
      connection.send({ ...base, error: error instanceof Error ? error.message : String(error) })
    }
  }

  async handleToolDrill(connection:ChatConnection,message:Extract<MetricsClientMessage,{type:'process-tool-drill-page'}>) {
    const base={type:message.type,teamPath:message.teamPath,window:message.window,slice:message.slice,
      pageSize:message.pageSize,cursor:message.cursor}
    try {
      const team=await this.manager.teamScopes.resolve(message.teamPath)
      if(!team)throw new Error(unknownTeamError(message.teamPath))
      connection.send({...base,...this.manager.metrics.toolDrill(team.teamId,message.window,message.slice,message.pageSize,message.cursor)})
    }catch(error) {
      connection.send({...base,error:error instanceof Error?error.message:'Tool drill unavailable'})
    }
  }

  async handle(connection: ChatConnection, message: Extract<MetricsClientMessage, { type: `process-metrics-${string}` }>) {
    const { teamPath } = message
    const token = {}
    const pending = this.pending.get(connection) ?? new Map<string, object>()
    pending.set(teamPath, token)
    this.pending.set(connection, pending)
    if (message.type === 'process-metrics-close') {
      this.subscriptions.get(connection)?.delete(teamPath)
      return
    }
    // A refresh that carried a non-empty `requestId` (team-pending-feedback
    // D10) is answered by exactly one `process-metrics-refresh-result`, to its
    // sender: a refusal, a superseding request and a failed computation
    // answer `ok: false`, and a refresh that sends its snapshot answers
    // `ok: true` right after it. Opens and unkeyed refreshes keep the untagged
    // `error` on a refusal and answer nothing otherwise, as before.
    const requestId = message.type === 'process-metrics-refresh' && typeof message.requestId === 'string' && message.requestId.length > 0
      ? message.requestId
      : null
    const refuse = (error: string, superseded = false) => {
      if (requestId === null) connection.send({ type: 'error', message: error })
      else if (superseded) connection.send({ type: 'process-metrics-refresh-result', teamPath, requestId, ok: false, error, superseded: true })
      else connection.send({ type: 'process-metrics-refresh-result', teamPath, requestId, ok: false, error })
    }
    if (!isMetricWindow(message.window)) {
      refuse(`Unknown metrics window: ${String(message.window)}`)
      return
    }
    let slice
    try {
      slice = parseSlice(message.slice ?? undefined)
    } catch (error) {
      refuse(errorText(error))
      return
    }
    const team = await this.manager.teamScopes.resolve(teamPath)
    if (this.pending.get(connection)?.get(teamPath) !== token) {
      // A newer open, refresh or close of this view arrived while the team resolved.
      if (requestId !== null) refuse(SUPERSEDED, true)
      return
    }
    this.pending.get(connection)?.delete(teamPath)
    if (!team) {
      refuse(unknownTeamError(teamPath))
      return
    }
    const views = this.subscriptions.get(connection) ?? new Map<string, Subscription>()
    this.subscriptions.set(connection, views)
    const subscription = { teamId: team.teamId, window: message.window, slice, advice: typeof message.advice === 'string' ? message.advice : null }
    views.set(teamPath, subscription)
    try {
      this.send(connection, teamPath, subscription, message.type === 'process-metrics-refresh')
    } catch (error) {
      // Answered, and still thrown so the router logs the failed computation as before.
      if (requestId !== null) refuse(errorText(error))
      throw error
    }
    if (requestId !== null) connection.send({ type: 'process-metrics-refresh-result', teamPath, requestId, ok: true })
  }

  /** A human workflow command (process-workflow-observability D3, D5, D6), by command key. */
  async handleWorkflow(connection: ChatConnection, message: WorkflowClientMessage) {
    const base = { type: 'process-proposal-result' as const, teamPath: message.teamPath, commandId: message.commandId, kind: workflowCommandKind(message) }
    const team = await this.manager.teamScopes.resolve(message.teamPath)
    if (!team) {
      connection.send({ ...base, error: unknownTeamError(message.teamPath) })
      return
    }
    const workflow = this.manager.workflow
    if (!workflow) {
      connection.send({ ...base, error: 'The process workflow is not available on this server. Nothing was stored.' })
      return
    }
    try {
      connection.send({ ...base, replayed: runWorkflowCommand(workflow, team.teamId, message) })
    } catch (error) {
      connection.send({ ...base, error: error instanceof Error ? error.message : String(error) })
    }
  }
}
