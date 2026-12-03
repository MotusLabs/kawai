// The keyboard walk helper of the team mode specs (team-workspace-redesign
// AX1, tests/e2e/support/teamMode.ts): it reaches a target however many
// focusable elements come before it — CI's fixture step once put 405 buttons
// ahead of Back to Team, past a fixed 200-press cap — and still fails on a
// target the Tab order never visits. Static pages only; no server state. It
// runs in CI's fixture step beside the specs that use the helper, so it is
// fixture-gated like them and selected by scripts/e2e-fixture-specs.ts (I6).
import { test, expect } from '@playwright/test'
import { tabTo } from './support/teamMode'

test.skip(process.env.AGENTBOARD_CHAT_FIXTURE !== '1', 'Requires development chat fixture')

const page_ = (before: number, targetTabIndex = 0) =>
  `<main>${Array.from({ length: before }, (_, i) => `<button>b${i}</button>`).join('')}` +
  `<button id="target" tabindex="${targetTabIndex}">target</button></main>`

test('tabTo reaches a target behind 450 focusable elements', async ({ page }) => {
  await page.setContent(page_(450))
  const target = page.locator('#target')
  await tabTo(page, target)
  await expect(target).toBeFocused()
})

test('tabTo fails on a visible target outside the Tab order', async ({ page }) => {
  await page.setContent(page_(30, -1))
  await expect(tabTo(page, page.locator('#target'))).rejects.toThrow('Tab never reached the target')
})
