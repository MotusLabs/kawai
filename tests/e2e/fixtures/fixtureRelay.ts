// The fixture relay (fixture-relay FR1): a loopback Anthropic-compatible
// relay for tests/e2e/relay-setup.spec.ts. It serves the endpoints the relay
// flow touches — GET /v1/models and POST /v1/messages — with the outcomes a
// test scripts per request, and records every request's headers so the spec
// can assert the composed token and header bindings arrived. Sentinel values
// only: the relay holds no credentials itself, it answers what the spec's
// scripts tell it. The relay binds 127.0.0.1 on a spare port and refuses any
// other host (assertLoopback), so nothing it serves leaves the machine. The
// module also carries the stub Claude CLI the spec writes to KAWAI_CLAUDE_PATH
// (stubClaudeCliSource): loopback-only on its side too, so neither end of the
// fixture conversation can reach past 127.0.0.1.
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

/** The 127.0.0.1 origin a stub pin must name (the relay's bind, A2):
 * null for anything else. Applied when the harness bakes a pin and again
 * when the generated stub runs, so neither an invalid bake nor a runtime
 * surprise can widen the destination. */
function pinOrigin(raw: string): string | null {
  try {
    const url = new URL(raw.trim().replace(/\/+$/, ''))
    return /^https?:$/.test(url.protocol) && url.hostname.toLowerCase() === '127.0.0.1'
      ? url.origin
      : null
  } catch { return null }
}

/** The stub Claude Code CLI the spec writes to KAWAI_CLAUDE_PATH: it answers
 * --version (the manager's baseline probe) and, when invoked for a connection
 * test or a session probe, performs one request with its composed child
 * environment and reports the two stream-json frames — success or the failed
 * assistant message the CLI would report. Credential boundary (fixture-relay
 * I2/F2), mirroring the server fixture's probe: the composed headers leave
 * only for the exact `pin` origin the harness bakes into the script at write
 * time — a channel the child's composed environment and argv can neither set
 * nor replace — and any other base, loopback or not, is refused without any
 * request; the one request follows no redirect. The pin must name the relay's
 * literal 127.0.0.1 origin, port included; anything else refuses generation,
 * and the generated stub refuses again at run time. Sentinel values only;
 * nothing leaves the process beyond the pinned relay. */
export function stubClaudeCliSource(pin: string): string {
  const baked = pinOrigin(pin)
  if (!baked) {
    throw new Error(`The stub CLI's relay pin must be an http(s) 127.0.0.1 origin; ${JSON.stringify(pin)} is refused.`)
  }
  return `#!/usr/bin/env bun
if (process.argv.includes('--version')) { console.log('2.1.330 (Claude Code)'); process.exit(0) }
const env = process.env
const headers: Record<string, string> = { 'content-type': 'application/json' }
if (env.ANTHROPIC_AUTH_TOKEN) headers.authorization = \`Bearer \${env.ANTHROPIC_AUTH_TOKEN}\`
else if (env.ANTHROPIC_API_KEY) headers['x-api-key'] = env.ANTHROPIC_API_KEY
for (const line of (env.ANTHROPIC_CUSTOM_HEADERS ?? '').split('\\n')) {
  const colon = line.indexOf(':')
  if (colon > 0) headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim()
}
console.log(JSON.stringify({ type: 'system', subtype: 'init', cwd: process.cwd(), model: env.ANTHROPIC_MODEL ?? 'stub' }))
const base = (env.ANTHROPIC_BASE_URL ?? '').trim().replace(/\\/+$/, '')
// The model the way a real CLI resolves it: the --model argv first, then the environment.
const modelArg = process.argv.find(argument => argument.startsWith('--model='))
const modelIndex = process.argv.indexOf('--model')
const model = (modelArg ? modelArg.slice('--model='.length) : modelIndex >= 0 ? process.argv[modelIndex + 1] : undefined) ?? env.ANTHROPIC_MODEL ?? 'stub'
// The relay pin the fixture harness baked into this stub at write time
// (fixture-relay F2): neither this child's composed environment nor its
// argv can set or replace it. Validated once more here; anything but the
// relay's 127.0.0.1 origin refuses without a request.
const PIN = '${baked}'
let allowedOrigin: string | null = null
try {
  const pin = new URL(PIN)
  if ((pin.protocol === 'http:' || pin.protocol === 'https:') && pin.hostname === '127.0.0.1') allowedOrigin = pin.origin
} catch { /* not a URL */ }
let target: string | null = null
try {
  const url = new URL(\`\${base}/v1/messages\`)
  if ((url.protocol === 'http:' || url.protocol === 'https:') && url.hostname === '127.0.0.1' && allowedOrigin !== null && url.origin === allowedOrigin) target = url.toString()
} catch { /* not a URL */ }
let status = 502
let body = ''
if (target) {
  try {
    const response = await fetch(target, {
      method: 'POST', headers, redirect: 'error',
      body: JSON.stringify({ model, max_tokens: 16, messages: [{ role: 'user', content: 'Reply with the single word OK' }] }),
    })
    status = response.status
    body = await response.text()
  } catch (cause) { body = cause instanceof Error ? cause.message : String(cause) }
} else {
  body = allowedOrigin === null
    ? 'refused: the baked relay pin is not a 127.0.0.1 origin, so the stub CLI sends no credentials'
    : 'refused: the composed base URL is not the pinned fixture relay origin (127.0.0.1 only)'
}
if (status >= 200 && status < 300) {
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'OK', total_cost_usd: 0, num_turns: 1, usage: { input_tokens: 1, output_tokens: 1 } }))
} else {
  const text = \`API Error: \${status} \${body}\`
  console.log(JSON.stringify({ type: 'assistant', message: { id: 'msg_stub', role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text }] }, error: 'api_error' }))
  console.log(JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: [text], total_cost_usd: 0, num_turns: 1, usage: { input_tokens: 1, output_tokens: 1 } }))
}
`
}
