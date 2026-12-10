// @reads: index.html
import { describe, expect, mock, test } from 'bun:test'
import {
  applyAndroidViewport,
  getNavShortcutMod,
  isAndroidDevice,
  isIOSDevice,
  isIOSPWA,
  isMacOS,
  isSafari,
} from '../utils/device'

const globalAny = globalThis as typeof globalThis & {
  navigator?: any
  document?: Document
}

describe('isIOSDevice', () => {
  test('returns false without navigator', () => {
    const originalNavigator = globalAny.navigator
    try {
      globalAny.navigator = undefined
      expect(isIOSDevice()).toBe(false)
    } finally {
      globalAny.navigator = originalNavigator
    }
  })

  test('detects iPhone user agent', () => {
    const originalNavigator = globalAny.navigator
    try {
      globalAny.navigator = {
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X)',
        platform: 'iPhone',
        maxTouchPoints: 1,
      } as any
      expect(isIOSDevice()).toBe(true)
    } finally {
      globalAny.navigator = originalNavigator
    }
  })

  test('detects iPadOS via MacIntel platform with touch', () => {
    const originalNavigator = globalAny.navigator
    try {
      globalAny.navigator = {
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
        platform: 'MacIntel',
        maxTouchPoints: 5,
      } as any
      expect(isIOSDevice()).toBe(true)
    } finally {
      globalAny.navigator = originalNavigator
    }
  })
})

describe('device helpers', () => {
  test('detects iOS PWA mode', () => {
    const originalNavigator = globalAny.navigator
    try {
      globalAny.navigator = {
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X)',
        platform: 'iPhone',
        maxTouchPoints: 1,
        standalone: true,
      } as any
      expect(isIOSPWA()).toBe(true)
    } finally {
      globalAny.navigator = originalNavigator
    }
  })

  test('detects Safari without Chrome', () => {
    const originalNavigator = globalAny.navigator
    try {
      globalAny.navigator = {
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
        platform: 'MacIntel',
        maxTouchPoints: 0,
      } as any
      expect(isSafari()).toBe(true)
    } finally {
      globalAny.navigator = originalNavigator
    }
  })

  test('treats Chrome as non-Safari', () => {
    const originalNavigator = globalAny.navigator
    try {
      globalAny.navigator = {
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        platform: 'MacIntel',
        maxTouchPoints: 0,
      } as any
      expect(isSafari()).toBe(false)
    } finally {
      globalAny.navigator = originalNavigator
    }
  })

  test('detects macOS and returns shortcut modifiers', () => {
    const originalNavigator = globalAny.navigator
    try {
      globalAny.navigator = {
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X)',
        platform: 'MacIntel',
        maxTouchPoints: 0,
      } as any
      expect(isMacOS()).toBe(true)
      const macShortcut = `${String.fromCharCode(0x2303)}${String.fromCharCode(0x2325)}`
      expect(getNavShortcutMod()).toBe(macShortcut)
    } finally {
      globalAny.navigator = originalNavigator
    }
  })

  test('returns Windows/Linux shortcut modifiers on non-macOS', () => {
    const originalNavigator = globalAny.navigator
    try {
      globalAny.navigator = {
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
        platform: 'Win32',
        maxTouchPoints: 0,
      } as any
      expect(isMacOS()).toBe(false)
      // ⌃⇧ (Control+Shift symbols)
      const nonMacShortcut = `${String.fromCharCode(0x2303)}${String.fromCharCode(0x21e7)}`
      expect(getNavShortcutMod()).toBe(nonMacShortcut)
    } finally {
      globalAny.navigator = originalNavigator
    }
  })
})

const SERVED_VIEWPORT = 'width=device-width, initial-scale=1.0, viewport-fit=cover'
const ANDROID_TOKEN = 'interactive-widget=resizes-content'

const USER_AGENTS = {
  androidPhone:
    'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
  androidTablet:
    'Mozilla/5.0 (Linux; Android 13; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
  iPhone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  iPad:
    'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  desktopChrome:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
  mac:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
}
const OTHER_USER_AGENTS = [
  USER_AGENTS.iPhone,
  USER_AGENTS.iPad,
  USER_AGENTS.desktopChrome,
  USER_AGENTS.mac,
]

// Runs `run` with the given user agent as the whole navigator (undefined:
// no navigator at all).
function withUserAgent(userAgent: string | undefined, run: () => void): void {
  const originalNavigator = globalAny.navigator
  try {
    globalAny.navigator = userAgent === undefined ? undefined : { userAgent }
    run()
  } finally {
    globalAny.navigator = originalNavigator
  }
}

// What applyAndroidViewport did to a page: the selectors it asked the
// document for and every attribute it wrote on the viewport meta.
type ViewportRecord = {
  queries: string[]
  writes: Array<{ name: string; value: string }>
}

// A page for applyAndroidViewport and for the startup entrypoint. It holds one
// viewport meta whose content attribute starts as `content` (null: no content
// attribute), or none at all (`absent`). The meta answers only the viewport
// selector and the content attribute, and each read returns what was written
// last. `run` also gets the page, the only way to reach it from a test.
function withViewportMeta(
  content: string | null | 'absent',
  run: (record: ViewportRecord, page: Document) => void
): void {
  const originalDocument = globalAny.document
  const record: ViewportRecord = { queries: [], writes: [] }
  let current = content
  const meta = {
    getAttribute: (name: string) => {
      if (name !== 'content') throw new Error(`unexpected attribute read: ${name}`)
      return current === 'absent' ? null : current
    },
    setAttribute: (name: string, value: string) => {
      record.writes.push({ name, value })
      current = value
    },
  }
  const page = {
    querySelector: (selector: string) => {
      record.queries.push(selector)
      return selector === 'meta[name="viewport"]' && content !== 'absent' ? meta : null
    },
  }
  try {
    globalAny.document = page as unknown as Document
    run(record, page as unknown as Document)
  } finally {
    globalAny.document = originalDocument
  }
}

describe('isAndroidDevice', () => {
  test('isAndroidDevice returns false without navigator', () => {
    withUserAgent(undefined, () => expect(isAndroidDevice()).toBe(false))
  })

  test('isAndroidDevice is true for Android phone and tablet user agents', () => {
    for (const userAgent of [USER_AGENTS.androidPhone, USER_AGENTS.androidTablet]) {
      withUserAgent(userAgent, () => expect(isAndroidDevice(), userAgent).toBe(true))
    }
  })

  test('isAndroidDevice is false for iPhone, iPad, desktop Chrome and Mac user agents', () => {
    for (const userAgent of OTHER_USER_AGENTS) {
      withUserAgent(userAgent, () => expect(isAndroidDevice(), userAgent).toBe(false))
    }
  })
})

describe('applyAndroidViewport', () => {
  // @covers: mobile-viewport › The layout follows the Android soft keyboard › Android opts in
  test('applyAndroidViewport appends the keyboard token to the existing viewport meta', () => {
    withUserAgent(USER_AGENTS.androidPhone, () =>
      withViewportMeta(SERVED_VIEWPORT, (record) => {
        applyAndroidViewport()
        expect(record.queries).toEqual(['meta[name="viewport"]'])
        expect(record.writes).toEqual([
          { name: 'content', value: `${SERVED_VIEWPORT}, ${ANDROID_TOKEN}` },
        ])
      })
    )
  })

  // @covers: mobile-viewport › The layout follows the Android soft keyboard › Android opts in
  test('applyAndroidViewport keeps the keyboard token once when called twice', () => {
    withUserAgent(USER_AGENTS.androidTablet, () =>
      withViewportMeta(SERVED_VIEWPORT, (record) => {
        applyAndroidViewport()
        applyAndroidViewport()
        expect(record.writes).toEqual([
          { name: 'content', value: `${SERVED_VIEWPORT}, ${ANDROID_TOKEN}` },
        ])
      })
    )
  })

  // @covers: mobile-viewport › The layout follows the Android soft keyboard › Other platforms keep the meta
  test('applyAndroidViewport leaves the viewport meta untouched on iPhone, iPad, desktop Chrome and Mac user agents', () => {
    for (const userAgent of OTHER_USER_AGENTS) {
      withUserAgent(userAgent, () =>
        withViewportMeta(SERVED_VIEWPORT, (record) => {
          applyAndroidViewport()
          expect(record.queries, userAgent).toEqual([])
          expect(record.writes, userAgent).toEqual([])
        })
      )
    }
  })

  test('applyAndroidViewport does nothing when the page has no viewport meta', () => {
    withUserAgent(USER_AGENTS.androidPhone, () =>
      withViewportMeta('absent', (record) => {
        applyAndroidViewport()
        expect(record.queries).toEqual(['meta[name="viewport"]'])
        expect(record.writes).toEqual([])
      })
    )
  })

  test('applyAndroidViewport writes the keyboard token alone when the meta has no content', () => {
    withUserAgent(USER_AGENTS.androidPhone, () =>
      withViewportMeta(null, (record) => {
        applyAndroidViewport()
        expect(record.writes).toEqual([{ name: 'content', value: ANDROID_TOKEN }])
      })
    )
  })

  // @covers: mobile-viewport › The layout follows the Android soft keyboard › Other platforms keep the meta
  test('applyAndroidViewport extends the viewport meta that index.html serves', async () => {
    const html = await Bun.file(new URL('../../../index.html', import.meta.url)).text()
    const served = /<meta name="viewport" content="([^"]*)"/.exec(html)?.[1]
    expect(served).toBe(SERVED_VIEWPORT)
    withUserAgent(USER_AGENTS.androidPhone, () =>
      withViewportMeta(served ?? '', (record) => {
        applyAndroidViewport()
        expect(record.writes).toEqual([
          { name: 'content', value: `${SERVED_VIEWPORT}, ${ANDROID_TOKEN}` },
        ])
      })
    )
  })
})

// --- The startup entrypoint ---------------------------------------------------
// main.tsx is the only caller of applyAndroidViewport, and it owes the token to
// the page before the app mounts. Imported here with everything but device.ts
// replaced, it shows what it did to the page and what the viewport meta held
// at the very call that mounted the app.

// One mount: the container React's root was given, and the viewport meta
// content read through the page's own document at that call (which makes it
// the last entry of the page's query record).
type Mount = { container: string; content: string | null }
const mounts: Mount[] = []

mock.module('react-dom/client', () => ({
  createRoot: (container: Element) => ({
    render: () => {
      const meta = globalAny.document?.querySelector('meta[name="viewport"]')
      mounts.push({ container: container.id, content: meta?.getAttribute('content') ?? null })
    },
  }),
}))
// The rest of what main.tsx imports is not under test here.
mock.module('../App', () => ({ default: () => null }))
mock.module('../storageMigration', () => ({}))
mock.module('virtual:pwa-register', () => ({ registerSW: () => () => {} }))
mock.module(new URL('../styles/index.css', import.meta.url).pathname, () => ({}))
mock.module('@xterm/xterm/css/xterm.css', () => ({}))

describe('the startup entrypoint', () => {
  // @covers: mobile-viewport › The layout follows the Android soft keyboard › Android opts in
  test('main.tsx gives an Android page the keyboard token before it mounts the app', () => {
    const lookups: string[] = []
    const classes: string[] = []
    mounts.length = 0
    withUserAgent(USER_AGENTS.androidPhone, () =>
      withViewportMeta(SERVED_VIEWPORT, (record, page) => {
        Object.assign(page, {
          documentElement: {
            classList: {
              add: (name: string) => {
                classes.push(name)
              },
            },
          },
          getElementById: (id: string) => {
            lookups.push(id)
            return id === 'root' ? { id } : null
          },
        })
        // `require`, not `import`: the page is in place only inside these
        // synchronous helpers, and an awaited import runs after they return.
        // The query makes this the file's own instance of the entrypoint.
        // main.test.ts imports `../main` as well, and a bare `bun test` runs
        // its files in one module registry, where the second import of one
        // path returns the module the first already ran, on the page of that
        // moment, and sees no mount.
        require('../main?device.test')
        expect({ ...record, lookups, classes, mounts }).toEqual({
          // The entrypoint's own read, then the mount's.
          queries: ['meta[name="viewport"]', 'meta[name="viewport"]'],
          writes: [{ name: 'content', value: `${SERVED_VIEWPORT}, ${ANDROID_TOKEN}` }],
          lookups: ['root'],
          classes: [],
          mounts: [{ container: 'root', content: `${SERVED_VIEWPORT}, ${ANDROID_TOKEN}` }],
        })
      })
    )
  })
})
