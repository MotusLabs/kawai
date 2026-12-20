// Browser oracle OW4 for team-pending-feedback, Retry, Send and Withdraw parts
// (design.md D1, D5, D8 and "Production wiring" OW4), against a seeded team on the
// SDK-free fixture:
// - a Retry double click sends one frame and shows "Retrying…" while the
//   server's result is held;
// - a stale first attempt (the message was already retried by another path)
//   shows the server's refusal inline until the fresh snapshot (held for
//   the assertion) shows the message queued and clears it;
// - post-success repeat: the result arrives before Delivery's snapshot, so
//   the held "Retried" control sends no frame and shows no alert, and the
//   snapshot then shows Cancel;
// - Withdraw shows "Withdrawing…" while the server's answer is held, then
//   the revision withdrawn.
// - ReworkControl Send: a double click on a task stuck in rework sends one
//   frame with a `commandId`, reads "Sending…" while the result is held and
//   "Note sent." after it, and the team holds exactly one message with the
//   note;
// - Metrics Refresh (team-pending-feedback 6.3, D10): a double click sends
//   one frame with a `requestId` and reads "Refreshing…" while its result
//   is held, though its own snapshot already landed;
// - audit Acknowledge (6.3, D8): a double click on a seeded violation's
//   confirm sends one frame, reads "Acknowledging…" while the result is held
//   with Cancel and the note disabled, and the dialog closes at it.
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
  const received: ServerMessage[] = []
  const held: Array<() => void> = []
  let hold: (frame: ServerMessage) => boolean = () => false
  await page.routeWebSocket(/\/ws(?:\?|$)/, socket => {
    const server = socket.connectToServer()
    socket.onMessage(message => {
      if (typeof message === 'string') sent.push(JSON.parse(message) as ClientMessage)
      server.send(message)
    })
    server.onMessage(message => {
      if (typeof message !== 'string') return
      if (hold(JSON.parse(message) as ServerMessage)) { held.push(() => socket.send(message)); return }
      received.push(JSON.parse(message) as ServerMessage)
      socket.send(message)
    })
  })
  return {
    retries: () => sent.filter(frame => frame.type === 'team-mailbox-retry'),
    withdraws: () => sent.filter(frame => frame.type === 'strategy-withdraw'),
    frames: (type: ClientMessage['type']) => sent.filter(frame => frame.type === type),
    // The server's frames that reached the page on arrival; a held one counts never.
    landed: (type: ServerMessage['type']) => received.filter(frame => frame.type === type),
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

/** Open the team's Strategy tab through its URL route, optionally deep-linking a sub-view. */
async function openStrategy(page: Page, root: string, sub?: 'draft' | 'history') {
  await page.evaluate(([teamKey, subView]) => {
    window.location.hash = `#/team/${encodeURIComponent(teamKey)}/strategy${subView ? `/${subView}` : ''}`
  }, [root, sub] as const)
  const view = page.getByTestId('product-strategy')
  await expect(view).toBeVisible()
  return view
}

test('Withdraw: the control reads "Withdrawing…" while the server is held, then the revision shows withdrawn', async ({ page }, info) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kawai-pending-feedback-')))
  mkdirSync(join(root, '.kawai/groups'), { recursive: true })
  writeFileSync(join(root, '.kawai/groups/devs.md'), '---\nlabel: Developers\n---\nBuild features')
  try {
    const tap = await tapSocket(page)
    await page.goto('/')
    // Its own chat name and product id: spec files run in name order, so
    // strategy.spec.ts has created its "Strategy author" and captured
    // browser-product in this server (a product id is unique database-wide).
    await createChat(page, root, 'Feedback author', 'devs')
    const panel = await openStrategy(page, root)
    // Capture a strategy and bring its first revision into review.
    await panel.getByLabel('Product id').fill('feedback-product')
    await panel.getByLabel('Product title').fill('Feedback Product')
    await panel.getByLabel('Initial purpose').fill('Serve the walkthrough')
    await panel.getByTestId('capture-create').click()
    await expect(panel.getByTestId('strategy-status')).toContainText('No approved revision yet')
    await panel.getByTestId('strategy-sub-draft').click()
    const editor = panel.getByTestId('strategy-draft-editor')
    await editor.getByLabel('Purpose').fill('Direction A: supervised delivery')
    await editor.getByTestId('draft-save').click()
    await expect(editor.getByTestId('draft-error')).toHaveCount(0)
    await page.getByTestId('strategy-submit').click()
    await page.getByTestId('strategy-sub-history').click()
    const article = page.getByTestId('product-strategy').locator('article[data-revision="1"]')
    await expect(article.getByTestId('revision-status-1')).toContainText('In review')
    await article.getByRole('button').first().click()
    const withdraw = article.getByTestId('withdraw-revision-1')
    await expect(withdraw).toHaveText('Withdraw')

    // The server commits and answers with its pushes and the result; every strategy frame is held after the click.
    tap.holdWhile(frame => frame.type.startsWith('strategy-'))
    await withdraw.click()
    await expect(withdraw).toHaveText('Withdrawing…')
    await expect(withdraw).toBeDisabled()
    await expect(withdraw).toHaveAttribute('aria-busy', 'true')
    expect(tap.withdraws()).toHaveLength(1)
    await page.screenshot({ path: info.outputPath('withdraw-pending.png') })
    tap.release()
    await expect(article.getByTestId('revision-status-1')).toContainText('Withdrawn')
    // A withdrawn revision has no Withdraw control, and nothing was sent twice.
    await expect(withdraw).toHaveCount(0)
    expect(tap.withdraws()).toHaveLength(1)
    await page.screenshot({ path: info.outputPath('withdraw-withdrawn.png') })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

/**
 * Seed a task stuck in rework, held by `session`: an assignment whose
 * instruction mail is addressed to that session (so the task's row names it
 * as accountable and ReworkControl has a recipient), and three failing
 * review rounds, in one immediate transaction on the isolated database.
 */
function seedReworkTask(root: string, session: string, title: string): string {
  const dbPath = process.env.KAWAI_DB_PATH!
  if (!dbPath.startsWith(process.env.E2E_TMUX_TMPDIR!)) throw new Error('Refuse seeding a non-isolated database')
  return JSON.parse(execFileSync('bun', ['-e', `
    import { Database } from 'bun:sqlite';
    import { MailboxStore } from './src/server/team/mailboxStore';
    import { AssignmentStore } from './src/server/team/assignmentStore';
    import { TaskStore } from './src/server/team/taskStore';
    import { resolveTeam } from './src/server/team/teamIdentity';
    import { retryOnSqliteBusy } from './src/server/__tests__/sqliteBusyRetry';
    const [file, input] = JSON.parse(await Bun.stdin.text());
    const { teamId } = await resolveTeam(input.root);
    const db = new Database(file); db.exec('PRAGMA busy_timeout = 5000');
    const mail = new MailboxStore(db); const assignments = new AssignmentStore(db, mail);
    const tasks = new TaskStore(db, mail, assignments);
    const human = { kind: 'human', sessionId: null };
    const out = await retryOnSqliteBusy(() => db.transaction(() => {
      const task = tasks.create({ teamId, title: input.title, direction: 'Seeded by the pending feedback spec', creator: human });
      const instruction = mail.enqueue({ teamId, fromSession: 'chat-lead', fromGroup: 'leads', originPath: input.root,
        toKind: 'session', toId: input.session, body: 'Work on ' + input.title, taskId: task.id });
      assignments.insert({ teamId, taskId: task.id, requestKey: 'seed-' + task.id, targetKind: 'session', targetId: input.session,
        role: null, instruction: 'Work on it', creator: human, messageId: instruction.id });
      for (let round = 0; round < 3; round++) {
        const result = tasks.results.insert({ teamId, taskId: task.id, summary: 'Seeded result', commit: null, diff: null, worktree: null,
          tests: [], limitations: null, taskRevision: task.revision, submittedBy: { kind: 'agent', sessionId: input.session } });
        tasks.results.insertFindings({ teamId, taskId: task.id, resultId: result.id, handoffId: null, kind: 'review', verdict: 'fail',
          findings: 'Round ' + (round + 1) + ': not yet', author: { kind: 'agent', sessionId: input.session } });
      }
      return task.id;
    }).immediate());
    console.log(JSON.stringify(out)); db.close();
  `], { cwd: process.cwd(), input: JSON.stringify([dbPath, { root, session, title }]), encoding: 'utf8' }))
}

test('ReworkControl Send: a double click sends one frame, reads "Sending…" while held, then "Note sent.", and the team has one new message', async ({ page }, info) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kawai-pending-rework-')))
  mkdirSync(join(root, '.kawai/groups'), { recursive: true })
  writeFileSync(join(root, '.kawai/groups/devs.md'), '---\nlabel: Developers\n---\nBuild features')
  const note = `Split the export ${Date.now()}`
  try {
    const tap = await tapSocket(page)
    await page.goto('/')
    const dev = await createChat(page, root, 'Rework developer', 'devs')
    const taskId = seedReworkTask(root, dev, 'Pending feedback export')
    // Rows seeded behind the server's back wait for a change; a turn in the team is the wake-up.
    await page.getByLabel('Message Claude').fill('hello')
    await page.getByRole('button', { name: /^Send( now)?$/ }).click()
    await expect(page.getByTestId('chat-transcript')).toContainText('Fixture response')
    await page.evaluate(team => { window.location.hash = `#/team/${encodeURIComponent(team)}/today` }, root)
    const item = page.getByTestId('attention-human').locator(`[data-item-id="rework-stuck:${taskId}"]`)
    await expect(item).toContainText('Sent back 3 times', { timeout: 30_000 })
    await item.getByTestId('attention-expand').click()
    const control = item.getByTestId('today-rework')
    await control.getByTestId('today-rework-note').fill(note)

    tap.holdWhile(frame => frame.type === 'team-message-send-result')
    const send = control.getByTestId('today-rework-send')
    await expect(send).toHaveText('Send')
    await send.dblclick()
    await expect(send).toHaveText('Sending…')
    await expect(send).toBeDisabled()
    await expect(send).toHaveAttribute('aria-busy', 'true')
    const frames = tap.frames('team-message-send') as Array<Extract<ClientMessage, { type: 'team-message-send' }>>
    expect(frames.filter(frame => frame.body === note)).toHaveLength(1)
    expect(frames.find(frame => frame.body === note)!.commandId).toEqual(expect.any(String))
    await page.screenshot({ path: info.outputPath('rework-send-pending.png') })
    tap.release()
    await expect(send).toHaveText('Note sent.')
    await expect(send).toBeDisabled()
    await expect(send).not.toHaveAttribute('aria-busy', 'true')
    await expect(control.getByRole('alert')).toHaveCount(0)
    expect(tap.frames('team-message-send').filter(frame => (frame as { body?: string }).body === note)).toHaveLength(1)
    expect(store('return db.query("SELECT COUNT(*) AS n FROM team_messages WHERE body = ?").get(input.note).n;', { note })).toBe(1)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

// Browser oracle OW5 (design.md D7, D7b, "Production wiring" OW5): Threads
// paging, stranded waits and the routing reload, through the production
// client router. `tapLive` routes the page's socket like `tapSocket`, holds
// chosen server frames and releases them one at a time, and can close the
// socket so the client reconnects; frames held for a closed socket are
// dropped with it, as a real lost connection drops them.
async function tapLive(page: Page) {
  const sent: ClientMessage[] = []
  let held: Array<{ frame: ServerMessage; deliver: () => void }> = []
  let hold: (frame: ServerMessage) => boolean = () => false
  let drop: (() => void) | null = null
  let connections = 0
  await page.routeWebSocket(/\/ws(?:\?|$)/, socket => {
    connections += 1
    const server = socket.connectToServer()
    let live = true
    drop = () => { live = false; held = []; void server.close(); void socket.close() }
    socket.onMessage(message => {
      if (typeof message === 'string') sent.push(JSON.parse(message) as ClientMessage)
      if (live) server.send(message)
    })
    server.onMessage(message => {
      if (!live) return
      if (typeof message === 'string') {
        const frame = JSON.parse(message) as ServerMessage
        if (hold(frame)) { held.push({ frame, deliver: () => socket.send(message) }); return }
      }
      socket.send(message)
    })
  })
  return {
    frames: <T extends ClientMessage['type']>(type: T) => sent.filter((frame): frame is Extract<ClientMessage, { type: T }> => frame.type === type),
    holdWhile: (predicate: (frame: ServerMessage) => boolean) => { hold = predicate },
    held: () => held.map(entry => entry.frame),
    /** Deliver the oldest held frame alone. */
    releaseOne: () => { held.shift()!.deliver() },
    connections: () => connections,
    /** Close the socket (both sides); the client reconnects on its own. */
    drop: () => drop!(),
  }
}

/** Seed `count` queued messages to the group (due in an hour, so nothing delivers them), oldest first, then `dead` dead letters older than all of them. */
const seedPages = (team: string, count: number, dead: number) => store(`
  const later = new Date(Date.now() + 3600000).toISOString();
  for (let i = 0; i < input.dead; i++) {
    const message = store.enqueue({ teamId: input.team, fromSession: 'chat-lead', fromGroup: 'leads', originPath: input.team,
      toKind: 'group', toId: 'devs', body: 'Dead row ' + i, deliverAt: later });
    store.deadLetter(message.id, 'test dead letter');
  }
  for (let i = 0; i < input.count; i++) store.enqueue({ teamId: input.team, fromSession: 'chat-lead', fromGroup: 'leads',
    originPath: input.team, toKind: 'group', toId: 'devs', body: 'Paging row ' + i, deliverAt: later });
`, { team, count, dead })

async function pagingTeam(prefix: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  mkdirSync(join(root, '.kawai/groups'), { recursive: true })
  writeFileSync(join(root, '.kawai/groups/devs.md'), '---\nlabel: Developers\n---\nBuild features')
  return root
}

async function openThreads(page: Page, root: string) {
  await page.evaluate(team => { window.location.hash = `#/team/${encodeURIComponent(team)}/messages` }, root)
  const view = page.getByTestId('team-messages')
  await expect(view).toBeVisible()
  await expect(view.getByTestId('thread-row')).toHaveCount(50)
  return view
}

test('OW5 paging: a held Load more page arriving after a filter change shows no old row, and the filter keeps the new choice', async ({ page }, info) => {
  const root = await pagingTeam('kawai-pending-paging-')
  try {
    const tap = await tapLive(page)
    await page.goto('/')
    await createChat(page, root, 'Paging developer', 'devs')
    seedPages(root, 52, 2)
    const view = await openThreads(page, root)
    const loadMore = view.getByTestId('messages-load-more')

    tap.holdWhile(frame => frame.type === 'team-messages-snapshot')
    await loadMore.click()
    await expect(loadMore).toHaveText('Loading more…')
    await expect(loadMore).toHaveAttribute('aria-busy', 'true')
    await expect(loadMore).toBeDisabled()
    const state = view.getByLabel('Filter by delivery state')
    await state.selectOption('dead')
    // Both answers are held: the page's (c), then the new filters' open (d).
    await expect.poll(() => tap.held().length).toBe(2)
    const opens = tap.frames('team-messages-open')
    expect(opens.every(frame => typeof frame.requestId === 'string')).toBe(true)
    expect(opens.at(-1)).toMatchObject({ filters: { state: 'dead' } })
    await page.screenshot({ path: info.outputPath('paging-held.png') })

    // c's page alone: dropped, so the filter stays "dead" and no paging row shows.
    tap.releaseOne()
    await page.waitForTimeout(500)
    await expect(state).toHaveValue('dead')
    await expect(view.getByText(/^Paging row/)).toHaveCount(0)
    // d's snapshot: the dead letters under the new filter.
    tap.holdWhile(() => false)
    tap.releaseOne()
    await expect(view.getByTestId('thread-row')).toHaveCount(2)
    await expect(view.getByText(/^Paging row/)).toHaveCount(0)
    await expect(state).toHaveValue('dead')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('OW5 stranded waits: a held Load more and a held composer send are released by the reconnect while the re-open\'s snapshot is still held', async ({ page }, info) => {
  const root = await pagingTeam('kawai-pending-stranded-')
  try {
    const tap = await tapLive(page)
    await page.goto('/')
    await createChat(page, root, 'Stranded developer', 'devs')
    seedPages(root, 52, 0)
    const view = await openThreads(page, root)
    const loadMore = view.getByTestId('messages-load-more')
    const composer = view.getByTestId('message-composer')

    tap.holdWhile(frame => frame.type === 'team-messages-snapshot' || frame.type === 'team-message-send-result')
    await loadMore.click()
    await expect(loadMore).toHaveText('Loading more…')
    await composer.getByLabel('Recipient').selectOption({ index: 1 })
    await composer.getByLabel('Message body').fill('Stranded send')
    await composer.getByRole('button', { name: 'Send message' }).click()
    await expect(composer.getByRole('button', { name: 'Sending…' })).toBeDisabled()
    await expect(composer.getByLabel('Message body')).toBeDisabled()
    await expect.poll(() => tap.frames('team-message-send').length).toBe(1)
    const opensBefore = tap.frames('team-messages-open').length

    tap.drop()
    // The reconnect re-opens Threads; its snapshot stays held, so no snapshot or filter change can release anything.
    await expect.poll(() => tap.connections()).toBe(2)
    await expect.poll(() => tap.frames('team-messages-open').length).toBeGreaterThan(opensBefore)
    await expect.poll(() => tap.held().some(frame => frame.type === 'team-messages-snapshot')).toBe(true)
    await expect(loadMore).toHaveText('Load more')
    await expect(loadMore).toBeEnabled()
    await expect(loadMore).not.toHaveAttribute('aria-busy', 'true')
    const body = composer.getByLabel('Message body')
    await expect(body).toBeEnabled()
    await expect(composer.getByLabel('Recipient')).toBeEnabled()
    await body.fill('A new body')
    await expect(composer.getByRole('button', { name: 'Send message' })).toBeEnabled()
    await expect(composer.getByTestId('composer-error')).toHaveCount(0)
    await page.screenshot({ path: info.outputPath('stranded-released.png') })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('OW5 routing reload: a held Reload routing rules is enabled again after the reconnect and reads its plain label', async ({ page }, info) => {
  const root = await pagingTeam('kawai-pending-routing-')
  try {
    const tap = await tapLive(page)
    await page.goto('/')
    await createChat(page, root, 'Routing developer', 'devs')
    await page.evaluate(team => { window.location.hash = `#/team/${encodeURIComponent(team)}/mailbox` }, root)
    const panel = page.getByTestId('team-mailbox')
    await expect(panel).toBeVisible()
    const toggle = panel.getByTestId('mailbox-section-toggle-Routing')
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()

    tap.holdWhile(frame => frame.type === 'team-mailbox-rules-result')
    const reload = panel.getByRole('button', { name: 'Reload routing rules' })
    await expect(reload).toBeEnabled()
    await reload.click()
    const reloading = panel.getByRole('button', { name: 'Reloading…' })
    await expect(reloading).toBeDisabled()
    await expect.poll(() => tap.frames('team-mailbox-reload-rules').length).toBe(1)

    tap.drop()
    await expect.poll(() => tap.connections()).toBe(2)
    await expect(reload).toBeEnabled()
    await expect(reload).toHaveText('Reload routing rules')
    await expect(reloading).toHaveCount(0)
    await page.screenshot({ path: info.outputPath('routing-released.png') })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

/**
 * Seed one recorded violation by `session` on the isolated database, so the
 * Audit tab offers Acknowledge on its row.
 */
function seedViolation(root: string, session: string): string {
  const dbPath = process.env.KAWAI_DB_PATH!
  if (!dbPath.startsWith(process.env.E2E_TMUX_TMPDIR!)) throw new Error('Refuse seeding a non-isolated database')
  return JSON.parse(execFileSync('bun', ['-e', `
    import { Database } from 'bun:sqlite';
    import { OutboundStore } from './src/server/outbound/store';
    import { resolveTeam } from './src/server/team/teamIdentity';
    import { retryOnSqliteBusy } from './src/server/__tests__/sqliteBusyRetry';
    const [file, input] = JSON.parse(await Bun.stdin.text());
    const { teamId } = await resolveTeam(input.root);
    const db = new Database(file); db.exec('PRAGMA busy_timeout = 5000');
    const store = new OutboundStore(db);
    const id = 'obc-' + crypto.randomUUID();
    const out = await retryOnSqliteBusy(() => db.transaction(() => {
      store.insertCall({ id, teamId, sessionId: input.session, spawnId: 'seed', tool: 'Bash', toolUseId: 'seed-' + id,
        command: 'gh issue create -R other/repo --title x', truncated: false, rule: 'gh-write', verdict: 'violation',
        destination: 'github:other/repo', matches: '[]', classifierVersion: 3, cwd: input.root, createdAt: new Date().toISOString() });
      return id;
    }).immediate());
    console.log(JSON.stringify(out)); db.close();
  `], { cwd: process.cwd(), input: JSON.stringify([dbPath, { root, session }]), encoding: 'utf8' }))
}

test('Metrics Refresh: a double click sends one keyed frame and reads "Refreshing…" while its result is held, though its snapshot landed', async ({ page }, info) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kawai-pending-refresh-')))
  mkdirSync(join(root, '.kawai/groups'), { recursive: true })
  writeFileSync(join(root, '.kawai/groups/devs.md'), '---\nlabel: Developers\n---\nBuild features')
  try {
    const tap = await tapSocket(page)
    await page.goto('/')
    await createChat(page, root, 'Refresh developer', 'devs')
    await page.evaluate(team => { window.location.hash = `#/team/${encodeURIComponent(team)}/metrics/7d` }, root)
    const controls = page.getByTestId('metrics-controls')
    const refresh = controls.getByTestId('metrics-refresh')
    const computed = controls.getByTestId('metrics-computed-at')
    await expect(page.getByTestId('metrics-view')).toBeVisible()
    // The tab's own open answered first: its snapshot landed and the shared loading flag is clear before the case starts.
    await expect.poll(() => tap.landed('process-metrics-snapshot').length).toBeGreaterThan(0)
    await expect(computed).not.toContainText('Loading')
    await expect(refresh).toHaveText('Refresh')
    const opened = tap.landed('process-metrics-snapshot').length

    // The result is held; its snapshot is not. A double click sends one keyed frame.
    tap.holdWhile(frame => frame.type === 'process-metrics-refresh-result')
    await refresh.dblclick()
    await expect(refresh).toHaveText('Refreshing…')
    await expect(refresh).toBeDisabled()
    await expect(refresh).toHaveAttribute('aria-busy', 'true')
    const frames = tap.frames('process-metrics-refresh') as Array<{ requestId?: string }>
    expect(frames).toHaveLength(1)
    expect(frames[0]!.requestId).toEqual(expect.any(String))
    // The refresh's own snapshot reached the page (the shared flag cleared), its result is still held, and Refresh keeps its label.
    await expect.poll(() => tap.landed('process-metrics-snapshot').length).toBeGreaterThan(opened)
    expect(tap.landed('process-metrics-refresh-result')).toHaveLength(0)
    await expect(computed).not.toContainText('Loading')
    await expect(refresh).toHaveText('Refreshing…')
    await expect(refresh).toBeDisabled()
    await expect(refresh).toHaveAttribute('aria-busy', 'true')
    await page.screenshot({ path: info.outputPath('metrics-refresh-pending.png') })

    // Its result releases it: idle again, no refusal, and still the one frame.
    tap.release()
    await expect(refresh).toHaveText('Refresh')
    await expect(refresh).toBeEnabled()
    await expect(refresh).not.toHaveAttribute('aria-busy', 'true')
    await expect(controls.getByRole('alert')).toHaveCount(0)
    expect(tap.frames('process-metrics-refresh')).toHaveLength(1)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('audit Acknowledge: the confirm reads "Acknowledging…" while its result is held, with Cancel disabled, and the dialog closes at it', async ({ page }, info) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kawai-pending-ack-')))
  mkdirSync(join(root, '.kawai/groups'), { recursive: true })
  writeFileSync(join(root, '.kawai/groups/devs.md'), '---\nlabel: Developers\n---\nBuild features')
  try {
    const tap = await tapSocket(page)
    await page.goto('/')
    const dev = await createChat(page, root, 'Acknowledge developer', 'devs')
    seedViolation(root, dev)
    await page.evaluate(team => { window.location.hash = `#/team/${encodeURIComponent(team)}/audit` }, root)
    const rows = page.locator('[data-testid^="audit-row-"]')
    await expect(rows).toHaveCount(1, { timeout: 30_000 })
    const counts = page.getByTestId('audit-counts')
    await expect(counts).toContainText('Unacknowledged 1')

    // The result is held: one acknowledge frame, the confirm busy, and the dialog's other controls disabled.
    tap.holdWhile(frame => frame.type === 'team-audit-result')
    await page.getByTestId('audit-acknowledge').click()
    const dialog = page.getByTestId('audit-ack-dialog')
    await expect(dialog).toBeVisible()
    await dialog.getByLabel('Acknowledgement note').fill('known fork, fine for now')
    const confirm = dialog.getByTestId('audit-ack-confirm')
    await confirm.dblclick()
    await expect(confirm).toHaveText('Acknowledging…')
    await expect(confirm).toBeDisabled()
    await expect(confirm).toHaveAttribute('aria-busy', 'true')
    await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled()
    await expect(dialog.getByLabel('Acknowledgement note')).toBeDisabled()
    expect(tap.frames('team-audit-acknowledge')).toHaveLength(1)
    await page.screenshot({ path: info.outputPath('audit-acknowledge-pending.png') })

    // Its success retires the command: the dialog closes and the count follows.
    tap.release()
    await expect(page.getByTestId('audit-ack-dialog')).toHaveCount(0)
    await expect(counts).toContainText('Unacknowledged 0')
    expect(tap.frames('team-audit-acknowledge')).toHaveLength(1)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
