// Team mode walkthroughs against the SDK-free fixture (team-workspace-redesign
// checkpoints 1, 2, 4 and 5; AX1, N1). Checkpoint 1: the navigator's Team
// entry renders the Team shell on Today with no session navigator, a legacy
// Mailbox link replaces into Conversations › Delivery, Sessions keeps the
// chat, Back returns, and an agent row's chat offers Back to Team (M1, M3–M5,
// M8, L6). Checkpoint 2: an approval answered from Today's Needs you leaves
// the queue; the same approval answered from a stale second view is refused
// inline (TD1, C1), keyboard only with a visible focus ring (AX1).
// Checkpoint 4: a held message in a thread shows Retry and Discard, Discard
// takes effect, and a refused Retry renders inline (CV2). Checkpoint 5: at
// 390×844 the shell renders the bottom bar and the phone inbox with 44 px
// targets; a decision is sent once after 10 s with its command id, also after
// leaving the answer view; another client answering the card cancels the
// pending send with a notice (N1, N2, N4, N5). Fixture agents cannot call
// MCP tools, so the plan and its card are seeded with the server's own
// stores. Written for CI; run locally only on a spare E2E_PORT after `bun run build`.
import { expect, test, type Locator, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import type { ClientMessage, ServerMessage } from '../../src/shared/types'
import { createChat, resultsTeam, say } from './support/taskResults'
import { discardMail, seedMail } from './support/workspaceSeed'
import { openSession, openToday } from './support/teamAreas'

test.skip(process.env.AGENTBOARD_CHAT_FIXTURE !== '1', 'Requires development chat fixture')
test.describe.configure({ mode: 'serial' })

const hashOf = (teamKey: string, rest: string) => `#/team/${encodeURIComponent(teamKey)}/${rest}`
const go = (page: Page, teamKey: string, rest: string) =>
  page.evaluate(hash => { window.location.hash = hash }, hashOf(teamKey, rest))

/** One approved plan with an owner-addressed decision card, written by tests/e2e/fixtures/teamModeSeed.ts. */
function seedDecision(repo: string, lead: string, title: string, question: string): { planId: string; cardId: string } {
  const stdout = execFileSync('bun', ['tests/e2e/fixtures/teamModeSeed.ts'], {
    input: JSON.stringify({ repo, lead, title, question, options: ['Narrow', 'Wide'] }), encoding: 'utf8',
  })
  const line = stdout.split('\n').find(entry => entry.startsWith('TEAM_MODE_SEED '))
  if (!line) throw new Error('No isolated team mode seed was written')
  return JSON.parse(line.slice('TEAM_MODE_SEED '.length)) as { planId: string; cardId: string }
}

/** Press Tab until `target` holds focus — the keyboard-only way there. */
async function tabTo(page: Page, target: Locator, limit = 80) {
  for (let step = 0; step < limit; step++) {
    if (await target.evaluate(el => el === document.activeElement).catch(() => false)) return
    await page.keyboard.press('Tab')
  }
  throw new Error('Tab never reached the target')
}

/** The focused control draws the Team focus ring (AX1). */
async function expectFocusRing(target: Locator) {
  await expect(target).toBeFocused()
  const ring = await target.evaluate(el => { const style = getComputedStyle(el); return { style: style.outlineStyle, width: parseFloat(style.outlineWidth) } })
  expect(ring.style).toBe('solid')
  expect(ring.width).toBeGreaterThanOrEqual(2)
}

/** Record the frames a page sends, by type, with the time each left. */
async function recordSent(page: Page, types: ReadonlySet<string>, hold?: { frozen: boolean }) {
  const sent: Array<{ at: number; message: ClientMessage }> = []
  await page.routeWebSocket(/\/ws(?:\?|$)/, socket => {
    const server = socket.connectToServer()
    socket.onMessage(raw => {
      if (typeof raw === 'string') {
        const message = JSON.parse(raw) as ClientMessage
        if (types.has(message.type)) sent.push({ at: Date.now(), message })
      }
      server.send(raw)
    })
    server.onMessage(raw => {
      // A frozen view keeps its last workspace snapshot: the stale view of C1.
      if (hold?.frozen && typeof raw === 'string') {
        const type = (JSON.parse(raw) as ServerMessage).type
        if (type === 'team-workspace' || type === 'team-workspace-snapshot') return
      }
      socket.send(raw)
    })
  })
  return sent
}

test('Checkpoint 1: the Team entry opens Today with no navigator; a legacy link replaces; Sessions, Back, and Back to Team', async ({ page }) => {
  const team = resultsTeam()
  try {
    await page.goto('/')
    const lead = await createChat(page, team.root, 'TM shell lead', 'leads')
    await page.locator(`[data-testid="team-entry"][data-team-key="${team.root}"]`).click()
    await expect(page.getByTestId('team-shell')).toBeVisible()
    await expect(page.getByTestId('team-area-body-today')).toBeVisible()
    await expect(page.getByTestId('team-area-today')).toHaveAttribute('aria-current', 'page')
    // Team mode mounts no session navigator.
    await expect(page.getByTestId('sessions-shell')).toHaveCount(0)
    await expect(page.locator(`[data-session-id="${lead}"]`)).toHaveCount(0)
    // L6: a former Mailbox link opens Conversations › Delivery and replaces the URL without a history entry.
    const before = await page.evaluate(() => history.length)
    await go(page, team.root, 'mailbox')
    await expect(page.getByTestId('team-mailbox')).toBeVisible()
    await expect(page).toHaveURL(/\/conversations\/delivery$/)
    expect(await page.evaluate(() => history.length)).toBe(before + 1)
    await go(page, team.root, 'agents')
    await expect(page.getByTestId('agents')).toBeVisible()
    // M3: Sessions shows the selected chat and leaves the team route.
    await page.getByTestId('mode-sessions').click()
    await expect(page.getByTestId('sessions-shell')).toBeVisible()
    await expect(page.getByTestId('chat-name')).toHaveText('TM shell lead')
    expect(page.url()).not.toContain('#/team/')
    // M8: Back returns to the team location.
    await page.goBack()
    await expect(page.getByTestId('agents')).toBeVisible()
    // M4–M5: an agent row opens its chat with Back to Team, which returns to Agents.
    await page.locator(`[data-testid="member-session"][data-session-id="${lead}"] button`).click()
    await expect(page.getByTestId('chat-name')).toHaveText('TM shell lead')
    await page.getByTestId('back-to-team').click()
    await expect(page.getByTestId('agents')).toBeVisible()
    await expect(page.getByTestId('team-area-agents')).toHaveAttribute('aria-current', 'page')
  } finally { rmSync(team.root, { recursive: true, force: true }) }
})

test('Checkpoint 2 + AX1: an approval answered from Today leaves the queue; the stale view is refused inline', async ({ page, browser }) => {
  const team = resultsTeam()
  const second = await browser.newPage()
  const hold = { frozen: false }
  try {
    await page.goto('/')
    const lead = await createChat(page, team.root, 'TM approval lead', 'leads')
    await say(page, lead, 'approval')
    await expect(page.getByRole('button', { name: 'Allow', exact: true })).toBeVisible()
    const approvalOf = (view: Page) => view.getByTestId('attention-human').locator('[data-kind="approval"]')
    // The second view opens the same item, then stops receiving workspace pushes.
    await recordSent(second, new Set(), hold)
    await second.goto(page.url().split('#')[0]!)
    await openToday(second, team.root)
    await approvalOf(second).getByTestId('attention-expand').click()
    await expect(second.getByTestId('today-approve')).toBeVisible()
    hold.frozen = true

    // Keyboard only, with a visible focus ring at each step.
    await openToday(page, team.root)
    await expect(approvalOf(page)).toHaveCount(1)
    const expand = approvalOf(page).getByTestId('attention-expand')
    await tabTo(page, expand)
    await expectFocusRing(expand)
    await page.keyboard.press('Enter')
    const approve = page.getByTestId('today-approve')
    await tabTo(page, approve)
    await expectFocusRing(approve)
    await page.keyboard.press('Enter')
    await expect(approvalOf(page)).toHaveCount(0, { timeout: 30_000 })

    // C1: the stale view's Approve is refused inline, and the chat resolved once.
    await second.getByTestId('today-approve').click()
    await expect(second.getByTestId('today-refusal')).toContainText('Refused')
    await openSession(page, lead)
    await expect(page.getByRole('button', { name: 'Allow', exact: true })).toHaveCount(0)
  } finally {
    await second.close()
    rmSync(team.root, { recursive: true, force: true })
  }
})

test('Checkpoint 4: a held message in a thread shows Retry and Discard; Discard takes effect; a refused Retry renders inline', async ({ page }) => {
  const team = resultsTeam()
  try {
    await page.goto('/')
    const lead = await createChat(page, team.root, 'TM thread lead', 'leads')
    const dev = await createChat(page, team.root, 'TM thread dev', 'devs')
    const held = seedMail({ root: team.root, fromSession: lead, fromGroup: 'leads', body: 'TM held one', toKind: 'session', toId: dev, uncertainFor: dev })
    const stale = seedMail({ root: team.root, fromSession: lead, fromGroup: 'leads', body: 'TM held two', toKind: 'session', toId: dev, uncertainFor: dev })
    // Rows seeded behind the server's back wait for a change; a turn in the team is the wake-up.
    await say(page, lead, 'hello')
    await expect(page.getByTestId('chat-transcript')).toContainText('Fixture response')
    await go(page, team.root, 'conversations/threads')
    const actions = (id: string) => page.locator(`[data-testid="mailbox-actions"][data-for-message="${id}"]`)
    for (const id of [held, stale]) {
      const toggle = page.locator(`[data-testid="thread-row"][data-thread-id="${id}"]`).getByTestId('thread-toggle')
      await expect(toggle).toBeVisible({ timeout: 30_000 })
      if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
      await expect(page.locator(`[data-message-id="${id}"]`).getByTestId('message-delivery').first()).toBeVisible()
      await expect(actions(id).getByTestId('mailbox-retry')).toBeVisible()
      await expect(actions(id).getByTestId('mailbox-discard')).toBeVisible()
    }
    // Discard sends the Mailbox's command: the message leaves the held state, so its actions go.
    await actions(held).getByTestId('mailbox-discard').click()
    await expect(actions(held).getByTestId('mailbox-discard')).toHaveCount(0, { timeout: 30_000 })
    // Discarded behind this view's back: its Retry is refused, inline.
    discardMail(stale)
    await actions(stale).getByTestId('mailbox-retry').click()
    await expect(actions(stale).getByRole('alert')).toBeVisible({ timeout: 30_000 })
  } finally { rmSync(team.root, { recursive: true, force: true }) }
})

test('Checkpoint 5: at 390×844 a decision is sent once after 10 s, also after leaving it; an answer elsewhere cancels with a notice', async ({ page, browser }) => {
  test.setTimeout(180_000)
  const team = resultsTeam()
  const second = await browser.newPage()
  try {
    const decides = await recordSent(page, new Set(['team-plan-decide']))
    await page.goto('/')
    const lead = await createChat(page, team.root, 'TM phone lead', 'leads')
    const first = seedDecision(team.root, lead, 'TM phone plan', 'TM which scope first?')
    const other = seedDecision(team.root, lead, 'TM phone plan two', 'TM which scope second?')
    // A turn in the team refreshes the snapshot with the seeded cards.
    await say(page, lead, 'hello')
    await expect(page.getByTestId('chat-transcript')).toContainText('Fixture response')
    await page.setViewportSize({ width: 390, height: 844 })
    await go(page, team.root, 'today')
    await expect(page.getByTestId('team-bottom-bar')).toBeVisible()
    await expect(page.getByTestId('team-rail')).toHaveCount(0)
    const phone = page.getByTestId('phone-today')
    const item = (cardId: string) => phone.locator(`[data-testid="phone-item"][data-item-id$=":${cardId}"]`)
    await expect(item(first.cardId)).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('phone-paused-banner')).toContainText('TM phone plan')
    // N1: every action target on the phone inbox and the bottom bar is at least 44×44 px.
    for (const target of await page.locator('[data-testid="phone-today"] button, [data-testid="team-bottom-bar"] button').all()) {
      const box = (await target.boundingBox())!
      expect(box.width).toBeGreaterThanOrEqual(44)
      expect(box.height).toBeGreaterThanOrEqual(44)
    }

    // N2 + N4: Send schedules; leaving for another area keeps Undo; one send at 10 s with the scheduled command id.
    await item(first.cardId).getByRole('button').first().click()
    await page.getByTestId('phone-decision-option').first().click()
    const scheduledAt = Date.now()
    await page.getByTestId('phone-decision-send').click()
    await expect(page.getByTestId('phone-decision-pending')).toContainText('Sending in')
    await page.getByTestId('phone-decision-close').click()
    await page.getByTestId('team-bottom-tasks').click()
    await expect(page.getByTestId('pending-answer-undo')).toBeVisible()
    expect(decides).toHaveLength(0)
    await expect.poll(() => decides.length, { timeout: 20_000 }).toBe(1)
    const [sent] = decides
    expect(sent!.at - scheduledAt).toBeGreaterThanOrEqual(9_000)
    expect(sent!.message).toMatchObject({ type: 'team-plan-decide', planId: first.planId, cardId: first.cardId, optionIndex: 1 })
    await page.waitForTimeout(2_000)
    expect(decides).toHaveLength(1)

    // N5: another client answers the second card before the deadline: the pending send is cancelled with a notice.
    await page.getByTestId('team-bottom-today').click()
    await expect(item(other.cardId)).toBeVisible({ timeout: 30_000 })
    await item(other.cardId).getByRole('button').first().click()
    await page.getByTestId('phone-decision-option').nth(1).click()
    await page.getByTestId('phone-decision-send').click()
    await second.goto(page.url().split('#')[0]!)
    await openToday(second, team.root)
    const card = second.getByTestId('attention-human').locator('[data-testid="attention-item"]').filter({ hasText: 'TM which scope second?' })
    await card.getByTestId('attention-expand').click()
    await second.getByTestId('plan-decision-answer').click()
    const dialog = second.getByTestId('plan-decision-answer-dialog')
    await dialog.getByLabel('Option 1: Narrow').check()
    await dialog.getByLabel('answer rationale').fill('Decided on the desktop')
    await second.getByTestId('plan-decision-answer-confirm').click()
    await expect(page.getByText(/answered elsewhere/).first()).toBeVisible({ timeout: 20_000 })
    await page.waitForTimeout(11_000)
    expect(decides.filter(entry => (entry.message as { cardId?: string }).cardId === other.cardId)).toHaveLength(0)
  } finally {
    await second.close()
    rmSync(team.root, { recursive: true, force: true })
  }
})
