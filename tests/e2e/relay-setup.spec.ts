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
// `bun run test:e2e`, never live data, never a non-loopback host. Nothing
// here touches the operator's instance: the server runs from a disposable
// workspace directory, so the dialog's default project path — the server's
// cwd — and every project-layer catalog walk stay inside this run's own
// temporary tree, whose HOME and database are already disposable.
import { expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startFixtureRelay, stubClaudeCliSource } from './fixtures/fixtureRelay'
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
/** FR-4's post-refusal reply: a marker no earlier transcript row can satisfy. */
const OK_RECOVER = `relay-recover-${run}`
const TOKEN_VAR = 'E2E_RELAY_TOKEN'
const VK_VAR = 'E2E_RELAY_VK'
const PROVIDER_ID = 'e2e-relay'
const PROFILE_A = 'relay-a'
const PROFILE_B = 'relay-b'
/** While held, the relay refuses the connection test with a documented 403 whose body echoes both sentinels (FR-6). */
let refuseConnectionTests = false

const root = mkdtempSync(join(tmpdir(), 'kawai-relay-setup-'))
const home = join(root, 'home')
const project = join(root, 'project')
/** The server's cwd: the dialog seeds Project Path from it (the server's
 * default project dir), so every catalog walk stays in the disposable tree. */
const workspace = join(root, 'workspace')
const stubPath = join(root, 'stub-claude')
const server = new ServerProcess()
let url = ''
let relayHandle: Awaited<ReturnType<typeof startFixtureRelay>> | null = null

/** Every chat event the watched transcripts delivered, oldest first; rows assert over the whole. */
const seenEvents: Array<{ type: string; message?: string; body?: string; diagnostic?: { class?: string; evidence?: string; notes?: string[] } }> = []
/** Client-side exceptions and the setup API's responses, for failure reports. */
const clientErrors: string[] = []
const apiResponses: string[] = []
/** Whole /api/chat/profiles/test responses (the redaction sink FR-6 reads). */
const testBodies: string[] = []
/** Whole /api/chat/profiles responses, for the isolation rows (their source
 * listing names every catalog file the walk read). */
const profileBodies: string[] = []

function watchTranscript(page: Page): void {
  page.on('pageerror', error => { clientErrors.push(`pageerror: ${error}`) })
  page.on('console', message => { if (message.type() === 'error') clientErrors.push(`console: ${message.text()}`) })
  page.on('response', response => {
    const url = response.url()
    if (url.includes('/api/chat/catalog/providers') || url.includes('/api/chat/profiles')) apiResponses.push(`${response.status()} ${url}`)
    if (url.includes('/api/chat/profiles/test')) {
      void response.text().then(text => testBodies.push(text.slice(0, 4000))).catch(() => { /* the body may be gone */ })
    }
    if (/\/api\/chat\/profiles(\?|$)/.test(url)) {
      void response.text().then(text => profileBodies.push(text.slice(0, 8000))).catch(() => { /* the body may be gone */ })
    }
  })
  page.on('websocket', socket => socket.on('framereceived', frame => {
    try {
      const message = JSON.parse(String(frame.payload)) as { type?: string; events?: Array<{ type?: string; message?: string; body?: string; diagnostic?: { class?: string; evidence?: string; notes?: string[] } }> }
      if (message.type !== 'chat-events') return
      for (const event of message.events ?? []) {
        seenEvents.push({ type: event.type ?? '', message: event.message, body: event.body, diagnostic: event.diagnostic })
      }
    } catch { /* non-JSON frame */ }
  }))
}

/** One count from the disposable instance's database: a short `bun -e` script
 * (the Playwright process never opens the server's SQLite file, like
 * chat-context-exhaustion.spec.ts); a table never created reads as zero rows. */
function dbCount(table: string, sql: string): number {
  const script = [
    `import { Database } from 'bun:sqlite'`,
    `const db = new Database(process.env.DB_PATH)`,
    `db.exec('PRAGMA busy_timeout = 5000')`,
    `const has = db.query("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name=?").get(process.env.DB_TABLE)`,
    `console.log(String(has?.n ? db.query(process.env.DB_SQL).get()?.n : 0))`,
    `db.close()`,
  ].join('\n')
  return Number(execFileSync('bun', ['-e', script], { encoding: 'utf8', env: { ...process.env, DB_PATH: join(root, 'agentboard.db'), DB_TABLE: table, DB_SQL: sql } }).trim())
}

/** One scalar from the disposable instance's database (a row state, a
 * composite read), the same isolation rule as dbCount; a missing table or
 * row reads as the literal `missing`. */
function dbScalar(sql: string): string {
  const script = [
    `import { Database } from 'bun:sqlite'`,
    `const db = new Database(process.env.DB_PATH)`,
    `db.exec('PRAGMA busy_timeout = 5000')`,
    `const has = db.query("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='team_messages'").get()`,
    `console.log(String(has?.n ? (db.query(process.env.DB_SQL).get() ?? {}).v ?? 'missing' : 'missing'))`,
    `db.close()`,
  ].join('\n')
  return String(execFileSync('bun', ['-e', script], { encoding: 'utf8', env: { ...process.env, DB_PATH: join(root, 'agentboard.db'), DB_SQL: sql } }).trim())
}

/** True when one chat-wire capture carries the delivered mail's envelope out
 * and the relay's documented 403 back: the delivery's agent turn, at the
 * protocol edge the chat debug view reads. The wire records synchronously as
 * the driver runs, so a delivered turn makes both frames appear. */
function wireProof(sentinel: string): boolean {
  const dir = join(root, 'chat-wire')
  let files: string[] = []
  try { files = readdirSync(dir) } catch { return false }
  return files.some(name => {
    let lines: string[] = []
    try { lines = readFileSync(join(dir, name), 'utf8').split('\n') } catch { return false }
    let envelopeOut = false
    let refused = false
    for (const line of lines) {
      try {
        const frame = JSON.parse(line) as { dir?: string; raw?: string }
        if (frame.dir === 'out' && frame.raw?.includes('<kawai-message') && frame.raw.includes(sentinel)) envelopeOut = true
        if (frame.dir === 'in' && frame.raw?.includes('API Error: 403') && frame.raw.includes('model_blocked')) refused = true
      } catch { /* a torn or non-JSON line */ }
    }
    return envelopeOut && refused
  })
}

test.beforeAll(async () => {
  test.setTimeout(240_000)
  mkdirSync(join(home, '.kawai'), { recursive: true, mode: 0o700 })
  mkdirSync(project, { recursive: true })
  mkdirSync(workspace, { recursive: true })
  mkdirSync(join(root, 'tmux'), { recursive: true })
  // The relay scripts every outcome the rows read, keyed by the probe prompt:
  // a documented Bifrost restriction whose body echoes the header sentinel, a
  // prose-only refusal whose body names the token sentinel, FR-4's distinct
  // recovery reply, and ok. A connection-test request (the stub's fixed
  // prompt) is refused only while FR-6 holds the flag, echoing both sentinels.
  relayHandle = await startFixtureRelay(request => {
    if (request.url.startsWith('/v1/models')) return { kind: 'models', ids: [MODEL_A] }
    if (request.body.includes('restrict-403')) {
      return { kind: 'refusal', status: 403, body: JSON.stringify({ type: 'error', error: { type: 'model_blocked', message: `virtual key ${VK} is not permitted for this model` } }) }
    }
    if (request.body.includes('prose-403')) {
      return { kind: 'refusal', status: 403, body: `the relay policy rejected token ${TOKEN} for this request` }
    }
    if (request.body.includes('recover-ok')) {
      return { kind: 'ok', body: JSON.stringify({ id: 'msg_relay', type: 'message', role: 'assistant', model: 'relay-model', content: [{ type: 'text', text: OK_RECOVER }], usage: { input_tokens: 1, output_tokens: 1 } }) }
    }
    if (refuseConnectionTests && !request.body.includes('relay-runtime-probe')) {
      return { kind: 'refusal', status: 403, body: JSON.stringify({ type: 'error', error: { type: 'model_blocked', message: `virtual key ${VK} is not permitted for token ${TOKEN}` } }) }
    }
    return { kind: 'ok', body: JSON.stringify({ id: 'msg_relay', type: 'message', role: 'assistant', model: 'relay-model', content: [{ type: 'text', text: OK_REPLY }], usage: { input_tokens: 1, output_tokens: 1 } }) }
  })
  const port = await sparePort()
  url = `http://127.0.0.1:${port}`
  test.info().annotations.push({ type: 'relay', description: relayHandle.baseUrl })
  // The stub CLI is generated only now that the relay's exact origin exists:
  // the harness bakes that origin into the script as its pin (fixture-relay
  // F2), a channel the stub child's composed environment and argv can
  // neither set nor replace.
  writeFileSync(stubPath, stubClaudeCliSource(relayHandle.baseUrl), { mode: 0o755 })
  chmodSync(stubPath, 0o755)
  // The server runs from the disposable workspace (not the checkout): its
  // cwd is what the dialog seeds Project Path from, so no catalog request
  // ever walks a directory outside this run's temporary tree.
  server.spawn('bun', [join(process.cwd(), 'src', 'server', 'index.ts')], {
    cwd: workspace,
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: home,
      NODE_ENV: 'development',
      AGENTBOARD_CHAT_FIXTURE: '1',
      // The probe's credential authority (fixture-relay F2): the harness
      // owns the pin, and the probe reads it from this server process
      // environment — the one state the launch composition cannot set or
      // replace. The stub CLI's pin is baked into its generated script.
      AGENTBOARD_CHAT_RELAY_FIXTURE_ORIGIN: relayHandle!.baseUrl,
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
    const description = `errors=${JSON.stringify(clientErrors.slice(-5))} api=${JSON.stringify(apiResponses.slice(-8))} frames=${JSON.stringify(seenEvents.slice(-14))}`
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
  // Each click's request delta is read alone: exactly one /v1/messages
  // request, carrying that profile's wire model and the composed bindings.
  const messages = () => relayHandle!.requestsTo('/v1/messages')
  await profile.selectOption(PROFILE_A)
  const beforeA = messages().length
  await dialog.getByRole('button', { name: 'Test connection', exact: true }).click()
  // The card waits for the server's full test budget: the spawn chain is two
  // cold bun processes plus the relay round-trip, well past a default expect.
  await expect(dialog.getByTestId('connection-test-card')).toContainText('Connected', { timeout: 35_000 })
  const sentA = messages().slice(beforeA)
  expect(sentA.map(request => (JSON.parse(request.body) as { model?: string }).model)).toEqual([MODEL_A])
  // relay-b: success beside the note that the provider's list lacks its ID.
  await profile.selectOption(PROFILE_B)
  await expect(dialog.getByTestId('connection-test-card')).toHaveCount(0)
  const beforeB = messages().length
  await dialog.getByRole('button', { name: 'Test connection', exact: true }).click()
  await expect(dialog.getByTestId('connection-test-card')).toContainText('Connected', { timeout: 35_000 })
  await expect(dialog.getByTestId('connection-test-card')).toContainText('lacks the model ID')
  const sentB = messages().slice(beforeB)
  expect(sentB.map(request => (JSON.parse(request.body) as { model?: string }).model)).toEqual([MODEL_B])
  // The stub CLI ran on the composed launch environment, so the relay saw
  // both bindings on each click's request; the models requests prove the
  // same composition server-side.
  for (const request of [...sentA, ...sentB]) {
    expect(request.headers.authorization).toBe(`Bearer ${TOKEN}`)
    expect(request.headers['x-bf-vk']).toBe(VK)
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
  // The 403 arrives as held mail (fixture-relay F4): the human composes a
  // sentinel work item to this session in the Conversations composer, the
  // dispatcher delivers it through the real agent-turn path, and the
  // delivery's own turn is the turn the relay refuses. A diagnostic-only
  // turn must settle its work unparked — a regression parking held work on
  // such a turn lands on this specific mail, and a delivery that never
  // happened leaves the row un-settled.
  const workSentinel = `mail-work-${run}`
  // The composer runs on a second page so this page stays attached to the
  // session's transcript: the delivery turn's events — the peer message
  // announcing the mail, the refusal's error event — then arrive live on
  // the watcher, instead of behind an attach replay that the recipient
  // transcript a fixture session never wrote cannot rebuild.
  const team = await page.context().newPage()
  await team.goto(url)
  await team.evaluate(path => { window.location.hash = `#/team/${encodeURIComponent(path)}/conversations/threads` }, project)
  const composer = team.getByTestId('team-messages').getByTestId('message-composer')
  await composer.getByLabel('Recipient').selectOption({ label: 'Relay session A' })
  await composer.getByLabel('Message body').fill(`relay-runtime-probe restrict-403 ${workSentinel}`)
  await composer.getByRole('button', { name: 'Send message', exact: true }).click()
  await expect(team.getByTestId('team-messages')).toContainText(workSentinel)
  await team.close()
  // The delivery went through the real agent-turn path, on two surfaces
  // (fixture-relay F4): this page's live transcript carries the mail as a
  // peer message, body and all, and the session's raw protocol capture —
  // the same data the chat debug view reads — carries the envelope as the
  // delivery turn's prompt and the relay's documented 403 as that turn's
  // answer. A delivery that never happened leaves both proofs absent.
  await expect.poll(() => wireProof(workSentinel), { timeout: 15_000 }).toBe(true)
  await expect.poll(() => seenEvents.some(event => event.type === 'peer_message' && (event.body ?? '').includes(workSentinel)), { timeout: 15_000 }).toBe(true)
  // The specific mail reached the settle path's verdict for this recipient
  // (fixture-relay F4): held 'uncertain', reason receipt-unconfirmed. The
  // production settle needs a receipt in the recipient's transcript; the
  // development fixture — unlike a real CLI — writes no transcript file for
  // the receipt scan (every fixture session shares the SDK session id
  // 'fixture'), so this hold IS the delivery's settlement here. The row is
  // polled to a settled state first, then the verdict's three parts are
  // asserted softly before the limit checks, so a mutant that parks the
  // mail fails on the state, the park count and the resume rows together,
  // not only on a limit count; queued or claimed still fails the verdict.
  await expect.poll(() => dbScalar(`SELECT state AS v FROM team_messages WHERE body LIKE '%${workSentinel}%'`), { timeout: 15_000 })
    .toMatch(/^(delivered|uncertain|parked)$/)
  expect.soft(dbCount('team_messages', `SELECT COUNT(*) AS n FROM team_messages WHERE body LIKE '%${workSentinel}%' AND park_count > 0`)).toBe(0)
  expect.soft(dbCount('team_messages', `SELECT COUNT(*) AS n FROM team_messages WHERE tags LIKE '%"resume"%'`)).toBe(0)
  expect(dbScalar(`SELECT state || '|' || COALESCE(reason,'') || '|' || COALESCE(claimed_by,'') || '|' || CAST(park_count AS TEXT) AS v FROM team_messages WHERE body LIKE '%${workSentinel}%'`))
    .toMatch(/^uncertain\|receipt-unconfirmed-after-delivery\|chat-.+\|0$/)
  // The row shows the class and its evidence; the echoed header sentinel in
  // the message prose is redacted.
  const diagnostic = page.getByTestId('error-diagnostic')
  // The full budget: a reload-then-send flow must not fail on delivery lag.
  await expect(diagnostic).toHaveText('Virtual-key restriction: evidence: HTTP 403 documented type model_blocked (bifrost)', { timeout: 20_000 })
  const row = page.getByRole('alert').filter({ hasText: 'Virtual-key restriction' })
  await expect(row).toContainText('‹redacted›')
  await expect(row).not.toContainText(VK)
  // No limit anywhere: not in the transcript, not in any captured event — a
  // limit-shaped failure arrives as an error event without a connection
  // diagnostic (shared/chat.ts), so every captured error event must carry
  // one, and no captured event may read as a limit.
  await expect(page.getByTestId('chat-transcript')).not.toContainText('Limit reached')
  const refused = seenEvents.filter(event => event.type === 'error')
  expect(refused.length).toBeGreaterThanOrEqual(1)
  for (const event of refused) {
    expect(event.diagnostic?.class).toBe('virtual-key-restriction')
  }
  for (const event of seenEvents) {
    expect(JSON.stringify(event)).not.toContain('Limit reached')
  }
  // The disposable instance's durable state agrees: no recorded limit event
  // (a cooldown is derived from one — profile routing D6/D8), and no parked,
  // claimed, or queued mail.
  expect(dbCount('profile_limit_events', 'SELECT COUNT(*) AS n FROM profile_limit_events')).toBe(0)
  expect(dbCount('team_messages', "SELECT COUNT(*) AS n FROM team_messages WHERE state IN ('parked','claimed','queued')")).toBe(0)
  // The session keeps working after the refusal: a marker this transcript has
  // never carried, so FR-3's persisted reply cannot satisfy the wait.
  await send(page, 'relay-runtime-probe recover-ok')
  await expect(page.getByTestId('chat-transcript')).toContainText(OK_RECOVER)
})

// @covers: provider-setup › Live failures classify like tested ones › A prose-only 403 shows the unknown live
test('FR-5 shows a prose-only 403 as the evidence-qualified unknown with the list note', async ({ page }) => {
  await openSession(page, 'Relay session A')
  await send(page, 'relay-runtime-probe prose-403')
  const diagnostic = page.getByTestId('error-diagnostic').last()
  await expect(diagnostic).toContainText('Refused (cause unknown)')
  await expect(diagnostic).toContainText('without a documented structured type')
  // The list note rides the row's payload, not the transcript: read it from
  // the captured WS events. The token sentinel never appears anywhere.
  const captured = seenEvents.filter(event => event.diagnostic?.class === 'auth-unknown')
  expect(captured.length).toBeGreaterThanOrEqual(1)
  const last = captured[captured.length - 1]!
  expect(last.diagnostic?.notes).toContain('model list: the relay served its model list with these credentials')
  await expect(page.getByTestId('chat-transcript')).toContainText('‹redacted›')
  for (const event of seenEvents) {
    expect(JSON.stringify(event)).not.toContain(TOKEN)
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
  // Isolation (I1): every catalog file the walk read, as the dialog's source
  // listing reports it, lives in this run's disposable tree or is the
  // checkout's shipped default — the operator's live catalog was never asked.
  expect(profileBodies.length).toBeGreaterThanOrEqual(1)
  for (const body of profileBodies) {
    const catalog = JSON.parse(body) as { sources?: { files?: Array<{ file?: string }> } }
    for (const file of catalog.sources?.files ?? []) {
      expect(file.file === undefined || file.file.startsWith(root) || file.file.startsWith(process.cwd())).toBe(true)
    }
  }
  // The preview shows names with presence, never values.
  const profile = dialog.getByLabel('Profile')
  await profile.selectOption(PROFILE_A)
  await dialog.getByRole('button', { name: 'Preview configuration', exact: true }).click()
  const panel = dialog.getByTestId('profile-preview')
  await expect(panel).toContainText(TOKEN_VAR)
  // The fourth surface: a failing connection test. The relay refuses this one
  // with a documented type whose message echoes BOTH sentinels; the card
  // names the class, and the test endpoint's response — a sink — carries the
  // echoed values only redacted.
  refuseConnectionTests = true
  try {
    await dialog.getByRole('button', { name: 'Test connection', exact: true }).click()
    await expect(dialog.getByTestId('connection-test-card')).toContainText('Virtual-key restriction', { timeout: 35_000 })
  } finally {
    refuseConnectionTests = false
  }
  const cardText = await dialog.getByTestId('connection-test-card').innerText()
  expect(cardText).not.toContain(TOKEN)
  expect(cardText).not.toContain(VK)
  await expect.poll(() => testBodies.at(-1) ?? '', { timeout: 5_000 }).toContain('virtual-key-restriction')
  const testResponse = testBodies.at(-1) ?? ''
  expect(testResponse).toContain('‹redacted›')
  expect(testResponse).not.toContain(TOKEN)
  expect(testResponse).not.toContain(VK)
  // Neither sentinel appears anywhere in the page text, and every captured
  // diagnostic event redacted the values the failures echoed.
  const body = await page.locator('body').innerText()
  expect(body).not.toContain(TOKEN)
  expect(body).not.toContain(VK)
  expect(seenEvents.length).toBeGreaterThanOrEqual(1)
  expect(seenEvents.some(event => JSON.stringify(event).includes('‹redacted›'))).toBe(true)
  for (const event of seenEvents) {
    expect(JSON.stringify(event)).not.toContain(TOKEN)
    expect(JSON.stringify(event)).not.toContain(VK)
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

