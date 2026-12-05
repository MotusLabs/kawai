// The fixture-relay integration e2e (fixture-relay 11.1, oracle rows FR-1…FR-7):
// one fresh disposable instance configures a relay through the setup editor,
// tests each model's connection, and creates sessions whose requests reach
// the loopback relay with the composed headers, with live 403s classified on
// the transcript error row and every diagnostic surface redacted.
//
// Runtime disclosure (FR-D1 b, journal note-16805a64): the session's request
// is carried by the development chat fixture with the launch environment the
// driver composed (claudeSpawnLaunch → options.env), so the rows prove
// composition to the HTTP edge, not the CLI's own request path; the
// connection test (FR-2) runs the real connection-test spawn path against a
// stub Claude CLI the spec writes into its disposable directory — likewise
// to the HTTP edge. The CLI's own path is covered only by
// relay-headers-sentinel.spec.ts where a real CLI installs.
//
// The spec starts its own server (disposable HOME, database, tmux root, and
// spare port — CI's fixture step serves the shared webServer on E2E_PORT to
// the other fixture specs): a save here replaces the shipped catalog at the
// user level, which must never leak into another spec's server. It runs only
// in CI's fixture step or the same setup in a disposable checkout, never
// `bun run test:e2e`, never live data, never a non-loopback host. One
// read-only touch is unavoidable: until a test fills Project Path, the
// dialog queries with the workspace root, and the server's project-layer
// walk reads /home/coder/.kawai/providers.json as an untrusted project
// layer and rejects it whole (names only, never a value; nothing is
// written; the session rows themselves use the disposable project).
import { expect, test, type Page } from '@playwright/test'
import { chmodSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startFixtureRelay } from './fixtures/fixtureRelay'
import { ServerProcess } from './fixtures/serverProcess'

test.skip(process.env.AGENTBOARD_CHAT_FIXTURE !== '1', 'Requires the development chat fixture step')

test.describe.configure({ mode: 'serial' })

// The production build registers a service worker with skipWaiting +
// clientsClaim (registerType 'autoUpdate'), and workbox-window reloads the
// page when a worker claims it — a few seconds after the first load in a
// fresh context, landing mid-dialog. These rows drive long dialog flows, so
// the spec blocks service workers entirely; the app serves and behaves
// without one.
test.use({ serviceWorkers: 'block' })

// The stub Claude Code CLI the connection test resolves through
// KAWAI_CLAUDE_PATH: it answers --version (the manager's baseline probe) and,
// when invoked for the test, performs one request with its composed child
// environment and reports the two stream-json frames — success or the failed
// assistant message the CLI would report. Sentinel values only; nothing
// leaves the process beyond the loopback relay.
const STUB_CLI = `#!/usr/bin/env bun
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
let status = 502
let body = ''
try {
  const response = await fetch(\`\${(env.ANTHROPIC_BASE_URL ?? '').replace(/\\/+$/, '')}/v1/messages\`, {
    method: 'POST', headers,
    body: JSON.stringify({ model: env.ANTHROPIC_MODEL ?? 'stub', max_tokens: 16, messages: [{ role: 'user', content: 'Reply with the single word OK' }] }),
  })
  status = response.status
  body = await response.text()
} catch (cause) { body = cause instanceof Error ? cause.message : String(cause) }
if (status >= 200 && status < 300) {
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'OK', total_cost_usd: 0, num_turns: 1, usage: { input_tokens: 1, output_tokens: 1 } }))
} else {
  const text = \`API Error: \${status} \${body}\`
  console.log(JSON.stringify({ type: 'assistant', message: { id: 'msg_stub', role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text }] }, error: 'api_error' }))
  console.log(JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: [text], total_cost_usd: 0, num_turns: 1, usage: { input_tokens: 1, output_tokens: 1 } }))
}
`

/** One free loopback port, closed again before the server binds it. */
function sparePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number }
      probe.close(() => resolve(port))
    })
  })
}

// The disposable instance and everything it needs; beforeAll builds it, the
// serial tests share it, afterAll tears both server and relay down.
const run = `rrs-${process.pid}-${Date.now()}`
const TOKEN = `token-sentinel-${run}`
const VK = `vk-sentinel-${run}`
const MODEL_A = `relay-model-a-${run}`
const MODEL_B = `relay-model-b-${run}`
const OK_REPLY = `relay-reply-${run}`
const TOKEN_VAR = 'E2E_RELAY_TOKEN'
const VK_VAR = 'E2E_RELAY_VK'
const PROVIDER_ID = 'e2e-relay'
const PROFILE_A = 'relay-a'
const PROFILE_B = 'relay-b'

const root = mkdtempSync(join(tmpdir(), 'kawai-relay-setup-'))
const home = join(root, 'home')
const project = join(root, 'project')
const stubPath = join(root, 'stub-claude')
const server = new ServerProcess()
let url = ''
let relayHandle: Awaited<ReturnType<typeof startFixtureRelay>> | null = null

/** Diagnostic texts the transcript carried, per error event (the live row
 * renders class and evidence; its payload also carries the notes). */
const seenDiagnostics: string[] = []
/** Client-side exceptions and the setup API's responses, for failure reports. */
const clientErrors: string[] = []
const apiResponses: string[] = []

function watchTranscript(page: Page): void {
  page.on('pageerror', error => { clientErrors.push(`pageerror: ${error}`) })
  page.on('console', message => { if (message.type() === 'error') clientErrors.push(`console: ${message.text()}`) })
  page.on('response', response => {
    const url = response.url()
    if (url.includes('/api/chat/catalog/providers') || url.includes('/api/chat/profiles')) apiResponses.push(`${response.status()} ${url}`)
    if (url.includes('/api/chat/profiles/test')) {
      void response.text().then(text => apiResponses.push(`test body: ${text.slice(0, 400)}`)).catch(() => { /* the body may be gone */ })
    }
  })
  page.on('websocket', socket => socket.on('framereceived', frame => {
    try {
      const message = JSON.parse(String(frame.payload)) as { type?: string; events?: Array<{ type?: string; diagnostic?: { class?: string; evidence?: string; notes?: string[] }; message?: string }> }
      if (message.type !== 'chat-events') return
      for (const event of message.events ?? []) {
        if (event.type === 'error' && event.diagnostic) {
          seenDiagnostics.push(JSON.stringify({ message: event.message ?? '', ...event.diagnostic }))
          continue
        }
        // Turn lifecycle frames, for failure reports: a stuck phase indicator
        // against a settled server is a delivery race, not a projection gap.
        if (event.type === 'turn_started' || event.type === 'turn_completed' || event.type === 'turn_interrupted' || event.type === 'status') {
          seenDiagnostics.push(`frame: ${JSON.stringify({ type: event.type, at: Date.now() })}`)
        }
      }
    } catch { /* non-JSON frame */ }
  }))
}

test.beforeAll(async () => {
  test.setTimeout(240_000)
  mkdirSync(join(home, '.kawai'), { recursive: true, mode: 0o700 })
  mkdirSync(project, { recursive: true })
  mkdirSync(join(root, 'tmux'), { recursive: true })
  writeFileSync(stubPath, STUB_CLI, { mode: 0o755 })
  chmodSync(stubPath, 0o755)
  // The relay scripts every outcome the rows read, keyed by the probe prompt:
  // a documented Bifrost restriction whose body echoes the header sentinel,
  // a prose-only refusal whose body names the token sentinel, and ok.
  relayHandle = await startFixtureRelay(request => {
    if (request.url.startsWith('/v1/models')) return { kind: 'models', ids: [MODEL_A] }
    if (request.body.includes('restrict-403')) {
      return { kind: 'refusal', status: 403, body: JSON.stringify({ type: 'error', error: { type: 'model_blocked', message: `virtual key ${VK} is not permitted for this model` } }) }
    }
    if (request.body.includes('prose-403')) {
      return { kind: 'refusal', status: 403, body: `the relay policy rejected token ${TOKEN} for this request` }
    }
    return { kind: 'ok', body: JSON.stringify({ id: 'msg_relay', type: 'message', role: 'assistant', model: 'relay-model', content: [{ type: 'text', text: OK_REPLY }], usage: { input_tokens: 1, output_tokens: 1 } }) }
  })
  const port = await sparePort()
  url = `http://127.0.0.1:${port}`
  test.info().annotations.push({ type: 'relay', description: relayHandle.baseUrl })
  server.spawn('bun', ['src/server/index.ts'], {
    cwd: process.cwd(),
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: home,
      NODE_ENV: 'development',
      AGENTBOARD_CHAT_FIXTURE: '1',
      PORT: String(port),
      HOSTNAME: '127.0.0.1',
      AGENTBOARD_STATIC_DIR: join(process.cwd(), 'dist/client'),
      AGENTBOARD_DB_PATH: join(root, 'agentboard.db'),
      LOG_FILE: join(root, 'server.log'),
      TMUX_TMPDIR: join(root, 'tmux'),
      TMUX: '',
      TMUX_SESSION: 'kawai-relay-setup',
      AGENTBOARD_TMUX_PID_FILE: join(root, 'tmux.pid'),
      CLAUDE_CONFIG_DIR: join(root, 'claude-config'),
      CODEX_HOME: join(root, 'codex'),
      PI_HOME: join(root, 'pi'),
      AGENTBOARD_REMOTE_HOSTS: '',
      KAWAI_CLAUDE_PATH: stubPath,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  // The server answers / itself once Bun.serve is up; a failed start keeps
  // the exit in view for the diagnostics below.
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url)
      if (response.ok) return
    } catch { /* not serving yet */ }
    if (!server.running) break
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  throw new Error(`the disposable server never became ready at ${url}; tail: ${server.diagnostics().slice(-1500)}`)
})

test.afterAll(async () => {
  await server.stop({ tmuxRoot: join(root, 'tmux') })
  await relayHandle?.close()
  if (test.info().status === 'failed' || test.info().status === 'timedOut') {
    // Keep the disposable instance's evidence beside the failure report: the
    // server log, the saved catalog, and the raw protocol frames with their
    // session rows (a delivery question needs both sides of the wire).
    try {
      mkdirSync('test-results/fr-artifacts', { recursive: true })
      copyFileSync(join(root, 'server.log'), 'test-results/fr-artifacts/server.log')
      copyFileSync(join(home, '.kawai', 'providers.json'), 'test-results/fr-artifacts/providers.json')
      cpSync(join(root, 'chat-wire'), 'test-results/fr-artifacts/chat-wire', { recursive: true })
      copyFileSync(join(root, 'agentboard.db'), 'test-results/fr-artifacts/agentboard.db')
    } catch { /* copy whatever exists */ }
  }
  rmSync(root, { recursive: true, force: true })
})

/** Open the New Session dialog on a fresh page, watching its transcript WS. */
async function openDialog(page: Page) {
  watchTranscript(page)
  await page.goto(url)
  await page.getByRole('button', { name: 'New session', exact: true }).first().click()
  const dialog = page.getByRole('dialog', { name: 'New Session' })
  await expect(dialog).toBeVisible()
  return dialog
}

/** Create a chat session on one of the relay provider's profiles. */
async function createChatSession(page: Page, profile: string, name: string) {
  const dialog = await openDialog(page)
  await dialog.getByLabel('Session kind').selectOption('chat')
  await dialog.getByLabel('Project Path').fill(project)
  await dialog.getByLabel('Profile').selectOption(profile)
  await dialog.getByLabel('Display Name').fill(name)
  await dialog.getByRole('button', { name: 'Create', exact: true }).click()
}

/** Reopen an existing session by its display name. */
async function openSession(page: Page, name: string) {
  watchTranscript(page)
  await page.goto(url)
  await page.getByText(name, { exact: true }).first().click()
}

async function send(page: Page, text: string) {
  await page.getByLabel('Message Claude').fill(text)
  await page.getByRole('button', { name: 'Send', exact: true }).click()
}

/** Surface the captured client state on a failure (the page snapshot does
 * not carry console errors or the setup API's responses). */
// eslint-disable-next-line no-empty-pattern -- Playwright's hook signature requires a destructuring pattern as the first argument; the fixtures object stays unused
test.afterEach(({}, testInfo) => {
  if (testInfo.status === 'failed' || testInfo.status === 'timedOut') {
    const description = `errors=${JSON.stringify(clientErrors.slice(-5))} api=${JSON.stringify(apiResponses.slice(-8))} frames=${JSON.stringify(seenDiagnostics.slice(-14))}`
    testInfo.annotations.push({ type: 'client', description })
    console.log(`[client] ${testInfo.title}: ${description}`)
  }
})

test('FR-1 configures the relay through the editor and confirms the replace-mode preview', async ({ page }) => {
  const dialog = await openDialog(page)
  await dialog.getByLabel('Session kind').selectOption('chat')
  await dialog.getByRole('button', { name: 'Add relay provider', exact: true }).click()
  const editor = dialog.getByTestId('provider-editor')
  await editor.getByLabel('Provider id').fill(PROVIDER_ID)
  await editor.getByLabel('Provider label').fill('E2E Relay')
  await editor.getByLabel('Base URL').fill(relayHandle!.baseUrl)
  await editor.getByLabel('Token variable').fill(TOKEN_VAR)
  await editor.getByLabel('Token value').fill(TOKEN)
  await editor.getByLabel('Header 1 name').fill('x-bf-vk')
  await editor.getByLabel('Header 1 variable').fill(VK_VAR)
  await editor.getByLabel('Header 1 value').fill(VK)
  await editor.getByLabel('Model 1 key').fill(PROFILE_A)
  await editor.getByLabel('Model 1 label').fill('Relay A')
  await editor.getByLabel('Model 1 id').fill(MODEL_A)
  await editor.getByRole('button', { name: 'Add model', exact: true }).click()
  await editor.getByLabel('Model 2 key').fill(PROFILE_B)
  await editor.getByLabel('Model 2 label').fill('Relay B')
  await editor.getByLabel('Model 2 id').fill(MODEL_B)
  await editor.getByRole('button', { name: 'Save provider', exact: true }).click()
  const preview = dialog.getByTestId('replace-preview')
  await expect(preview).toContainText('replaces the shipped catalog')
  await preview.getByRole('button', { name: 'Confirm and save', exact: true }).click()
  // The "Saved." status is a transient flash: the save immediately refreshes
  // the catalog, which unmounts and remounts the setup section. The durable
  // observable is the picker now offering the saved provider's profiles.
  const profile = dialog.getByLabel('Profile')
  await expect(profile.locator('option', { hasText: 'Relay A' })).toHaveCount(1)
  await expect(profile.locator('option', { hasText: 'Relay B' })).toHaveCount(1)
  // The user catalog holds the variable names only; the values went to the
  // owner-only credential store beside it.
  const catalog = readFileSync(join(home, '.kawai', 'providers.json'), 'utf8')
  expect(catalog).toContain(TOKEN_VAR)
  expect(catalog).toContain(VK_VAR)
  expect(catalog).not.toContain(TOKEN)
  expect(catalog).not.toContain(VK)
  const store = readFileSync(join(home, '.kawai', 'credentials.json'), 'utf8')
  expect(store).toContain(TOKEN)
  expect(store).toContain(VK)
})

// @covers: provider-setup › The connection test runs through the real launch path › Test exercises the resolved launch
test("FR-2 tests each model's connection, and the relay saw the composed token and header", async ({ page }) => {
  const dialog = await openDialog(page)
  await dialog.getByLabel('Session kind').selectOption('chat')
  await dialog.getByLabel('Project Path').fill(project)
  const profile = dialog.getByLabel('Profile')
  await expect(profile.locator('option', { hasText: 'Relay A' })).toHaveCount(1)
  await profile.selectOption(PROFILE_A)
  await dialog.getByRole('button', { name: 'Test connection', exact: true }).click()
  // The card waits for the server's full test budget: the spawn chain is two
  // cold bun processes plus the relay round-trip, well past a default expect.
  await expect(dialog.getByTestId('connection-test-card')).toContainText('Connected', { timeout: 35_000 })
  // relay-b: success beside the note that the provider's list lacks its ID.
  await profile.selectOption(PROFILE_B)
  await expect(dialog.getByTestId('connection-test-card')).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Test connection', exact: true }).click()
  await expect(dialog.getByTestId('connection-test-card')).toContainText('Connected', { timeout: 35_000 })
  await expect(dialog.getByTestId('connection-test-card')).toContainText('lacks the model ID')
  // The stub CLI ran on the composed launch environment, so the relay saw
  // both bindings on every test request; the models requests prove the same
  // composition server-side.
  const sent = relayHandle!.requestsTo('/v1/messages').filter(request => request.headers['x-bf-vk'] === VK)
  expect(sent.length).toBeGreaterThanOrEqual(2)
  for (const request of sent) {
    expect(request.headers.authorization).toBe(`Bearer ${TOKEN}`)
  }
  const listed = relayHandle!.requestsTo('/v1/models')
  expect(listed.length).toBeGreaterThanOrEqual(1)
  expect(listed[0]!.headers['x-bf-vk']).toBe(VK)
})

// @covers: provider-setup › Relay setup configures a provider in one flow › One-flow setup
// @covers: claude-session-profiles › Bound headers compose into the launch environment › Header binds a virtual key
test('FR-3 creates a session on the provider and the relay saw the composed request', async ({ page }) => {
  await createChatSession(page, PROFILE_A, 'Relay session A')
  await expect(page.getByTestId('chat-profile')).toHaveText('E2E Relay · Relay A')
  await send(page, 'relay-runtime-probe ok')
  await expect(page.getByTestId('chat-transcript')).toContainText(OK_REPLY)
  const sent = relayHandle!.requestsTo('/v1/messages').filter(request => request.body.includes('relay-runtime-probe ok'))
  expect(sent.length).toBeGreaterThanOrEqual(1)
  for (const request of sent) {
    expect(request.headers['x-bf-vk']).toBe(VK)
    expect(request.headers.authorization).toBe(`Bearer ${TOKEN}`)
    expect(request.body).toContain('relay-runtime-probe ok')
  }
})

// @covers: provider-setup › Live failures classify like tested ones › A documented restriction shows its class live
test('FR-4 shows a documented 403 restriction live and records no limit', async ({ page }) => {
  await openSession(page, 'Relay session A')
  await send(page, 'relay-runtime-probe restrict-403')
  // The row shows the class and its evidence; the echoed header sentinel in
  // the message prose is redacted.
  const diagnostic = page.getByTestId('error-diagnostic')
  // The full budget: a reload-then-send flow must not fail on delivery lag.
  await expect(diagnostic).toHaveText('Virtual-key restriction: evidence: HTTP 403 documented type model_blocked (bifrost)', { timeout: 20_000 })
  const row = page.getByRole('alert').filter({ hasText: 'Virtual-key restriction' })
  await expect(row).toContainText('‹redacted›')
  await expect(row).not.toContainText(VK)
  // No limit class anywhere: neither the transcript nor a captured payload.
  await expect(page.getByTestId('chat-transcript')).not.toContainText('Limit reached')
  const captured = seenDiagnostics.filter(text => text.includes('virtual-key-restriction'))
  expect(captured.length).toBeGreaterThanOrEqual(1)
  for (const text of captured) {
    expect(text).not.toContain(VK)
    expect(text).not.toContain('limit')
  }
  // The session keeps working after the refusal.
  await send(page, 'relay-runtime-probe ok')
  await expect(page.getByTestId('chat-transcript')).toContainText(OK_REPLY)
})

// @covers: provider-setup › Live failures classify like tested ones › A prose-only 403 shows the unknown live
test('FR-5 shows a prose-only 403 as the evidence-qualified unknown with the list note', async ({ page }) => {
  await openSession(page, 'Relay session A')
  await send(page, 'relay-runtime-probe prose-403')
  const diagnostic = page.getByTestId('error-diagnostic').last()
  await expect(diagnostic).toContainText('Refused (cause unknown)')
  await expect(diagnostic).toContainText('without a documented structured type')
  // The list note rides the row's payload, not the transcript: read it from
  // the captured WS frames. The token sentinel never appears anywhere.
  const captured = seenDiagnostics.filter(text => text.includes('auth-unknown'))
  expect(captured.length).toBeGreaterThanOrEqual(1)
  const last = JSON.parse(captured[captured.length - 1]!) as { notes?: string[]; message?: string }
  expect(last.notes).toContain('model list: the relay served its model list with these credentials')
  await expect(page.getByTestId('chat-transcript')).toContainText('‹redacted›')
  for (const text of seenDiagnostics) {
    expect(text).not.toContain(TOKEN)
  }
})

// @covers: provider-setup › Diagnostic output is redacted before any sink › Echoed secret is redacted
test('FR-6 keeps the sentinel values off every diagnostic surface', async ({ page }) => {
  const dialog = await openDialog(page)
  await dialog.getByLabel('Session kind').selectOption('chat')
  await dialog.getByLabel('Project Path').fill(project)
  // The listing names the variables with their presence and source, never a
  // value; expand the collapsed details to read it.
  const sources = dialog.getByTestId('config-sources')
  await sources.locator('summary').click()
  await expect(sources).toContainText(TOKEN_VAR)
  await expect(sources).toContainText(VK_VAR)
  // The preview shows names with presence, never values.
  const profile = dialog.getByLabel('Profile')
  await profile.selectOption(PROFILE_A)
  await dialog.getByRole('button', { name: 'Preview configuration', exact: true }).click()
  const panel = dialog.getByTestId('profile-preview')
  await expect(panel).toContainText(TOKEN_VAR)
  // Neither sentinel appears anywhere in the page text, and every captured
  // diagnostic payload redacted the values both failures echoed.
  const body = await page.locator('body').innerText()
  expect(body).not.toContain(TOKEN)
  expect(body).not.toContain(VK)
  expect(seenDiagnostics.length).toBeGreaterThanOrEqual(1)
  expect(seenDiagnostics.some(text => text.includes('‹redacted›'))).toBe(true)
  for (const text of seenDiagnostics) {
    expect(text).not.toContain(TOKEN)
    expect(text).not.toContain(VK)
  }
})

// @covers: provider-setup › Model availability is checked against the provider's catalog › Absent model is marked
test('FR-7 marks the absent model in the picker and still allows creating a session', async ({ page }) => {
  const dialog = await openDialog(page)
  await dialog.getByLabel('Session kind').selectOption('chat')
  await dialog.getByLabel('Project Path').fill(project)
  const profile = dialog.getByLabel('Profile')
  await expect(profile.locator('option', { hasText: `Relay B (not in the provider's catalog)` })).toHaveCount(1)
  await expect(profile.locator('option', { hasText: /^Relay A$/ })).toHaveCount(1)
  // Creation is never blocked: a session on the absent model still works.
  await profile.selectOption(PROFILE_B)
  await dialog.getByLabel('Display Name').fill('Relay session B')
  await dialog.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(page.getByTestId('chat-profile')).toHaveText('E2E Relay · Relay B')
  await send(page, 'relay-runtime-probe ok')
  await expect(page.getByTestId('chat-transcript')).toContainText(OK_REPLY)
})

