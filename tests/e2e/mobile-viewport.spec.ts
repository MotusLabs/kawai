// E2E: the layout follows the Android soft keyboard (android-keyboard-composer,
// design rows M1 to M6), against the production client the e2e server serves
// (dist/client: run `bun run build` first).
//
// Chrome on Android shrinks only the visual viewport when the soft keyboard
// opens, so the bottom-pinned composer ends up under it. The client opts the
// layout viewport in at startup, on Android only, and the iOS root alignment
// stays as it was. Playwright cannot show a keyboard, so the composer's place
// above it is the owner's device check, not this spec.
import { expect, test, type Page } from '@playwright/test'

const SERVED = 'width=device-width, initial-scale=1.0, viewport-fit=cover'
const ANDROID = `${SERVED}, interactive-widget=resizes-content`

// Pixel 7: 412 x 915 CSS px. The opt-in does not depend on the layout width,
// so the same profile is loaded again at 800 px.
const ANDROID_PHONE = {
  userAgent:
    'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
  viewport: { width: 412, height: 915 },
  deviceScaleFactor: 2.625,
  isMobile: true,
  hasTouch: true,
}

// iPhone 13: 390 x 844 CSS px.
const IPHONE = {
  userAgent:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 3,
  isMobile: true,
  hasTouch: true,
}

// The viewport meta as the page holds it, beside the layout width and the
// classes on the root element. main.tsx adds `ios` and `ios-pwa`, and
// useVisualViewport adds `keyboard-visible`. No code adds `android-pwa`, the
// class of the conditional fallback (task 3.1): reading it by name shows that.
async function readViewport(page: Page) {
  return page.evaluate(() => ({
    content: document.querySelector('meta[name="viewport"]')?.getAttribute('content') ?? null,
    layoutWidth: document.documentElement.clientWidth,
    classes: Array.from(document.documentElement.classList),
  }))
}

// `moment` names the read in a failure message, so a row that loads the page
// at more than one width, or loads it again, says which read failed.
async function expectAndroidOptIn(page: Page, layoutWidth: number, moment: string) {
  const viewport = await readViewport(page)
  expect(viewport.layoutWidth, `layout width ${moment}`).toBe(layoutWidth)
  expect(viewport.content, `viewport meta content ${moment}`).toBe(ANDROID)
  expect(viewport.classes, `root element classes ${moment}`).not.toContain('ios')
}

// What the page held at the app's first commit: `seen` once a node was put
// into #root, and the viewport meta content read at that call.
type FirstCommit = { seen: boolean; content: string | null }

// The viewport meta as it is when the app first mounts, not as Playwright
// finds it after the load event: a write deferred to an effect, a timer or a
// frame callback can be in place by then. Installed before any page script,
// this watches the two calls React makes to put a node into a root container
// (appendChild and insertBefore) and, the first time one of them targets
// #root, reads the meta inside the call itself. A first commit that goes
// another way is never seen, so the row fails instead of passing.
async function watchFirstCommit(page: Page) {
  await page.addInitScript(() => {
    const state = window as unknown as { firstCommit: FirstCommit }
    state.firstCommit = { seen: false, content: null }
    const read = (parent: unknown) => {
      if (state.firstCommit.seen || !(parent instanceof Element) || parent.id !== 'root') return
      state.firstCommit = {
        seen: true,
        content: document.querySelector('meta[name="viewport"]')?.getAttribute('content') ?? null,
      }
    }
    const prototype = Node.prototype as unknown as Record<
      string,
      (this: Node, ...args: unknown[]) => unknown
    >
    for (const name of ['appendChild', 'insertBefore']) {
      const insert = prototype[name]
      prototype[name] = function (this: Node, ...args: unknown[]) {
        read(this)
        return insert.call(this, ...args)
      }
    }
  })
}

async function readFirstCommit(page: Page) {
  return page.evaluate(() => (window as unknown as { firstCommit: FirstCommit }).firstCommit)
}

async function expectMetaUntouched(page: Page) {
  const viewport = await readViewport(page)
  expect(viewport.content, 'viewport meta content').toBe(SERVED)
  expect(viewport.classes, 'root element classes').not.toContain('android-pwa')
}

// useVisualViewport writes the `--visual-viewport-*` and `--viewport-offset-*`
// variables from the real viewport. They are set by hand here, to values no
// viewport of this run has, and the computed style is read in the same turn,
// so the result shows only what the CSS does with them.
async function alignRootToVisualViewport(page: Page) {
  return page.evaluate(() => {
    const html = document.documentElement
    html.classList.add('ios')
    html.style.setProperty('--visual-viewport-width', '321px')
    html.style.setProperty('--visual-viewport-height', '457px')
    html.style.setProperty('--viewport-offset-left', '7px')
    html.style.setProperty('--viewport-offset-top', '13px')
    const computed = getComputedStyle(document.getElementById('root')!)
    return {
      layoutWidth: html.clientWidth,
      heightVariable: computed.getPropertyValue('--visual-viewport-height'),
      position: computed.position,
      width: computed.width,
      height: computed.height,
      transform: computed.transform,
    }
  })
}

// Read as markup, so the row does not depend on script evaluation: the
// document as the server sent it, before any script could touch it.
async function readServedViewport(page: Page) {
  return /<meta name="viewport" content="([^"]*)"/.exec(await page.content())?.[1]
}

test.describe('with scripts disabled', () => {
  test.use({ javaScriptEnabled: false })

  // @covers: mobile-viewport › The layout follows the Android soft keyboard › Other platforms keep the meta
  test('M1: the served index.html names three viewport tokens and no interactive-widget', async ({
    page,
  }) => {
    await page.goto('/')
    expect(await readServedViewport(page)).toBe(SERVED)
  })
})

test.describe('an Android user agent', () => {
  test.use(ANDROID_PHONE)

  // @covers: mobile-viewport › The layout follows the Android soft keyboard › Android opts in
  test('M2: the viewport meta gains interactive-widget=resizes-content at 412 px and at 800 px', async ({
    page,
  }) => {
    for (const width of [412, 800]) {
      await page.setViewportSize({ width, height: 915 })
      await page.goto('/')
      await expectAndroidOptIn(page, width, `at ${width} px, loaded`)
    }
  })

  // @covers: mobile-viewport › The layout follows the Android soft keyboard › Android opts in
  test('M2: the viewport meta carries the token when the app first mounts, at 412 px and at 800 px', async ({
    page,
  }) => {
    await watchFirstCommit(page)
    for (const width of [412, 800]) {
      await page.setViewportSize({ width, height: 915 })
      await page.goto('/')
      // #root holds an element only once the app has committed.
      await page.locator('#root > *').first().waitFor({ state: 'attached' })
      expect(await readFirstCommit(page), `the app's first commit at ${width} px`).toEqual({
        seen: true,
        content: ANDROID,
      })
      await expectAndroidOptIn(page, width, `at ${width} px, loaded`)
    }
  })

  // @covers: mobile-viewport › The layout follows the Android soft keyboard › Android opts in
  test('M3: the token is still there once after a reload, at 412 px and at 800 px', async ({ page }) => {
    for (const width of [412, 800]) {
      await page.setViewportSize({ width, height: 915 })
      await page.goto('/')
      await expectAndroidOptIn(page, width, `at ${width} px, loaded`)
      await page.reload()
      await expectAndroidOptIn(page, width, `at ${width} px, reloaded`)
    }
  })
})

test.describe('an iPhone user agent', () => {
  test.use(IPHONE)

  // @covers: mobile-viewport › The layout follows the Android soft keyboard › Other platforms keep the meta
  test('M4: an iPhone profile keeps the viewport meta and sets no Android class', async ({ page }) => {
    await page.goto('/')
    await expectMetaUntouched(page)
  })

  // @covers: mobile-viewport › The layout follows the Android soft keyboard › Other platforms keep the meta
  test('M4: an iPhone profile keeps the viewport meta after a reload', async ({ page }) => {
    await page.goto('/')
    await page.reload()
    await expectMetaUntouched(page)
  })
})

test.describe('a desktop browser', () => {
  // @covers: mobile-viewport › The layout follows the Android soft keyboard › Other platforms keep the meta
  test('M4: a desktop browser keeps the viewport meta and sets no Android class', async ({ page }) => {
    await page.goto('/')
    await expectMetaUntouched(page)
  })

  // @covers: mobile-viewport › The layout follows the Android soft keyboard › Other platforms keep the meta
  test('M4: a desktop browser keeps the viewport meta after a reload', async ({ page }) => {
    await page.goto('/')
    await page.reload()
    await expectMetaUntouched(page)
  })
})

test.describe('the iOS root alignment', () => {
  // @covers: mobile-viewport › Keyboard handling on iOS is unchanged › The iOS rules still apply
  test('M5: with the ios class the root is fixed to the visual viewport at 390 px and 767 px', async ({
    page,
  }) => {
    await page.goto('/')
    for (const width of [390, 767]) {
      await page.setViewportSize({ width, height: 844 })
      const root = await alignRootToVisualViewport(page)
      expect(root.layoutWidth, `layout width at ${width} px`).toBe(width)
      expect(root.heightVariable, `height variable at ${width} px`).toBe('457px')
      expect(root.position, `position at ${width} px`).toBe('fixed')
      expect(root.width, `width at ${width} px`).toBe('321px')
      expect(root.height, `height at ${width} px`).toBe('457px')
      expect(root.transform, `transform at ${width} px`).toBe('matrix(1, 0, 0, 1, 7, 13)')
    }
  })

  // @covers: mobile-viewport › Keyboard handling on iOS is unchanged › The iOS rules are inactive at 768 px and wider
  test('M6: with the ios class the root takes no iOS size or offset at 768 px and 800 px', async ({ page }) => {
    await page.goto('/')
    for (const width of [768, 800]) {
      await page.setViewportSize({ width, height: 844 })
      const root = await alignRootToVisualViewport(page)
      expect(root.layoutWidth, `layout width at ${width} px`).toBe(width)
      expect(root.heightVariable, `height variable at ${width} px`).toBe('457px')
      expect(root.position, `position at ${width} px`).not.toBe('fixed')
      expect(root.width, `width at ${width} px`).not.toBe('321px')
      expect(root.height, `height at ${width} px`).not.toBe('457px')
      expect(root.transform, `transform at ${width} px`).toBe('none')
    }
  })
})
