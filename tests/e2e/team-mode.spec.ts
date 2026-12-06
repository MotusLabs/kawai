// Team mode walkthroughs against the SDK-free fixture (team-workspace-redesign
// checkpoints 1–5; AX1, N1). Checkpoint 1: the navigator's Team entry renders
// the Team shell on Today with no session navigator, a legacy Mailbox link
// replaces into Conversations › Delivery, Sessions keeps the chat, Back
// returns, and an agent row's chat offers Back to Team (M1, M3–M5, M8, L6).
// Checkpoint 2: an approval answered from Today's Needs you leaves the queue;
// the same approval answered from a stale second view is refused inline
// (TD1, C1), keyboard only with a visible focus ring (AX1). Checkpoint 3: a
// task with three failing review rounds, seeded through the real stores, is
// raised by the real attention sources: stuck on the flow strip and in Needs
// you; Let it continue clears it until a fourth round raises it again
// (S1, S6→S7, F9); a stale view's acknowledgement of the old count is refused
// inline and the view refreshes (RC6). Checkpoint 4: a held message in a
// thread shows Retry and Discard, Discard takes effect, and a refused Retry
// renders inline (CV2). Checkpoint 5: at 390×844 the shell renders the bottom
// bar and the phone inbox with 44 px targets, an approval expanded in place
// included; a decision is sent once after 10 s with its command id, also
// after leaving the answer view; another client answering the card cancels
// the pending send with a notice (N1, N2, N4, N5). The keyboard-only M flows
// and one Today action per D3 kind are team-mode-keyboard.spec.ts (AX1).
// Fixture agents cannot call MCP tools, so plans, cards, and task results are
// seeded with the server's own stores (tests/e2e/fixtures). Written for CI;
// run locally only on a spare E2E_PORT after `bun run build`.
import { expect, test, type Page } from '@playwright/test'
import { rmSync } from 'node:fs'
import { createChat, resultsTeam, say } from './support/taskResults'
import { discardMail, seedMail } from './support/workspaceSeed'
import { openSession, openToday } from './support/teamAreas'
import type { AttentionItem } from '../../src/shared/teamWorkspace'
import { expectFocusRing, go, recordSent, seedDecision, seedTask, tabTo } from './support/teamMode'

test.skip(process.env.AGENTBOARD_CHAT_FIXTURE !== '1', 'Requires development chat fixture')
test.describe.configure({ mode: 'serial' })

test('Checkpoint 1: the Team entry opens Today with no navigator; a legacy link replaces; Sessions, Back, and Back to Team', async ({ page }) => {
  const team = resultsTeam()
  try {
    await page.goto('/')
    const lead = await createChat(page, team.root, 'TM shell lead', 'leads')
    const modeSwitchLeft = () => page.getByTestId('mode-switch').evaluate(element => {
      const header = element.closest('header')!
      return element.getBoundingClientRect().left - header.getBoundingClientRect().left
    })
    const sessionsSwitchLeft = await modeSwitchLeft()
    expect(sessionsSwitchLeft).toBeLessThan(16)
    await page.locator(`[data-testid="team-entry"][data-team-key="${team.root}"]`).click()
    await expect(page.getByTestId('team-shell')).toBeVisible()
    expect(await modeSwitchLeft()).toBe(sessionsSwitchLeft)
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
    await recordSent(second, new Set(), { hold })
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

test('Checkpoint 3: a task sent back three times is stuck on the strip and in Needs you; Let it continue clears it until the next round; a stale acknowledgement is refused', async ({ page, browser }) => {
  const team = resultsTeam()
  const second = await browser.newPage()
  const hold = { frozen: false }
  try {
    await page.goto('/')
    const lead = await createChat(page, team.root, 'TM rework lead', 'leads')
    const taskId = seedTask({ repo: team.root, session: lead, title: 'TM stuck export', rounds: 3 })
    // Rows seeded behind the server's back wait for a change; a turn in the team is the wake-up.
    await say(page, lead, 'hello')
    await expect(page.getByTestId('chat-transcript')).toContainText('Fixture response')
    const stuckOf = (view: Page) => view.getByTestId('attention-human').locator(`[data-item-id="rework-stuck:${taskId}"]`)
    // S1 + F9: raised by the real attention sources, red on the strip, and in Needs you.
    await openToday(page, team.root)
    await expect(stuckOf(page)).toContainText('Sent back 3 times', { timeout: 30_000 })
    await expect(page.getByTestId('flow-stuck')).toContainText('TM stuck export')
    // The second view opens the same item at three rounds, then stops receiving workspace pushes.
    await recordSent(second, new Set(), { hold })
    await second.goto(page.url().split('#')[0]!)
    await openToday(second, team.root)
    await stuckOf(second).getByTestId('attention-expand').click()
    await expect(second.getByTestId('today-rework-continue')).toBeEnabled()
    hold.frozen = true

    // S6: Let it continue acknowledges three rounds; the item and the strip's stuck row go.
    await stuckOf(page).getByTestId('attention-expand').click()
    await page.getByTestId('today-rework-continue').click()
    await expect(stuckOf(page)).toHaveCount(0, { timeout: 30_000 })
    await expect(page.getByTestId('flow-stuck')).toHaveCount(0)
    // S7: the next failing findings raise it again.
    seedTask({ repo: team.root, session: lead, taskId, rounds: 1 })
    await say(page, lead, 'hello again')
    await openToday(page, team.root)
    await expect(stuckOf(page)).toContainText('Sent back 4 times', { timeout: 30_000 })
    await expect(page.getByTestId('flow-stuck')).toContainText('TM stuck export')

    // RC6: the stale view acknowledges three rounds; it is refused inline and its view refreshes to four.
    hold.frozen = false
    await second.getByTestId('today-rework-continue').click()
    await expect(second.getByTestId('today-refusal')).toBeVisible({ timeout: 30_000 })
    await expect(stuckOf(second)).toContainText('Sent back 4 times', { timeout: 30_000 })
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
    // A question cannot be raised by the fixture, so it is appended to the server's own workspace frames.
    const extra = { teamPath: team.root, items: [] as AttentionItem[] }
    const decides = await recordSent(page, new Set(['team-plan-decide']), { extra })
    await page.goto('/')
    const lead = await createChat(page, team.root, 'TM phone lead', 'leads')
    extra.items = [{ id: 'question:tm-phone-question', kind: 'question', cause: 'TM phone question', owner: { kind: 'human', id: null, label: 'Human' },
      impact: {}, nextAction: 'Answer', link: { kind: 'chat', id: lead }, requiresHuman: true,
      detail: { kind: 'question', sessionId: lead, requestId: 'tm-phone-question',
        questions: [{ question: 'TM phone pick a side?', header: 'Side', multiSelect: false, options: [{ label: 'Left' }, { label: 'Right' }] }] } }]
    // An approval waits in Quick yes or no: its expanded control is measured too (N1).
    const approver = await createChat(page, team.root, 'TM phone approver', 'devs')
    await say(page, approver, 'approval')
    await expect(page.getByRole('button', { name: 'Allow', exact: true })).toBeVisible()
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
    // N1: every action target on the phone inbox and the bottom bar is at least 44×44 px,
    // including the desktop controls an approval and a question expand to in place
    // (a radio is tapped through its label, so the label is measured).
    const approval = page.getByTestId('phone-quick').locator('[data-testid="phone-item"][data-item-id^="approval:"]')
    await expect(approval).toHaveCount(1, { timeout: 30_000 })
    await approval.getByRole('button').first().click()
    await expect(page.getByTestId('today-approve')).toBeVisible()
    expect(await measurePhoneTargets(page)).toEqual(expect.arrayContaining(['today-approve', 'today-deny']))
    await approval.getByRole('button').first().click()
    await expect(page.getByTestId('today-approve')).toHaveCount(0)
    const question = phone.locator('[data-testid="phone-item"][data-item-id="question:tm-phone-question"]')
    await question.getByRole('button').first().click()
    await expect(question.getByRole('radio', { name: 'Left' })).toBeVisible()
    expect(await measurePhoneTargets(page)).toEqual(expect.arrayContaining(['Left', 'Right', 'Submit answers']))
    await question.getByRole('button').first().click()
    await expect(question.getByRole('radio')).toHaveCount(0)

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

/** N1: measure every tap target on the phone inbox and the bottom bar (a
 * radio or checkbox through its enclosing label) against 44×44 px; returns
 * the names measured. */
async function measurePhoneTargets(page: Page): Promise<string[]> {
  const targets = await page.locator('[data-testid="phone-today"] :is(button, select, summary, a[href], textarea, label:has(input), '
    + 'input:not([type="radio"], [type="checkbox"], [type="hidden"])), [data-testid="team-bottom-bar"] button').all()
  const measured: string[] = []
  for (const target of targets) {
    const box = (await target.boundingBox())!
    const name = await target.getAttribute('data-testid') ?? await target.getAttribute('aria-label') ?? (await target.innerText()).trim()
    measured.push(name)
    expect([name, box.width >= 44, box.height >= 44]).toEqual([name, true, true])
  }
  return measured
}
