// Auto-approve policy in a real browser against the development fixture:
// the header toggle switches the policy live, a pending approval resolves
// when auto turns on, later tool uses run without cards, questions still
// ask under auto, a second tab sees the switch, and the archived read-only
// view hides the control. A grant names its tool call, so the mark is the
// first line of the expanded tool entry and no "Auto-approved" row is drawn
// (quiet-tool-rows D5, tasks 4.4).
import { expect, test, type Locator, type Page } from '@playwright/test'
import { killChat, archiveChat } from './support/chatHeader'

// Serial: the app selects every newly created session on every client
// (App.tsx session-created), so parallel chat creations yank each test's
// open view. One worker, one session alive at a time.
test.describe.configure({ mode: 'serial' })

test.skip(process.env.KAWAI_CHAT_FIXTURE !== '1', 'Requires the development chat fixture')

async function createChat(page: Page, name: string) {
  await page.goto('/')
  await page.getByRole('button', { name: 'New session', exact: true }).first().click()
  const dialog = page.getByRole('dialog', { name: 'New Session' })
  await dialog.getByLabel('Session kind').selectOption('chat')
  await dialog.getByLabel('Project Path').fill(process.cwd())
  await dialog.getByLabel('Display Name').fill(name)
  await dialog.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(page.getByTestId('chat-view')).toContainText(name)
}

async function send(page: Page, text: string) {
  await page.getByLabel('Message Claude').fill(text)
  await page.getByRole('button', { name: 'Send', exact: true }).click()
}

const toggle = (page: Page) => page.getByTestId('chat-approval-policy')
const transcript = (page: Page) => page.getByTestId('chat-transcript')
/** The plain tool entries (a call drawn as one row per tool use). */
const toolEntries = (page: Page) => transcript(page).locator('details[data-anchor-id^="tool:"]')

/** Expand a tool entry and read its mark: the body's first line, never the summary. */
async function expectAutoApproved(entry: Locator) {
  await expect(entry.locator('summary')).toContainText('Bash')
  await expect(entry.locator('summary')).not.toContainText('Auto-approved')
  await expect(entry.getByTestId('tool-auto-approved')).toBeHidden()
  await entry.locator('summary').click()
  const mark = entry.getByTestId('tool-auto-approved')
  await expect(mark).toBeVisible()
  await expect(mark).toHaveText('Auto-approved')
  await expect(entry.locator(':scope > :nth-child(2)')).toHaveAttribute('data-testid', 'tool-auto-approved')
}

test('switching to auto resolves a pending approval and skips later cards', async ({ page }, info) => {
  await createChat(page, 'auto-policy')
  await expect(toggle(page)).toHaveAttribute('aria-checked', 'false')

  // Manual: a Bash approval surfaces as a card.
  await send(page, 'approval')
  await expect(page.getByRole('button', { name: 'Allow', exact: true })).toBeVisible()
  await page.screenshot({ path: info.outputPath('1-manual-approval-card.png') })

  // Flip the switch: the card resolves, the notice appears, and the
  // fixture's tool use proceeds ("Request accepted."). The grant names its
  // call: the tool entry carries the mark and no auto-approved row appears.
  await toggle(page).click()
  await expect(toggle(page)).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByRole('button', { name: 'Allow', exact: true })).toHaveCount(0)
  await expect(transcript(page)).toContainText('Auto-approve on')
  await expect(transcript(page)).toContainText('Request accepted.')
  await expect(toolEntries(page)).toHaveCount(1)
  await expectAutoApproved(toolEntries(page).first())
  await expect(page.getByTestId('auto-approved')).toHaveCount(0)

  // The next tool use never shows a card and is marked the same way.
  await send(page, 'approval')
  await expect(transcript(page).getByText('Request accepted.')).toHaveCount(2)
  await expect(page.getByRole('button', { name: 'Allow', exact: true })).toHaveCount(0)
  await expect(toolEntries(page)).toHaveCount(2)
  await expectAutoApproved(toolEntries(page).nth(1))
  await expect(page.getByTestId('auto-approved')).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('2-auto-no-cards.png') })

  await killChat(page)
})

test('questions still ask under auto', async ({ page }, info) => {
  await createChat(page, 'auto-question')
  await toggle(page).click()
  await expect(toggle(page)).toHaveAttribute('aria-checked', 'true')

  await send(page, 'question')
  await expect(page.getByRole('group', { name: 'Which color?' })).toBeVisible()
  await page.getByLabel('Blue').check()
  await page.getByRole('button', { name: 'Submit answers' }).click()
  await expect(transcript(page)).toContainText('Request accepted.')
  await page.screenshot({ path: info.outputPath('3-question-under-auto.png') })

  await killChat(page)
})

test('a second tab sees the same policy switch', async ({ page, context }, info) => {
  await createChat(page, 'auto-two-tabs')
  const other = await context.newPage()
  await other.goto('/')
  await other.getByText('auto-two-tabs', { exact: false }).first().click()
  await expect(other.getByTestId('chat-view')).toContainText('auto-two-tabs')
  await expect(toggle(other)).toHaveAttribute('aria-checked', 'false')

  await toggle(page).click()
  await expect(toggle(page)).toHaveAttribute('aria-checked', 'true')
  await expect(toggle(other)).toHaveAttribute('aria-checked', 'true')
  await expect(transcript(other)).toContainText('Auto-approve on')
  await page.screenshot({ path: info.outputPath('4-second-tab-sees-switch.png') })

  await other.close()
  await killChat(page)
})

test('the archived read-only view hides the approval-policy control', async ({ page }, info) => {
  await createChat(page, 'auto-archive')
  await toggle(page).click()
  await expect(toggle(page)).toHaveAttribute('aria-checked', 'true')

  await archiveChat(page)
  // The selected archived chat remains open read-only without expanding Archive.
  await expect(page.getByTestId('chat-archived-bar')).toBeVisible()
  await expect(page.getByTestId('chat-view')).toContainText('Archived')
  await expect(toggle(page)).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('5-archived-hides-toggle.png') })

  // Kill remains the only permanent removal; it also cleans the session up.
  await killChat(page)
})
