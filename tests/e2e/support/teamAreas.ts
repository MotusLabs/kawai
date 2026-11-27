// Team mode areas for the walkthroughs (team-workspace-redesign D2): the rail
// replaced the tab strip, so a spec written against a former tab opens the
// area that now holds it — Messages and Mailbox are Conversations' Threads
// and Delivery, Members is Agents, Metrics is Insights.
import { expect, type Page } from '@playwright/test'

export type LegacyTab = 'tasks' | 'plans' | 'mailbox' | 'messages' | 'strategy' | 'members' | 'metrics' | 'audit' | 'today'

const AREA: Record<LegacyTab, string> = {
  today: 'today', tasks: 'tasks', plans: 'plans', strategy: 'strategy', audit: 'audit',
  messages: 'conversations', mailbox: 'conversations', members: 'agents', metrics: 'insights',
}

/** Click the rail entry for a (former) tab, then the Conversations sub-view it names. */
export async function clickTeamTab(page: Page, tab: LegacyTab) {
  await page.getByTestId(`team-area-${AREA[tab]}`).click()
  if (tab === 'mailbox') await page.getByTestId('conversations-sub-delivery').click()
  if (tab === 'messages') await page.getByTestId('conversations-sub-threads').click()
  await expect(page.getByTestId(`team-area-body-${AREA[tab]}`)).toBeVisible()
}

/** The body of the area a (former) tab now lives in. */
export const teamAreaBody = (page: Page, tab: LegacyTab) => page.getByTestId(`team-area-body-${AREA[tab]}`)

/**
 * Open Today, where the attention queue now lives (D3), through the URL, and
 * unfold Waiting on agents so agent-owned items are on the page too.
 */
export async function openToday(page: Page, teamKey: string) {
  await page.evaluate(key => { window.location.hash = `#/team/${encodeURIComponent(key)}/today` }, teamKey)
  await expect(page.getByTestId('team-workspace')).toHaveAttribute('data-team-key', teamKey)
  const queue = page.getByTestId('team-attention-queue')
  await expect(queue).toBeVisible()
  // Loaded, so an absence the caller asserts is the snapshot's, not a blank first frame.
  await expect(queue.getByTestId('attention-summary')).not.toContainText('loading')
  const toggle = queue.getByTestId('attention-agent-toggle')
  if (await toggle.isVisible().catch(() => false) && await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
}

/** Unfold Waiting on agents once its fold shows (an agent-owned item may arrive after Today opened). */
export async function unfoldAgentWaits(page: Page) {
  const toggle = page.getByTestId('team-attention-queue').getByTestId('attention-agent-toggle')
  await expect(toggle).toBeVisible({ timeout: 30_000 })
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
}

/**
 * Team mode mounts no session navigator (D1), so a step that uses a
 * navigator row first switches to Sessions; Team mode reopens where it was.
 */
export async function ensureSessions(page: Page) {
  if (await page.getByTestId('team-shell').isVisible().catch(() => false)) {
    await page.getByTestId('mode-sessions').click()
    await expect(page.getByTestId('sessions-shell')).toBeVisible()
  }
}

/** Select a chat through its navigator row, from either mode. */
export async function openSession(page: Page, sessionId: string) {
  await ensureSessions(page)
  await page.locator(`[data-session-id="${sessionId}"]`).first().click()
}

/** Return to Team mode from Sessions; it reopens where it was (D1). */
export async function ensureTeam(page: Page) {
  if (await page.getByTestId('sessions-shell').isVisible().catch(() => false)) {
    await page.getByTestId('mode-team').click()
    await expect(page.getByTestId('team-shell')).toBeVisible()
  }
}
