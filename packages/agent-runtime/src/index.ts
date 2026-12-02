// Root entry of @motuslabs/agent-runtime: the public contract. Importing it
// starts nothing: no SDK initialization, spawn, logger or filesystem access.
// Runtime drivers live behind ./claude and ./codex.
export type { JsonPrimitive, JsonValue, JsonObject } from './json.js'
export { AgentRuntimeError } from './errors.js'
export type { AgentErrorCategory, AgentErrorEvidence, AgentErrorInfo } from './errors.js'
export type {
  AgentDriver,
  AgentRuntimeKind,
  AnswerOptions,
  AnswerOutcome,
  ClaudeAgentDriver,
  CodexAgentDriver,
  ContinuationMode,
  DriverState,
  InterruptReceipt,
  ProcessEndReport,
  ProcessExitFact,
  ProcessExitReceipt,
  ResumeCheckpoint,
  SubmitOptions,
  ImageInput,
  TaskOutput,
  TurnHandle,
  TurnOutcome,
  TurnResult,
} from './contract.js'
export type {
  AgentCallbacks,
  BaseDriverOptions,
  BeforeSubmit,
  ClaudeAuditHooks,
  ClaudeDriverOptions,
  ClaudePermissions,
  CodexAuditHooks,
  CodexDriverOptions,
  CodexPermissions,
  CodexThreadOpened,
  CompactionObservation,
  ComposePrompt,
  ContextUsageMeta,
  CreateClaudeDriver,
  CreateCodexDriver,
  Effort,
  LaunchConfiguration,
  LaunchInput,
  Logger,
  PromptEnvelope,
  QuotaNoData,
  SpawnInfo,
  SubmitContext,
  ToolCallContext,
  ToolCallResult,
  ToolDefinition,
  ToolObservation,
  ToolSet,
  WireFrame,
  WireRecorder,
} from './options.js'
export type * from './events.js'
export type * from './activity.js'
export type * from './usage/types.js'
