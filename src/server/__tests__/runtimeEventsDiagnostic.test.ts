// The live error projection (relay-setup-flow 4.4): chatDraftOf attaches the
// D9 class when the runtime's error event carries structured evidence that
// is not limit-shaped, redacts the message and the evidence with the
// spawn's snapshot, and leaves an event without evidence exactly as before.
import { describe, expect, test } from 'bun:test'
import type { AgentEvent } from '@motuslabs/agent-runtime'
import { chatDraftOf } from '../chat/provider/runtimeEvents'

const errorEvent = (message: string, evidence?: { status: number | null; errorClass: string | null; type: string | null; code: string | null }): AgentEvent =>
  ({ type: 'error', error: { category: 'provider', message, retryable: false, ...(evidence ? { evidence } : {}) } }) as unknown as AgentEvent

describe('chatDraftOf error projection', () => {
  test('a 403 with a documented restriction type carries virtual-key-restriction', () => {
    const draft = chatDraftOf(errorEvent('API Error: 403 {"error":{"type":"model_blocked"}}', { status: 403, errorClass: 'authentication_failed', type: 'model_blocked', code: null }))
    expect(draft).toMatchObject({ type: 'error', diagnostic: { class: 'virtual-key-restriction' } })
  })

  test('a prose-only 403 carries auth-unknown', () => {
    const draft = chatDraftOf(errorEvent('API Error: 403 Failed to authenticate', { status: 403, errorClass: 'authentication_failed', type: null, code: null }))
    expect(draft).toMatchObject({ diagnostic: { class: 'auth-unknown' } })
  })

  test('a limit-shaped failure carries no class (the limit path owns it); no evidence is the old row', () => {
    expect(chatDraftOf(errorEvent('API Error: 429', { status: 429, errorClass: 'rate_limit', type: 'rate_limit_error', code: null }))).toEqual({ type: 'error', message: 'API Error: 429' })
    expect(chatDraftOf(errorEvent('boom'))).toEqual({ type: 'error', message: 'boom' })
  })

  test('the spawn context redacts the message and the evidence; the list note rides along', () => {
    const secret = 'tok-live-5521'
    const draft = chatDraftOf(errorEvent(`API Error: 401 bad key ${secret}`, { status: 401, errorClass: 'authentication_failed', type: null, code: null }), {
      redact: (text) => text.split(secret).join('[redacted]'),
      list: () => ({ evidence: { state: 'ok-with-id', generation: 'g' }, generation: 'g' }),
    })
    expect(JSON.stringify(draft)).not.toContain(secret)
    expect(draft).toMatchObject({ message: 'API Error: 401 bad key [redacted]', diagnostic: { class: 'auth-unknown', notes: ['model list: the relay served its model list with these credentials'] } })
  })
})
