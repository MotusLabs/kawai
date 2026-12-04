// Failure classes (relay-setup-flow table D9; umbrella D9): one ordered rule
// list, first match wins, so every evidence combination maps to exactly one
// class. Rule 0 is the existing limit predicate, unchanged and supplied by the
// caller from the package's usage/limits.ts; a limit-shaped failure is never
// a diagnostic. Rule 1 is the production resolver's required-credential
// refusal. After that the request outcome decides, and only documented
// structured evidence (the pinned table below) names an auth
// class — prose is never evidence. A model-list result never upgrades a
// class: it rides as a note, and only when it belongs to the same credential
// generation as the request. The classifier is pure; its two callers differ
// in side effects only (live records limits as today, the test records
// nothing).
import { assistantLimitFailure, retryLimitFailure, type LimitFailure } from '@motuslabs/agent-runtime/usage'
import type { ConnectionDiagnostic, DiagnosticClass } from '../../shared/providerSetup'

// The documented structured-evidence table (relay-setup-flow A6, umbrella
// 10.2): per supported relay family, the structured `type` values the relay
// documents for a key refusal or a virtual-key scope/quota refusal. A 401/403
// whose structured type is in this table names its class (D9-6, D9-7);
// anything else — prose, an unlisted type, no body — is evidence of nothing
// and reads `auth-unknown`. Pinned 2026-12-02 from:
// - Anthropic: https://platform.claude.com/docs/en/api/errors (`error.type`;
//   401 authentication_error, 403 permission_error).
// - LiteLLM: `ProxyErrorTypes` in
//   https://raw.githubusercontent.com/BerriAI/litellm/main/litellm/proxy/_types.py
//   (main branch as fetched on the pin date; `error.type`).
// - Bifrost: https://docs.getbifrost.ai/features/governance/virtual-keys,
//   "Error Responses" (a top-level `type` beside `status_code`).
// Anthropic has no virtual keys, so its key-scope refusal (permission_error)
// reads as a key refusal. budget_exceeded is documented by LiteLLM and
// Bifrost alike as a key-scoped quota refusal. Status codes the families pair
// with a type are not consulted here: D9 applies these rows to 401/403 only.

export type RelayFamily = 'anthropic' | 'litellm' | 'bifrost'

export interface DocumentedEvidence {
  family: RelayFamily
  type: string
  class: Extract<DiagnosticClass, 'gateway-auth-failure' | 'virtual-key-restriction'>
}

export const DOCUMENTED_EVIDENCE: readonly DocumentedEvidence[] = [
  { family: 'anthropic', type: 'authentication_error', class: 'gateway-auth-failure' },
  { family: 'anthropic', type: 'permission_error', class: 'gateway-auth-failure' },
  { family: 'litellm', type: 'auth_error', class: 'gateway-auth-failure' },
  { family: 'litellm', type: 'expired_key', class: 'gateway-auth-failure' },
  { family: 'litellm', type: 'token_not_found_in_db', class: 'gateway-auth-failure' },
  { family: 'litellm', type: 'budget_exceeded', class: 'virtual-key-restriction' },
  { family: 'litellm', type: 'key_model_access_denied', class: 'virtual-key-restriction' },
  { family: 'litellm', type: 'team_model_access_denied', class: 'virtual-key-restriction' },
  { family: 'litellm', type: 'user_model_access_denied', class: 'virtual-key-restriction' },
  { family: 'litellm', type: 'customer_model_access_denied', class: 'virtual-key-restriction' },
  { family: 'litellm', type: 'org_model_access_denied', class: 'virtual-key-restriction' },
  { family: 'litellm', type: 'project_model_access_denied', class: 'virtual-key-restriction' },
  { family: 'litellm', type: 'agent_model_access_denied', class: 'virtual-key-restriction' },
  { family: 'bifrost', type: 'virtual_key_required', class: 'gateway-auth-failure' },
  { family: 'bifrost', type: 'access_blocked', class: 'gateway-auth-failure' },
  { family: 'bifrost', type: 'model_blocked', class: 'virtual-key-restriction' },
  { family: 'bifrost', type: 'provider_blocked', class: 'virtual-key-restriction' },
  { family: 'bifrost', type: 'budget_exceeded', class: 'virtual-key-restriction' },
]

const BY_TYPE = new Map<string, DocumentedEvidence>()
for (const row of DOCUMENTED_EVIDENCE) if (!BY_TYPE.has(row.type)) BY_TYPE.set(row.type, row)

/** The documented row for a structured type, or null: an unlisted type is evidence of nothing. */
export function documentedEvidence(type: string | null): DocumentedEvidence | null {
  return type === null ? null : BY_TYPE.get(type) ?? null
}

export type RequestOutcome =
  /** The resolver refused a required credential before anything ran (D9-1). */
  | { kind: 'preflight-refusal'; message: string }
  | { kind: 'ok' }
  | { kind: 'timeout'; boundMs: number }
  | { kind: 'network'; detail: string }
  /** An HTTP refusal; `schemaValid` when the body is a structured error response. */
  | { kind: 'http'; status: number; schemaValid: boolean; detail: string }
  /** A non-JSON or otherwise malformed answer without a usable status. */
  | { kind: 'malformed'; detail: string }
  /** Header composition refused a value (CR/LF/NUL); names the header only. */
  | { kind: 'header-refused'; header: string }
  | { kind: 'cancelled' }

/** The model-list outcome (D10) with the credential generation it was read under. */
export interface ListEvidence {
  state: 'ok-with-id' | 'ok-without-id' | 'auth-failure' | 'unavailable'
  generation: string
}

export interface DiagnosticEvidence {
  context: 'live' | 'test'
  /** The limit predicate's verdict on this failure (rule 0), or null. */
  limit: LimitFailure | null
  outcome: RequestOutcome
  /** The body's structured `type`/`code`, when one parsed. */
  structured: { type: string | null; code: string | null } | null
  list: ListEvidence | null
  /** The request's credential generation: list evidence from another is never consulted. */
  generation: string | null
  /** Bound header variables that resolved empty. */
  headerGaps: ReadonlyArray<{ header: string; variable: string }>
  /** A host-login profile: only the login could be exercised. */
  loginOnly?: boolean
}

/** Model-not-found structured types (D9-5): Anthropic's and LiteLLM's documented values. */
const MODEL_NOT_FOUND_TYPES: ReadonlySet<string> = new Set(['not_found_error', 'model_not_found'])
/** Schema-valid 4xx statuses the table names for `relay-error` (D9-9). */
const RELAY_4XX: ReadonlySet<number> = new Set([400, 405, 409, 422])

// Types the evidence text may name (I2): the documented table, the not-found
// types, and Anthropic's published error types. Anything else is relay text —
// an unlisted type is reported as such, never echoed.
const NAMEABLE_TYPES: ReadonlySet<string> = new Set([
  ...DOCUMENTED_EVIDENCE.map(row => row.type), ...MODEL_NOT_FOUND_TYPES,
  'invalid_request_error', 'request_too_large', 'rate_limit_error', 'api_error', 'overloaded_error', 'billing_error', 'timeout_error',
])

/** The evidence wording for a structured type: its name when allowlisted, else a neutral mark. */
export function typeLabel(type: string | null | undefined): string {
  if (type == null) return ''
  return NAMEABLE_TYPES.has(type) ? ` type ${type}` : ' (an unlisted structured type)'
}

interface Rule {
  id: string
  matches(e: DiagnosticEvidence): boolean
  classify(e: DiagnosticEvidence): { class: DiagnosticClass; evidence: string; notes?: string[] }
}

/** The list note beside a failure (never an upgrade), or null when the list is not this generation's. */
function listNote(e: DiagnosticEvidence): string | null {
  if (!e.list) return 'model list: not consulted'
  if (e.generation === null || e.list.generation !== e.generation) return 'model list: not consulted (it belongs to an earlier credential generation)'
  switch (e.list.state) {
    case 'ok-with-id':
    case 'ok-without-id':
      return 'model list: the relay served its model list with these credentials'
    case 'auth-failure':
      return 'model list: the relay refused the list request too'
    case 'unavailable':
      return 'model list: catalog unavailable'
  }
}

const status = (e: DiagnosticEvidence): number | null => (e.outcome.kind === 'http' ? e.outcome.status : null)
const isAuthStatus = (e: DiagnosticEvidence) => status(e) === 401 || status(e) === 403

/** Table D9, in order; first match wins. */
export const D9_RULES: readonly Rule[] = [
  {
    id: 'D9-0',
    matches: e => e.limit !== null,
    classify: e => ({ class: 'limit', evidence: `evidence: limit class ${e.limit!.kind}${e.limit!.status !== null ? ` (HTTP ${e.limit!.status})` : ''}` }),
  },
  {
    id: 'D9-1',
    matches: e => e.outcome.kind === 'preflight-refusal',
    classify: e => ({ class: 'missing-credential', evidence: (e.outcome as { message: string }).message }),
  },
  {
    id: 'D9-2',
    matches: e => e.outcome.kind === 'ok',
    classify: e => {
      const notes: string[] = []
      const fresh = e.list !== null && e.generation !== null && e.list.generation === e.generation
      if (!fresh || e.list!.state === 'unavailable' || e.list!.state === 'auth-failure') notes.push('catalog unverifiable')
      else if (e.list!.state === 'ok-without-id') notes.push("the provider's list lacks the model ID")
      return { class: 'success', evidence: 'evidence: the model replied', notes }
    },
  },
  {
    id: 'D9-3',
    matches: e => e.outcome.kind === 'timeout',
    classify: e => ({ class: 'timeout', evidence: `evidence: no outcome within ${(e.outcome as { boundMs: number }).boundMs} ms` }),
  },
  {
    id: 'D9-4',
    matches: e => e.outcome.kind === 'network',
    classify: e => ({ class: 'network-failure', evidence: `evidence: ${(e.outcome as { detail: string }).detail}` }),
  },
  {
    id: 'D9-5',
    matches: e => status(e) === 404 || (e.outcome.kind === 'http' && e.structured?.type != null && MODEL_NOT_FOUND_TYPES.has(e.structured.type)),
    classify: e => ({ class: 'model-catalog-failure', evidence: `evidence: HTTP ${status(e)}${typeLabel(e.structured?.type)}`, notes: [listNote(e)!] }),
  },
  {
    id: 'D9-6',
    matches: e => isAuthStatus(e) && documentedEvidence(e.structured?.type ?? null)?.class === 'gateway-auth-failure',
    classify: e => ({ class: 'gateway-auth-failure', evidence: `evidence: HTTP ${status(e)} documented type ${e.structured!.type} (${documentedEvidence(e.structured!.type)!.family})` }),
  },
  {
    id: 'D9-7',
    matches: e => isAuthStatus(e) && documentedEvidence(e.structured?.type ?? null)?.class === 'virtual-key-restriction',
    classify: e => ({ class: 'virtual-key-restriction', evidence: `evidence: HTTP ${status(e)} documented type ${e.structured!.type} (${documentedEvidence(e.structured!.type)!.family})` }),
  },
  {
    id: 'D9-8',
    matches: e => isAuthStatus(e),
    classify: e => ({
      class: 'auth-unknown',
      evidence: `evidence: HTTP ${status(e)} without a documented structured type${e.structured?.type ? ` (${typeLabel(e.structured.type).trim()} is not in the documented table)` : ''}; the cause is unknown`,
      notes: [listNote(e)!],
    }),
  },
  {
    id: 'D9-9',
    matches: e => e.outcome.kind === 'http' && RELAY_4XX.has(e.outcome.status) && e.outcome.schemaValid,
    classify: e => ({ class: 'relay-error', evidence: `evidence: HTTP ${status(e)}${typeLabel(e.structured?.type)}` }),
  },
  {
    id: 'D9-10',
    matches: e => e.outcome.kind === 'http' || e.outcome.kind === 'malformed',
    classify: e => ({ class: 'relay-error', evidence: `evidence: ${e.outcome.kind === 'http' ? `HTTP ${e.outcome.status} ${e.outcome.detail}`.trim() : (e.outcome as { detail: string }).detail}` }),
  },
  {
    id: 'D9-11',
    matches: e => e.outcome.kind === 'header-refused',
    classify: e => ({ class: 'header-config-error', evidence: `evidence: header ${(e.outcome as { header: string }).header} has a value with a line break or NUL` }),
  },
  {
    id: 'D9-12',
    matches: e => e.outcome.kind === 'cancelled',
    classify: () => ({ class: 'cancelled', evidence: 'evidence: cancelled before an outcome' }),
  },
]

/** The first matching rule's id; every evidence value matches one (completeness). */
export function matchingRule(e: DiagnosticEvidence): string {
  const rule = D9_RULES.find(r => r.matches(e))
  if (!rule) throw new Error('D9 is total: no rule matched')
  return rule.id
}

/** Classify one failure or success: the class, its evidence, and notes (header gaps, login-only). */
export function classifyConnection(e: DiagnosticEvidence): ConnectionDiagnostic {
  const rule = D9_RULES.find(r => r.matches(e))
  if (!rule) throw new Error('D9 is total: no rule matched')
  const result = rule.classify(e)
  const notes = [...(result.notes ?? [])]
  for (const gap of e.headerGaps) notes.push(`header ${gap.header}: variable ${gap.variable} is not set`)
  if (e.loginOnly) notes.push('only the host login could be exercised')
  return {
    class: result.class,
    evidence: result.evidence,
    notes,
    ...(e.limit ? { limit: { kind: e.limit.kind, window: e.limit.window, resetsAt: e.limit.resetsAt } } : {}),
  }
}

/** A failure's status and class, as the runtime reported them. */
export interface FailureSignal {
  status: number | null
  errorClass: string | null
}

/**
 * Rule 0's verdict through the package predicate, unchanged: a failed
 * message's class and status (assistantLimitFailure), else the retry shape
 * (retryLimitFailure, which covers a classless 429 or 402). Read only — the
 * live path records limits through its own events, the test path nowhere.
 */
export function limitOf(signal: FailureSignal): LimitFailure | null {
  const text = signal.status !== null ? `API Error: ${signal.status}` : ''
  return assistantLimitFailure(signal.errorClass, text, null, null)
    ?? retryLimitFailure({ ...(signal.status !== null ? { error_status: signal.status } : {}), ...(signal.errorClass ? { error: signal.errorClass } : {}) }, null, null)
}

/** Transport failures a runtime reports without an HTTP status (D9-4); a request outcome, never auth evidence. */
export const NETWORK_FAILURE = /\b(ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|CERT_[A-Z_]+|certificate|socket hang up|fetch failed|Connection error|Unable to connect)\b/i

/** The request outcome a failure's status and text state. */
export function failureOutcome(signal: FailureSignal & { type: string | null }, text: string): RequestOutcome {
  if (signal.status !== null) return { kind: 'http', status: signal.status, schemaValid: signal.type !== null, detail: '' }
  const network = NETWORK_FAILURE.exec(text)
  if (network) return { kind: 'network', detail: `transport error ${network[1]}` }
  return { kind: 'malformed', detail: 'the runtime reported no HTTP status' }
}

/**
 * A live failed turn's diagnostic (task 4.4), or undefined: no structured
 * evidence, or a limit-shaped failure, which the existing limit handling owns
 * (only failures the predicate does not treat as limits carry a class).
 */
export function liveDiagnostic(
  evidence: (FailureSignal & { type: string | null; code: string | null }) | undefined,
  message: string,
  list: { evidence: ListEvidence | null; generation: string | null } = { evidence: null, generation: null },
): ConnectionDiagnostic | undefined {
  if (!evidence) return undefined
  if (limitOf(evidence) !== null) return undefined
  return classifyConnection({
    context: 'live',
    limit: null,
    outcome: failureOutcome(evidence, message),
    structured: evidence.type !== null || evidence.code !== null ? { type: evidence.type, code: evidence.code } : null,
    list: list.evidence,
    generation: list.generation,
    headerGaps: [],
  })
}
