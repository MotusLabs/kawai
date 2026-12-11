// @reads: index.html, src/client/main.tsx, src/client/__tests__/app.test.tsx, src/client/__tests__/appTeamMode.test.tsx, src/client/__tests__/renderComponents.test.tsx, src/client/__tests__/main.test.ts, src/client/__tests__/storageMigrationEntry.test.ts, src/client/__tests__/storageMigrationRetained.test.ts
import { describe, expect, mock, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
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

// `bun <this file> --entrypoint <page>` runs the startup entrypoint, for the test at the end of
// this file, in a process of its own. It comes before every describe, which throws outside the
// test runner, and it takes the page as JSON because the constants below are not initialised yet.
const ENTRYPOINT_ARGUMENT = '--entrypoint'
// The line the entrypoint process ends with, before its record.
const ENTRYPOINT_LINE = 'ENTRYPOINT '
// A child of this file still running after one of these is stuck, not slow.
const ENTRYPOINT_TIMEOUT_MS = 10_000
const PAIR_TIMEOUT_MS = 60_000
// The repository runner's limit per test (`--timeout=20000`), for the two tests at the end
// of this file and for the runs one of them starts: a bare run allows a test five seconds.
const TEST_LIMIT_MS = 20_000

if (process.argv[2] === ENTRYPOINT_ARGUMENT) {
  startupEntrypoint(JSON.parse(process.argv[3] ?? '') as EntrypointPage)
  process.exit(0)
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
// the page before the app mounts. Run in a process of its own, with everything
// but device.ts replaced, it shows what it did to the page and what the viewport
// meta held at the very call that mounted the app. It cannot load in the process
// that runs these tests: a bare `bun test` loads every file it names into one
// module registry before the first test runs, and a module replaced there stays
// replaced. The app and the storage migration that other test files import would
// be its doubles, and main.test.ts would get an entrypoint that had already run.

// One mount: the container React's root was given, and the viewport meta
// content read through the page's own document at that call (which makes it
// the last entry of the page's query record).
type Mount = { container: string; content: string | null }

// What one run of the entrypoint left on its page and did from there.
type EntrypointRecord = ViewportRecord & { lookups: string[]; classes: string[]; mounts: Mount[] }

// The page the entrypoint runs on: the user agent of its navigator and the
// content attribute of its viewport meta.
type EntrypointPage = { userAgent: string; content: string }

// The body of `bun <this file> --entrypoint <page>`: the entrypoint's own
// process, which ends with one line holding its record.
function startupEntrypoint(page: EntrypointPage): void {
  const lookups: string[] = []
  const classes: string[] = []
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

  withUserAgent(page.userAgent, () =>
    withViewportMeta(page.content, (record, document) => {
      Object.assign(document, {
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
      require('../main')
      // Written to the descriptor itself, for the parent to read once this process has ended.
      fs.writeSync(1, `${ENTRYPOINT_LINE}${JSON.stringify({ ...record, lookups, classes, mounts })}\n`)
    })
  )
}

// `bun <args>` run to its end: what it printed on each stream, its exit code,
// and when it did not end itself, the signal that ended it after `timeout`.
type ChildRun = { out: string; err: string; exit: number | null; signal: NodeJS.Signals | number | null }

function runBun(args: string[], env: Record<string, string | undefined>, timeout: number): ChildRun {
  const child = Bun.spawnSync([process.execPath, ...args], { env, stdout: 'pipe', stderr: 'pipe', timeout })
  return { out: child.stdout.toString(), err: child.stderr.toString(), exit: child.exitCode, signal: child.signalCode ?? null }
}

// The entrypoint run on `page`, in a child process: its one record, or an error.
function runEntrypoint(page: EntrypointPage): EntrypointRecord {
  const child = runBun([import.meta.path, ENTRYPOINT_ARGUMENT, JSON.stringify(page)], process.env, ENTRYPOINT_TIMEOUT_MS)
  const records = child.out.split('\n').filter((entry) => entry.startsWith(ENTRYPOINT_LINE))
  if (child.exit !== 0 || records.length !== 1) {
    throw new Error(
      `the entrypoint process ${child.exit === 0 ? `printed ${records.length} records, not one` : `ended with ${child.exit ?? child.signal}`}\n${child.err}`
    )
  }
  return JSON.parse(records[0].slice(ENTRYPOINT_LINE.length)) as EntrypointRecord
}

// The test files a developer runs beside this one in a bare `bun test`, which shares one
// process and one module registry between them. Each needs a module the entrypoint replaces
// (the app, the storage migration, React's root), or needs the entrypoint not to have run
// yet. A test file that comes to import one of them joins this list.
const NEIGHBOURS = [
  'app.test.tsx', 'appTeamMode.test.tsx', 'renderComponents.test.tsx',
  'main.test.ts', 'storageMigrationEntry.test.ts', 'storageMigrationRetained.test.ts',
]

// Set only in the runs the test below starts: the copy of this file inside
// each of them registers no run of its own.
const NESTED_RUN = 'KAWAI_DEVICE_TEST_NESTED_RUN'

type NeighbourOutcome = { neighbour: string; exit: number | null; ran: boolean; notPassed: string[] }

// Each test case of a JUnit report with its file and name, and whether it
// passed: only a case that passed closes itself. (One that failed, or that the
// file skipped, does not; none of the files above skips any today.)
function junitCases(report: string): Array<{ file: string; name: string; passed: boolean }> {
  return report.split('<testcase ').slice(1).map((entry) => {
    const tag = entry.slice(0, entry.indexOf('>') + 1)
    const attribute = (name: string) => new RegExp(`(?:^| )${name}="([^"]*)"`).exec(tag)?.[1] ?? ''
    return { file: attribute('file'), name: attribute('name'), passed: tag.endsWith('/>') }
  })
}

// This file and `neighbour` as one bare `bun test`, under the repository
// runner's limit per test: how the neighbour's tests came out in the process
// they share, and the start of what that process printed. Both files go in as
// paths, this one first: named as filters, bun loads them in its own order,
// and a file loaded first imports its modules before anything is replaced.
function sharedProcessRun(neighbour: string, report: string): { outcome: NeighbourOutcome; output: string } {
  const child = runBun(
    ['test', import.meta.path, path.join(import.meta.dir, neighbour), `--timeout=${TEST_LIMIT_MS}`, '--reporter=junit', `--reporter-outfile=${report}`],
    { ...process.env, [NESTED_RUN]: '1' },
    PAIR_TIMEOUT_MS
  )
  const cases = (fs.existsSync(report) ? junitCases(fs.readFileSync(report, 'utf8')) : []).filter((entry) =>
    entry.file.endsWith(`/${neighbour}`)
  )
  return {
    // No test of the neighbour in the report is no pass: `ran` is false then.
    outcome: {
      neighbour,
      exit: child.exit,
      ran: cases.length > 0,
      notPassed: cases.filter((entry) => !entry.passed).map((entry) => entry.name),
    },
    output: child.err.slice(0, 3000),
  }
}

describe('the startup entrypoint', () => {
  // @covers: mobile-viewport › The layout follows the Android soft keyboard › Android opts in
  test('main.tsx gives an Android page the keyboard token before it mounts the app', () => {
    expect(runEntrypoint({ userAgent: USER_AGENTS.androidPhone, content: SERVED_VIEWPORT })).toEqual({
      // The entrypoint's own read, then the mount's.
      queries: ['meta[name="viewport"]', 'meta[name="viewport"]'],
      writes: [{ name: 'content', value: `${SERVED_VIEWPORT}, ${ANDROID_TOKEN}` }],
      lookups: ['root'],
      classes: [],
      mounts: [{ container: 'root', content: `${SERVED_VIEWPORT}, ${ANDROID_TOKEN}` }],
    })
  }, TEST_LIMIT_MS)

  test.skipIf(process.env[NESTED_RUN] === '1')(
    'a bare bun test with this file leaves the files that import the app, the entrypoint or the storage migration passing',
    () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-device-neighbours-'))
      try {
        const runs = NEIGHBOURS.map((neighbour) => sharedProcessRun(neighbour, path.join(dir, `${neighbour}.xml`)))
        const failing = runs.filter((run) => run.outcome.exit !== 0 || !run.outcome.ran || run.outcome.notPassed.length > 0)
        expect(
          runs.map((run) => run.outcome),
          failing.map((run) => `${run.outcome.neighbour}:\n${run.output}`).join('\n')
        ).toEqual(NEIGHBOURS.map((neighbour) => ({ neighbour, exit: 0, ran: true, notPassed: [] })))
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    }, TEST_LIMIT_MS
  )
})
