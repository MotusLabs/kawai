// Held messages on the development fixture (chat-held-messages A9): Enter
// during a running turn holds the message server-side and shows it above the
// composer; cancel removes one row; the turn's end sends the rest; Stop hands
// the held text back to the composer. The fixture's "approval" turn stays
// open until its card is answered, so the turn runs exactly as long as the
// test needs.
import { expect, test, type Page } from '@playwright/test'
import { killChat } from './support/chatHeader'

test.skip(process.env.AGENTBOARD_CHAT_FIXTURE !== '1', 'Requires the development chat fixture')

/** A fresh chat (the fixture's seeded one carries other specs' state). */
async function newChat(page: Page, name: string) {
  await page.goto('/')
  await expect(page.locator('[data-session-id^="chat-"]').first()).toBeVisible()
  await page.getByRole('button', { name: 'New session', exact: true }).first().click()
  const dialog = page.getByRole('dialog', { name: 'New Session' })
  await expect(dialog.getByLabel('Session kind')).toHaveValue('chat')
  await dialog.getByLabel('Project Path').fill(process.cwd())
  await dialog.getByLabel('Display Name').fill(name)
  await dialog.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(page.getByTestId('chat-view')).toContainText(name)
}

/** Open a turn that waits on its approval card. */
async function openApprovalTurn(page: Page) {
  await page.getByLabel('Message Claude').fill('approval')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Allow', exact: true })).toBeVisible()
}

async function hold(page: Page, text: string) {
  const composer = page.getByLabel('Message Claude')
  await composer.fill(text)
  await composer.press('Enter')
  await expect(composer).toHaveValue('')
}

const userBubbles = (page: Page, text: string) =>
  page.getByTestId('chat-transcript').getByText(text, { exact: true })

test('messages sent during a turn are held, one is cancelled, and the other is sent when the turn ends', async ({ page }, info) => {
  await newChat(page, 'Held messages')
  await openApprovalTurn(page)
  await expect(page.getByRole('button', { name: 'Queue', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Send now', exact: true })).toBeVisible()
  await hold(page, 'held one')
  await hold(page, 'held two')
  const rows = page.getByTestId('held-message')
  await expect(rows).toHaveCount(2)
  await expect(rows.nth(0)).toContainText('held one')
  await expect(rows.nth(1)).toContainText('held two')
  await expect(userBubbles(page, 'held one')).toHaveCount(0)
  await expect(userBubbles(page, 'held two')).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('held-two-rows.png') })

  await rows.nth(0).getByRole('button', { name: 'Cancel queued message' }).click()
  await expect(rows).toHaveCount(1)
  await expect(rows.nth(0)).toContainText('held two')

  await page.getByRole('button', { name: 'Allow', exact: true }).click()
  await expect(page.getByTestId('chat-transcript')).toContainText('Request accepted.')
  await expect(userBubbles(page, 'held two')).toHaveCount(1)
  await expect(rows).toHaveCount(0)
  await expect(userBubbles(page, 'held one')).toHaveCount(0)
  await killChat(page)
})

test('Stop returns the held text to the composer', async ({ page }) => {
  await newChat(page, 'Held stop')
  await openApprovalTurn(page)
  await hold(page, 'bring me back')
  await expect(page.getByTestId('held-message')).toHaveCount(1)
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect(page.getByLabel('Message Claude')).toHaveValue('bring me back')
  await expect(page.getByTestId('held-message')).toHaveCount(0)
  await expect(userBubbles(page, 'bring me back')).toHaveCount(0)
  await killChat(page)
})
