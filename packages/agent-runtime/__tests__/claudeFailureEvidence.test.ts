// @reads: packages/agent-runtime/__tests__/fixtures/**
// A failed Claude turn's structured evidence (relay-setup-flow F3, task
// 4.3): the error event and the turn result carry the HTTP status, the CLI's
// error class, and the body's structured type and code, read from the failed
// assistant message (`API Error: NNN <json>`) or the api_retry frame. Prose
// yields nothing. The limit events the same frames publish are unchanged:
// the limit predicate reads its own inputs.
import { afterEach, describe, expect, test } from 'bun:test'
import { createClaudeDriver } from '../src/claude/index.js'
import { apiErrorTextEvidence, assistantFailureEvidence, retryFailureEvidence, structuredErrorFields } from '../src/claude/failureEvidence.js'
import type { ClaudeAgentDriver, TurnResult } from '../src/contract.js'
import type { AgentEvent } from '../src/events.js'
import type { LimitEvent } from '../src/usage/types.js'
import { fakeClaudeHome } from './helpers/fakeClaudeHome.js'

const silent = () => {}
const logger = { debug: silent, info: silent, warn: silent, error: silent }
let driver: ClaudeAgentDriver | null = null
afterEach(async () => {
  await driver?.kill().catch(() => {})
  driver = null
})

function claude() {
  const seen = { events: [] as AgentEvent[], results: [] as TurnResult[], limits: [] as LimitEvent[] }
  const d = createClaudeDriver({
    launch: fakeClaudeHome().launch({}),
    logger,
    permissions: { mode: 'default', enabledTools: ['Read'], disallowedTools: [] },
    callbacks: { onEvent: (e) => seen.events.push(e), onTurnResult: (r) => seen.results.push(r), onLimitEvent: (e) => seen.limits.push(e) },
  })
  driver = d
  return { d, seen }
}

const script = (body: { frames: Array<Record<string, unknown>>; subtype?: string }) => `script ${JSON.stringify(body)}`
const failedAssistant = (error: string, text: string) => ({ type: 'assistant', uuid: crypto.randomUUID(), parent_tool_use_id: null, error, message: { id: `m-${crypto.randomUUID()}`, role: 'assistant', model: 'fake-model', content: [{ type: 'text', text }] } })
const retry = (status: number, error: string) => ({ type: 'system', subtype: 'api_retry', uuid: crypto.randomUUID(), attempt: 1, max_retries: 5, retry_delay_ms: 10, error_status: status, error })

describe('structured failure evidence (pure)', () => {
  const rows: Array<[string, string, ReturnType<typeof apiErrorTextEvidence>]> = [
    ['Anthropic shape', 'API Error: 403 {"type":"error","error":{"type":"permission_error","message":"no"}}', { status: 403, type: 'permission_error', code: null }],
    ['LiteLLM shape with code', 'API Error: 401 {"error":{"message":"m","type":"key_model_access_denied","param":null,"code":"401"}}', { status: 401, type: 'key_model_access_denied', code: '401' }],
    ['Bifrost top-level type', 'API Error: 403 {"type":"model_blocked","status_code":403,"error":{"message":"Model not allowed"}}', { status: 403, type: 'model_blocked', code: null }],
    ['details error_code', 'API Error: 429 {"type":"error","error":{"type":"rate_limit_error","details":{"error_code":"enforced_spend_limit_reached"}}}', { status: 429, type: 'rate_limit_error', code: 'enforced_spend_limit_reached' }],
    ['prose body', 'API Error: 403 Failed to authenticate. Check your key.', { status: 403, type: null, code: null }],
    ['malformed JSON', 'API Error: 500 {"error": {"type": "api_error"', { status: 500, type: null, code: null }],
    ['no status', 'Failed to authenticate {"error":{"type":"authentication_error"}}', { status: null, type: null, code: null }],
  ]
  for (const [name, text, expected] of rows) {
    test(`apiErrorTextEvidence: ${name}`, () => expect(apiErrorTextEvidence(text)).toEqual(expected))
  }

  test('the envelope type `error` is never a structured type', () => {
    expect(structuredErrorFields({ type: 'error', error: { message: 'x' } })).toEqual({ type: null, code: null })
  })

  test('assistant and retry evidence carry the class', () => {
    expect(assistantFailureEvidence('authentication_failed', 'API Error: 401 {"error":{"type":"authentication_error"}}')).toEqual({ status: 401, errorClass: 'authentication_failed', type: 'authentication_error', code: null })
    expect(retryFailureEvidence({ error_status: 529, error: 'overloaded' })).toEqual({ status: 529, errorClass: 'overloaded', type: null, code: null })
    expect(retryFailureEvidence({})).toEqual({ status: null, errorClass: null, type: null, code: null })
  })
})

describe('evidence on the error event through the public driver and the fake CLI', () => {
  test('a 403 with a documented body: the error event and the result carry status, class, and type; no limit event', async () => {
    const { d, seen } = claude()
    await d.start()
    const handle = await d.send(script({
      frames: [failedAssistant('authentication_failed', 'API Error: 403 {"type":"error","error":{"type":"key_model_access_denied","message":"no access"}}')],
      subtype: 'error_during_execution',
    }))
    const result = await handle.result
    const expected = { status: 403, errorClass: 'authentication_failed', type: 'key_model_access_denied', code: null }
    expect(result.error?.evidence).toEqual(expected)
    const error = seen.events.find((e) => e.type === 'error')
    expect(error).toMatchObject({ type: 'error', error: { category: 'provider', evidence: expected } })
    expect(seen.limits).toEqual([])
  })

  test('an api_retry 403 then a failed result: the retry evidence rides on the error event', async () => {
    const { d, seen } = claude()
    await d.start()
    const handle = await d.send(script({ frames: [retry(403, 'permission_error')], subtype: 'error_during_execution' }))
    await handle.result
    expect(seen.events.find((e) => e.type === 'error')).toMatchObject({ error: { evidence: { status: 403, errorClass: 'permission_error', type: null, code: null } } })
    expect(seen.limits).toEqual([])
  })

  test('a limit-shaped 403 keeps its limit event exactly as before, and its evidence rides along', async () => {
    const { d, seen } = claude()
    await d.start()
    const text = 'API Error: 403 {"type":"error","error":{"type":"rate_limit_error"}}'
    const handle = await d.send(script({ frames: [failedAssistant('rate_limit', text)], subtype: 'error_during_execution' }))
    await handle.result
    expect(seen.limits).toEqual([{ type: 'failure', kind: 'rate_limit', final: true, status: 403, message: text, resetsAt: null, window: null }])
    expect(seen.events.find((e) => e.type === 'error')).toMatchObject({ error: { evidence: { status: 403, errorClass: 'rate_limit', type: 'rate_limit_error' } } })
  })

  test('the failed assistant message wins over an earlier retry; a failure without frames has no evidence', async () => {
    const { d, seen } = claude()
    await d.start()
    const first = await d.send(script({ frames: [retry(529, 'overloaded'), failedAssistant('invalid_request', 'API Error: 400 {"error":{"type":"invalid_request_error"}}'), retry(503, 'x')], subtype: 'error_during_execution' }))
    expect((await first.result).error?.evidence).toEqual({ status: 400, errorClass: 'invalid_request', type: 'invalid_request_error', code: null })
    const second = await d.send(script({ frames: [], subtype: 'error_during_execution' }))
    const bare = await second.result
    expect(bare.error?.evidence).toBeUndefined()
    expect(seen.events.filter((e) => e.type === 'error')).toHaveLength(2)
  })
  test('a retry the request recovered from is not the turn\'s evidence; a subagent\'s failure is never the turn\'s', async () => {
    const { d, seen } = claude()
    await d.start()
    const reply = { type: 'assistant', uuid: crypto.randomUUID(), parent_tool_use_id: null, message: { id: 'm-ok', role: 'assistant', model: 'fake-model', content: [{ type: 'text', text: 'partial' }] } }
    const recovered = await d.send(script({ frames: [retry(529, 'overloaded'), reply], subtype: 'error_during_execution' }))
    expect((await recovered.result).error?.evidence).toBeUndefined()
    const sub = { ...failedAssistant('authentication_failed', 'API Error: 403 {"error":{"type":"permission_error"}}'), parent_tool_use_id: 'toolu_sub' }
    const subRetry = { ...retry(403, 'permission_error'), parent_tool_use_id: 'toolu_sub' }
    const subagent = await d.send(script({ frames: [subRetry, sub], subtype: 'error_during_execution' }))
    expect((await subagent.result).error?.evidence).toBeUndefined()
    expect(seen.events.filter((e) => e.type === 'error')).toHaveLength(2)
  })
})
