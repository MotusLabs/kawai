// relay-headers A5 (umbrella D12 obligation 1): the sentinel-only CLI fixture.
// Kawai's own spawn composition (claudeSpawnLaunch over the server's
// credentials built as bootstrap does — a disposable store and database, a
// user catalog binding x-bf-vk and a token to store-held sentinel variables,
// one launch-env store entry (W6) and one launch-env entry migrated from the
// legacy Settings map (W9)) drives the REAL Claude Code CLI through the Agent
// SDK against a loopback fake relay.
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
// The sentinels arrive in a seed file the driver deletes, never in its own
// environment, so only the composition can put them in the CLI's.
const DRIVER = `
import { readFileSync, unlinkSync } from 'node:fs'
const [repo, home, cwd, claude, dbPath, seedFile] = process.argv.slice(2)
const { initDatabase } = await import(repo + '/src/server/db.ts')
const { createServerCredentials, credentialManagerOptions } = await import(repo + '/src/server/chat/credentialComposition.ts')
const { CHAT_PROVIDER_ENV_KEY, migrateLegacyProviderEnv } = await import(repo + '/src/server/chat/credentialMigration.ts')
const { claudeSpawnLaunch } = await import(repo + '/src/server/chat/provider/claudeRuntimeLaunch.ts')
const { query } = await import(repo + '/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs')
const seed = JSON.parse(readFileSync(seedFile, 'utf8'))
unlinkSync(seedFile)
const db = initDatabase({ path: dbPath })
db.setAppSetting(CHAT_PROVIDER_ENV_KEY, JSON.stringify(seed.legacy))
const credentials = createServerCredentials({ db, seed: {}, homeDir: home })
await migrateLegacyProviderEnv({ db, store: credentials.store })
for (const [name, value] of Object.entries(seed.secret)) await credentials.store.set(name, value, 'secret-source')
for (const [name, value] of Object.entries(seed.launchEnv)) await credentials.store.set(name, value, 'launch-env')
console.log('STORE ' + JSON.stringify(credentials.store.list().entries.map(entry => [entry.name, entry.kind])))
const spawn = claudeSpawnLaunch({
  claudeProfileId: 'relay-m', ...credentialManagerOptions(credentials.composition),
  profileCatalogHome: home, retainedNamesDb: db, projectPath: cwd, claudeExecutablePath: claude, injected: false,
})
const settings = { env: spawn.settingsEnv ?? {} }
console.log('LAUNCH ' + JSON.stringify({ env: spawn.launch.childEnv, settings }))
const q = query({ prompt: 'dump the environment', options: {
  env: spawn.launch.childEnv, settings, model: spawn.model, cwd,
  pathToClaudeCodeExecutable: claude, permissionMode: 'bypassPermissions',
  allowDangerouslySkipPermissions: true, settingSources: [],
} })
for await (const message of q) {
  if (message.type === 'result') { console.log('RESULT ' + message.subtype); break }
}
`

test('the CLI process env and one Bash tool child hold the composed variables and the W6/W9 launch-env entries under their own names only; the settings layer holds no value', async () => {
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
  const W6 = `w6-sentinel-${run}`
  const W9 = `w9-sentinel-${run}`
  const own = [`RH_W6_ENTRY=${W6}`, `RH_W9_LEGACY=${W9}`]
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
    mkdirSync(join(home, '.kawai'), { recursive: true, mode: 0o700 })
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
    // The server environment: a private HOME and Claude config, the run
    // marker, and nothing inherited beyond PATH. Every sentinel reaches the
    // composition through the store: the token and header as secret-source
    // entries, W6 as a launch-env entry, W9 through the legacy migration.
    const serverEnv = {
      PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: cliHome, CLAUDE_CONFIG_DIR: join(root, 'claude-config'),
      RH_SENTINEL_RUN: run,
    }
    const seedFile = join(root, 'seed.json')
    writeFileSync(seedFile, JSON.stringify({
      legacy: { RH_W9_LEGACY: W9 },
      secret: { RH_RELAY_VK: VK, RH_RELAY_TOKEN: TOKEN },
      launchEnv: { RH_W6_ENTRY: W6 },
    }), { mode: 0o600 })
    const driverFile = join(root, 'driver.ts')
    writeFileSync(driverFile, DRIVER)
    const child = spawn('bun', [driverFile, process.cwd(), home, root, claude, join(root, 'kawai.db'), seedFile], { cwd: root, env: serverEnv, stdio: ['ignore', 'pipe', 'pipe'] })
    driverPid = child.pid ?? -1
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    const code = await new Promise<number | null>(resolve => child.on('exit', resolve))
    expect({ code, result: stdout.match(/^RESULT (.*)$/m)?.[1], stderr: code === 0 ? '' : stderr.slice(-2000) }).toEqual({ code: 0, result: 'success', stderr: '' })

    // The store holds the four entries by kind; W9 arrived by migration.
    const store = JSON.parse(stdout.match(/^STORE (.*)$/m)![1]!) as Array<[string, string]>
    expect(store.sort()).toEqual([['RH_RELAY_TOKEN', 'secret-source'], ['RH_RELAY_VK', 'secret-source'], ['RH_W6_ENTRY', 'launch-env'], ['RH_W9_LEGACY', 'launch-env']])
    // Kawai's launch: the token and header compose, W6/W9 deliver as
    // themselves, and the settings layer holds no sentinel.
    const launch = JSON.parse(stdout.match(/^LAUNCH (.*)$/m)![1]!) as { env: Record<string, string>; settings: { env: Record<string, string> } }
    expect(launch.env.ANTHROPIC_CUSTOM_HEADERS).toBe(`x-bf-vk: ${VK}`)
    expect(launch.env.ANTHROPIC_AUTH_TOKEN).toBe(TOKEN)
    expect({ w6: launch.env.RH_W6_ENTRY, w9: launch.env.RH_W9_LEGACY }).toEqual({ w6: W6, w9: W9 })
    expect(launch.settings.env).not.toHaveProperty('ANTHROPIC_CUSTOM_HEADERS')
    for (const sentinel of [VK, TOKEN, W6, W9]) expect({ sentinel, settings: JSON.stringify(launch.settings).includes(sentinel) }).toEqual({ sentinel, settings: false })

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
    // W6/W9: each launch-env value only under its own name.
    expect(cli.filter(entry => entry.includes(W6) || entry.includes(W9)).sort()).toEqual(own)
    for (const sentinel of [VK, TOKEN, W6, W9]) expect({ sentinel, argv: cliArgv.includes(sentinel) }).toEqual({ sentinel, argv: false })

    // One Bash tool child: the measured exposure boundary on this CLI.
    const bash = readFileSync(bashEnvFile, 'utf8').split('\n')
    expect(bash.filter(line => line.startsWith('RH_RELAY_VK=') || line.startsWith('RH_RELAY_TOKEN='))).toEqual([])
    const carriers = bash.filter(line => line.includes(VK) || line.includes(TOKEN)).map(line => line.split('=')[0]).sort()
    const launchEnv = bash.filter(line => line.includes(W6) || line.includes(W9)).sort()
    info.annotations.push({ type: 'bash-child', description: `credential values reach the Bash child under: ${carriers.join(', ') || 'none'}; launch-env entries: ${launchEnv.map(line => line.split('=')[0]).join(', ') || 'none'}` })
    // Only the composed variables may carry a value, and a launch-env value
    // only under its own name; which of them the CLI passes to its tools is
    // the recorded measurement, not a claim.
    for (const name of carriers) expect(['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_CUSTOM_HEADERS']).toContain(name)
    for (const line of launchEnv) expect(own).toContain(line)
  } finally {
    relay.close()
    rmSync(root, { recursive: true, force: true })
  }
})
