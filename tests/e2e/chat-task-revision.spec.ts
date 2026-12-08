// Browser walkthrough of task-revision publication against the SDK-free
// fixture (task-revision-publication 6.2, E09): a task assigned to a fixture
// developer; Save draft leaves the shown revision alone; Publish revision
// records revision 2 with its rationale and its holder reads Not notified;
// Notify queues one notice that confirms its receipt in the fixture transcript
// and settles Delivered (while staying not acknowledged). Revision 3 then
// seeds an uncertain notice through the real stores so the Resolve-in-Mailbox
// -> Discard -> Failed -> Retry notification walk stays covered without
// creating a new revision. Run on its own fixture port; never against a live
// kawai (the suite's teardown is scoped to its private tmux socket).
import { expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { clickTeamTab, ensureSessions, openSession } from './support/teamAreas'

test.skip(process.env.KAWAI_CHAT_FIXTURE !== '1', 'Requires development chat fixture')

function teamRoot() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kawai-task-revision-')))
  mkdirSync(join(root, '.kawai/groups'), { recursive: true })
  writeFileSync(join(root, '.kawai/groups/leads.md'), '---\nlabel: Team leads\n---\nCoordinate work')
  writeFileSync(join(root, '.kawai/groups/devs.md'), '---\nlabel: Developers\nmax: 3\n---\nBuild features')
  return root
}

async function createChat(page: Page, root: string, name: string, group: string) {
  await ensureSessions(page)
  await page.getByRole('button', { name: 'New session', exact: true }).first().click()
  const dialog = page.getByRole('dialog', { name: 'New Session' })
  await dialog.getByLabel('Project Path').fill(root)
  await expect(dialog.getByLabel('Group').locator('option', { hasText: 'Developers' })).toHaveCount(1)
  await dialog.getByLabel('Group').selectOption(group)
  await dialog.getByLabel('Display Name').fill(name)
  await dialog.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(page.getByTestId('chat-view')).toContainText(name)
  return (await page.locator('[data-session-id^="chat-"]').filter({ hasText: name }).first().getAttribute('data-session-id'))!
}

async function makeIdle(page: Page, session: string) {
  await openSession(page, session)
  await page.getByLabel('Message Claude').fill('hello')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(page.getByTestId('chat-status')).toHaveText('waiting', { timeout: 15_000 })
}

/** Open the Tasks view through the Team button or the page's own tab (team-workspace-pages 4.1). */
async function openTasks(page: Page) {
  const button = page.getByTestId('chat-team-button')
  if (await button.isVisible().catch(() => false)) await button.click()
  await clickTeamTab(page, 'tasks')
  await expect(page.getByTestId('team-tasks')).toBeVisible()
}

/** Expand a Mailbox section if it is collapsed (idempotent). */
async function expandSection(page: import('@playwright/test').Page, name: string) {
  const toggle = page.getByTestId(`mailbox-section-toggle-${name}`)
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
}

/**
 * Seed one uncertain revision notice through the real TaskStore/MailboxStore in
 * a single immediate transaction on the isolated e2e database so the live
 * server never dispatches it as queued.
 */
function seedUncertainRevisionNotice(taskId: string, revisionNumber: number) {
  const dbPath = process.env.KAWAI_DB_PATH!
  if (!dbPath || !process.env.E2E_TMUX_TMPDIR || !dbPath.startsWith(process.env.E2E_TMUX_TMPDIR)) {
    throw new Error('Refuse seeding a non-isolated database')
  }
  execFileSync('bun', ['-e', `
    import { Database } from 'bun:sqlite';
    import { AssignmentStore } from './src/server/team/assignmentStore';
    import { MailboxStore } from './src/server/team/mailboxStore';
    import { TaskStore } from './src/server/team/taskStore';
    import { retryOnSqliteBusy } from './src/server/__tests__/sqliteBusyRetry';
    const { dbPath, taskId, revisionNumber } = JSON.parse(await Bun.stdin.text());
    const db = new Database(dbPath);
    db.exec('PRAGMA busy_timeout = 5000');
    const mail = new MailboxStore(db);
    const assignments = new AssignmentStore(db, mail);
    const tasks = new TaskStore(db, mail, assignments);
    await retryOnSqliteBusy(() => db.transaction(() => {
      const task = tasks.get(taskId);
      if (!task) throw new Error('Task not found: ' + taskId);
      const revision = tasks.revisions(taskId).find(entry => entry.revision === revisionNumber);
      if (!revision) throw new Error('Revision not found: ' + revisionNumber);
      const sent = tasks.notices!.write(task, revision, {
        requestKey: 'seed-uncertain-' + crypto.randomUUID(),
        sender: { actor: { kind: 'human', sessionId: null }, fromGroup: null, originPath: task.teamId },
        sessionExists: () => true,
      });
      if (sent.length !== 1) throw new Error('Expected 1 notice holder, got ' + sent.length);
      const [{ sessionId, messageId }] = sent;
      mail.claim(messageId, sessionId);
      mail.markPushed(messageId);
      mail.holdUncertain(messageId, 'transcript-unavailable-or-torn');
    }).immediate());
    db.close();
  `], { cwd: process.cwd(), input: JSON.stringify({ dbPath, taskId, revisionNumber }), encoding: 'utf8' })
}

test('E09: draft, publish, notify delivery, and an uncertain notice resolved in the Mailbox and retried', async ({ page }, info) => {
  const root = teamRoot()
  try {
    await page.goto('/')
    const lead = await createChat(page, root, 'Revision lead', 'leads')
    const dev = await createChat(page, root, 'Revision developer', 'devs')
    await makeIdle(page, dev)
    await openSession(page, lead)
    await openTasks(page)
    const panel = page.getByTestId('team-tasks')

    // Assign the task; the developer claims the instruction.
    await panel.locator('summary', { hasText: 'New task' }).click()
    await panel.getByLabel('Task title').fill('Export')
    await panel.getByLabel('Task direction').fill('Ship a CSV export')
    await panel.getByLabel('Assignment target kind').selectOption('group')
    await panel.getByLabel('Assignment group').selectOption('devs')
    await panel.getByLabel('Assignment instruction').fill('Please build it')
    await panel.getByTestId('task-create-assign-button').click()
    await expect(page.getByTestId('task-outstanding-assignment')).toContainText('claimed by Revision developer', { timeout: 20_000 })
    const detail = page.getByTestId('task-detail')
    const taskId = (await detail.getAttribute('data-task-id'))!

    // Save draft: the shown direction and revision stay put.
    await detail.getByLabel('Draft direction').fill('Ship CSV and JSON exports')
    await detail.getByLabel('Rationale').fill('Customer asked for JSON')
    await detail.getByTestId('task-save-draft').click()
    await expect(detail.getByTestId('task-draft-status')).toContainText('based on revision 1 · not published')
    await expect(detail.getByTestId('task-direction')).toHaveText('Ship a CSV export')
    await expect(detail).toContainText('revision 1')
    await page.screenshot({ path: info.outputPath('draft-saved.png') })

    // Publish revision 2: rationale in the history; its holder is Not notified.
    await detail.getByTestId('task-publish').click()
    await expect(detail.getByTestId('task-direction')).toHaveText('Ship CSV and JSON exports')
    await expect(detail.getByTestId('task-draft-status')).toHaveCount(0)
    const historyToggle = detail.getByTestId('task-section-toggle-Revision history')
    await expect(historyToggle).toHaveAttribute('aria-expanded', 'false')
    await historyToggle.click()
    await expect(detail.getByTestId('revision-rationale')).toHaveText('Rationale: Customer asked for JSON')
    const publication = detail.locator('[data-testid="task-publication"][data-revision="2"]')
    const recipient = publication.getByTestId('task-publication-recipient')
    await expect(recipient.getByTestId('recipient-notice')).toHaveText('Not notified')
    await expect(recipient.getByTestId('recipient-acknowledged')).toHaveText('not acknowledged')
    await page.screenshot({ path: info.outputPath('published.png') })

    // Notify revision 2: fixture confirms its receipt, so it settles Delivered while remaining unacknowledged.
    await publication.getByTestId('task-notify').click()
    await expect(recipient.getByTestId('recipient-notice')).toHaveText('Delivered', { timeout: 30_000 })
    await expect(recipient.getByTestId('recipient-delivered')).toHaveText('delivered revision 2')
    await expect(recipient.getByTestId('recipient-acknowledged')).toHaveText('not acknowledged')
    await expect(publication.getByTestId('task-notify')).toHaveCount(0)
    await page.screenshot({ path: info.outputPath('notice-delivered.png') })

    // Publish revision 3 and seed an uncertain notice for it so the Mailbox resolution and Retry walk stays exercised.
    await detail.getByLabel('Draft direction').fill('Ship CSV, JSON, and NDJSON exports')
    await detail.getByLabel('Rationale').fill('Streaming export requested')
    await detail.getByTestId('task-publish').click()
    await expect(detail.getByTestId('task-direction')).toHaveText('Ship CSV, JSON, and NDJSON exports')
    const pub3 = detail.locator('[data-testid="task-publication"][data-revision="3"]')
    const rec3 = pub3.getByTestId('task-publication-recipient')
    await expect(rec3.getByTestId('recipient-notice')).toHaveText('Not notified')
    seedUncertainRevisionNotice(taskId, 3)

    // Reopen the task detail so it picks up the seeded uncertain revision 3 notice.
    await panel.getByRole('button', { name: 'All tasks' }).click()
    await panel.locator(`[data-task-id="${taskId}"]`).first().locator('button').first().click()
    await expect(page.getByTestId('task-detail')).toHaveAttribute('data-task-id', taskId)
    await expect(rec3.getByTestId('recipient-notice')).toHaveText('Uncertain', { timeout: 15_000 })
    await expect(pub3.getByTestId('task-notify')).toHaveCount(0)
    await page.screenshot({ path: info.outputPath('notice-uncertain.png') })

    // Resolve it in the Mailbox: discard it there, and the detail shows the notice Failed.
    await rec3.getByTestId('recipient-open-mailbox').click()
    const mailbox = page.getByTestId('team-mailbox')
    await expandSection(page, 'Held for review')
    const notice = mailbox.locator('article').filter({ hasText: 'revision 3 published by the human' })
    await notice.getByRole('button', { name: 'Discard', exact: true }).click()
    await expect(notice).toHaveCount(0)
    // Back to the task: the Tasks tab keeps its selection across tab visits.
    await openTasks(page)
    await expect(page.getByTestId('task-detail')).toHaveAttribute('data-task-id', taskId)
    await expect(rec3.getByTestId('recipient-notice')).toHaveText(/^Failed/, { timeout: 15_000 })

    // Retry notification: sends one new notice that settles Delivered, and the task stays at revision 3.
    await pub3.getByTestId('task-retry-notification').click()
    await expect(rec3.getByTestId('recipient-notice')).toHaveText('Delivered', { timeout: 30_000 })
    await expect(rec3.getByTestId('recipient-delivered')).toHaveText('delivered revision 3')
    await expect(detail.getByTestId('message-row').filter({ hasText: 'revision 3 published by the human' })).toHaveCount(2, { timeout: 15_000 })
    await expect(detail).toContainText('revision 3')
    await expect(detail.locator('[data-testid="task-publication"]')).toHaveCount(2)
    await page.screenshot({ path: info.outputPath('retried.png') })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
