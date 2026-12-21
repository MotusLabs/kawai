// Browser oracle OW5 for team-pending-feedback (design.md D7, D7b and
// "Production wiring" OW5): Threads paging, stranded waits and the routing
// reload, through the production client router, against a seeded team on the
// SDK-free fixture. The page's socket goes through `tapLive` (in
// support/pendingFeedback.ts, shared with team-pending-feedback.spec.ts):
// chosen server frames are held and released one at a time, and the socket
// can be closed so the client reconnects; frames held for a closed socket are
// dropped with it, as a real lost connection drops them. Written for CI; run
// locally only from a disposable checkout on a spare E2E_PORT (the suite
// teardown must not touch a live kawai).
import { expect, test } from '@playwright/test'
import { rmSync } from 'node:fs'
import { createChat, openThreads, pagingTeam, seedPages, tapLive } from './support/pendingFeedback'

test.skip(process.env.KAWAI_CHAT_FIXTURE !== '1', 'Requires development chat fixture')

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
