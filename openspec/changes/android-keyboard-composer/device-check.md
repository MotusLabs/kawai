# Device check (task 2.1, owner only)

Task 2.1 is the owner's observation on a real Android device. Nothing here is
a result: the readings exist once the owner records them in the task journal,
and row D1 reads "not run" until then. Playwright cannot open a keyboard, so
no automated test stands in for this check.

## What to open

1. Build the candidate commit that the task journal names: `bun run build`,
   then serve `dist/client` with a server of the same commit. Note the client
   entry the build names, the `<entry>` of every reading below:

   ```
   grep -o 'assets/index-[^"]*\.js' dist/client/index.html
   ```

2. On the phone, in Chrome, open that server's address. That is the browser
   tab.
3. Install the page as an app (Chrome menu: Add to Home screen or Install
   app) and open it from the home screen. That is the installed PWA.
4. In each mode, open a chat whose transcript is longer than one screen.

## How to read

Chrome on Android has no console. From a desktop Chrome open
`chrome://inspect/#devices`, enable Discover USB devices, connect the phone
by USB with USB debugging on, and press **inspect** on the tab. The installed
app lists as a window of its own: inspect it for the PWA readings.

Paste the snippet below once, then take one reading per state. Each call
prints one JSON line and returns it, so `copy(...)` puts it on the desktop
clipboard:

| State | Call, with the keyboard | `mode` |
|---|---|---|
| 1 | closed, before the composer is tapped | `tab` or `pwa` |
| 2 | open: tap the composer and wait for the keyboard to settle | same |
| 3 | still open, after a scroll gesture on the transcript | same |
| 4 | dismissed: close the keyboard with the Back gesture or button | same |

```
copy(__kawaiProbe('tab closed', '<entry>'))
copy(__kawaiProbe('tab open', '<entry>'))
copy(__kawaiProbe('tab scrolled', '<entry>'))
copy(__kawaiProbe('tab dismissed', '<entry>'))
```

The installed app takes the same four calls with `pwa` in place of `tab`.

The states of one mode belong to one session: do not reload between them, and
`scale` is the same in all four. After a reload, or when the page was panned,
take state 1 again first. Record the eight lines in the task journal, for each
mode the device model and the Android version too: the `userAgent` of a
reading names Chrome's version but, on current Chrome, neither the model nor
the Android version.

## How to judge the lines

The rows below restate task 2.1 on the fields of a reading. `closed`, `open`,
`scrolled` and `dismissed` are the four lines of one mode.

| Check | Holds when |
|---|---|
| The lines are of this build | `clientEntry.matches` is `true` and `viewportMeta` ends in `interactive-widget=resizes-content`, in every line |
| One session, one scale | `scale` is equal in the four lines |
| The keyboard is open | `open.composer.focused` is `true` and `open.visualViewport.height` is below `closed.visualViewport.height` |
| A2: the composer is above the keyboard | `open.composer.bottom` is at most `open.visualViewport.offsetTop` + `open.visualViewport.height`, the keyboard's top edge |
| A2: the transcript scrolls | `scrolled.transcript.scrollTop` differs from `open.transcript.scrollTop` |
| A3: the layout is restored | `dismissed.root.height` equals `closed.root.height`, and `dismissed.composer` equals `closed.composer` in `top` and `bottom` |

A2 and A3 must hold in both modes. The fallback trigger of task 3.1 is met
when the `pwa` lines show all of this:

- `layoutWidth` is at most 767.
- `clientEntry.matches` is `true` and `viewportMeta` has the token.
- `open.composer.bottom` is greater than `open.visualViewport.offsetTop` +
  `open.visualViewport.height`: the composer reaches under the keyboard.
- `open.visualViewport.height` is below `closed.visualViewport.height`.

Whether the bottom row stays visible is an observation only. A failing browser
tab, a layout wider than 767 px, or a line that has `null` for the entry, the
meta or a viewport reading is reported as such and returns to design.

## The snippet

```js
// android-keyboard-composer 2.1: one reading of the page's keyboard geometry.
// Paste once, then copy(__kawaiProbe('<mode> <state>', '<entry>')).
window.__kawaiProbe = (stage, expectedEntry) => {
  const round = (value) => Math.round(value * 100) / 100
  const box = (element) => {
    if (!element) return null
    const rect = element.getBoundingClientRect()
    return {
      top: round(rect.top),
      bottom: round(rect.bottom),
      left: round(rect.left),
      width: round(rect.width),
      height: round(rect.height),
    }
  }
  const html = document.documentElement
  const root = document.getElementById('root')
  const composer = document.querySelector('textarea.chat-composer[aria-label="Message Claude"]')
  // The transcript's scroll container: the scrollable element of the chat view that holds the rows.
  const scroller = Array.from(document.querySelectorAll('[data-testid="chat-view"] div')).find(
    (element) =>
      element.querySelector('.chat-transcript') && /auto|scroll/.test(getComputedStyle(element).overflowY)
  )
  const moduleScript = document.querySelector('script[type="module"][src]')?.getAttribute('src') ?? null
  const entry = moduleScript ? new URL(moduleScript, location.href).pathname : null
  const loaded = performance
    .getEntriesByType('resource')
    .map((resource) => resource.name)
    .filter((name) => /\/assets\/index-[^/]+\.js$/.test(name))
    .map((name) => new URL(name, location.href).pathname)
  const expected = expectedEntry ? `/${expectedEntry.replace(/^\//, '')}` : null
  const viewport = window.visualViewport
  // Two separate readings, closed and open. Their sum is derived below and never replaces them.
  const height = viewport ? round(viewport.height) : null
  const offsetTop = viewport ? round(viewport.offsetTop) : null
  const reading = {
    stage,
    userAgent: navigator.userAgent,
    standalone: matchMedia('(display-mode: standalone)').matches,
    viewportMeta: document.querySelector('meta[name="viewport"]')?.getAttribute('content') ?? null,
    layoutWidth: html.clientWidth,
    clientEntry: {
      moduleScript: entry,
      loaded,
      expected,
      matches: expected ? entry === expected && loaded.includes(expected) : null,
    },
    rootClasses: Array.from(html.classList),
    visualViewport: {
      height,
      offsetTop,
      scale: viewport ? round(viewport.scale) : null,
      offsetTopPlusHeight: height === null || offsetTop === null ? null : round(offsetTop + height),
    },
    windowInnerHeight: round(window.innerHeight),
    layoutHeight: html.clientHeight,
    root: root
      ? { ...box(root), computedHeight: getComputedStyle(root).height, position: getComputedStyle(root).position }
      : null,
    composer: composer ? { ...box(composer), focused: document.activeElement === composer } : null,
    transcript: scroller
      ? {
          scrollTop: round(scroller.scrollTop),
          scrollHeight: scroller.scrollHeight,
          clientHeight: scroller.clientHeight,
          overflows: scroller.scrollHeight > scroller.clientHeight,
        }
      : null,
  }
  console.log(JSON.stringify(reading))
  return JSON.stringify(reading)
}
```
