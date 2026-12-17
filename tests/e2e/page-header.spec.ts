// E2E (one-page-header D1–D4): Sessions and Team share one page header. At
// 1280 px both modes lay it out in the same order, the session navigator has
// no header of its own and starts with its filter row, and the chrome rows
// are whole pixels. At 390 and 360 px the header is the compact 48 px bar
// with 44 px mode targets; it hides Settings and the Tailscale address, shows
// the update chip as an icon, leaves New session to the pane in Sessions, and
// holds the More areas menu (no Sessions entry) in Team. `/api/server-info` is
// routed to add a Tailscale address and an update target, so every hidden or
// icon-only rule is checked against a value that would otherwise show. One
// screenshot per mode and width. Team mode opens a plain temporary directory
// whose name is long enough to overflow the phone header, so the heading and
// the team switcher must truncate and no two header controls may overlap
// (A5: the switcher's select shrinks, where #581 kept its intrinsic width).
// Written for CI; run locally only on a spare E2E_PORT after `bun run build`.
import { expect, test, type Locator, type Page } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const TAILSCALE = '100.64.7.8'
const TARGET = { tag: 'v99.0.0-1', base: '99.0.0', htmlUrl: 'https://github.com/MotusLabs/kawai/releases/tag/v99.0.0-1' }
const MENU = ['Strategy', 'Agents', 'Insights', 'Outbound audit']

let teamDir = ''
test.beforeAll(() => { teamDir = mkdtempSync(join(tmpdir(), 'kawai-page-header-a-long-team-name-')) })
test.afterAll(() => { rmSync(teamDir, { recursive: true, force: true }) })

/** The real server information plus a Tailscale address and an update target. */
async function routeServerInfo(page: Page) {
  await page.route('**/api/server-info', async route => {
    const response = await route.fetch()
    const info = await response.json() as { version?: string }
    await route.fulfill({ response, json: { ...info, tailscaleIp: TAILSCALE, update: { current: info.version ?? '1.0.0-1', target: TARGET } } })
  })
}

const teamHash = () => `#/team/${encodeURIComponent(teamDir)}/today`

async function openSessions(page: Page) {
  await page.goto('/')
  await expect(page.getByTestId('top-bar-sessions')).toBeVisible()
  await expect(page.getByTestId('top-bar-sessions').getByTestId('update-chip')).toBeVisible()
}

async function openTeam(page: Page) {
  await page.goto(`/${teamHash()}`)
  await expect(page.getByTestId('team-shell')).toBeVisible()
  await expect(page.getByTestId('top-bar-team').getByTestId('update-chip')).toBeVisible()
}

/** Each control's left edge, in the order given; the edges must increase. */
async function expectLeftToRight(controls: Locator[]) {
  const lefts: number[] = []
  for (const control of controls) {
    await expect(control).toBeVisible()
    lefts.push((await control.boundingBox())!.x)
  }
  expect(lefts).toEqual([...lefts].sort((a, b) => a - b))
  expect(new Set(lefts).size).toBe(lefts.length)
}

/** Every visible control of the header lies inside it. */
async function expectInside(header: Locator) {
  const box = (await header.boundingBox())!
  for (const control of await header.locator('button, [role="status"], h1').all()) {
    if (!await control.isVisible()) continue
    const inner = (await control.boundingBox())!
    expect(inner.x).toBeGreaterThanOrEqual(box.x - 0.5)
    expect(inner.x + inner.width).toBeLessThanOrEqual(box.x + box.width + 0.5)
  }
}

/** No two visible controls of the header intersect (half a pixel of rounding allowed). */
async function expectNoOverlap(header: Locator) {
  const boxes: Array<{ name: string; x: number; y: number; width: number; height: number }> = []
  for (const testId of ['mode-switch', 'context-heading', 'back-to-team', 'team-switcher', 'team-compact-menu', 'update-chip', 'connection-state']) {
    const control = header.getByTestId(testId)
    if (await control.count() === 0 || !await control.isVisible()) continue
    boxes.push({ name: testId, ...(await control.boundingBox())! })
  }
  expect(boxes.length).toBeGreaterThanOrEqual(4)
  for (const [i, a] of boxes.entries()) {
    for (const b of boxes.slice(i + 1)) {
      const apart = a.x + a.width <= b.x + 0.5 || b.x + b.width <= a.x + 0.5 || a.y + a.height <= b.y + 0.5 || b.y + b.height <= a.y + 0.5
      expect(apart, `${a.name} overlaps ${b.name}`).toBe(true)
    }
  }
}

/** The select is narrower than its chosen option's text: it is cut short. */
async function expectSelectTruncated(select: Locator) {
  const [width, textWidth] = await select.evaluate((element: HTMLSelectElement) => {
    const context = document.createElement('canvas').getContext('2d')!
    context.font = getComputedStyle(element).font
    return [element.getBoundingClientRect().width, context.measureText(element.selectedOptions[0]?.textContent ?? '').width]
  })
  expect(width).toBeLessThan(textWidth)
}

test.describe('desktop', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  // @covers: team-workspace › Sessions and Team share one page header › Both modes show the same header
  // @covers: team-workspace › Sessions and Team share one page header › The session navigator has no header
  test('at 1280 px both modes show the same header and the navigator starts with its filter row', async ({ page }, info) => {
    await routeServerInfo(page)
    await openSessions(page)
    const sessions = page.getByTestId('top-bar-sessions')
    expect((await sessions.boundingBox())!.height).toBe(40)
    await expectLeftToRight([
      sessions.getByTestId('mode-switch'), sessions.getByTestId('context-heading'),
      sessions.getByRole('button', { name: 'New session', exact: true }), sessions.getByTestId('update-chip'),
      sessions.getByRole('button', { name: 'Settings', exact: true }), sessions.getByText(TAILSCALE),
      sessions.getByTestId('connection-state'),
    ])
    await expect(sessions.getByTestId('update-chip')).toHaveText(TARGET.base)
    // One heading, New session and Settings on the page, all in the header.
    for (const control of [page.getByTestId('context-heading'), page.getByRole('button', { name: 'New session', exact: true }),
      page.getByRole('button', { name: 'Settings', exact: true })]) {
      await expect(control).toHaveCount(1)
      expect(await control.evaluate(element => element.closest('[data-testid="top-bar-sessions"]') !== null)).toBe(true)
    }
    // The navigator has no header: its list starts with the filter row, a whole 32 px.
    const navigator = page.getByTestId('session-navigator-column')
    await expect(navigator.getByTestId('session-filter-row')).toBeVisible()
    expect(await navigator.evaluate(element => element.querySelector('aside')?.firstElementChild?.getAttribute('data-testid'))).toBe('session-filter-row')
    const filterRow = (await navigator.getByTestId('session-filter-row').boundingBox())!
    expect(filterRow.height).toBe(32)
    expect(Number.isInteger(filterRow.y + filterRow.height)).toBe(true)
    await page.screenshot({ path: info.outputPath('sessions-1280.png') })

    await openTeam(page)
    const team = page.getByTestId('top-bar-team')
    expect((await team.boundingBox())!.height).toBe(40)
    await expectLeftToRight([
      team.getByTestId('mode-switch'), team.getByTestId('context-heading'), team.getByTestId('team-switcher'),
      team.getByTestId('command-palette-trigger'), team.getByTestId('update-chip'),
      team.getByRole('button', { name: 'Settings', exact: true }), team.getByText(TAILSCALE), team.getByTestId('connection-state'),
    ])
    await expect(team.getByTestId('update-chip')).toHaveText(TARGET.base)
    await expect(page.getByTestId('session-navigator-column')).toHaveCount(0)
    // Team is full width: no navigator beside it.
    const teamShell = (await page.getByTestId('team-shell').boundingBox())!
    expect([teamShell.x, teamShell.width]).toEqual([0, 1280])
    await page.screenshot({ path: info.outputPath('team-1280.png') })
    // Team's Settings opens the Settings dialog; Team stays shown.
    await team.getByRole('button', { name: 'Settings', exact: true }).click()
    await expect(page.locator('[role="dialog"][aria-labelledby="settings-title"]')).toBeVisible()
    await expect(page.getByTestId('team-shell')).toBeVisible()
    await expect(page).toHaveURL(/#\/team\//)
  })
})

for (const width of [390, 360]) {
  test.describe(`phone ${width} px`, () => {
    test.use({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true })

    // @covers: team-workspace › Phones show the compact page header › The compact header on a phone
    // @covers: team-workspace › Phones show the compact page header › Phone Sessions leaves New session to the pane
    // @covers: team-workspace › Phones show the compact page header › The More areas menu leaves Sessions to the mode switch
    // @covers: team-workspace › Phones show the compact page header › A long team name truncates on a phone
    test(`at ${width} px both modes show the compact header`, async ({ page }, info) => {
      await routeServerInfo(page)
      const compact = async (header: Locator) => {
        await expect(header).toHaveAttribute('data-compact', 'true')
        expect((await header.boundingBox())!.height).toBe(48)
        for (const target of ['mode-sessions', 'mode-team']) {
          expect((await header.getByTestId(target).boundingBox())!.height).toBeGreaterThanOrEqual(44)
        }
        await expect(header.getByRole('button', { name: 'Settings', exact: true })).toHaveCount(0)
        await expect(header.getByText(TAILSCALE)).toHaveCount(0)
        await expect(page.getByText(TAILSCALE)).toHaveCount(0)
        // The update chip is an icon named for the target version.
        const chip = header.getByTestId('update-chip')
        await expect(chip).toHaveAccessibleName(`Update available: ${TARGET.base}`)
        await expect(chip).toHaveText('')
        await expect(chip.locator('svg')).toHaveCount(1)
        await expectInside(header)
        await expectNoOverlap(header)
      }

      await openSessions(page)
      const sessions = page.getByTestId('top-bar-sessions')
      await compact(sessions)
      // New session is the terminal pane's, not the page header's.
      await expect(sessions.getByRole('button', { name: 'New session', exact: true })).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'New session', exact: true })).toHaveCount(1)
      await expect(page.getByTestId('terminal-header').getByRole('button', { name: 'New session', exact: true })).toBeVisible()
      await page.screenshot({ path: info.outputPath(`sessions-${width}.png`) })

      await openTeam(page)
      const team = page.getByTestId('top-bar-team')
      await compact(team)
      await expect(team.getByTestId('command-palette-trigger')).toHaveCount(0)
      // The long team name: heading and switcher are cut short, nothing overlaps (compact() checked that).
      expect(await team.getByTestId('context-heading').evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true)
      await expectSelectTruncated(team.getByTestId('team-switcher'))
      await page.screenshot({ path: info.outputPath(`team-${width}.png`) })
      await team.getByRole('button', { name: 'More areas' }).click()
      const menu = page.getByTestId('team-compact-menu-list')
      await expect(menu.getByRole('button')).toHaveText(MENU)
      await expect(menu.getByRole('button', { name: 'Sessions' })).toHaveCount(0)
      await page.screenshot({ path: info.outputPath(`team-${width}-menu.png`) })
      await team.getByRole('button', { name: 'More areas' }).click()
      // The mode switch is the way back to Sessions.
      await team.getByTestId('mode-sessions').click()
      await expect(page.getByTestId('sessions-shell')).toBeVisible()
      await expect(page.getByTestId('team-shell')).toHaveCount(0)
    })
  })
}
