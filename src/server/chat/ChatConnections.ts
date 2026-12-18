// Per-browser chat subscriptions and ordered event-loop batching. Snapshot
// capture is synchronous so live events cannot overtake the initial snapshot.
// Live-turn activity rides the same flush (design D5): the latest value per
// connection and session is sent after that session's pending event batch, so
// an activity never precedes the tool_call it describes and several phase
// changes within one tick collapse into the last.
// Context usage rides it too (context meter design D5), same per-session
// latest-value coalescing as activity.
// The worker roster rides it as well (workers design D2): the latest full
// projection per connection and session — a level signal, never a delta.
// Plan usage rides it too (usage bar design D4), scoped by profile instead
// of session: one latest-value slot per connection and profile, sent to every
// connection subscribed to at least one session of that profile.
// Notifications ride it as well (notification strip design D5): the full
// merged list per connection and session, replace semantics like the roster.
// Debug-view subscriptions are separate: only connections that opened a
// session's debug view receive its wire frames. They subscribe before the
// async page read, so no frame is missed; clients merge pages and live frames
// by sequence, which makes the resulting overlap harmless.
// Persisted chat rows restore asynchronously at boot and attach history loads
// off the event loop (async-transcript-parsing design D2/D3): every message
// first awaits the one shared restore promise, so arrival order survives it;
// an attach then awaits its history load, and the latest attach/detach of a
// session wins over an attach still loading (the mailbox/task open idiom).
// A disconnect while a message waits drops any subscription it would open.
import type {
  ChatActivity,
  ChatBackgroundTask,
  ChatHeldMessage,
  ChatCommandState,
  ChatContextUsage,
  ChatEvent,
  ChatNotification,
  ChatUsageReport,
  ChatWireFrame,
  ChatWorker,
} from '../../shared/chat'
import type { ClientMessage, ServerMessage } from '../../shared/types'
import { parseWorkspaceMessageEnvelope } from '../../shared/planWorkspace'
import type { WorkspaceMessageEnvelope } from '../../shared/planWorkspace'
import type { ChatActionResult, ChatSessionManager } from './ChatSessionManager'
import type { ChatWireLogs } from './ChatWireLogs'
import { MailboxConnections } from '../team/mailboxConnections'
import { TaskConnections } from '../team/taskConnections'
import { MessageConnections } from '../team/messageConnections'
import { StrategyConnections } from '../strategy/strategyConnections'
import { WorkspaceConnections } from '../team/workspaceConnections'
import { PlanConnections } from '../plans/planConnections'
import { PlanWorkspaceConnections } from '../plans/workspace/workspaceConnections'
import { ChangeArtifactsResolver } from '../plans/workspace/changeArtifacts'
import { PlanWorkspaceDocumentConnections } from '../plans/workspace/workspaceDocuments'
import { PlanWorkspaceArtifactsConnections } from '../plans/workspace/workspaceArtifacts'
import { PlanChecklistTotals } from '../plans/workspace/checklistTotals'
import type { PlanWorkspaceClientMessage } from '../../shared/planWorkspaceMessages'
import { ExecutionConnections } from '../plans/execution/executionConnections'
import { PROMOTION_MESSAGE_TYPES, PromotionConnections, type PromotionClientMessage } from '../plans/landing/integration/promotionConnections'
import { OutboundConnections } from '../outbound/outboundConnections'
import { MetricsConnections } from '../metrics/metricsConnections'
import { isWorkflowCommand } from '../metrics/workflow/workflowCommands'
import type { TeamMessage } from '../../shared/team'
import { chatImageSendError } from '../../shared/chatImages'
import { elideToolEvent } from './toolOutputElision'

/** Frames per debug page reply. */
export const CHAT_DEBUG_PAGE_SIZE = 200
const MAX_BATCH = 128
export const CHAT_EVENTS_MAX_BYTES = 262_144

interface EventBatch {
  events: ChatEvent[]
  /** UTF-8 bytes including the message envelope, array brackets and commas. */
  bytes: number
}

export interface ChatConnection {
  send(message: ServerMessage): void
}

type ChatRequestAction = Extract<ServerMessage, { type: 'chat-request-result' }>['action']

/**
 * A chat-approval, chat-answer or chat-question-hold that carried a non-empty
 * `clientRequestId` (team-pending-feedback D4), with what its one answer
 * echoes. Keyed by message type, never by the field's presence: another
 * type's field of that name names something else. An id that is not a
 * non-empty string reads as absent, so that sender keeps the untagged answers.
 */
interface KeyedChatRequest {
  readonly sessionId: string
  readonly requestId: string
  readonly clientRequestId: string
  readonly action: ChatRequestAction
}

function keyedChatRequest(message: ClientMessage): KeyedChatRequest | null {
  const key = (action: ChatRequestAction, sessionId: string, requestId: string, clientRequestId: string | undefined) =>
    typeof clientRequestId === 'string' && clientRequestId.length > 0 ? { action, sessionId, requestId, clientRequestId } : null
  if (message.type === 'chat-approval') return key('approval', message.sessionId, message.requestId, message.clientRequestId)
  if (message.type === 'chat-answer') return key('answer', message.sessionId, message.requestId, message.clientRequestId)
  if (message.type === 'chat-question-hold') return key('hold', message.sessionId, message.requestId, message.clientRequestId)
  return null
}

/** The one correlated answer of a keyed chat request command (D4). */
function chatRequestResult(request: KeyedChatRequest, outcome: ChatActionResult): Extract<ServerMessage, { type: 'chat-request-result' }> {
  return { type: 'chat-request-result', ...request, ...outcome }
}

export class ChatConnections {
  private readonly subscriptions = new Map<ChatConnection, Set<string>>()
  private readonly batches = new Map<ChatConnection, Map<string, EventBatch>>()
  /** Latest activity per connection and session, sent by the next flush. */
  private readonly activityBatches = new Map<ChatConnection, Map<string, ChatActivity | null>>()
  /** Latest context-usage reading per connection and session (design D5). */
  private readonly contextBatches = new Map<ChatConnection, Map<string, ChatContextUsage | null>>()
  /** Latest reported model per connection and session (chat-session-model D3). */
  private readonly modelBatches = new Map<ChatConnection, Map<string, string>>()
  /** Latest usage report per connection and profile (the provider's report,
   * keyed by profile id — sibling sessions of one profile send one message). */
  private readonly usageBatches = new Map<ChatConnection, Map<string, { providerId: string; report: ChatUsageReport | null }>>()
  /** Latest worker roster per connection and session (workers design D2). */
  private readonly workerBatches = new Map<ChatConnection, Map<string, ChatWorker[]>>()
  /** Latest background-task roster per connection and session (background tasks D2). */
  private readonly backgroundTaskBatches = new Map<ChatConnection, Map<string, ChatBackgroundTask[]>>()
  /** Latest notice list per connection and session (notification strip D5). */
  private readonly notificationBatches = new Map<ChatConnection, Map<string, ChatNotification[]>>()
  private readonly debugSubscriptions = new Map<ChatConnection, Map<string, () => void>>()
  private readonly debugBatches = new Map<ChatConnection, Map<string, ChatWireFrame[]>>()
  private scheduled = false
  /** Latest in-flight attach per connection and session (cleared by detach). */
  private readonly pendingAttach = new Map<ChatConnection, Map<string, object>>()
  /** Replaced on disconnect, so messages that waited across it can tell. */
  private readonly epochs = new WeakMap<ChatConnection, object>()

  private readonly mailboxConnections: MailboxConnections
  private readonly taskConnections: TaskConnections
  private readonly messageConnections: MessageConnections
  private readonly strategyConnections: StrategyConnections
  private readonly workspaceConnections: WorkspaceConnections
  private readonly planConnections: PlanConnections
  private readonly planWorkspaceConnections: PlanWorkspaceConnections
  private readonly planWorkspaceDocuments: PlanWorkspaceDocumentConnections
  private readonly planWorkspaceArtifacts: PlanWorkspaceArtifactsConnections
  /** The one resolver (and its 2-slot pool) both workspace subscription sides share. */
  private readonly planWorkspaceResolver: ChangeArtifactsResolver
  /** The composed checklists' totals, shared documents → snapshot (N3); public for compositions that build the documents side separately. */
  readonly planWorkspaceTotals = new PlanChecklistTotals()
  private readonly executionConnections: ExecutionConnections
  private readonly promotionConnections: PromotionConnections
  private readonly outboundConnections: OutboundConnections
  private readonly metricsConnections: MetricsConnections

  constructor(
    private readonly manager: ChatSessionManager,
    private readonly wireLogs?: ChatWireLogs,
    private readonly broadcastMailboxNotice?: (message: ServerMessage) => void,
    /** Test seam: inject the shared canonical resolver (one 2-slot pool). */
    private readonly options?: { planWorkspaceResolver?: ChangeArtifactsResolver }
  ) {
    this.mailboxConnections = new MailboxConnections(manager)
    this.taskConnections = new TaskConnections(manager)
    this.messageConnections = new MessageConnections(manager)
    this.strategyConnections = new StrategyConnections(manager)
    this.workspaceConnections = new WorkspaceConnections(manager)
    this.planConnections = new PlanConnections(manager)
    // One totals cache shared by the two connections (N3): the documents
    // side records every composed checklist, the snapshot side reads it.
    // The canonical resolver — and with it the bounded 2-slot CLI pool — is
    // shared too: two independent pools would double the openspec
    // concurrency the cap promises (plan-workspace 5.3, expansion 3).
    this.planWorkspaceResolver = options?.planWorkspaceResolver ?? new ChangeArtifactsResolver()
    this.planWorkspaceDocuments = new PlanWorkspaceDocumentConnections(manager, { totals: this.planWorkspaceTotals, resolver: this.planWorkspaceResolver })
    this.planWorkspaceArtifacts = new PlanWorkspaceArtifactsConnections(manager, { resolver: this.planWorkspaceResolver })
    this.planWorkspaceConnections = new PlanWorkspaceConnections(manager, this.planWorkspaceTotals)
    this.executionConnections = new ExecutionConnections(manager)
    this.promotionConnections = new PromotionConnections(manager)
    this.outboundConnections = new OutboundConnections(manager)
    this.metricsConnections = new MetricsConnections(manager)
  }

  /**
   * A session's held list changed (chat-held-messages D6): the full list, a
   * level signal sent at once to every connection subscribed to the session,
   * so it reaches clients before the send's own acceptance answer.
   */
  publishHeld(sessionId: string, held: ChatHeldMessage[]): void {
    for (const [connection, sessions] of this.subscriptions) {
      if (sessions.has(sessionId)) connection.send({ type: 'chat-held-messages', sessionId, held })
    }
  }

  /**
   * A committed task change: re-send that team's task snapshots. The
   * workspace read model derives its rows from tasks and mail, so it rides
   * the same triggers (its own diff keeps an unchanged team quiet).
   */
  publishTasks(teamId: string): void {
    this.taskConnections.publish(teamId)
    this.workspaceConnections.publish(teamId)
    this.planWorkspaceConnections.publish(teamId)
  }

  /** A live workspace fact changed outside the task and mailbox paths. */
  publishWorkspace(teamId: string): void {
    this.workspaceConnections.publish(teamId)
  }

  /** Publish the workspace of whichever team the session belongs to. */
  publishWorkspaceOf(sessionId: string): void {
    const teamId = this.manager.teams.teamOf(sessionId)?.teamId
    if (teamId) this.publishWorkspace(teamId)
  }

  /**
   * A chat event that changes workspace facts (team-workspace), the one place
   * the mapping lives so bootstrap's onEvent stays a forward: request and turn
   * events refresh the team's open views — approvals and questions are the
   * queue's human-required items, `request_resolved` removes one, and turn
   * boundaries move the membership's working/waiting status. Turn-end rows
   * themselves are written by the manager's event path (chat_turn_ends, D8).
   */
  observeChatEvent(sessionId: string, event: ChatEvent): void {
    if (
      event.type === 'approval_request' || event.type === 'question_request' ||
      event.type === 'request_resolved' || event.type === 'turn_completed' ||
      event.type === 'turn_started'
    ) {
      this.publishWorkspaceOf(sessionId)
      // The plan workspace's supervision facts and binding availability read
      // session state (3.4); the pass's diff keeps an unchanged view quiet.
      const teamId = this.manager.teams.teamOf(sessionId)?.teamId
      if (teamId) this.planWorkspaceConnections.publish(teamId)
    }
  }

  /** Resolves once every scheduled workspace publish has run (test seam). */
  flushWorkspace(): Promise<void> {
    return this.workspaceConnections.settled()
  }

  /** Resolves once the plan workspace's coalesced push pass has run (test seam, 3.4). */
  flushPlanWorkspace(): Promise<void> {
    return this.planWorkspaceConnections.settled()
  }

  /** A committed strategy change: re-send that team's strategy snapshots. */
  publishStrategies(teamId: string): void {
    this.strategyConnections.publish(teamId)
  }

  /**
   * A committed plan write, or a change to a task linked to the plan: re-send
   * its views. The workspace's plan attention and summary buckets read the
   * plan-side stores (plan-supervision D13), so a plan write re-projects it
   * too; the workspace's own diff keeps a quiet team quiet.
   */
  publishPlans(teamId: string, planId?: string): void {
    this.planConnections.publish(teamId, planId)
    this.workspaceConnections.publish(teamId)
    this.planWorkspaceConnections.publish(teamId)
  }

  /** A committed process report or decision: re-send that team's metrics snapshots (never on mail changes). */
  publishMetricsAll():void {this.metricsConnections.publishAll()}

  publishMetrics(teamId: string): void {
    this.metricsConnections.publish(teamId)
  }

  /**
   * A committed audit call, outcome, or acknowledgement (execution-safety-
   * recovery D9): the Audit tab re-requests its first page, and the
   * workspace re-projects — an unacknowledged violation is an attention item.
   */
  publishOutbound(teamId: string): void {
    this.outboundConnections.publish(teamId)
    this.workspaceConnections.publish(teamId)
  }

  disconnect(connection: ChatConnection): void {
    this.epochs.set(connection, {})
    this.pendingAttach.delete(connection)
    this.mailboxConnections.disconnect(connection)
    this.taskConnections.disconnect(connection)
    this.messageConnections.disconnect(connection)
    this.strategyConnections.disconnect(connection)
    this.workspaceConnections.disconnect(connection)
    this.planConnections.disconnect(connection)
    this.planWorkspaceConnections.disconnect(connection)
    this.planWorkspaceDocuments.disconnect(connection)
    this.planWorkspaceArtifacts.disconnect(connection)
    this.outboundConnections.disconnect(connection)
    this.metricsConnections.disconnect(connection)
    this.subscriptions.delete(connection)
    this.batches.delete(connection)
    this.activityBatches.delete(connection)
    this.contextBatches.delete(connection)
    this.modelBatches.delete(connection)
    this.usageBatches.delete(connection)
    this.workerBatches.delete(connection)
    this.notificationBatches.delete(connection)
    for (const unsubscribe of this.debugSubscriptions.get(connection)?.values() ?? []) unsubscribe()
    this.debugSubscriptions.delete(connection)
    this.debugBatches.delete(connection)
  }

  /** Stop every connection group's watches and timers (server shutdown, O2). */
  stop(): void {
    this.planWorkspaceDocuments.stop()
    this.planWorkspaceArtifacts.stop()
  }

  /**
   * Push a replaced command list to every connection subscribed to the
   * session. Immediate (not batched): the state is replaceable, not ordered
   * history, so it never waits behind event batching.
   */
  /** Routing rules reloaded: every open mailbox view shows the new status. */
  publishRoutingRules(): void {
    this.mailboxConnections.publishAll()
  }

  publishMailbox(teamId: string, message?: TeamMessage): void {
    this.mailboxConnections.publish(teamId)
    // Task detail lists its mail; a task message changing state changes it.
    if (message?.taskId) this.taskConnections.publish(teamId)
    // The workspace reads mail state and waiting reasons; see publishTasks.
    this.workspaceConnections.publish(teamId)
    // The plan workspace reads claims and waiting reasons through the same
    // facts (3.4); its pass's diff keeps an unchanged view quiet.
    this.planWorkspaceConnections.publish(teamId)
    if (message?.state === 'dead' && message.reason === 'hop-limit') {
      this.notice(teamId, { type: 'team-mailbox-dead-letter', teamId, messageId: message.id, senderSession: message.fromSession })
    }
    // A reply reached the human (team-message-threads D5): settled on send,
    // no agent turn to show it in, so every connected client gets a toast.
    if (message?.state === 'delivered' && message.toKind === 'human') {
      this.notice(teamId, {
        type: 'team-mailbox-delivered-to-human', teamId, messageId: message.id,
        senderSession: message.fromSession, senderKind: message.fromKind,
      })
    }
  }

  /** A one-off toast for every connection attached to the team's sessions. */
  private notice(teamId: string, notice: ServerMessage): void {
    if (this.broadcastMailboxNotice) { this.broadcastMailboxNotice(notice); return }
    for (const [connection, sessions] of this.subscriptions) {
      if ([...sessions].some(id => this.manager.teams.teamOf(id)?.teamId === teamId)) {
        connection.send(notice)
      }
    }
  }

  publishCommandState(sessionId: string, state: ChatCommandState): void {
    for (const [connection, sessions] of this.subscriptions) {
      if (sessions.has(sessionId)) {
        connection.send({ type: 'chat-commands', sessionId, state })
      }
    }
  }

  publish(sessionId: string, event: ChatEvent): void {
    if (!this.subscriptions.size) return
    const delivered = elideToolEvent(event)
    const eventBytes = Buffer.byteLength(JSON.stringify(delivered))
    const envelopeBytes = Buffer.byteLength(JSON.stringify({ type: 'chat-events', sessionId, events: [] }))
    for (const [connection, sessions] of this.subscriptions) {
      if (!sessions.has(sessionId)) continue
      const batches = this.batches.get(connection) ?? new Map<string, EventBatch>()
      let batch = batches.get(sessionId) ?? { events: [], bytes: envelopeBytes }
      const previous = batch.events.findLast(candidate => 'turnId' in candidate)
      const turnChanged = previous && 'turnId' in delivered && previous.turnId !== delivered.turnId
      if (batch.events.length && (batch.events.length >= MAX_BATCH || turnChanged ||
          batch.bytes + 1 + eventBytes > CHAT_EVENTS_MAX_BYTES)) {
        connection.send({ type: 'chat-events', sessionId, events: batch.events })
        batch = { events: [], bytes: envelopeBytes }
      }
      batch.bytes += eventBytes + (batch.events.length ? 1 : 0)
      batch.events.push(delivered)
      batches.set(sessionId, batch)
      this.batches.set(connection, batches)
    }
    this.scheduleFlush()
  }

  /**
   * Queue the session's current activity for its subscribers (design D5):
   * only the latest value per connection survives until the flush, which
   * sends it after the pending event batch for the same session.
   */
  publishActivity(sessionId: string, activity: ChatActivity | null): void {
    for (const [connection, sessions] of this.subscriptions) {
      if (!sessions.has(sessionId)) continue
      const latest = this.activityBatches.get(connection) ?? new Map<string, ChatActivity | null>()
      latest.set(sessionId, activity)
      this.activityBatches.set(connection, latest)
    }
    this.scheduleFlush()
  }

  /**
   * Queue the session's latest context-usage reading (context meter design
   * D5): like activity, only the latest value per connection and session
   * survives until the flush, which sends it after the pending event batch.
   */
  publishContextUsage(sessionId: string, usage: ChatContextUsage | null): void {
    for (const [connection, sessions] of this.subscriptions) {
      if (!sessions.has(sessionId)) continue
      const latest = this.contextBatches.get(connection) ?? new Map<string, ChatContextUsage | null>()
      latest.set(sessionId, usage)
      this.contextBatches.set(connection, latest)
    }
    this.scheduleFlush()
    // A held context reading is a plan-workspace health fact (3.4); a
    // value-identical tick composes unchanged and pushes nothing (O6).
    const teamId = this.manager.teams.teamOf(sessionId)?.teamId
    if (teamId) this.planWorkspaceConnections.publish(teamId)
  }

  /**
   * Queue the session's latest reported model (chat-session-model design D3):
   * like context usage, only the latest value per connection and session
   * survives until the flush. The manager sends only changes, and the value
   * never clears, so each entry is a plain string.
   */
  publishModel(sessionId: string, model: string): void {
    for (const [connection, sessions] of this.subscriptions) {
      if (!sessions.has(sessionId)) continue
      const latest = this.modelBatches.get(connection) ?? new Map<string, string>()
      latest.set(sessionId, model)
      this.modelBatches.set(connection, latest)
    }
    this.scheduleFlush()
  }

  /**
   * Queue the session's current worker roster (workers design D2): the full
   * projection replaces any earlier one per connection and session, and is
   * sent by the flush after that session's pending event batch. A level
   * signal — clients replace, never merge.
   */
  publishWorkers(sessionId: string, workers: ChatWorker[]): void {
    for (const [connection, sessions] of this.subscriptions) {
      if (!sessions.has(sessionId)) continue
      const latest = this.workerBatches.get(connection) ?? new Map<string, ChatWorker[]>()
      latest.set(sessionId, workers)
      this.workerBatches.set(connection, latest)
    }
    this.scheduleFlush()
  }

  /**
   * Queue the session's current background-task roster (background tasks
   * D2): the same replace-semantics level signal as the worker roster — the
   * full set on every change, never a delta.
   */
  publishBackgroundTasks(sessionId: string, tasks: ChatBackgroundTask[]): void {
    for (const [connection, sessions] of this.subscriptions) {
      if (!sessions.has(sessionId)) continue
      const latest = this.backgroundTaskBatches.get(connection) ?? new Map<string, ChatBackgroundTask[]>()
      latest.set(sessionId, tasks)
      this.backgroundTaskBatches.set(connection, latest)
    }
    this.scheduleFlush()
  }

  /**
   * Queue a provider's latest plan-usage report (usage bar design D4,
   * providers-and-workers 5.1): one message per subscribed profile of that
   * provider, named by the profile id the client keys its meter by — sibling
   * sessions of one profile collapse into that single message.
   */
  publishUsage(providerId: string, report: ChatUsageReport | null): void {
    for (const [connection, sessions] of this.subscriptions) {
      for (const sessionId of sessions) {
        if (this.manager.providerIdOf(sessionId) !== providerId) continue
        const latest = this.usageBatches.get(connection) ??
          new Map<string, { providerId: string; report: ChatUsageReport | null }>()
        latest.set(this.manager.profileIdOf(sessionId), { providerId, report })
        this.usageBatches.set(connection, latest)
      }
    }
    this.scheduleFlush()
    // The report is provider-scoped: mark every subscribed team dirty and
    // let the plan-workspace pass's diff keep an unaffected team quiet (3.4).
    this.planWorkspaceConnections.publishSubscribed()
  }

  /**
   * Queue a session's current notice list (notification strip design D5):
   * replace semantics per connection and session, sent by the flush after
   * that session's pending event batch — a level signal, never a delta.
   */
  publishNotifications(sessionId: string, notifications: ChatNotification[]): void {
    for (const [connection, sessions] of this.subscriptions) {
      if (!sessions.has(sessionId)) continue
      const latest = this.notificationBatches.get(connection) ?? new Map<string, ChatNotification[]>()
      latest.set(sessionId, notifications)
      this.notificationBatches.set(connection, latest)
    }
    this.scheduleFlush()
  }

  /**
   * The sessions at least one connection is currently subscribed to (the
   * notification strip's slow account-notice recheck scope, design D3).
   */
  subscribedSessionIds(): Set<string> {
    const ids = new Set<string>()
    for (const sessions of this.subscriptions.values()) {
      for (const sessionId of sessions) ids.add(sessionId)
    }
    return ids
  }

  private publishFrame(connection: ChatConnection, sessionId: string, frame: ChatWireFrame): void {
    const batches = this.debugBatches.get(connection) ?? new Map<string, ChatWireFrame[]>()
    const frames = batches.get(sessionId) ?? []
    if (frames.length >= MAX_BATCH) {
      connection.send({ type: 'chat-debug-frames', sessionId, frames: [...frames] })
      frames.length = 0
    }
    frames.push(frame)
    batches.set(sessionId, frames)
    this.debugBatches.set(connection, batches)
    this.scheduleFlush()
  }

  private scheduleFlush(): void {
    if (!this.scheduled) {
      this.scheduled = true
      setTimeout(() => this.flush(), 0)
    }
  }

  private flush(): void {
    this.scheduled = false
    const batches = new Map(this.batches)
    this.batches.clear()
    for (const [connection, sessions] of batches) {
      for (const [sessionId, batch] of sessions) {
        if (this.subscriptions.get(connection)?.has(sessionId)) {
          connection.send({ type: 'chat-events', sessionId, events: batch.events })
        }
      }
    }
    const activityBatches = new Map(this.activityBatches)
    this.activityBatches.clear()
    for (const [connection, sessions] of activityBatches) {
      for (const [sessionId, activity] of sessions) {
        if (this.subscriptions.get(connection)?.has(sessionId)) {
          connection.send({ type: 'chat-activity', sessionId, activity })
        }
      }
    }
    const contextBatches = new Map(this.contextBatches)
    this.contextBatches.clear()
    for (const [connection, sessions] of contextBatches) {
      for (const [sessionId, usage] of sessions) {
        if (this.subscriptions.get(connection)?.has(sessionId)) {
          connection.send({ type: 'chat-context-usage', sessionId, usage })
        }
      }
    }
    const modelBatches = new Map(this.modelBatches)
    this.modelBatches.clear()
    for (const [connection, sessions] of modelBatches) {
      for (const [sessionId, model] of sessions) {
        if (this.subscriptions.get(connection)?.has(sessionId)) {
          connection.send({ type: 'chat-model', sessionId, model })
        }
      }
    }
    const usageBatches = new Map(this.usageBatches)
    this.usageBatches.clear()
    for (const [connection, profileReports] of usageBatches) {
      const sessions = this.subscriptions.get(connection)
      if (!sessions) continue
      for (const [profileId, entry] of profileReports) {
        // A session gone between queue and flush drops its profile, unless a
        // sibling session of the same profile is still subscribed.
        if (![...sessions].some(id => this.manager.profileIdOf(id) === profileId)) continue
        connection.send({
          type: 'chat-usage',
          profileId,
          providerId: entry.providerId,
          report: entry.report,
        })
      }
    }
    const workerBatches = new Map(this.workerBatches)
    this.workerBatches.clear()
    for (const [connection, sessions] of workerBatches) {
      for (const [sessionId, workers] of sessions) {
        if (this.subscriptions.get(connection)?.has(sessionId)) {
          connection.send({ type: 'chat-workers', sessionId, workers })
        }
      }
    }
    const backgroundTaskBatches = new Map(this.backgroundTaskBatches)
    this.backgroundTaskBatches.clear()
    for (const [connection, sessions] of backgroundTaskBatches) {
      for (const [sessionId, tasks] of sessions) {
        if (this.subscriptions.get(connection)?.has(sessionId)) {
          connection.send({ type: 'chat-background-tasks', sessionId, tasks })
        }
      }
    }
    const notificationBatches = new Map(this.notificationBatches)
    this.notificationBatches.clear()
    for (const [connection, sessions] of notificationBatches) {
      for (const [sessionId, notifications] of sessions) {
        if (this.subscriptions.get(connection)?.has(sessionId)) {
          connection.send({ type: 'chat-notifications', sessionId, notifications })
        }
      }
    }
    const debugBatches = new Map(this.debugBatches)
    this.debugBatches.clear()
    for (const [connection, sessions] of debugBatches) {
      for (const [sessionId, frames] of sessions) {
        if (this.debugSubscriptions.get(connection)?.has(sessionId)) {
          connection.send({ type: 'chat-debug-frames', sessionId, frames })
        }
      }
    }
  }

  private openDebug(connection: ChatConnection, sessionId: string): void {
    const sessions = this.debugSubscriptions.get(connection) ?? new Map<string, () => void>()
    if (!sessions.has(sessionId) && this.wireLogs) {
      sessions.set(sessionId, this.wireLogs.subscribe(sessionId, frame => this.publishFrame(connection, sessionId, frame)))
    } else if (!sessions.has(sessionId)) {
      sessions.set(sessionId, () => {})
    }
    this.debugSubscriptions.set(connection, sessions)
  }

  private unsubscribe(connection: ChatConnection, sessionId: string): void {
    this.subscriptions.get(connection)?.delete(sessionId)
    this.batches.get(connection)?.delete(sessionId)
    this.activityBatches.get(connection)?.delete(sessionId)
    this.contextBatches.get(connection)?.delete(sessionId)
    this.modelBatches.get(connection)?.delete(sessionId)
    this.workerBatches.get(connection)?.delete(sessionId)
    this.notificationBatches.get(connection)?.delete(sessionId)
  }

  private closeDebug(connection: ChatConnection, sessionId: string): void {
    this.debugSubscriptions.get(connection)?.get(sessionId)?.()
    this.debugSubscriptions.get(connection)?.delete(sessionId)
    this.debugBatches.get(connection)?.delete(sessionId)
  }

  private async sendDebugPage(connection: ChatConnection, sessionId: string, beforeSeq?: number): Promise<void> {
    const page = this.wireLogs
      ? await this.wireLogs.readPage(sessionId, {
        limit: CHAT_DEBUG_PAGE_SIZE,
        ...(beforeSeq !== undefined ? { beforeSeq } : {}),
      })
      : { frames: [], hasOlder: false }
    if (!this.debugSubscriptions.get(connection)?.has(sessionId)) return
    connection.send({ type: 'chat-debug-frames', sessionId, frames: page.frames, page: true, hasOlder: page.hasOlder })
  }

  private epochOf(connection: ChatConnection): object {
    let epoch = this.epochs.get(connection)
    if (!epoch) {
      epoch = {}
      this.epochs.set(connection, epoch)
    }
    return epoch
  }

  /**
   * Answers a chat request command (team-pending-feedback D4) with what
   * `act()` returns. A keyed command gets exactly one `chat-request-result`,
   * to its sender only, `ok` and `error` taken from the manager's answer. A
   * throw answers `ok: false` with its message and still reaches the router's
   * log, as for a chat-send. Without the id the command keeps its frames of
   * the base: the untagged `error` on a refusal, nothing on success.
   */
  private settleChatRequest(connection: ChatConnection, request: KeyedChatRequest | null, act: () => ChatActionResult) {
    if (!request) {
      const result = act()
      if (!result.ok) connection.send({ type: 'error', message: result.error })
      return
    }
    let outcome: ChatActionResult
    try {
      outcome = act()
    } catch (cause) {
      connection.send(chatRequestResult(request, { ok: false, error: cause instanceof Error ? cause.message : String(cause) }))
      throw cause
    }
    connection.send(chatRequestResult(request, outcome))
  }

  async handle(connection: ChatConnection, message: ClientMessage): Promise<void> {
    const epoch = this.epochOf(connection)
    // Attaches and detaches of one session order against each other before
    // any await: the latest wins, so a detach (applied right here) can never
    // be overtaken by an earlier attach still loading history.
    const token = {}
    if (message.type === 'chat-attach') {
      const pending = this.pendingAttach.get(connection) ?? new Map<string, object>()
      pending.set(message.sessionId, token)
      this.pendingAttach.set(connection, pending)
    } else if (message.type === 'chat-detach') {
      this.pendingAttach.get(connection)?.delete(message.sessionId)
      this.unsubscribe(connection, message.sessionId)
    }
    await this.manager.whenRestored()
    // Messages that open a subscription are moot once their connection went
    // away while they waited; actions (send, approvals, …) still run.
    if (this.epochs.get(connection) !== epoch && opensSubscription(message.type)) return
    if (message.type.startsWith('team-mailbox-')) return this.mailboxConnections.handle(connection, message)
    if (message.type.startsWith('team-task')) return this.taskConnections.handle(connection, message as Extract<ClientMessage, { type: `team-task${string}` }>)
    if (message.type.startsWith('team-message') || message.type.startsWith('team-thread')) {
      return this.messageConnections.handle(connection, message as Extract<ClientMessage, { type: `team-message${string}` | `team-thread${string}` }>)
    }
    if (message.type.startsWith('strategy-')) return this.strategyConnections.handle(connection, message as Extract<ClientMessage, { type: `strategy-${string}` }>)
    if (message.type.startsWith('team-workspace-')) return this.workspaceConnections.handle(connection, message as Extract<ClientMessage, { type: `team-workspace-${string}` }>)
    if (PROMOTION_MESSAGE_TYPES.has(message.type)) return this.promotionConnections.handle(connection, message as PromotionClientMessage)
    if (message.type.startsWith('team-plan-execution-')) return this.executionConnections.handle(connection, message as Extract<ClientMessage, { type: `team-plan-execution-${string}` }>)
    if (message.type.startsWith('team-plan-workspace-artifacts-')) {
      return this.planWorkspaceArtifacts.handle(connection, message as Extract<PlanWorkspaceClientMessage, { type: `team-plan-workspace-artifacts-${string}` }>)
    }
    if (message.type.startsWith('team-plan-workspace-checklist-') || message.type.startsWith('team-plan-workspace-document-')) {
      return this.planWorkspaceDocuments.handle(connection, message as Extract<PlanWorkspaceClientMessage, { type: `team-plan-workspace-checklist-${string}` | `team-plan-workspace-document-${string}` }>)
    }
    if (message.type.startsWith('team-plan-workspace-')) return this.planWorkspaceConnections.handle(connection, message as Extract<ClientMessage, { type: `team-plan-workspace-${string}` }>)
    if (message.type.startsWith('team-plan')) return this.planConnections.handle(connection, message as Extract<ClientMessage, { type: `team-plan${string}` }>)
    if (message.type.startsWith('team-audit-')) return this.outboundConnections.handle(connection, message as Extract<ClientMessage, { type: `team-audit-${string}` }>)
    if (message.type === 'process-tool-drill-page') return this.metricsConnections.handleToolDrill(connection,message)
    if (message.type.startsWith('process-metrics-')) return this.metricsConnections.handle(connection, message as Extract<ClientMessage, { type: `process-metrics-${string}` }>)
    if (message.type.startsWith('process-proposal-')) return this.metricsConnections.handleCommand(connection, message as Extract<ClientMessage, { type: `process-proposal-${string}` }>)
    if (message.type.startsWith('process-report-')) return this.metricsConnections.handleReport(connection, message as Extract<ClientMessage, { type: `process-report-${string}` }>)
    if (isWorkflowCommand(message)) return this.metricsConnections.handleWorkflow(connection, message)
    if (!message.type.startsWith('chat-') || !('sessionId' in message)) return
    const { sessionId } = message
    // Contextual-send correlation (plan-workspace §6.3, Q2): a chat-send that
    // carried a readable bounded `requestId` gets it echoed — with the
    // session id — on EVERY refusal of that send, from the malformed-context
    // parse through the unknown-session guard to manager refusals (stale
    // hashes, archived, killed, wrong team). Any other error, and any send
    // without a readable id, keeps today's exact shape.
    const sendCorrelation = message.type === 'chat-send' && typeof message.requestId === 'string'
      && message.requestId.length > 0 && message.requestId.length <= 200
      ? { requestId: message.requestId, sessionId }
      : {}
    // Command correlation (team-pending-feedback D4): the three request
    // commands answer a non-empty `clientRequestId` with one
    // `chat-request-result`, to the sender only, on every outcome from this
    // unknown-session guard (a session removed after its request rendered)
    // to a manager refusal, in place of the untagged `error`.
    const request = keyedChatRequest(message)
    if (!this.manager.has(sessionId)) {
      if (this.pendingAttach.get(connection)?.get(sessionId) === token) this.pendingAttach.get(connection)?.delete(sessionId)
      if (request) connection.send(chatRequestResult(request, { ok: false, error: `Unknown chat session ${sessionId}` }))
      else connection.send({ type: 'error', message: `Unknown chat session ${sessionId}`, ...sendCorrelation })
      return
    }
    switch (message.type) {
      case 'chat-attach': {
        // History loads off the event loop (design D3) before the sync
        // snapshot assembly; live events are already sequenced after the
        // snapshot send, so the ordering invariant holds by construction.
        // Superseded by a later attach/detach, or dropped by a disconnect.
        await this.manager.loadHistory(sessionId)
        const pending = this.pendingAttach.get(connection)
        if (!pending || pending.get(sessionId) !== token) return
        pending.delete(sessionId)
        // historyFrom (chat-history-window D2): a reconnecting client names
        // the oldest event it holds, so its snapshot covers the same span.
        const snapshot = this.manager.getSnapshot(
          sessionId,
          message.historyFrom !== undefined ? { historyFrom: message.historyFrom } : {}
        )
        if (!snapshot) return
        this.batches.get(connection)?.delete(sessionId)
        this.activityBatches.get(connection)?.delete(sessionId)
        this.contextBatches.get(connection)?.delete(sessionId)
        this.modelBatches.get(connection)?.delete(sessionId)
        this.workerBatches.get(connection)?.delete(sessionId)
        this.notificationBatches.get(connection)?.delete(sessionId)
        const sessions = this.subscriptions.get(connection) ?? new Set<string>()
        sessions.add(sessionId)
        this.subscriptions.set(connection, sessions)
        connection.send(snapshot)
        // Archived chats attach only for history. Live chats start after the
        // snapshot; report guard/import failures as well as driver errors.
        if (!this.manager.isArchived(sessionId)) {
          const result = await this.manager.start(sessionId)
          if (!result.ok) connection.send({ type: 'error', message: result.error })
        }
        return
      }
      case 'chat-detach':
        // Already unsubscribed before the restore await.
        return
      case 'chat-history-page': {
        // A read-only page (chat-history-window D2): answered to the asking
        // connection only, and only while it subscribes to the session —
        // paging follows an attach, never replaces one. History loads off
        // the event loop exactly as attach does, and no agent starts:
        // archived chats page too.
        if (!this.subscriptions.get(connection)?.has(sessionId)) {
          connection.send({ type: 'error', message: `chat-history-page needs an active subscription to ${sessionId}` })
          return
        }
        await this.manager.loadHistory(sessionId)
        if (!this.subscriptions.get(connection)?.has(sessionId)) return
        const page = this.manager.getHistoryPage(sessionId, message.beforeId, message.throughId)
        if (!page) return
        connection.send({
          type: 'chat-history-page', sessionId, beforeId: message.beforeId,
          events: page.events, hasOlder: page.hasOlder, ...(page.stale ? { stale: true } : {}),
        })
        return
      }
      case 'chat-send': {
        // The wire envelope is untrusted (plan-workspace §4): an absent
        // field is an unscoped send; a malformed one refuses before the
        // manager touches anything. Every refusal echoes the readable
        // requestId's correlation (Q2 above). A throw before acceptance
        // (F-C1) is a refusal too — exactly one correlated error, never a
        // post-acceptance one — rethrown so the router's fire-and-forget
        // still logs it; a send without a readable id keeps today's
        // frame-less behavior.
        let accepted: { type: 'chat-send-result'; sessionId: string; requestId: string; accepted: true; held?: true } | null = null
        try {
          const inputError = chatImageSendError(message.text, message.images, message.requestId)
          if (inputError) {
            connection.send({ type: 'error', message: inputError, ...sendCorrelation })
            return
          }
          let envelope: WorkspaceMessageEnvelope | null | undefined
          if (message.workspaceContext !== undefined) {
            envelope = parseWorkspaceMessageEnvelope(message.workspaceContext)
            if (!envelope) {
              connection.send({ type: 'error', message: "The message's plan context is malformed; nothing was sent.", ...sendCorrelation })
              return
            }
          }
          // `delivery` (chat-held-messages D1) is passed only when present,
          // so a delivery-less send takes exactly today's path (I4).
          const delivery = message.delivery === 'when-idle' || message.delivery === 'now' ? message.delivery : undefined
          const result = delivery !== undefined
            ? await this.manager.send(sessionId, message.text, envelope ?? undefined, message.images, delivery)
            : message.images !== undefined
              ? await this.manager.send(sessionId, message.text, envelope ?? undefined, message.images)
              : await this.manager.send(sessionId, message.text, envelope ?? undefined)
          if (!result.ok) {
            connection.send({ type: 'error', message: result.error, ...sendCorrelation })
            return
          }
          // The manager accepted the send — context stored with the visible
          // user_message, turn enqueued or started — past the last refusal
          // point. The acceptance answer (plan-workspace §6.3, B1) is only
          // PREPARED here; it is sent after the try (below), so a socket
          // failure delivering it can never read as a refusal of a send the
          // manager accepted — no blind post-acceptance error.
          if (sendCorrelation.requestId !== undefined) {
            accepted = { type: 'chat-send-result', sessionId, requestId: sendCorrelation.requestId, accepted: true, ...(result.held ? { held: true as const } : {}) }
          }
        } catch (cause) {
          if (sendCorrelation.requestId !== undefined) {
            connection.send({
              type: 'error',
              message: `The chat could not accept the message: ${cause instanceof Error ? cause.message : String(cause)}`,
              ...sendCorrelation,
            })
          }
          throw cause
        }
        // Outside the try: the send is accepted, so delivering its terminal
        // answer must not convert a dead-socket throw into a refusal.
        if (accepted) connection.send(accepted)
        return
      }
      case 'chat-interrupt': {
        // Stop returns the held entries to this connection only (D4); the
        // emptied list reaches every attached client through the broadcast.
        const result = this.manager.interrupt(sessionId, { returnHeld: true })
        if (!result.ok) connection.send({ type: 'error', message: result.error })
        else if (result.returned?.length) connection.send({ type: 'chat-held-returned', sessionId, entries: result.returned })
        return
      }
      case 'chat-held-cancel': {
        const result = this.manager.cancelHeld(sessionId, message.heldId)
        if (!result.ok) connection.send({ type: 'error', message: result.error, sessionId })
        return
      }
      case 'chat-held-take': {
        // Edit (D6): the entry goes back to the requesting connection only.
        const result = this.manager.takeHeld(sessionId, message.heldId)
        if (!result.ok) connection.send({ type: 'error', message: result.error, sessionId })
        else connection.send({ type: 'chat-held-returned', sessionId, entries: [result.entry] })
        return
      }
      case 'chat-archive': {
        // The manager's registry update broadcasts the archived session to
        // every attached client; only failures echo here.
        const result = this.manager.archive(sessionId)
        if (!result.ok) connection.send({ type: 'error', message: result.error })
        return
      }
      case 'chat-restore': {
        const result = this.manager.restore(sessionId)
        if (!result.ok) connection.send({ type: 'error', message: result.error })
        return
      }
      case 'chat-approval':
        return this.settleChatRequest(connection, request, () => this.manager.resolveApproval(sessionId, message.requestId, message.decision))
      case 'chat-answer':
        return this.settleChatRequest(connection, request, () => this.manager.answerQuestion(sessionId, message.requestId, message.answers))
      case 'chat-set-approval-policy': {
        // The manager validates the value; failures echo to the sender only.
        const result = this.manager.setApprovalPolicy(sessionId, message.policy)
        if (!result.ok) connection.send({ type: 'error', message: result.error })
        return
      }
      case 'chat-question-hold':
        // Wait for me (question-auto-answer D4): the hold rides the driver's
        // ordinary event broadcast, so every attached client sees the held
        // event; failures echo to the sender only.
        return this.settleChatRequest(connection, request, () => this.manager.holdQuestion(sessionId, message.requestId))
      case 'chat-dismiss-notification': {
        // The manager removes the key and pushes the new list to every
        // subscribed connection (notification strip design D6); unknown keys
        // are a no-op that pushes nothing.
        const result = this.manager.dismissNotification(sessionId, message.key)
        if (!result.ok) connection.send({ type: 'error', message: result.error })
        return
      }
      case 'chat-debug-open':
        this.openDebug(connection, sessionId)
        await this.sendDebugPage(connection, sessionId)
        return
      case 'chat-debug-page':
        if (!Number.isInteger(message.beforeSeq) || message.beforeSeq < 1) {
          connection.send({ type: 'error', message: 'chat-debug-page needs a positive integer beforeSeq' })
          return
        }
        await this.sendDebugPage(connection, sessionId, message.beforeSeq)
        return
      case 'chat-debug-close':
        this.closeDebug(connection, sessionId)
        return
      case 'chat-worker-transcript': {
        // A read-only body fetch (design D5): the reply is not a broadcast,
        // it goes to the asking connection only.
        connection.send({
          type: 'chat-worker-transcript',
          sessionId,
          workerId: message.workerId,
          ...this.manager.getWorkerTranscript(sessionId, message.workerId),
        })
        return
      }
      case 'chat-task-output': {
        // A read-only tail fetch (background tasks D3), answered to the
        // asking connection only; concurrent asks coalesce server-side.
        connection.send({
          type: 'chat-task-output',
          sessionId,
          taskId: message.taskId,
          ...await this.manager.readTaskOutput(sessionId, message.taskId),
        })
        return
      }
      case 'chat-task-stop': {
        // Fire-and-forget by design (D4): the settle arrives through the
        // roster channel, and refusals are logged, never surfaced.
        await this.manager.stopBackgroundTask(sessionId, message.taskId)
        return
      }
    }
  }
}

/** Message types whose only effect is a subscription for the asking connection. */
function opensSubscription(type: ClientMessage['type']): boolean {
  return type === 'chat-attach' || type === 'chat-debug-open' ||
    type === 'team-mailbox-open' || type === 'team-tasks-open' || type === 'team-task-open' ||
    type === 'team-messages-open' || type === 'team-thread-open' ||
    type === 'strategy-open' || type === 'team-workspace-open' || type === 'team-plans-open' || type === 'team-plan-open' ||
    type === 'team-plan-workspace-open' ||
    type === 'team-audit-open' ||
    type === 'process-metrics-open' || type === 'process-report-open'
}
