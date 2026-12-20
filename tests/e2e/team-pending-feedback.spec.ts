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
// stays queued (Cancel offered) instead of being delivered at once. The OW5
// cases (Threads paging, stranded waits, routing reload) live in
// team-pending-feedback-ow5.spec.ts, and the shared helpers in
// support/pendingFeedback.ts. Written for CI; run locally only from a
// disposable checkout on a spare E2E_PORT (the suite teardown must not touch
// a live kawai).
import { expect, test } from '@playwright/test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ClientMessage } from '../../src/shared/types'
import { createChat, openDelivery, openStrategy, seedDead, seedReworkTask, seedViolation, store, tapSocket } from './support/pendingFeedback'

test.skip(process.env.KAWAI_CHAT_FIXTURE !== '1', 'Requires development chat fixture')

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
