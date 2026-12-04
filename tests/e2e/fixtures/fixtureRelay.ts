// The fixture relay (fixture-relay FR1): a loopback Anthropic-compatible
// relay for tests/e2e/relay-setup.spec.ts. It serves the endpoints the relay
// flow touches — GET /v1/models and POST /v1/messages — with the outcomes a
// test scripts per request, and records every request's headers so the spec
// can assert the composed token and header bindings arrived. Sentinel values
// only: the relay holds no credentials itself, it answers what the spec's
// scripts tell it. The relay binds 127.0.0.1 on a spare port and refuses any
// other host (assertLoopback), so nothing it serves leaves the machine.
import http from 'node:http'
import type { AddressInfo, IncomingHttpHeaders } from 'node:net'

/** One request the relay saw, headers included. */
export interface RecordedRequest {
  url: string
  method: string
  headers: IncomingHttpHeaders
  body: string
}

/** The outcomes the relay flow needs (design FR1): a 200 message, a
 * scripted HTTP refusal with a body the classifier reads, or a raw JSON
 * answer. Every body is the test's own sentinel text. */
export type ScriptedOutcome =
  | { kind: 'ok'; body?: string }
  | { kind: 'refusal'; status: number; body: string }
  | { kind: 'models'; ids: readonly string[] }

export type RelayScript = (request: RecordedRequest) => ScriptedOutcome

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1'])

/** Refuse any host but loopback (A2): the relay never serves another
 * interface, however the caller spells the address. */
export function assertLoopback(host: string): void {
  const normalized = host.trim().toLowerCase()
  if (!LOOPBACK_HOSTS.has(normalized)) {
    throw new Error(`The fixture relay binds loopback only; ${JSON.stringify(host)} is refused.`)
  }
}

export interface FixtureRelay {
  /** The bound loopback port. */
  port: number
  /** `http://127.0.0.1:<port>` — the base URL a provider configures. */
  baseUrl: string
  /** Every request so far, in arrival order. */
  requests(): readonly RecordedRequest[]
  /** Requests to one path prefix, in arrival order. */
  requestsTo(prefix: string): readonly RecordedRequest[]
  close(): Promise<void>
}

/** The one SSE-independent message body a 200 carries; consumers here read
 * the status, not the stream, so JSON suffices for every scripted ok. */
function messageBody(model: string): string {
  return JSON.stringify({
    id: 'msg_fixture_relay', type: 'message', role: 'assistant', model,
    content: [{ type: 'text', text: 'ok' }],
    usage: { input_tokens: 1, output_tokens: 1 },
  })
}

/** Start the relay on 127.0.0.1 on a spare port (ephemeral, so the step
 * never contends with the fixture webServer's port). */
export async function startFixtureRelay(script: RelayScript, host = '127.0.0.1'): Promise<FixtureRelay> {
  assertLoopback(host)
  const recorded: RecordedRequest[] = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk: Buffer) => { body += chunk })
    req.on('end', () => {
      const request: RecordedRequest = { url: req.url ?? '', method: req.method ?? '', headers: req.headers, body }
      recorded.push(request)
      let outcome: ScriptedOutcome
      try {
        outcome = script(request)
      } catch (error) {
        res.writeHead(500, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }))
        return
      }
      if (outcome.kind === 'refusal') {
        res.writeHead(outcome.status, { 'content-type': 'application/json' })
        res.end(outcome.body)
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(outcome.kind === 'models'
        ? JSON.stringify({ data: outcome.ids.map(id => ({ id, type: 'model', display_name: id })), has_more: false })
        : (outcome.body ?? messageBody('relay-model')))
    })
  })
  await new Promise<void>(resolve => server.listen(0, host, resolve))
  const port = (server.address() as AddressInfo).port
  return {
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    requests: () => [...recorded],
    requestsTo: prefix => recorded.filter(request => request.url.startsWith(prefix)),
    close: () => new Promise(resolve => server.close(() => resolve())),
  }
}
