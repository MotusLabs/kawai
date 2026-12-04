// A live failed turn's class on the transcript error row (relay-setup-flow
// SFW4, task 4.4): the production Claude adapter (claudeRuntime.ts) over the
// real package driver and settlement, fed CLI-shaped frames by the fake
// query. The 403 with a documented restriction type reaches the error row as
// virtual-key-restriction and records no limit event; a prose-only 403 reads
// auth-unknown; a limit-shaped 403 keeps its limit event and carries no
// class; the spawn's credential snapshot redacts the row. Mutants it kills:
// the diagnostic computed after emission, or dropped by the projection.
import { afterEach, describe, expect, test } from 'bun:test'
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import type { ChatLimitSignal } from '../chat/limitSignals'
import { WITHHELD } from '../chat/connectionRedactor'
import { cleanupHarnesses, createHarness, flush, result } from './fixtures/chatDriverHarness'

afterEach(cleanupHarnesses)

const SECRET = 'tok-live-relay-6604'

const failedAssistant = (error: string, text: string): SDKMessage => ({
  type: 'assistant',
  uuid: crypto.randomUUID(),
  parent_tool_use_id: null,
  session_id: 'sdk-1',
  error,
  message: { id: `m-${crypto.randomUUID()}`, model: 'relay-model', role: 'assistant', content: [{ type: 'text', text }], usage: { input_tokens: 0, output_tokens: 0 } },
}) as unknown as SDKMessage

async function failedTurn(frames: SDKMessage[], env: Record<string, string> = { ANTHROPIC_AUTH_TOKEN: SECRET }, resultErrors?: string[]) {
  const limits: ChatLimitSignal[] = []
  const harness = createHarness({
    onLimitEvent: (signal: ChatLimitSignal) => limits.push(signal),
    getProviderEnvSnapshot: () => ({ env, storeSourced: new Set(Object.keys(env)) }),
  } as never)
  harness.driver.send('go')
  await harness.nextWrite()
  const fake = harness.fakes[0]!
  for (const frame of frames) fake.push(frame)
  fake.push(result('error_during_execution', { is_error: true, ...(resultErrors ? { errors: resultErrors } : {}) }))
  await flush()
  const errors = harness.events.filter(e => e.type === 'error')
  return { errors, limits }
}

describe('SFW4 live failed turns carry the class on the error row', () => {
  // @covers: provider-setup › Live failures classify like tested ones › A documented restriction shows its class live
  // @covers: profile-limit-handling › Connection failures are diagnostics, never limits › A relay 403 cools nothing
  test('a 403 with a documented restriction type: virtual-key-restriction on the row, no limit event', async () => {
    const { errors, limits } = await failedTurn([failedAssistant('authentication_failed', 'API Error: 403 {"type":"error","error":{"type":"model_blocked","message":"blocked"}}')])
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({ type: 'error', diagnostic: { class: 'virtual-key-restriction' } })
    expect(limits).toEqual([])
  })

  // @covers: provider-setup › Live failures classify like tested ones › A prose-only 403 shows the unknown live
  test('a prose-only 403 reads auth-unknown; the credential value in the text is redacted', async () => {
    const { errors, limits } = await failedTurn([failedAssistant('authentication_failed', `API Error: 403 Failed to authenticate with ${SECRET}`)])
    expect(errors[0]).toMatchObject({ diagnostic: { class: 'auth-unknown' } })
    expect(JSON.stringify(errors)).not.toContain(SECRET)
    expect(limits).toEqual([])
  })

  test('a short credential value (1-3 characters) in the failure text withholds the row\'s message whole', async () => {
    for (const value of ['Zq', 'k', 'p7w']) {
      const text = `API Error: 403 Failed to authenticate with vk ${value}`
      const { errors } = await failedTurn([failedAssistant('authentication_failed', text)], { ANTHROPIC_AUTH_TOKEN: SECRET, RELAY_VK: value }, [text])
      expect(errors).toHaveLength(1)
      const row = errors[0] as unknown as { message: string; diagnostic: { class: string } }
      expect({ value, cls: row.diagnostic.class, message: row.message }).toEqual({ value, cls: 'auth-unknown', message: WITHHELD })
    }
  })

  test('a limit-shaped 403 keeps its limit event and carries no class', async () => {
    const { errors, limits } = await failedTurn([failedAssistant('rate_limit', 'API Error: 403 {"type":"error","error":{"type":"rate_limit_error"}}')])
    expect(limits.length).toBeGreaterThan(0)
    for (const error of errors) expect(error).not.toHaveProperty('diagnostic')
  })
})
