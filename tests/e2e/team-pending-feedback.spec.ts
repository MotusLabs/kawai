// Browser oracle OW4 for team-pending-feedback, Retry part (design.md D1,
// "Production wiring" OW4), against a seeded team on the SDK-free fixture:
// - a Retry double click sends one frame and shows "Retrying…" while the
//   server's result is held;
// - a stale first attempt (the message was already retried by another path)
//   shows the server's refusal inline until the fresh snapshot (held for
//   the assertion) shows the message queued and clears it;
// - post-success repeat: the result arrives before Delivery's snapshot, so
//   the held "Retried" control sends no frame and shows no alert, and the
//   snapshot then shows Cancel.
// The page's WebSocket goes through `page.routeWebSocket`, which counts the
// client's frames and holds server frames when a case asks. The dead letter
// carries a future `deliverAt`, so a retry requeues it as scheduled and it
// stays queued (Cancel offered) instead of being delivered at once. Written
// for CI; run locally only from a disposable checkout on a spare E2E_PORT
// (the suite teardown must not touch a live kawai).
import { expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ClientMessage, ServerMessage } from '../../src/shared/types'
import { ensureSessions } from './support/teamAreas'

test.skip(process.env.KAWAI_CHAT_FIXTURE !== '1', 'Requires development chat fixture')

async function createChat(page: Page, root: string, name: string, group: string) {
  await ensureSessions(page)
  await page.getByRole('button', { name: 'New session', exact: true }).first().click()
  const dialog = page.getByRole('dialog', { name: 'New Session' })
  await dialog.getByLabel('Project Path').fill(root)
  await expect(dialog.getByLabel('Group').locator('option', { hasText: 'Developers' })).toHaveCount(1)
  await dialog.getByLabel('Group').selectOption(group)
  await dialog.locator('input').last().fill(name)
  await dialog.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(page.getByTestId('chat-view')).toContainText(name)
  return (await page.locator('[data-session-id^="chat-"]').filter({ hasText: name }).first().getAttribute('data-session-id'))!
}

/** Run a store script against the isolated database (refusing any other), atomically beside the live server. */
function store(script: string, input: unknown): unknown {
  const dbPath = process.env.KAWAI_DB_PATH!
  if (!dbPath.startsWith(process.env.E2E_TMUX_TMPDIR!)) throw new Error('Refuse seeding a non-isolated database')
  return JSON.parse(execFileSync('bun', ['-e', `
    import { Database } from 'bun:sqlite';
    import { MailboxStore } from './src/server/team/mailboxStore';
    import { retryOnSqliteBusy } from './src/server/__tests__/sqliteBusyRetry';
    const [file, input] = JSON.parse(await Bun.stdin.text());
    const db = new Database(file); db.exec('PRAGMA busy_timeout = 5000'); const store = new MailboxStore(db);
    const out = await retryOnSqliteBusy(() => db.transaction(() => { ${script} }).immediate());
    console.log(JSON.stringify(out ?? null)); db.close();
  `], { cwd: process.cwd(), input: JSON.stringify([dbPath, input]), encoding: 'utf8' }))
}

/** Seed one dead letter to the developer, due an hour from now once retried. */
const seedDead = (team: string, dev: string, body: string) => store(`
  const message = store.enqueue({ teamId: input.team, fromSession: 'chat-lead', fromGroup: 'leads', originPath: input.team,
    toKind: 'session', toId: input.dev, body: input.body, deliverAt: new Date(Date.now() + 3600000).toISOString() });
  store.deadLetter(message.id, 'test dead letter');
  return message.id;
`, { team, dev, body }) as string

/** The page's socket, with the client's frames counted and chosen server frames held until released. */
async function tapSocket(page: Page) {
  const sent: ClientMessage[] = []
  const held: Array<() => void> = []
  let hold: (frame: ServerMessage) => boolean = () => false
  await page.routeWebSocket(/\/ws(?:\?|$)/, socket => {
    const server = socket.connectToServer()
    socket.onMessage(message => {
      if (typeof message === 'string') sent.push(JSON.parse(message) as ClientMessage)
      server.send(message)
    })
    server.onMessage(message => {
      if (typeof message === 'string' && hold(JSON.parse(message) as ServerMessage)) { held.push(() => socket.send(message)); return }
      socket.send(message)
    })
  })
  return {
    retries: () => sent.filter(frame => frame.type === 'team-mailbox-retry'),
    holdWhile: (predicate: (frame: ServerMessage) => boolean) => { hold = predicate },
    release: () => { hold = () => false; for (const send of held.splice(0)) send() },
  }
}

async function openDelivery(page: Page, root: string) {
  await page.evaluate(team => { window.location.hash = `#/team/${encodeURIComponent(team)}/mailbox` }, root)
  const view = page.getByTestId('team-mailbox')
  await expect(view).toBeVisible()
  // The retried message is due later, so it lands in Scheduled, which starts collapsed.
  await view.getByTestId('mailbox-section-toggle-Scheduled').click()
  return view
}

test('Retry: a double click sends one frame, pending while held; a stale attempt shows the refusal; a held success sends nothing until the snapshot shows Cancel', async ({ page }, info) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kawai-pending-feedback-')))
  mkdirSync(join(root, '.kawai/groups'), { recursive: true })
  writeFileSync(join(root, '.kawai/groups/devs.md'), '---\nlabel: Developers\n---\nBuild features')
  try {
    const tap = await tapSocket(page)
    await page.goto('/')
    const dev = await createChat(page, root, 'Retry developer', 'devs')
    const first = seedDead(root, dev, 'Double click work')
    const stale = seedDead(root, dev, 'Stale retry work')
    const repeat = seedDead(root, dev, 'Repeat retry work')
    await page.reload()
    const panel = await openDelivery(page, root)
    const row = (id: string) => panel.locator(`[data-message-id="${id}"]`)
    const alerts = (id: string) => row(id).getByRole('alert')

    // 1. A double click sends one frame; the result held, Retry reads "Retrying…", disabled and busy.
    tap.holdWhile(frame => frame.type === 'team-mailbox-result')
    const retry = row(first).getByTestId('mailbox-retry')
    await expect(retry).toHaveText('Retry')
    await retry.dblclick()
    await expect(retry).toHaveText('Retrying…')
    await expect(retry).toBeDisabled()
    await expect(retry).toHaveAttribute('aria-busy', 'true')
    await expect(row(first).getByTestId('mailbox-discard')).toBeDisabled()
    expect(tap.retries().filter(frame => frame.messageId === first)).toHaveLength(1)
    await page.screenshot({ path: info.outputPath('retry-pending.png') })
    tap.release()
    await expect(row(first).getByTestId('mailbox-cancel')).toHaveText('Cancel')
    expect(tap.retries().filter(frame => frame.messageId === first)).toHaveLength(1)

    // 2. Another path already retried the stale message; the page still shows it dead, so its Retry is refused inline.
    // The server follows its refusal with a fresh snapshot, which clears the alert (row C14), so it is held
    // until the refusal has shown.
    tap.holdWhile(frame => frame.type === 'team-mailbox-snapshot')
    store('return store.retry(input.id);', { id: stale })
    await expect(row(stale).getByTestId('mailbox-retry')).toHaveText('Retry')
    await row(stale).getByTestId('mailbox-retry').click()
    await expect(alerts(stale)).toContainText('Refused:')
    await expect(row(stale).getByTestId('mailbox-retry')).toBeEnabled()
    await page.screenshot({ path: info.outputPath('retry-refused.png') })
    tap.release()
    await expect(row(stale).getByTestId('mailbox-cancel')).toHaveText('Cancel')
    await expect(alerts(stale)).toHaveCount(0)

    // 3. The result before Delivery's snapshot: "Retried" holds; clicking it sends nothing and shows no alert.
    tap.holdWhile(frame => frame.type === 'team-mailbox-snapshot')
    await row(repeat).getByTestId('mailbox-retry').click()
    const done = row(repeat).getByTestId('mailbox-retry')
    await expect(done).toHaveText('Retried')
    await expect(done).toBeDisabled()
    await done.click({ force: true })
    await done.dispatchEvent('click')
    expect(tap.retries().filter(frame => frame.messageId === repeat)).toHaveLength(1)
    await expect(alerts(repeat)).toHaveCount(0)
    await page.screenshot({ path: info.outputPath('retry-held.png') })
    tap.release()
    await expect(row(repeat).getByTestId('mailbox-cancel')).toHaveText('Cancel')
    await expect(row(repeat).getByTestId('mailbox-cancel')).toBeEnabled()
    expect(tap.retries().filter(frame => frame.messageId === repeat)).toHaveLength(1)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
