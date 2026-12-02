// Classifier table D9 (relay-setup-flow group 4): the rows verbatim, first
// match wins; the completeness model-based test runs an independent reading
// of the table as the reference over seeded evidence sequences (a timeout at
// the process-kill boundary, a cached list expiring mid-test, list evidence
// from a superseded credential generation); P4 runs every D9 row plus the
// limit-predicate table through the classifier in both contexts.
import { describe, expect, test } from 'bun:test'
import { assistantLimitFailure, retryLimitFailure } from '@motuslabs/agent-runtime/usage'
import {
  classifyConnection,
  D9_RULES,
  documentedEvidence,
  DOCUMENTED_EVIDENCE,
  limitOf,
  liveDiagnostic,
  matchingRule,
  type DiagnosticEvidence,
  type ListEvidence,
  type RequestOutcome,
  typeLabel,
} from '../chat/connectionDiagnostics'
import { propertyCases } from './helpers/propertyCases'

const GEN = 'gen-1'
const base = (extra: Partial<DiagnosticEvidence> = {}): DiagnosticEvidence => ({
  context: 'test', limit: null, outcome: { kind: 'ok' }, structured: null, list: null, generation: GEN, headerGaps: [], ...extra,
})
const http = (status: number, schemaValid = true): RequestOutcome => ({ kind: 'http', status, schemaValid, detail: '' })
const typed = (type: string) => ({ type, code: null })
const listOk: ListEvidence = { state: 'ok-with-id', generation: GEN }

describe('table D9 (first match wins)', () => {
  const rows: Array<[string, DiagnosticEvidence, string]> = [
    ['D9-0', base({ limit: limitOf({ status: 403, errorClass: 'rate_limit' }), outcome: http(403), structured: typed('key_model_access_denied') }), 'limit'],
    ['D9-0', base({ limit: limitOf({ status: 429, errorClass: null }), outcome: http(429) }), 'limit'],
    ['D9-0', base({ limit: limitOf({ status: 402, errorClass: null }), outcome: http(402) }), 'limit'],
    ['D9-1', base({ outcome: { kind: 'preflight-refusal', message: 'Provider Relay needs RELAY_TOKEN in the server environment.' } }), 'missing-credential'],
    ['D9-2', base({ outcome: { kind: 'ok' }, list: listOk }), 'success'],
    ['D9-3', base({ outcome: { kind: 'timeout', boundMs: 30_000 } }), 'timeout'],
    ['D9-4', base({ outcome: { kind: 'network', detail: 'transport error ECONNREFUSED' } }), 'network-failure'],
    ['D9-5', base({ outcome: http(404) }), 'model-catalog-failure'],
    ['D9-5', base({ outcome: http(400), structured: typed('not_found_error') }), 'model-catalog-failure'],
    ['D9-6', base({ outcome: http(401), structured: typed('authentication_error') }), 'gateway-auth-failure'],
    ['D9-6', base({ outcome: http(403), structured: typed('access_blocked') }), 'gateway-auth-failure'],
    ['D9-7', base({ outcome: http(403), structured: typed('key_model_access_denied') }), 'virtual-key-restriction'],
    ['D9-7', base({ outcome: http(403), structured: typed('model_blocked') }), 'virtual-key-restriction'],
    ['D9-8', base({ outcome: http(403, false), list: listOk }), 'auth-unknown'],
    ['D9-8', base({ outcome: http(401), structured: typed('some_unlisted_type') }), 'auth-unknown'],
    ['D9-9', base({ outcome: http(422), structured: typed('invalid_request_error') }), 'relay-error'],
    ['D9-10', base({ outcome: http(502, false) }), 'relay-error'],
    ['D9-10', base({ outcome: { kind: 'malformed', detail: 'non-JSON output' } }), 'relay-error'],
    ['D9-11', base({ outcome: { kind: 'header-refused', header: 'x-bf-vk' } }), 'header-config-error'],
    ['D9-12', base({ outcome: { kind: 'cancelled' } }), 'cancelled'],
  ]
  for (const [id, evidence, cls] of rows) {
    test(`${id}: ${evidence.outcome.kind}${evidence.outcome.kind === 'http' ? ` ${evidence.outcome.status}` : ''} -> ${cls}`, () => {
      expect(matchingRule(evidence)).toBe(id)
      expect<string>(classifyConnection(evidence).class).toBe(cls)
    })
  }

  test('I2 evidence names only allowlisted types: an unlisted relay type is never echoed', () => {
    const secretish = 'sk-relay-7f3a9c'
    for (const outcome of [http(401), http(403), http(404), http(422), http(400)]) {
      const result = classifyConnection(base({ outcome, structured: { type: secretish, code: secretish } }))
      expect(result.evidence).not.toContain(secretish)
      expect(result.notes.join(' ')).not.toContain(secretish)
    }
    expect(typeLabel('model_blocked')).toBe(' type model_blocked')
    expect(typeLabel(secretish)).toBe(' (an unlisted structured type)')
    expect(typeLabel(null)).toBe('')
  })

  // @covers: provider-setup › Failure classes are distinguished with their evidence › Prose is never evidence
  test('D9-8 prose "Failed to authenticate" with a served list reads auth-unknown; the list is a note only', () => {
    const live = liveDiagnostic({ status: 403, errorClass: 'authentication_failed', type: null, code: null }, 'API Error: 403 Failed to authenticate', { evidence: listOk, generation: GEN })
    expect(live?.class).toBe('auth-unknown')
    expect(live?.notes).toContain('model list: the relay served its model list with these credentials')
    expect(live?.evidence).not.toMatch(/proves/)
  })

  // @covers: provider-setup › Failure classes are distinguished with their evidence › A missing declared token refuses despite other credentials
  test('D9-1 the gate refusal wins before any request outcome, whatever header or login resolves', () => {
    const e = base({ outcome: { kind: 'preflight-refusal', message: 'Provider Relay needs RELAY_TOKEN in the server environment.' }, list: listOk, loginOnly: false })
    const result = classifyConnection(e)
    expect(result).toMatchObject({ class: 'missing-credential', evidence: 'Provider Relay needs RELAY_TOKEN in the server environment.' })
  })

  // @covers: provider-setup › Failure classes are distinguished with their evidence › A documented restriction type reads as restriction
  test('D9-7 a 403 with a documented virtual-key type shows that evidence', () => {
    const result = classifyConnection(base({ outcome: http(403), structured: typed('key_model_access_denied') }))
    expect(result.class).toBe('virtual-key-restriction')
    expect(result.evidence).toContain('key_model_access_denied')
  })

  // @covers: provider-setup › Failure classes are distinguished with their evidence › A schema-valid other 4xx reads as relay error
  test('D9-9 each schema-valid 400/405/409/422 reads relay-error with the response shape', () => {
    for (const status of [400, 405, 409, 422]) {
      const result = classifyConnection(base({ outcome: http(status), structured: typed('invalid_request_error') }))
      expect(result.class).toBe('relay-error')
      expect(result.evidence).toContain(`HTTP ${status}`)
    }
  })

  test('header gaps ride beside any class; the documented table has one class per type', () => {
    const result = classifyConnection(base({ outcome: http(403, false), headerGaps: [{ header: 'x-bf-vk', variable: 'RELAY_VK' }] }))
    expect(result.notes).toContain('header x-bf-vk: variable RELAY_VK is not set')
    for (const row of DOCUMENTED_EVIDENCE) expect(documentedEvidence(row.type)?.class).toBe(row.class)
    expect(documentedEvidence('Failed to authenticate')).toBeNull()
  })
})

/**
 * The reference: table D9 read independently of the rule list, as the class
 * a cell's axes determine (umbrella completeness claim).
 */
function referenceClass(e: DiagnosticEvidence): string {
  if (e.limit) return 'limit'
  const o = e.outcome
  if (o.kind === 'preflight-refusal') return 'missing-credential'
  if (o.kind === 'ok') return 'success'
  if (o.kind === 'timeout') return 'timeout'
  if (o.kind === 'network') return 'network-failure'
  if (o.kind === 'header-refused') return 'header-config-error'
  if (o.kind === 'cancelled') return 'cancelled'
  if (o.kind === 'malformed') return 'relay-error'
  const type = e.structured?.type ?? null
  if (o.status === 404 || type === 'not_found_error' || type === 'model_not_found') return 'model-catalog-failure'
  if (o.status === 401 || o.status === 403) {
    const documented = { authentication_error: 'g', permission_error: 'g', auth_error: 'g', expired_key: 'g', token_not_found_in_db: 'g', virtual_key_required: 'g', access_blocked: 'g' } as Record<string, string>
    const restriction = ['budget_exceeded', 'key_model_access_denied', 'team_model_access_denied', 'user_model_access_denied', 'customer_model_access_denied', 'org_model_access_denied', 'project_model_access_denied', 'agent_model_access_denied', 'model_blocked', 'provider_blocked']
    if (type !== null && documented[type]) return 'gateway-auth-failure'
    if (type !== null && restriction.includes(type)) return 'virtual-key-restriction'
    return 'auth-unknown'
  }
  return 'relay-error'
}

/** A seeded stream (mulberry32): a reduced run executes the first cases of the full run. */
function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const pick = <T,>(next: () => number, items: readonly T[]): T => items[Math.floor(next() * items.length)]!

const STATUSES = [200, 400, 401, 402, 403, 404, 405, 409, 413, 422, 429, 500, 502, 503, 529] as const
const CLASSES = [null, 'rate_limit', 'billing_error', 'overloaded', 'authentication_failed', 'invalid_request', 'server_error', 'unknown'] as const
const TYPES = [null, 'authentication_error', 'permission_error', 'key_model_access_denied', 'model_blocked', 'access_blocked', 'budget_exceeded', 'not_found_error', 'invalid_request_error', 'rate_limit_error', 'made_up_type'] as const
const LISTS: ReadonlyArray<ListEvidence['state'] | null> = [null, 'ok-with-id', 'ok-without-id', 'auth-failure', 'unavailable']

/** One seeded cell of the completeness axes. */
function cell(next: () => number): DiagnosticEvidence {
  const kind = pick(next, ['preflight', 'ok', 'timeout', 'network', 'http', 'malformed', 'header', 'cancelled'] as const)
  const status = pick(next, STATUSES)
  const errorClass = pick(next, CLASSES)
  const outcome: RequestOutcome = kind === 'preflight' ? { kind: 'preflight-refusal', message: 'Provider P needs P_TOKEN in the server environment.' }
    : kind === 'ok' ? { kind: 'ok' }
      : kind === 'timeout' ? { kind: 'timeout', boundMs: 30_000 }
        : kind === 'network' ? { kind: 'network', detail: 'transport error ENOTFOUND' }
          : kind === 'http' ? http(status, next() < 0.7)
            : kind === 'malformed' ? { kind: 'malformed', detail: 'non-JSON output' }
              : kind === 'header' ? { kind: 'header-refused', header: 'x-vk' } : { kind: 'cancelled' }
  const limit = kind === 'http' ? limitOf({ status, errorClass }) : null
  const type = pick(next, TYPES)
  const listState = pick(next, LISTS)
  // A superseded credential generation (a third of the lists) is never consulted.
  const listGeneration = next() < 0.33 ? 'gen-0' : GEN
  return base({
    context: next() < 0.5 ? 'live' : 'test',
    limit,
    outcome,
    structured: type ? { type, code: null } : null,
    list: listState ? { state: listState, generation: listGeneration } : null,
    headerGaps: next() < 0.2 ? [{ header: 'x-vk', variable: 'VK' }] : [],
    loginOnly: next() < 0.1,
  })
}

describe('D9 completeness (model-based)', () => {
  const CASES = 400
  test(`every seeded cell matches exactly the reference class (${CASES} cases)`, () => {
    const next = rng(0xd9)
    for (let i = 0; i < propertyCases(CASES); i++) {
      const e = cell(next)
      const result = classifyConnection(e)
      expect<{ i: number; cls: string }>({ i, cls: result.class }).toEqual({ i, cls: referenceClass(e) })
      // Exactly one rule claims the cell by first match, and the class is the same in both contexts.
      expect(D9_RULES.filter(r => r.matches(e)).length).toBeGreaterThanOrEqual(1)
      expect(classifyConnection({ ...e, context: e.context === 'live' ? 'test' : 'live' }).class).toBe(result.class)
      // List evidence never changes the class, and a superseded generation's list is never consulted.
      expect(classifyConnection({ ...e, list: null }).class).toBe(result.class)
      if (e.list && e.list.generation !== GEN) {
        for (const note of result.notes) expect(note).not.toMatch(/served its model list|refused the list|lacks the model ID/)
      }
    }
  })

  test('a timeout at the process-kill boundary stays timeout, whatever partial output raced the kill', () => {
    const partial = base({ outcome: { kind: 'timeout', boundMs: 30_000 }, structured: typed('authentication_error') })
    expect(classifyConnection(partial).class).toBe('timeout')
  })

  test('a cached list that expires mid-test is no longer evidence: the note says not consulted', () => {
    const before = classifyConnection(base({ outcome: http(403, false), list: listOk }))
    const after = classifyConnection(base({ outcome: http(403, false), list: null }))
    expect(before.class).toBe(after.class)
    expect(after.notes).toContain('model list: not consulted')
  })
})

// The limit-predicate table: the package's outputs, pinned literally (I3).
const LIMIT_TABLE: Array<[number | null, string | null, boolean]> = [
  [429, null, true], [429, 'invalid_request', true], [402, null, true], [402, 'authentication_failed', true],
  [403, 'rate_limit', true], [403, 'billing_error', true], [500, 'overloaded', true], [529, 'overloaded', true],
  [403, null, false], [401, 'authentication_failed', false], [400, 'invalid_request', false], [404, null, false], [500, 'server_error', false], [null, null, false],
]

describe('P4 — limits first, diagnostics disjoint, tests pure', () => {
  for (const [status, errorClass, isLimit] of LIMIT_TABLE) {
    test(`limit predicate ${status ?? '-'} ${errorClass ?? '-'} -> ${isLimit ? 'limit' : 'no limit'}`, () => {
      expect(limitOf({ status, errorClass }) !== null).toBe(isLimit)
    })
  }

  // @covers: profile-limit-handling › Connection failures are diagnostics, never limits › The limit table is unchanged
  test('the package predicate outputs are unchanged for the limit rows', () => {
    expect(assistantLimitFailure('rate_limit', 'API Error: 403 x', 'R', 'five_hour')).toEqual({ type: 'failure', kind: 'rate_limit', final: true, status: 403, message: 'API Error: 403 x', resetsAt: 'R', window: 'five_hour' })
    expect(assistantLimitFailure('invalid_request', 'API Error: 429', null, null)).toEqual({ type: 'failure', kind: 'invalid_request', final: true, status: 429, message: 'API Error: 429', resetsAt: null, window: null })
    expect(assistantLimitFailure('authentication_failed', 'API Error: 402', 'R', 'w')).toEqual({ type: 'failure', kind: 'authentication_failed', final: true, status: 402, message: 'API Error: 402', resetsAt: null, window: 'credit' })
    expect(assistantLimitFailure('authentication_failed', 'API Error: 403', null, null)).toBeNull()
    expect(retryLimitFailure({ error_status: 429 }, 'R', 'w')).toEqual({ type: 'failure', kind: 'unknown', final: false, status: 429, message: null, resetsAt: 'R', window: 'w' })
    expect(retryLimitFailure({ error_status: 403, error: 'permission_error' }, null, null)).toBeNull()
  })

  // @covers: profile-limit-handling › Connection failures are diagnostics, never limits › A relay 403 cools nothing
  test('a relay 403 without a limit class is a diagnostic in the live context', () => {
    expect(limitOf({ status: 403, errorClass: 'authentication_failed' })).toBeNull()
    expect(liveDiagnostic({ status: 403, errorClass: 'authentication_failed', type: null, code: null }, 'API Error: 403')?.class).toBe('auth-unknown')
  })

  // @covers: profile-limit-handling › Connection failures are diagnostics, never limits › A limit-shaped 403 cools as before
  // @covers: provider-setup › Failure classes are distinguished with their evidence › A limit-shaped 403 still cools
  test('a 403 with rate_limit is a limit: no live diagnostic applies', () => {
    expect(limitOf({ status: 403, errorClass: 'rate_limit' })).not.toBeNull()
    expect(liveDiagnostic({ status: 403, errorClass: 'rate_limit', type: 'key_model_access_denied', code: null }, 'API Error: 403')).toBeUndefined()
  })

  // @covers: provider-setup › Failure classes are distinguished with their evidence › Limits are untouched
  test('429 and 402 stay limits, never connection diagnostics', () => {
    for (const status of [429, 402]) {
      expect(limitOf({ status, errorClass: null })).not.toBeNull()
      expect(liveDiagnostic({ status, errorClass: null, type: 'authentication_error', code: null }, `API Error: ${status}`)).toBeUndefined()
      expect(classifyConnection(base({ limit: limitOf({ status, errorClass: null }), outcome: http(status) })).class).toBe('limit')
    }
  })

  const CASES = 200
  test(`seeded rows through the classifier in both contexts (${CASES} cases)`, () => {
    const next = rng(0x94)
    for (let i = 0; i < propertyCases(CASES); i++) {
      const status = pick(next, STATUSES)
      const errorClass = pick(next, CLASSES)
      const type = pick(next, TYPES)
      const limitShaped = status === 429 || status === 402 || (errorClass !== null && ['rate_limit', 'billing_error', 'overloaded'].includes(errorClass))
      const limit = limitOf({ status, errorClass })
      expect({ i, limit: limit !== null }).toEqual({ i, limit: limitShaped })
      for (const context of ['live', 'test'] as const) {
        const result = classifyConnection(base({ context, limit, outcome: http(status), structured: type ? { type, code: null } : null }))
        // Limits first and disjoint: a limit is never a diagnostic class, a diagnostic never a limit.
        expect(result.class === 'limit').toBe(limitShaped)
        if (limitShaped) expect(result.limit?.kind).toBe(limit!.kind)
      }
      const live = liveDiagnostic({ status, errorClass, type, code: null }, `API Error: ${status}`)
      expect(live === undefined).toBe(limitShaped)
    }
  })
})
