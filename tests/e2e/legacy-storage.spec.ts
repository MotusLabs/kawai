// legacy-storage.spec.ts - Browser settings carry over from the agentboard
// storage keys in a real browser (rename-agentboard-to-kawai A3, table K,
// task 2.2's browser-render witness). A page whose localStorage holds only
// `agentboard-settings` and `agentboard-theme` loads the renamed client: the
// light theme and an 18px chat font size render, the values sit under
// `kawai-*`, the legacy keys are gone, and a reload keeps them (K2). When
// every `kawai-*` write fails as a full quota would, the same settings still
// render, both legacy keys stay persistent, and a reload still renders them
// (K8). Fixture-gated, so it runs only on the private CI fixture path.
import { expect, test, type Page } from '@playwright/test'

test.skip(process.env.KAWAI_CHAT_FIXTURE !== '1', 'Requires the development chat fixture')

const LEGACY_SETTINGS = JSON.stringify({ state: { chatFontSize: 18 }, version: 7 })
const LEGACY_THEME = JSON.stringify({ state: { theme: 'light' }, version: 0 })

/** Seed the legacy keys once per test, before any client script; optionally fail every `kawai-*` write on every load. */
async function seedLegacy(page: Page, failKawaiWrites: boolean) {
  await page.addInitScript(({ settings, theme, fail }) => {
    if (fail) {
      const setItem = Storage.prototype.setItem
      Storage.prototype.setItem = function (key: string, value: string) {
        if (String(key).startsWith('kawai-')) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
        return setItem.call(this, key, value)
      }
    }
    if (sessionStorage.getItem('legacy-storage-seeded')) return
    sessionStorage.setItem('legacy-storage-seeded', '1')
    for (const key of ['kawai-settings', 'kawai-theme', 'kawai-workspace', 'kawai-session']) localStorage.removeItem(key)
    localStorage.setItem('agentboard-settings', settings)
    localStorage.setItem('agentboard-theme', theme)
  }, { settings: LEGACY_SETTINGS, theme: LEGACY_THEME, fail: failKawaiWrites })
}

/** The four keys as persisted bytes (null when absent). */
function keys(page: Page) {
  return page.evaluate(() => Object.fromEntries(
    ['agentboard-settings', 'agentboard-theme', 'kawai-settings', 'kawai-theme'].map((key) => [key, localStorage.getItem(key)]),
  ))
}

/** The rendered settings: the document theme and the Chat Font Size the Settings dialog shows. */
async function rendered(page: Page) {
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('tab', { name: 'Chat' }).click()
  const value = page.getByRole('button', { name: 'Decrease Chat Font Size' }).locator('xpath=following-sibling::span[1]')
  await expect(value).toHaveText('18')
  await page.keyboard.press('Escape')
}

// @covers: runtime-naming › Browser settings carry over to the Kawai storage keys › Settings survive the upgrade
test('legacy agentboard keys render under the renamed client and move to kawai keys that survive a reload', async ({ page }) => {
  await seedLegacy(page, false)
  await page.goto('/')
  await rendered(page)
  const moved = await keys(page)
  expect([moved['agentboard-settings'], moved['agentboard-theme']]).toEqual([null, null])
  expect(JSON.parse(moved['kawai-settings'] ?? '{}').state?.chatFontSize).toBe(18)
  expect(JSON.parse(moved['kawai-theme'] ?? '{}').state?.theme).toBe('light')
  await page.reload()
  await rendered(page)
})

// @covers: runtime-naming › Browser settings carry over to the Kawai storage keys › A failed copy keeps the legacy settings
test('with every kawai write failing, the legacy settings still render and both legacy keys stay across a reload', async ({ page }) => {
  await seedLegacy(page, true)
  await page.goto('/')
  await rendered(page)
  const kept = await keys(page)
  expect([kept['agentboard-settings'], kept['agentboard-theme']]).toEqual([LEGACY_SETTINGS, LEGACY_THEME])
  expect([kept['kawai-settings'], kept['kawai-theme']]).toEqual([null, null])
  await page.reload()
  await rendered(page)
  expect(await keys(page)).toEqual(kept)
})
