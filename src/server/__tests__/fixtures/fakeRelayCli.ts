#!/usr/bin/env bun
// A fake Claude CLI for the connection-test tests (relay-setup-flow SFW3):
// it records its argv, cwd, and selected environment to
// `<cwd>/.fake-cli-record.json`, starts a long-lived grandchild in its own
// process group (so a reap that misses the group leaves it alive), then makes
// one request to `${ANTHROPIC_BASE_URL}/v1/messages` with the token and bound
// headers the CLI would send, and prints stream-json frames shaped like the
// CLI's: a reply and a success result, or a failed assistant message
// (`API Error: NNN <body>`) with its error class and an error result. With
// `FAKE_CLI_PRELUDE=retry` it first prints a 429 retry frame and a subagent's
// failed message, both of which the final outcome must outrank. Its last
// stderr line echoes the token (its first, with `FAKE_CLI_STDERR_PAD`).
// `FAKE_CLI_SCRIPT` (JSON steps) replaces all of that after the record: raw
// stdout/stderr writes given as hex (so a write may split a UTF-8 character),
// pauses that make the next write a separate read, a helper that holds stderr
// open past the leader's exit, and a hang; the leader then exits 0.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const argv = process.argv.slice(2)
const env = process.env
const grandchild = spawn('sleep', ['300'], { stdio: 'ignore' })
const model = argv[argv.indexOf('--model') + 1] ?? null
fs.writeFileSync(path.join(process.cwd(), '.fake-cli-record.json'), JSON.stringify({
  argv,
  cwd: process.cwd(),
  pid: process.pid,
  grandchild: grandchild.pid,
  env: Object.fromEntries(Object.entries(env).filter(([name]) => name.startsWith('ANTHROPIC_') || name.startsWith('CLAUDE_') || name === 'HOME')),
}))

type Step = { out: string } | { err: string } | { sleep: number } | { helperHoldsStderr: true } | { hang: true }
if (env.FAKE_CLI_SCRIPT) {
  const write = (stream: NodeJS.WriteStream, hex: string) => new Promise<void>((resolve) => stream.write(Buffer.from(hex, 'hex'), () => resolve()))
  for (const step of JSON.parse(env.FAKE_CLI_SCRIPT) as Step[]) {
    if ('out' in step) await write(process.stdout, step.out)
    else if ('err' in step) await write(process.stderr, step.err)
    else if ('sleep' in step) await Bun.sleep(step.sleep)
    else if ('helperHoldsStderr' in step) spawn('sleep', ['30'], { stdio: ['ignore', 'ignore', 'inherit'] })
    else await new Promise(() => {})
  }
  process.exit(0)
}

// `FAKE_CLI_STDERR_PAD=<n>`: the token line comes first, before any frame
// (so the tail holds it when the result frame is read), followed by n padding
// characters, so a bounded tail's front cut lands inside the token.
if (env.FAKE_CLI_STDERR_PAD) process.stderr.write(`fake cli start; token was ${env.ANTHROPIC_AUTH_TOKEN ?? ''}\n${'.'.repeat(Number(env.FAKE_CLI_STDERR_PAD))}`)
const emit = (frame: Record<string, unknown>) => process.stdout.write(`${JSON.stringify(frame)}\n`)
const classOf = (status: number, body: string): string => {
  if (/rate_limit/.test(body) || status === 429) return 'rate_limit'
  if (status === 402) return 'billing_error'
  if (status === 401 || status === 403) return 'authentication_failed'
  if (status >= 500) return 'server_error'
  return 'invalid_request'
}

const headers: Record<string, string> = { 'content-type': 'application/json' }
if (env.ANTHROPIC_AUTH_TOKEN) headers.authorization = `Bearer ${env.ANTHROPIC_AUTH_TOKEN}`
for (const line of (env.ANTHROPIC_CUSTOM_HEADERS ?? '').split('\n')) {
  const colon = line.indexOf(':')
  if (colon > 0) headers[line.slice(0, colon).trim()] = line.slice(colon + 1).trim()
}
emit({ type: 'system', subtype: 'init', model, uuid: crypto.randomUUID() })
if (env.FAKE_CLI_PRELUDE === 'retry') {
  emit({ type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 10, retry_delay_ms: 10, error_status: 429, error: 'rate_limit', uuid: crypto.randomUUID() })
  emit({ type: 'assistant', parent_tool_use_id: 'toolu_sub', uuid: crypto.randomUUID(), error: 'authentication_failed', message: { id: 'sub', role: 'assistant', model, content: [{ type: 'text', text: 'API Error: 403 {"type":"error","error":{"type":"permission_error","message":"no"}}' }] } })
}
try {
  const response = await fetch(`${(env.ANTHROPIC_BASE_URL ?? '').replace(/\/+$/, '')}/v1/messages`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ model, max_tokens: 16, messages: [{ role: 'user', content: argv[argv.indexOf('-p') + 1] }] }),
  })
  const body = await response.text()
  const limit = response.headers.get('x-reset-epoch')
  if (limit) emit({ type: 'rate_limit_event', uuid: crypto.randomUUID(), rate_limit_info: { status: 'rejected', resetsAt: Number(limit), rateLimitType: 'five_hour' } })
  if (response.ok) {
    emit({ type: 'assistant', uuid: crypto.randomUUID(), message: { id: 'm1', role: 'assistant', model, content: [{ type: 'text', text: 'OK' }] } })
    emit({ type: 'result', subtype: 'success', is_error: false, result: 'OK', uuid: crypto.randomUUID() })
  } else {
    const text = `API Error: ${response.status} ${body}`
    emit({ type: 'assistant', uuid: crypto.randomUUID(), error: classOf(response.status, body), message: { id: 'm1', role: 'assistant', model, content: [{ type: 'text', text }] } })
    emit({ type: 'result', subtype: 'success', is_error: true, result: text, uuid: crypto.randomUUID() })
  }
} catch (error) {
  const text = `API Error: Connection error. ${error instanceof Error ? (error as { code?: string }).code ?? error.message : String(error)}`
  emit({ type: 'assistant', uuid: crypto.randomUUID(), error: 'unknown', message: { id: 'm1', role: 'assistant', model, content: [{ type: 'text', text }] } })
  emit({ type: 'result', subtype: 'success', is_error: true, result: text, uuid: crypto.randomUUID() })
}
if (!env.FAKE_CLI_STDERR_PAD) process.stderr.write(`fake cli done; token was ${env.ANTHROPIC_AUTH_TOKEN ?? ''}\n`)
