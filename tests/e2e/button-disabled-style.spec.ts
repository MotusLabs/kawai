// E2E (button-disabled-style): a disabled button looks disabled, whatever its
// variant — dimmed, with a not-allowed cursor, and unchanged under the
// pointer — and an enabled button keeps its look. The spec mounts one enabled
// and one disabled button of every `.btn` variant outside the React root and
// reads computed styles, so the app's built stylesheet is the only oracle and
// no Team page state is needed. The dark chat palette restyles `.btn-primary`
// through a `:root:not([data-theme="light"])` scope, so each test pins the
// theme and every read reports it. The build styles only the classes its
// source uses, and a variant whose rule it leaves out renders as the base
// `.btn`: one test checks that the built stylesheet holds each mounted
// variant's own rule, so no row here repeats the base button's checks.
// A3 is read twice: from the buttons' computed styles, and from the selectors
// the page's stylesheets hold, because a skip of no specificity and a plain
// `:not(:disabled)` on every hover rule alike look the same on a button.
// Written for CI; run locally only on a spare E2E_PORT after `bun run build`.
import { expect, test, type Locator, type Page } from '@playwright/test'

type Theme = 'dark' | 'light'

/** What the stylesheet gives a button; `hovered` and `theme` prove which state was read. */
interface Look {
  background: string
  border: string
  text: string
  opacity: number
  cursor: string
  hovered: boolean
  theme: string | null
}

type Colors = Pick<Look, 'background' | 'border' | 'text'>

interface Variant {
  id: string
  classes: string
  /** The selector of the rule the built stylesheet gives this variant on its own. */
  rule: string
  /** Sits in the chat palette, which restyles `.btn-primary` in the dark theme. */
  palette?: true
  /** An enabled button's colors in the dark theme, at rest and under the pointer. */
  enabled: { rest: Colors; hover: Colors }
}

const SURFACE = 'rgb(22, 22, 22)'
const SURFACE_HOVER = 'rgb(28, 28, 28)'
const BORDER = 'rgb(38, 38, 38)'
const TEXT = 'rgb(163, 163, 163)'
const TEXT_HOVER = 'rgb(229, 229, 229)'
const WHITE = 'rgb(255, 255, 255)'
const CLEAR = 'rgba(0, 0, 0, 0)'
const ACCENT = 'rgb(59, 130, 246)'
const ACCENT_HOVER = 'rgb(37, 99, 235)'
const DANGER = 'rgb(239, 68, 68)'
const PALETTE_ACCENT = 'rgb(49, 109, 202)'
const PALETTE_ACCENT_HOVER = 'rgb(42, 95, 179)'
const PALETTE_TEXT_HOVER = 'rgb(173, 186, 199)'

const PLAIN: Variant = {
  id: 'btn',
  classes: 'btn',
  rule: '.btn',
  enabled: {
    rest: { background: SURFACE, border: BORDER, text: TEXT },
    hover: { background: SURFACE_HOVER, border: BORDER, text: TEXT_HOVER },
  },
}

const PRIMARY: Variant = {
  id: 'btn-primary',
  classes: 'btn btn-primary',
  rule: '.btn-primary',
  enabled: {
    rest: { background: ACCENT, border: ACCENT, text: WHITE },
    hover: { background: ACCENT_HOVER, border: ACCENT_HOVER, text: TEXT_HOVER },
  },
}

const DANGER_BUTTON: Variant = {
  id: 'btn-danger',
  classes: 'btn btn-danger',
  rule: '.btn-danger',
  enabled: {
    rest: { background: CLEAR, border: DANGER, text: DANGER },
    hover: { background: DANGER, border: DANGER, text: WHITE },
  },
}

const PALETTE_PRIMARY: Variant = {
  id: 'chat-palette-btn-primary',
  classes: 'btn btn-primary',
  palette: true,
  rule: ':root:not([data-theme=light]) .chat-palette .btn-primary',
  enabled: {
    rest: { background: PALETTE_ACCENT, border: PALETTE_ACCENT, text: WHITE },
    hover: { background: PALETTE_ACCENT_HOVER, border: PALETTE_ACCENT_HOVER, text: PALETTE_TEXT_HOVER },
  },
}

/** The variants the build styles, in the order the spec mounts them. */
const STYLED = [PLAIN, PRIMARY, DANGER_BUTTON, PALETTE_PRIMARY]

/** The light theme's accent: its primary rests and hovers on the same blue. */
const LIGHT_ACCENT = 'rgb(37, 99, 235)'

const PROBE = 'btn-style-probe'

/** The hover rules outside the chat palette, each skipping a disabled button through `:where(...)`. */
const UNSCOPED_HOVER_SELECTORS = [
  '.btn:hover:where(:not(:disabled))',
  '.btn-primary:hover:where(:not(:disabled))',
  '.btn-danger:hover:where(:not(:disabled))',
]

/** A corner nothing of the probe occupies; the pointer parks there for a rest read. */
const PARK = { x: 0, y: 0 }

/**
 * Mount one enabled and one disabled button of every variant in a fixed
 * overlay outside the React root, where nothing of the app covers them.
 */
async function mountButtons(page: Page) {
  await page.evaluate(
    ({ variants, probe }) => {
      const root = document.createElement('div')
      root.style.cssText =
        'position:fixed;top:150px;left:300px;z-index:2147483647;display:flex;flex-direction:column;align-items:flex-start;gap:12px;padding:12px'
      for (const { id, classes, palette } of variants) {
        const row = document.createElement('div')
        row.style.cssText = 'display:flex;gap:12px'
        if (palette) row.className = 'chat-palette'
        for (const state of ['enabled', 'disabled']) {
          const node = document.createElement('button')
          node.type = 'button'
          node.className = classes
          node.disabled = state === 'disabled'
          node.dataset.testid = `${probe}-${id}-${state}`
          row.append(node)
        }
        root.append(row)
      }
      document.body.append(root)
    },
    { variants: STYLED, probe: PROBE },
  )
}

const button = (page: Page, variant: Variant, state: 'enabled' | 'disabled') =>
  page.getByTestId(`${PROBE}-${variant.id}-${state}`)

/**
 * The button's computed look, with the pointer on it or parked in a corner.
 * `.btn` transitions its colors over 150 ms and a read taken before the first
 * frame still shows the old ones, so the read waits two frames and then for
 * the button's transitions to end.
 */
async function look(target: Locator, hovered: boolean) {
  if (hovered) await target.hover()
  else await target.page().mouse.move(PARK.x, PARK.y)
  return target.evaluate(async node => {
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    await Promise.all(node.getAnimations().map(animation => animation.finished.catch(() => undefined)))
    const style = getComputedStyle(node)
    const sides = [style.borderTopColor, style.borderRightColor, style.borderBottomColor, style.borderLeftColor]
    return {
      background: style.backgroundColor,
      border: sides.every(side => side === sides[0]) ? sides[0] : sides.join(' '),
      text: style.color,
      opacity: Number(style.opacity),
      cursor: style.cursor,
      hovered: node.matches(':hover'),
      theme: document.documentElement.getAttribute('data-theme'),
    }
  })
}

/**
 * Selectors of every style rule the page's stylesheets hold, grouping rules
 * opened, without the quotes the browser puts around attribute values.
 */
async function stylesheetSelectors(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const walk = (rules: CSSRuleList): string[] =>
      [...rules].flatMap(rule =>
        rule instanceof CSSStyleRule
          ? [rule.selectorText.replaceAll('"', '')]
          : rule instanceof CSSGroupingRule
            ? walk(rule.cssRules)
            : [],
      )
    return [...document.styleSheets].flatMap(sheet => walk(sheet.cssRules))
  })
}

/** A read proves nothing unless it was taken in the pinned theme and pointer state. */
function expectState(read: Look, theme: Theme, hovered: boolean) {
  expect(read.theme, 'theme').toBe(theme)
  expect(read.hovered, 'pointer over the button').toBe(hovered)
}

/** A1: dimmed and not-allowed, under the pointer as much as at rest. */
function expectDisabled(read: Look, variant: Variant, hovered: boolean, theme: Theme) {
  expectState(read, theme, hovered)
  expect(read.opacity, `${variant.id} opacity`).toBeGreaterThan(0)
  expect(read.opacity, `${variant.id} opacity`).toBeLessThanOrEqual(0.6)
  expect(read.cursor, `${variant.id} cursor`).toBe('not-allowed')
}

const colors = ({ background, border, text }: Look): Colors => ({ background, border, text })

/** The built client with the probe buttons mounted, in the given theme. */
async function openWithButtons(page: Page, theme: Theme) {
  await page.goto('/')
  await expect(page.getByTestId('top-bar-sessions')).toBeVisible()
  await page.evaluate(value => document.documentElement.setAttribute('data-theme', value), theme)
  await mountButtons(page)
}

test('V1: every variant the spec mounts has a rule of its own in the built stylesheet', async ({ page }) => {
  await openWithButtons(page, 'dark')
  // The build leaves out a class no client source uses, and a button of that
  // class renders as the base `.btn`: a row for it would repeat the base
  // button's checks and pass.
  const selectors = await stylesheetSelectors(page)
  for (const variant of STYLED) expect(selectors, `${variant.id} rule`).toContain(variant.rule)
})

test('A1: a disabled button of every variant is dimmed and shows a not-allowed cursor', async ({ page }) => {
  await openWithButtons(page, 'dark')
  for (const variant of STYLED) {
    const disabled = button(page, variant, 'disabled')
    expectDisabled(await look(disabled, false), variant, false, 'dark')
    expectDisabled(await look(disabled, true), variant, true, 'dark')
  }
})

test('A2: the pointer changes no color of a disabled button, whatever its variant', async ({ page }) => {
  await openWithButtons(page, 'dark')
  for (const variant of STYLED) {
    const rest = await look(button(page, variant, 'disabled'), false)
    const over = await look(button(page, variant, 'disabled'), true)
    expectState(rest, 'dark', false)
    expectState(over, 'dark', true)
    expect(colors(over), `${variant.id} under the pointer`).toEqual(colors(rest))
    // Not uniform by accident: at rest the disabled button keeps its enabled twin's colors.
    const twin = await look(button(page, variant, 'enabled'), false)
    expectState(twin, 'dark', false)
    expect(colors(rest), `${variant.id} at rest`).toEqual(colors(twin))
  }
})

test('A3: enabled buttons keep their look at rest and under the pointer', async ({ page }) => {
  await openWithButtons(page, 'dark')
  for (const variant of STYLED) {
    const rest = await look(button(page, variant, 'enabled'), false)
    const over = await look(button(page, variant, 'enabled'), true)
    expectState(rest, 'dark', false)
    expectState(over, 'dark', true)
    for (const read of [rest, over]) {
      expect(read.opacity, `${variant.id} opacity`).toBe(1)
      expect(read.cursor, `${variant.id} cursor`).toBe('pointer')
    }
    expect(colors(rest), `${variant.id} at rest`).toEqual(variant.enabled.rest)
    expect(colors(over), `${variant.id} under the pointer`).toEqual(variant.enabled.hover)
  }
  // The specificity trap: a `.btn:hover` rule that skipped disabled buttons
  // through a condition with specificity would outrank `.btn-primary:hover`,
  // and the enabled primary would take the plain hover background.
  const primary = await look(button(page, PRIMARY, 'enabled'), true)
  const plain = await look(button(page, PLAIN, 'enabled'), true)
  expectState(primary, 'dark', true)
  expectState(plain, 'dark', true)
  expect(primary.background).toBe(ACCENT_HOVER)
  expect(primary.background).not.toBe(plain.background)
})

test('A3: every hover rule skips disabled buttons without gaining specificity', async ({ page }) => {
  await openWithButtons(page, 'dark')
  // The selectors as the page's stylesheets hold them. A `:not(:disabled)` on
  // every hover rule alike changes no enabled look, so the buttons cannot
  // tell it from the zero-specificity skip: the selectors are read instead.
  const selectors = await stylesheetSelectors(page)
  const hover = selectors.filter(selector => /\.btn[\w-]*:hover/.test(selector))
  const unscoped = hover.filter(selector => !selector.includes('.chat-palette '))
  expect(unscoped).toEqual(expect.arrayContaining(UNSCOPED_HOVER_SELECTORS))
  for (const selector of unscoped) expect(selector, 'hover rule skip').toMatch(/:hover:where\(:not\(:disabled\)\)$/)
  // The dark palette's primary keeps its hover selector: a disabled rule after
  // it restates the resting colors, which the A2 test reads off the button.
  expect(hover.filter(selector => selector.includes('.chat-palette '))).toEqual([
    ':root:not([data-theme=light]) .chat-palette .btn-primary:hover',
  ])
  expect(selectors).toContain('.btn:disabled')
  expect(selectors).toContain(':root:not([data-theme=light]) .chat-palette .btn-primary:disabled')
})

test('A1 A2: the light theme gets the disabled look too, and the dark chat palette stays off', async ({ page }) => {
  await openWithButtons(page, 'light')
  for (const variant of STYLED) {
    const rest = await look(button(page, variant, 'disabled'), false)
    const over = await look(button(page, variant, 'disabled'), true)
    expectDisabled(rest, variant, false, 'light')
    expectDisabled(over, variant, true, 'light')
    expect(colors(over), `${variant.id} under the pointer`).toEqual(colors(rest))
  }
  // Outside the dark theme the chat palette restyles no button, enabled or
  // disabled: its primary is the plain primary, on the light accent.
  for (const state of ['enabled', 'disabled'] as const) {
    const palette = await look(button(page, PALETTE_PRIMARY, state), false)
    const plain = await look(button(page, PRIMARY, state), false)
    expectState(palette, 'light', false)
    expectState(plain, 'light', false)
    expect(colors(palette), `chat palette primary ${state}`).toEqual(colors(plain))
    expect(palette.background).toBe(LIGHT_ACCENT)
  }
})
