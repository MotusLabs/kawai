// The fixture relay's loopback guarantee (fixture-relay A2, task 1.2): the
// helper refuses a non-loopback bind before opening any socket, so the e2e
// relay can never serve a non-loopback interface. The positive case binds
// 127.0.0.1 on an ephemeral port and closes it again.
import { describe, expect, test } from 'bun:test'
import { assertLoopback, startFixtureRelay } from '../../tests/e2e/fixtures/fixtureRelay'

describe('the fixture relay bind rule', () => {
  test('a non-loopback host is refused without binding', () => {
    for (const host of ['0.0.0.0', 'example.com', '192.168.1.10', '[::]', ' 0.0.0.0 ']) {
      expect(() => assertLoopback(host)).toThrow(/loopback only/)
    }
    for (const host of ['127.0.0.1', 'localhost', '::1']) {
      expect(() => assertLoopback(host)).not.toThrow()
    }
  })

  test('startFixtureRelay refuses a non-loopback host and never listens', async () => {
    await expect(startFixtureRelay(() => ({ kind: 'ok' }), '0.0.0.0')).rejects.toThrow(/loopback only/)
  })

  test('loopback binds an ephemeral port, records headers, and closes', async () => {
    const relay = await startFixtureRelay(request =>
      request.url.startsWith('/v1/models')
        ? { kind: 'models', ids: ['relay-model-a'] }
        : { kind: 'ok' })
    try {
      expect(relay.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
      const listed = await fetch(`${relay.baseUrl}/v1/models`)
      expect(listed.status).toBe(200)
      await expect(listed.json()).resolves.toMatchObject({ has_more: false, data: [{ id: 'relay-model-a' }] })
      const sent = await fetch(`${relay.baseUrl}/v1/messages`, {
        method: 'POST',
        headers: { authorization: 'Bearer relay-token-sentinel', 'x-bf-vk': 'relay-vk-sentinel' },
        body: '{}',
      })
      expect(sent.status).toBe(200)
      const [models, messages] = [relay.requestsTo('/v1/models'), relay.requestsTo('/v1/messages')]
      expect(messages).toHaveLength(1)
      expect(messages[0]!.headers.authorization).toBe('Bearer relay-token-sentinel')
      expect(messages[0]!.headers['x-bf-vk']).toBe('relay-vk-sentinel')
      expect(models).toHaveLength(1)
    } finally {
      await relay.close()
    }
  })
})
