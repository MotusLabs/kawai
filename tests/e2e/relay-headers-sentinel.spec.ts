// relay-headers A5 (umbrella D12 obligation 1): the sentinel-only CLI fixture.
// Kawai's own launch composition (resolveClaudeProfile over a disposable
// user catalog binding x-bf-vk and a token to sentinel variables) drives the
// REAL Claude Code CLI through the Agent SDK against a loopback fake relay.
// The relay scripts one Bash tool call that dumps the tool child's env, and
// records what the CLI process env and argv hold while it runs. Sentinel
// values only; nothing leaves 127.0.0.1. Fixture-gated so
// scripts/e2e-fixture-specs.ts lists it for CI's fixture step; where no
// `claude` executable is installed (CI today) the test records the gap and
// skips at runtime, and the docs claim mechanism parity only.
import { expect, test } from '@playwright/test'
import { spawn, spawnSync } from 'node:child_process'
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

test.skip(process.env.AGENTBOARD_CHAT_FIXTURE !== '1', 'Requires the development chat fixture step')

/** The real CLI: KAWAI_CLAUDE_PATH, else `claude` on PATH, as the server resolves it. */
function claudeExecutable(): string | null {
  const configured = (process.env.KAWAI_CLAUDE_PATH ?? '').trim()
  const candidates = configured ? [configured] : (process.env.PATH ?? '').split(delimiter).map(dir => join(dir, 'claude'))
  for (const file of candidates) {
    try {
      accessSync(file, constants.X_OK)
      return file
    } catch { /* next */ }
  }
  return null
}

type Block = { type: 'text'; text: string } | { type: 'tool_use'; id: string; name: string; input: unknown }

/** One streamed Messages API reply (the SSE frames the CLI parses). */
function stream(res: http.ServerResponse, content: Block[], stopReason: string): void {
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  send('message_start', { type: 'message_start', message: { id: 'msg_fixture', type: 'message', role: 'assistant', model: 'claude-opus-4', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } })
  content.forEach((block, index) => {
    if (block.type === 'text') {
      send('content_block_start', { type: 'content_block_start', index, content_block: { type: 'text', text: '' } })
      send('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'text_delta', text: block.text } })
    } else {
      send('content_block_start', { type: 'content_block_start', index, content_block: { ...block, input: {} } })
      send('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } })
    }
    send('content_block_stop', { type: 'content_block_stop', index })
  })
  send('message_delta', { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 1 } })
  send('message_stop', { type: 'message_stop' })
  res.end()
}

/** The bun-side driver: Kawai's composition, then one SDK query over the real CLI. */
const DRIVER = `
const [repo, home, cwd, claude] = process.argv.slice(2)
const { resolveClaudeProfile } = await import(repo + '/src/server/chat/ClaudeProfiles.ts')
const { query } = await import(repo + '/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs')
const launch = resolveClaudeProfile('relay-m', {}, { homeDir: home })
console.log('LAUNCH ' + JSON.stringify({ env: launch.env, settings: launch.settings }))
const q = query({ prompt: 'dump the environment', options: {
  env: launch.env, settings: launch.settings, model: launch.model, cwd,
  pathToClaudeCodeExecutable: claude, permissionMode: 'bypassPermissions',
  allowDangerouslySkipPermissions: true, settingSources: [],
} })
for await (const message of q) {
  if (message.type === 'result') { console.log('RESULT ' + message.subtype); break }
}
`

test('the CLI process env and one Bash tool child hold the composed variables only; the settings layer holds no value', async () => {
  const info = test.info()
  test.setTimeout(180_000)
  const claude = claudeExecutable()
  const procfs = existsSync('/proc/self/environ')
  if (!claude || !procfs) {
    info.annotations.push({ type: 'gap', description: `A5 not measured here: ${claude ? 'no /proc' : 'no claude executable on PATH or KAWAI_CLAUDE_PATH'}; the docs claim mechanism parity only.` })
    test.skip(true, 'The real Claude Code CLI is not available in this environment')
    return
  }
  const version = spawnSync(claude, ['--version'], { encoding: 'utf8' }).stdout.trim()
  info.annotations.push({ type: 'cli', description: version })

  const root = mkdtempSync(join(tmpdir(), 'kawai-relay-sentinel-'))
  const run = `rh-sentinel-${process.pid}-${Date.now()}`
  const VK = `vk-sentinel-${run}`
  const TOKEN = `token-sentinel-${run}`
  const bashEnvFile = join(root, 'bash-env.txt')
  const requests: Array<{ url: string; vk: unknown; auth: unknown }> = []
  let cliEnv: string[] | null = null
  let cliArgv = ''
  let driverPid = -1
  // The CLI process: the one carrying this run's marker and `claude` in
  // argv, other than the bun driver that launches it.
  const snapshotCli = () => {
    if (cliEnv) return
    for (const pid of readdirSync('/proc').filter(entry => /^\d+$/.test(entry))) {
      if (Number(pid) === driverPid) continue
      try {
        const env = readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0')
        if (!env.includes(`RH_SENTINEL_RUN=${run}`)) continue
        const argv = readFileSync(`/proc/${pid}/cmdline`, 'utf8')
        if (!argv.includes('claude')) continue
        cliEnv = env
        cliArgv = argv
        return
      } catch { /* exited or not ours */ }
    }
  }
  const relay = http.createServer((req, res) => {
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      requests.push({ url: req.url ?? '', vk: req.headers['x-bf-vk'], auth: req.headers.authorization })
      snapshotCli()
      if (!req.url?.startsWith('/v1/messages') || req.url.includes('count_tokens')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ input_tokens: 1 }))
        return
      }
      const json = JSON.parse(body || '{}') as { messages?: unknown; tools?: Array<{ name?: string }> }
      if (JSON.stringify(json.messages ?? []).includes('tool_result')) return stream(res, [{ type: 'text', text: 'done' }], 'end_turn')
      if ((json.tools ?? []).some(tool => tool.name === 'Bash')) {
        return stream(res, [{ type: 'tool_use', id: 'toolu_fixture', name: 'Bash', input: { command: `env > ${bashEnvFile}`, description: 'Dump the environment' } }], 'tool_use')
      }
      return stream(res, [{ type: 'text', text: 'ok' }], 'end_turn')
    })
  })
  await new Promise<void>(resolve => relay.listen(0, '127.0.0.1', () => resolve()))
  try {
    const port = (relay.address() as AddressInfo).port
    const home = join(root, 'home')
    mkdirSync(join(home, '.kawai'), { recursive: true })
    writeFileSync(join(home, '.kawai', 'profiles.json'), '{}')
    writeFileSync(join(home, '.kawai', 'providers.json'), JSON.stringify({
      relay: {
        label: 'Fixture relay', authTokenEnv: 'RH_RELAY_TOKEN', headers: { 'x-bf-vk': 'RH_RELAY_VK' },
        env: { ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}` },
        models: { 'relay-m': { model: 'opus' } },
      },
    }))
    const cliHome = join(root, 'cli-home')
    mkdirSync(cliHome)
    // The server environment the composition reads: sentinels, a private
    // HOME and Claude config, and nothing inherited beyond PATH.
    const serverEnv = {
      PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: cliHome, CLAUDE_CONFIG_DIR: join(root, 'claude-config'),
      RH_RELAY_VK: VK, RH_RELAY_TOKEN: TOKEN, RH_SENTINEL_RUN: run,
    }
    const driverFile = join(root, 'driver.ts')
    writeFileSync(driverFile, DRIVER)
    const child = spawn('bun', [driverFile, process.cwd(), home, root, claude], { cwd: root, env: serverEnv, stdio: ['ignore', 'pipe', 'pipe'] })
    driverPid = child.pid ?? -1
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    const code = await new Promise<number | null>(resolve => child.on('exit', resolve))
    expect({ code, result: stdout.match(/^RESULT (.*)$/m)?.[1], stderr: code === 0 ? '' : stderr.slice(-2000) }).toEqual({ code: 0, result: 'success', stderr: '' })

    // Kawai's launch: the token and header compose; the settings layer holds neither.
    const launch = JSON.parse(stdout.match(/^LAUNCH (.*)$/m)![1]!) as { env: Record<string, string>; settings: { env: Record<string, string> } }
    expect(launch.env.ANTHROPIC_CUSTOM_HEADERS).toBe(`x-bf-vk: ${VK}`)
    expect(launch.env.ANTHROPIC_AUTH_TOKEN).toBe(TOKEN)
    expect(launch.settings.env).not.toHaveProperty('ANTHROPIC_CUSTOM_HEADERS')
    expect(JSON.stringify(launch.settings)).not.toContain(VK)
    expect(JSON.stringify(launch.settings)).not.toContain(TOKEN)

    // The wire: the relay received the header and the bearer token.
    const messages = requests.filter(request => request.url.startsWith('/v1/messages'))
    expect(messages.length).toBeGreaterThanOrEqual(2)
    for (const request of messages) expect({ vk: request.vk, auth: request.auth }).toEqual({ vk: VK, auth: `Bearer ${TOKEN}` })

    // The CLI process: withheld names absent; the values only in the two
    // composed variables; argv (where the flag settings travel) holds neither.
    expect(cliEnv).not.toBeNull()
    const cli = cliEnv ?? []
    expect(cli.filter(entry => entry.startsWith('RH_RELAY_VK=') || entry.startsWith('RH_RELAY_TOKEN='))).toEqual([])
    expect(cli.filter(entry => entry.includes(VK) || entry.includes(TOKEN)).map(entry => entry.split('=')[0]).sort()).toEqual(['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_CUSTOM_HEADERS'])
    expect(cliArgv.includes(VK) || cliArgv.includes(TOKEN)).toBe(false)

    // One Bash tool child: the measured exposure boundary on this CLI.
    const bash = readFileSync(bashEnvFile, 'utf8').split('\n')
    expect(bash.filter(line => line.startsWith('RH_RELAY_VK=') || line.startsWith('RH_RELAY_TOKEN='))).toEqual([])
    const carriers = bash.filter(line => line.includes(VK) || line.includes(TOKEN)).map(line => line.split('=')[0]).sort()
    info.annotations.push({ type: 'bash-child', description: `credential values reach the Bash child under: ${carriers.join(', ') || 'none'}` })
    // Only the composed variables may carry a value; which of them the CLI
    // passes to its tools is the recorded measurement, not a claim.
    for (const name of carriers) expect(['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_CUSTOM_HEADERS']).toContain(name)
  } finally {
    relay.close()
    rmSync(root, { recursive: true, force: true })
  }
})
