// The fixture relay's loopback guarantee (fixture-relay A2, task 1.2): the
// helper refuses a non-loopback bind before opening any socket, so the e2e
// relay can never serve a non-loopback interface. The positive case binds
// 127.0.0.1 on an ephemeral port and closes it again. The second block takes
// the oracle to the generated stub CLI's executable boundary (fixture-relay
// F2, r3): the script the harness bakes a 127.0.0.1 pin into runs as a real
// child, and a composed base outside that pin is refused with zero requests
// anywhere, while the matching base delivers its sentinel bindings to the
// pinned listener alone.
import { rmSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, test } from 'bun:test'
import { assertLoopback, startFixtureRelay, stubClaudeCliSource } from '../../tests/e2e/fixtures/fixtureRelay'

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

// The stub CLI's executable boundary (fixture-relay F2): the pin guard lives
// in the generated script, past every in-process assertion, so the oracle
// runs the script the harness writes — a real child with a sentinel-only
// composed environment — against two disposable loopback listeners.
describe('the generated stub CLI pin guard', () => {
  /** The composed child environment: credential sentinels and a base URL,
   * nothing else a provider launch would not carry. */
  function stubEnv(base: string): Record<string, string> {
    return {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? '',
      TMPDIR: process.env.TMPDIR ?? '/tmp',
      ANTHROPIC_BASE_URL: base,
      ANTHROPIC_AUTH_TOKEN: 'stub-token-sentinel',
      ANTHROPIC_CUSTOM_HEADERS: 'x-bf-vk: stub-vk-sentinel',
      ANTHROPIC_MODEL: 'stub-model-sentinel',
    }
  }

  /** Bake the pin into the stub at write time (the same channel the spec
   * uses: relayHandle.baseUrl) and run it once as a child. Async on purpose:
   * a spawnSync parent cannot answer the child's fetch, because the relay
   * lives in this blocked event loop. */
  async function runStub(pin: string, base: string, home: string) {
    const scriptPath = join(home, 'claude-stub')
    writeFileSync(scriptPath, stubClaudeCliSource(pin), { mode: 0o755 })
    const proc = Bun.spawn([process.execPath, scriptPath], {
      env: stubEnv(base), stdout: 'pipe', stderr: 'pipe',
    })
    const killer = setTimeout(() => proc.kill(), 15_000)
    const [stdout, exitCode] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
    clearTimeout(killer)
    return { exitCode, stdout }
  }

  function framesOf(stdout: string): Array<Record<string, unknown>> {
    return stdout.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line) as Record<string, unknown>)
  }

  function tempHome(): string {
    return mkdtempSync(join(tmpdir(), 'fr-stub-'))
  }

  test('a composed base outside the baked pin is refused with zero requests anywhere', async () => {
    const pinned = await startFixtureRelay(() => ({ kind: 'ok' }))
    const outside = await startFixtureRelay(() => ({ kind: 'ok' }))
    const home = tempHome()
    try {
      const run = await runStub(pinned.baseUrl, outside.baseUrl, home)
      expect(run.exitCode).toBe(0)
      const frames = framesOf(run.stdout.toString())
      const result = frames.at(-1)
      expect(result).toMatchObject({ type: 'result', subtype: 'error_during_execution', is_error: true })
      const errors = (result?.errors as string[] | undefined) ?? []
      expect(errors.join(' ')).toContain('refused: the composed base URL is not the pinned fixture relay origin (127.0.0.1 only)')
      // The refusal happens before any socket: neither listener saw a request,
      // so the sentinel bindings went nowhere.
      expect(pinned.requests()).toEqual([])
      expect(outside.requests()).toEqual([])
    } finally {
      await pinned.close()
      await outside.close()
      rmSync(home, { recursive: true, force: true })
    }
  })

  test('the composed base matching the pin succeeds and only the pinned listener receives the sentinels', async () => {
    const pinned = await startFixtureRelay(() => ({ kind: 'ok' }))
    const outside = await startFixtureRelay(() => ({ kind: 'ok' }))
    const home = tempHome()
    try {
      // A path under the pin still names its origin, the way a provider's
      // configured base composes.
      const run = await runStub(pinned.baseUrl, `${pinned.baseUrl}/v1`, home)
      expect(run.exitCode).toBe(0)
      const frames = framesOf(run.stdout.toString())
      expect(frames.at(-1)).toMatchObject({ type: 'result', subtype: 'success', is_error: false, result: 'OK' })
      // The composed base carries a /v1 path of its own, so the recorded URL
      // is /v1/v1/messages: assert on the whole receipt, not a path prefix.
      const sent = pinned.requests()
      expect(sent).toHaveLength(1)
      expect(sent[0]!.headers.authorization).toBe('Bearer stub-token-sentinel')
      expect(sent[0]!.headers['x-bf-vk']).toBe('stub-vk-sentinel')
      expect((JSON.parse(sent[0]!.body) as { model?: string }).model).toBe('stub-model-sentinel')
      expect(outside.requests()).toEqual([])
    } finally {
      await pinned.close()
      await outside.close()
      rmSync(home, { recursive: true, force: true })
    }
  })
})
