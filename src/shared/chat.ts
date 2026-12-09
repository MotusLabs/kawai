// Chat-session wire contract: conversation events, the WebSocket message
// payloads that carry them, the ephemeral live-turn activity, and the raw
// protocol frames shown by the chat debug view. Shared between the server's
// chat driver/WS layer and the client's chat stores. All SDK-specific types
// stay in the driver; this file is SDK-agnostic so the client never imports
// the agent SDK.

import type { ConnectionDiagnostic } from './providerSetup'
import type { ChatPeerTaskContext, RevisionNotice } from './teamTasks'
import type { ChatHandoffPackage } from './team'
import type { WorkspaceMessageContext } from './planWorkspace'
import type { ChatImage } from './chatImages'
import type {
  ChatQuestionAutoAnswer,
  ChatQuestionAutoAnswerHeldEvent,
  ChatRequestDecidedByTimeout,
  ChatRequestTimeoutAnswers,
} from './chatQuestionAutoAnswer'

// Recommended-option auto answer contracts (question-auto-answer D7), defined
// beside this file and re-exported for existing importers.
export type {
  ChatQuestionAutoAnswer,
  ChatQuestionAutoAnswerHeldEvent,
  ChatRequestDecidedByTimeout,
  ChatRequestTimeoutAnswers,
} from './chatQuestionAutoAnswer'

/**
 * Base shape of every conversation event. `id` is stable and unique
 * (clients suppress duplicates by id). Live events carry `sequence >= 1`,
 * assigned by the server per session and increasing monotonically, so a
 * reconnecting client can skip anything it has already seen; replayed
 * history events carry `sequence: 0` — their order is the snapshot array
 * order and they are deduped by id alone. `turnId` correlates the events of
 * one user turn.
 */
export interface ChatEventBase {
  id: string
  sequence: number
  /**
   * ISO timestamp of when the event was produced, or empty when the source
   * recorded none (undated history rows). Read it through `validTime`
   * (`chatTime.ts`), never `new Date(at)` directly.
   */
  at: string
}

/** Correlates events belonging to one in-flight user turn. */
export interface ChatTurnEventBase extends ChatEventBase {
  turnId: string
}

/** Groups assistant blocks of one response (SDK message id). */
export interface ChatAssistantEventBase extends ChatTurnEventBase {
  messageId: string
}

/** Links a tool_call with its tool_result (SDK tool_use id). */
export interface ChatToolEventBase extends ChatTurnEventBase {
  toolCallId: string
}

/** One structured question from an SDK AskUserQuestion request. */
export interface ChatQuestion {
  question: string
  header: string
  multiSelect: boolean
  options: Array<{
    label: string
    description?: string
    preview?: string
  }>
  /**
   * Codex questions only (codex-chat-sessions F3): Codex marks the answer
   * secret, so the card masks the input and its rendered answer. Absent
   * (every Claude question) renders plain.
   */
  isSecret?: boolean
  /**
   * Codex questions only: whether Codex allows an answer of the user's own.
   * Absent (every Claude question) keeps the free-text input; `false` hides it.
   */
  isOther?: boolean
}

/**
 * A client's answer to one question of a question_request: selected option
 * labels (multi-select allowed when the question permits it) and/or a
 * free-text answer.
 */
export interface ChatQuestionAnswer {
  options?: string[]
  text?: string
}

/** One turn's token counts (SDK result.usage); a missing field reads 0. */
export interface ChatTurnUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
}

/** Result subtype reported by turn_completed (SDK result.subtype). */
export type ChatTurnResultSubtype = string

/**
 * The one success predicate every reader of a completed turn uses
 * (chat-context-exhaustion D1): a success subtype the SDK did not also mark
 * as an error.
 */
export function turnSucceeded(event: { subtype: ChatTurnResultSubtype; isError?: boolean }): boolean {
  return event.subtype === 'success' && event.isError !== true
}

/** Where a slash command the agent reports is defined. */
export type ChatCommandSource = 'builtin' | 'project' | 'user'

/**
 * One slash command the session's agent offers, normalized server-side from
 * the agent's raw list: terminal-bound and internal commands are already
 * filtered out, and the ` (project)` display suffix is folded into `source`.
 */
export interface ChatCommand {
  /** Without the leading slash. */
  name: string
  description: string
  /** Typed-arguments hint (e.g. `"[name]"`); omitted when the agent gave none. */
  argumentHint?: string
  /** Alternate names that resolve to this command. */
  aliases: string[]
  source: ChatCommandSource
}

/**
 * The session's slash-command list as a replaceable state: `loading` while
 * the agent starts, `ready` with the list, `unavailable` when no agent is
 * (or can be) asked — never started, blocked, dead, or archived.
 */
export interface ChatCommandState {
  status: 'loading' | 'ready' | 'unavailable'
  commands: ChatCommand[]
}

/** One background-task notification that woke the agent (background tasks D5). */
export interface ChatTurnTriggerTask {
  taskId: string
  toolCallId?: string
  status: string
  summary?: string
}

/** Why a turn the agent started on its own began. */
export type ChatTurnTrigger =
  | { kind: 'task'; tasks: ChatTurnTriggerTask[] }
  | { kind: 'resumed' }

/** Mail received from another chat agent; shared without SDK dependencies. */
export interface ChatPeerMessage {
  messageId: string
  /** Sender session; null for a human sender (team-message-threads D4). */
  senderSession: string | null
  /**
   * Actor kind of the sender (team-message-threads D4): the human composing
   * mail, or an agent session. Absent on recorded envelopes = agent.
   */
  senderKind?: 'agent' | 'human' | 'system'
  senderGroup: string | null
  priority: 'normal' | 'urgent'
  originPath: string
  tags: string[]
  threadId: string
  body: string
  possibleDuplicate: boolean
  thread?: Array<{ messageId: string; senderSession: string | null; body: string; senderKind?: 'agent' | 'human' | 'system' }>
  /** The referenced team task as it was at delivery (team-tasks D3); absent = none. */
  task?: ChatPeerTaskContext
  /** Task-header generation, only with `task` (bounded-log-reads-and-task-get D7): absent = legacy 1; new mail carries 2. */
  taskHeaderVersion?: 1 | 2
  /** Work handed off after a provider limit (profile routing); absent = none. */
  handoff?: ChatHandoffPackage
  /**
   * A revision notice (task-revision-publication D3): the revision it
   * announces, which may be older than `task.revision` built at delivery.
   */
  revisionNotice?: RevisionNotice
}

export type ChatEvent =
  | (ChatTurnEventBase & {
      type: 'turn_started'
      /**
       * Why the turn began (background tasks D5). Absent on user-started
       * turns; `task` lists the notifications that woke the agent, `resumed`
       * marks a self-start with no known cause.
       */
      trigger?: ChatTurnTrigger
    })
  | (ChatTurnEventBase & {
      type: 'user_message'
      text: string
      images?: ChatImage[]
      /**
       * The driver-minted client uuid of this message (plan-workspace §4):
       * the key replay joins on to re-attach the stored context. Every live
       * user message carries one; a replayed event carries it when the CLI
       * transcript recorded the supplied uuid.
       */
      messageUuid?: string
      /** The plan context the server validated and stored for this message. */
      workspaceContext?: WorkspaceMessageContext
    })
  | (ChatTurnEventBase & ChatPeerMessage & {
      type: 'peer_message'
      /** Replay-only: a reconstructed peer record's uuid; never joined. */
      messageUuid?: string
    })
  | (ChatTurnEventBase & {
      type: 'command_output'
      /** Output text of a local slash command run in this turn. */
      text: string
    })
  | (ChatAssistantEventBase & { type: 'assistant_text'; text: string })
  | (ChatAssistantEventBase & { type: 'assistant_delta'; delta: string })
  | (ChatToolEventBase & {
      type: 'tool_call'
      tool: string
      input: unknown
      /**
       * Delivery metadata (quiet-tool-rows D2): the input was over the limit
       * and is delivered as `null`; the client loads it whole on expand.
       * Stored and replayed events keep the original input.
       */
      inputElided?: { totalBytes: number }
      /**
       * The raw one-line handle of a withheld input (`toolCallHandle`), cut
       * to 256 serialized bytes; `path` marks a path the client makes
       * relative. Absent when the input is delivered or has no handle.
       */
      handle?: { text: string; path: boolean }
    })
  | (ChatToolEventBase & {
      type: 'tool_result'
      output: string
      /**
       * Delivery metadata (quiet-tool-rows D1): the output was over the
       * limit and is delivered as `''`; the client loads it whole on
       * expand. Stored and replayed events keep the original output.
       */
      outputElided?: { totalBytes: number }
      isError?: boolean
    })
  | (ChatTurnEventBase & {
      type: 'approval_request'
      toolCallId?: string
      requestId: string
      tool: string
      input: unknown
    })
  | (ChatTurnEventBase & {
      type: 'question_request'
      requestId: string
      questions: ChatQuestion[]
      /**
       * The auto-answer deadline, present only while one stands
       * (question-auto-answer D2): what will be chosen and when.
       */
      autoAnswer?: ChatQuestionAutoAnswer
    })
  | (ChatEventBase & {
      type: 'request_resolved'
      requestId: string
      outcome: ChatRequestOutcome
      /** Who settled the request; absent on cancellations and legacy events. */
      decidedBy?: ChatRequestDecidedBy
      /** Tool name for policy grants that never showed a card. */
      tool?: string
      /**
       * The granted call's id on a policy grant, when the runtime held a
       * non-empty one; the transcript then marks that call instead of
       * drawing a row (quiet-tool-rows D4, D5).
       */
      toolCallId?: string
      /**
       * The labels an automatic (timeout) answer chose, keyed by question
       * text; present only on `decidedBy: 'timeout'` resolutions.
       */
      answers?: ChatRequestTimeoutAnswers
    })
  | (ChatTurnEventBase & {
      type: 'turn_completed'
      subtype: ChatTurnResultSubtype
      /** The SDK's estimate from Anthropic list prices. */
      totalCostUsd?: number
      /** The charge the provider reported on the turn's streamed calls (openrouter-provider D9); absent when none did. */
      providerCostUsd?: number
      numTurns?: number
      /** The turn's token counts from the SDK result (team-process-metrics D1); absent in older history. */
      usage?: ChatTurnUsage
      /** Final assistant text; only present on a success subtype. */
      finalText?: string
      /**
       * The SDK result's `is_error` (chat-context-exhaustion D1): a context
       * overflow arrives as subtype `success` with this set. Absent in older
       * history, which reads by its subtype alone.
       */
      isError?: boolean
      /** The SDK result's `terminal_reason`, verbatim, when it gives one. */
      terminalReason?: string
    })
  | (ChatTurnEventBase & { type: 'turn_interrupted' })
  | ChatQuestionAutoAnswerHeldEvent
  | (ChatEventBase & {
      type: 'notice'
      text: string
      /**
       * Discriminator for notices other code acts on. `compacted` marks the
       * compact_boundary notice; `capacity_recovery` marks a Codex capacity
       * retry or its exhausted window (internal recovery, never human input).
       * Matching on this beats matching on its display text, which is free
       * to change.
       */
      kind?: 'compacted' | 'capacity_recovery'
    })
  | (ChatEventBase & {
      type: 'error'
      message: string
      /** A live failed turn's connection class with its evidence (relay-setup-flow 4.4); limit-shaped failures carry none. */
      diagnostic?: ConnectionDiagnostic
    })

/** How a pending approval/question request ended. */
export type ChatRequestOutcome =
  | 'allowed'
  | 'denied'
  | 'answered'
  | 'cancelled'

/**
 * Who settled a request: the user answering, the session's approval policy,
 * or the request's auto-answer deadline.
 */
export type ChatRequestDecidedBy = 'user' | 'policy' | ChatRequestDecidedByTimeout

/** Per-session approval policy: manual shows approval cards; auto grants them. */
export type ChatApprovalPolicy = 'manual' | 'auto'

/**
 * Read a stored policy value; anything absent or unknown reads as manual.
 * Shared so the browser-persisted settings default and the wire/DB value
 * sanitize identically.
 */
export function parseApprovalPolicy(value: unknown): ChatApprovalPolicy {
  return value === 'auto' ? 'auto' : 'manual'
}

/** Live phase of an in-flight chat turn (activity indicator design D1). */
export type ChatActivityPhase =
  | 'requesting'
  | 'thinking'
  | 'responding'
  | 'preparing_tool'
  | 'running_tools'
  | 'retrying'

/**
 * What the agent is doing right now. Ephemeral by design: it is not a
 * ChatEvent, never sequenced, persisted, or replayed, and excluded from the
 * session-list status broadcast. `elapsedMs` is how long the phase had lasted
 * when the message was sent, so clients tick on their own clock (design D2).
 */
export interface ChatActivity {
  phase: ChatActivityPhase
  /** Milliseconds already spent in this phase when the message was sent. */
  elapsedMs: number
  /** preparing_tool / running_tools: oldest unresolved tool name. */
  tool?: string
  /** running_tools: number of unresolved tool calls (>= 1). */
  count?: number
  /** retrying */
  attempt?: number
  maxRetries?: number
  errorStatus?: number
  /** retrying, Codex capacity recovery (codex-capacity-retry D6): the retry ordinal, no maxRetries, epoch ms next attempt (absent once none fits) and window close. */
  retryOwner?: 'provider' | 'capacity'
  nextRetryAt?: number
  retryDeadline?: number
}

/**
 * The session's distance to auto-compaction: how much of its
 * auto-compaction threshold — the used-token count at which the conversation
 * would be compacted, not the model's full context window — the current
 * conversation occupies. `usedTokens` is the latest model request's
 * `input + cache_read + cache_creation + output`: the window as of that
 * request, never lifetime traffic. `percentage` is used/threshold × 100 and
 * may exceed 100, since compaction can lag the threshold. Unlike
 * `ChatActivity` this is a slow session fact: it persists with the chat
 * session across restart and archive and rides the snapshot; it is never a
 * ChatEvent and is absent (`null`) rather than zero before the first
 * request.
 */
/**
 * The context-exhausted flag (chat-context-exhaustion D3): set when a turn
 * fails with a terminal reason in `EXHAUSTING_REASONS`, cleared by a
 * compaction or a successful turn. `reason` is the CLI's verbatim.
 */
export interface ChatContextExhausted {
  at: string
  reason: string
}

/** Terminal reasons that flag a session as context-exhausted. */
export const EXHAUSTING_REASONS: readonly string[] = ['prompt_too_long', 'blocking_limit', 'rapid_refill_breaker']

export interface ChatContextUsage {
  usedTokens: number
  thresholdTokens: number
  /** Share of the threshold in use; not clamped to 100. */
  percentage: number
  /** ISO timestamp of when the reading was measured. */
  at: string
  /**
   * True when `thresholdTokens` is a window standing in for the compaction
   * threshold (design D2 steps 2–3): the profile window with no observed
   * reserve, or the model's context window. An approximation of the window,
   * not a measured threshold — the meter must say so rather than claim a
   * distance to compaction it does not know. Absent/false means the number
   * is a real threshold.
   */
  thresholdApproximate?: boolean
}

/** Overall plan-limit status of a usage report. */
export type ChatUsageStatus = 'allowed' | 'warning' | 'limited'

/** One plan-usage window, rendered as a single meter in the chat usage bar. */
export interface ChatUsageWindow {
  /**
   * Meter kind the window is keyed by (e.g. 'five_hour',
   * 'seven_day_opus'); a model-scoped window appends its scope label, so
   * distinct scoped windows never collide. Never the display label — a new
   * server meter needs no client release to render.
   */
  key: string
  /** Display text for the meter. */
  label: string
  /** Share of the window used, 0-100. */
  percentUsed: number
  /** ISO timestamp when the window resets, when known. */
  resetsAt: string | null
  /**
   * Window length in milliseconds when the server knows it for the kind
   * (5-hour, 7-day, per-model weekly); absent otherwise — never guessed.
   * With resetsAt it places the usage bar's elapsed-time marker.
   */
  periodMs?: number
}

/**
 * The latest plan-usage report for a Claude profile, normalized from the
 * three shapes Claude Code emits (pushed rate_limit_event frames, /usage
 * reports on assistant messages, and the SDK usage control reply). Per
 * profile because the underlying allowance is per account and provider;
 * server memory only — a restart begins with none until the next update. A
 * report without windows carries just the status and receipt time.
 */
export interface ChatUsageReport {
  status: ChatUsageStatus
  windows: ChatUsageWindow[]
  /** ISO timestamp of when the report was received. */
  receivedAt: string
  /**
   * Which shape it came from: a pushed rate_limit_event, a /usage report, the
   * SDK usage pull (which follows the host claude.ai login, not the session's
   * provider), or a pull from the session provider's own quota endpoint.
   * Absent on reports from older servers.
   */
  source?: ChatUsageSource
}

export type ChatUsageSource =
  | 'push'
  | 'report'
  | 'pull'
  /** Pulled from the session provider's own quota endpoint (provider usage pull). */
  | 'provider'

/** Where a chat notification came from. */
export type ChatNotificationSource = 'account' | 'agent'

/** How strongly a notification styles itself in the strip. */
export type ChatNotificationSeverity = 'info' | 'warning' | 'error'

/** The agent's own urgency ranking; higher sorts first in the strip. */
export type ChatNotificationPriority = 'low' | 'medium' | 'high' | 'immediate'

/**
 * One CLI-style notice shown in the chat notification strip: either an
 * account-level warning the server computes from the profile's stored login
 * (login expiry), or a notice the agent emitted on the SDK notification
 * channel. Ephemeral by design, like `ChatActivity` and `ChatUsageReport`:
 * held in server memory only, carried by the snapshot and the additive
 * `chat-notifications` push, never a `ChatEvent` — never sequenced,
 * persisted, or replayed — and never part of the session-list status.
 */
export interface ChatNotification {
  /**
   * Stable within a session: a newer notice with the same key replaces the
   * one it supersedes, and closing an agent notice names its key.
   */
  key: string
  source: ChatNotificationSource
  severity: ChatNotificationSeverity
  priority: ChatNotificationPriority
  text: string
  /** Dimmed follow-up line (e.g. how to renew); omitted when there is none. */
  hint?: string
  /** ISO timestamp of when the notice was produced. */
  receivedAt: string
}

/** Lifecycle outcome of an agent the chat session spawned (workers design D2). */
export type ChatWorkerStatus = 'running' | 'completed' | 'failed' | 'stopped'

/**
 * One agent spawned by the chat session's `Agent`/`Task` tool call, joined to
 * its transcript row by that call's id. Live fields (`lastTool`, `elapsedMs`,
 * `live`) churn with the worker's progress and ride the roster channel — the
 * full-set `chat-workers` message and `chat-snapshot.workers` — never the
 * sequenced event stream; only the settled outcome is durable. Like
 * `ChatActivity`, `elapsedMs` is the value when the message was sent, so
 * clients tick their own clock.
 */
export interface ChatWorker {
  /** The spawning Agent tool call's id. */
  workerId: string
  /** SDK task handle; needed later for per-task stop. */
  taskId?: string
  agentType?: string
  description?: string
  /** 1 for a top-level spawn; omit when unknown. */
  depth?: number
  status: ChatWorkerStatus
  /**
   * Whether the worker is known to be running right now. Distinct from
   * `status`: `running` + `live: false` is the gap after the worker has left
   * the background set and before its notification has landed.
   */
  live: boolean
  /** Most recent tool the worker ran. */
  lastTool?: string
  /** Milliseconds since the spawn when the message was sent. */
  elapsedMs: number
  /** Settled workers only. */
  summary?: string
}

/** What started the task: a backgrounded shell command or a Monitor. */
export type ChatBackgroundTaskKind = 'shell' | 'monitor'

/**
 * One message the human sent while a turn ran, held by the server until the
 * turn ends (chat-held-messages D6). Rides the full-set `chat-held-messages`
 * message, `chat-snapshot.heldMessages`, and `chat-held-returned`; never the
 * sequenced event stream. Images are the stored public descriptors, so a
 * returned entry restores them to a draft without a new upload (D8).
 */
export interface ChatHeldMessage {
  /** Server-minted id; the handle for cancel and take. */
  id: string
  text: string
  images: ChatImage[]
  /** ISO time the message was held. */
  createdAt: string
}

/** Lifecycle outcome of a background task (background tasks D1). */
export type ChatBackgroundTaskStatus = 'running' | 'completed' | 'failed' | 'stopped'

/**
 * One background shell or Monitor the chat session's agent started, joined to
 * its tool row by the starting call's id. Sibling of `ChatWorker`: a roster
 * entry that rides the full-set `chat-background-tasks` message and
 * `chat-snapshot.backgroundTasks`, never the sequenced event stream. The
 * recorded output-file path stays server-side (design D3: a client can never
 * supply or receive a path); reading the tail is the `chat-task-output`
 * request. `elapsedMs` is the value when the message was sent, frozen once
 * the task settles, so clients tick their own clock while it runs.
 */
export interface ChatBackgroundTask {
  /** SDK task id; the handle for output reads and stop. */
  taskId: string
  /** The `Bash`/`Monitor` tool call that started the task. */
  toolCallId?: string
  kind: ChatBackgroundTaskKind
  description?: string
  status: ChatBackgroundTaskStatus
  /**
   * Whether the task is in the CLI's background set right now. Distinct from
   * `status`: the level set and the settle notification arrive separately.
   */
  live: boolean
  /** Epoch ms of task_started; the sidecar persists it (design D6). */
  startedAtMs: number
  /** Epoch ms of the settle; absent while running. */
  endedAtMs?: number
  elapsedMs: number
  /** Settled tasks only: the one-line outcome the agent received. */
  summary?: string
}

/** Self-contained snapshot of a still-pending approval or question. */
export type ChatPendingRequest =
  | {
      kind: 'approval'
      requestId: string
      tool: string
      input: unknown
      at: string
    }
  | {
      kind: 'question'
      requestId: string
      questions: ChatQuestion[]
      at: string
      /** The auto-answer deadline, present only while one stands (D2/D4). */
      autoAnswer?: ChatQuestionAutoAnswer
    }

/** User decision on a pending approval_request. */
export type ChatApprovalDecision = 'allow' | 'deny'

/**
 * Which agent runtime a chat runs on (codex-chat-sessions, ruling R1):
 * deliberately not `provider` — the catalog's provider level (providers.json,
 * providerOf) means an account or endpoint.
 */
export type ChatRuntime = 'claude' | 'codex'

/** Public catalog metadata; environment and credentials stay on the server. */
export interface ClaudeProfileMetadata {
  id: string
  label: string
  /** The provider owning this model: its cooldown and usage key (design D10). */
  providerId: string
  providerLabel: string
  /** The runtime a chat of this profile runs on; fixed at the chat's creation. */
  runtime: ChatRuntime
}

/**
 * Which side of the Kawai <-> Claude Code process boundary a captured
 * protocol frame came from: `out` = written to the process stdin, `in` = read
 * from its stdout, `stderr` = its stderr, `lifecycle` = spawn/exit/error
 * records Kawai writes about the process itself.
 */
export type ChatWireDirection = 'out' | 'in' | 'stderr' | 'lifecycle'

/** One captured line of chat protocol traffic. */
export interface ChatWireFrame {
  /** Per session, >= 1, monotonic across process respawns and restarts. */
  seq: number
  /** ISO timestamp of capture. */
  at: string
  dir: ChatWireDirection
  /** The exact line as exchanged, without its trailing newline. */
  raw: string
}
