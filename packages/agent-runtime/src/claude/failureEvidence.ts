// Structured evidence of a failed Claude request (relay-setup-flow F3): the
// HTTP status, the CLI's error class, and the response body's structured
// `type` and `code`. A failed assistant message carries its class in
// `error` and its text as `API Error: NNN <body>`; only a body that parses
// as JSON yields a type or code — prose is never evidence. A
// `system/api_retry` frame carries `error_status` and `error`. Pure and
// SDK-free; the limit predicate (usage/limits.ts) is untouched and reads
// its own inputs.
import type { AgentErrorEvidence } from '../errors.js'

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : typeof value === 'number' ? String(value) : null)

/** The JSON object after `API Error: NNN`, or null when none parses. */
function bodyAfterStatus(message: string, from: number): Record<string, unknown> | null {
  const start = message.indexOf('{', from)
  if (start < 0) return null
  const end = message.lastIndexOf('}')
  if (end < start) return null
  try {
    const parsed: unknown = JSON.parse(message.slice(start, end + 1))
    return isObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

/**
 * A response body's structured `type` and `code`: `error.type` (Anthropic,
 * LiteLLM), else a top-level `type` other than the envelope's `error`
 * (Bifrost); `error.code`, else `error.details.error_code`.
 */
export function structuredErrorFields(body: unknown): { type: string | null; code: string | null } {
  if (!isObject(body)) return { type: null, code: null }
  const error = isObject(body.error) ? body.error : null
  const topType = typeof body.type === 'string' && body.type !== 'error' ? body.type : null
  const type = (error && typeof error.type === 'string' && error.type !== '' ? error.type : null) ?? topType
  const details = error && isObject(error.details) ? error.details : null
  const code = (error ? text(error.code) : null) ?? (details ? text(details.error_code) : null)
  return { type, code }
}

/** Status and structured fields of an `API Error: NNN <body>` text; prose alone yields nulls. */
export function apiErrorTextEvidence(message: string): { status: number | null; type: string | null; code: string | null } {
  const match = /API Error:\s*(\d{3})\b/.exec(message)
  if (!match) return { status: null, type: null, code: null }
  const body = bodyAfterStatus(message, match.index + match[0].length)
  return { status: Number(match[1]), ...structuredErrorFields(body) }
}

/** A failed assistant message's evidence: its class plus what its text states. */
export function assistantFailureEvidence(errorClass: unknown, message: string): AgentErrorEvidence {
  return { errorClass: text(errorClass), ...apiErrorTextEvidence(message) }
}

/** A `system/api_retry` frame's evidence: `error_status` and `error`. */
export function retryFailureEvidence(frame: unknown): AgentErrorEvidence {
  const slice = isObject(frame) ? frame : {}
  return { status: typeof slice.error_status === 'number' ? slice.error_status : null, errorClass: text(slice.error), type: null, code: null }
}

/** Turns whose evidence came from a failed assistant message: a later retry never replaces it. */
const finalEvidence = new WeakSet<object>()

/** A subagent's frame (a non-null parent_tool_use_id) describes its own request, not the turn's. */
const fromSubagent = (frame: Record<string, unknown>) => frame.parent_tool_use_id != null

/**
 * Keep a bound turn's evidence from a failed assistant frame. A successful
 * assistant frame is progress: it clears evidence a retry left, since the
 * retried request recovered. Subagent frames are ignored.
 */
export function noteAssistantEvidence(turn: { failureEvidence?: AgentErrorEvidence | null } | null, frame: Record<string, unknown>): void {
  if (!turn || fromSubagent(frame)) return
  if (!frame.error) {
    if (!finalEvidence.has(turn)) delete turn.failureEvidence
    return
  }
  const message = isObject(frame.message) ? frame.message : {}
  const content = Array.isArray(message.content) ? message.content : []
  const joined = content.map((block) => (isObject(block) && block.type === 'text' ? String(block.text ?? '') : '')).join('\n')
  turn.failureEvidence = assistantFailureEvidence(frame.error, joined)
  finalEvidence.add(turn)
}

/** Keep a bound turn's evidence from an api_retry frame unless a failed assistant message already stated one. */
export function noteRetryEvidence(turn: { failureEvidence?: AgentErrorEvidence | null } | null, frame: Record<string, unknown>): void {
  if (!turn || finalEvidence.has(turn) || fromSubagent(frame)) return
  turn.failureEvidence = retryFailureEvidence(frame)
}
