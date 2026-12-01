// Shared steps of the team mode walkthroughs (team-workspace-redesign):
// location hashes, the isolated seeds (tests/e2e/fixtures/teamModeSeed.ts and
// teamTaskSeed.ts), keyboard-only movement with the focus-ring check (AX1),
// and a WebSocket route that records what the page sends — optionally
// freezing workspace pushes (a stale view), holding back chosen commands, or
// appending items to the server's workspace frames.
import { expect, type Locator, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import type { AttentionItem } from '../../../src/shared/teamWorkspace'
import type { ClientMessage, ServerMessage } from '../../../src/shared/types'

export const hashOf = (teamKey: string, rest: string) => `#/team/${encodeURIComponent(teamKey)}/${rest}`
export const go = (page: Page, teamKey: string, rest: string) =>
  page.evaluate(hash => { window.location.hash = hash }, hashOf(teamKey, rest))

function seed<T>(script: string, marker: string, input: unknown): T {
  const stdout = execFileSync('bun', [script], { input: JSON.stringify(input), encoding: 'utf8' })
  const line = stdout.split('\n').find(entry => entry.startsWith(`${marker} `))
  if (!line) throw new Error(`No isolated ${marker} was written`)
  return JSON.parse(line.slice(marker.length + 1)) as T
}

/** One approved plan with an owner-addressed decision card; `stopped` adds a running execution whose change stopped. */
export function seedDecision(repo: string, lead: string, title: string, question: string, stopped = false): { planId: string; cardId: string } {
  return seed('tests/e2e/fixtures/teamModeSeed.ts', 'TEAM_MODE_SEED', { repo, lead, title, question, options: ['Narrow', 'Wide'], stopped })
}

/** A task with `rounds` failing review rounds (new, or `taskId`), or one result awaiting acceptance. */
export function seedTask(input: { repo: string; session: string; title?: string; taskId?: string; rounds?: number; acceptance?: boolean }): string {
  return seed<{ taskId: string }>('tests/e2e/fixtures/teamTaskSeed.ts', 'TEAM_TASK_SEED', input).taskId
}

/** Press Tab until `target` holds focus — the keyboard-only way there. */
export async function tabTo(page: Page, target: Locator, limit = 200) {
  await expect(target).toBeVisible()
  for (let step = 0; step < limit; step++) {
    if (await target.evaluate(el => el === document.activeElement).catch(() => false)) return
    await page.keyboard.press('Tab')
  }
  throw new Error('Tab never reached the target')
}

/**
 * The focused control shows a visible focus ring (AX1). Team mode draws the
 * focus token's 2 px solid ring; `browserRing` also accepts the browser's
 * own ring, for the Sessions navigator outside Team mode.
 */
export async function expectFocusRing(target: Locator, browserRing = false) {
  await expect(target).toBeFocused()
  const ring = await target.evaluate(el => {
    const style = getComputedStyle(el)
    return { style: style.outlineStyle, width: parseFloat(style.outlineWidth), visible: el.matches(':focus-visible') }
  })
  expect(ring.visible).toBe(true)
  if (browserRing) {
    expect(ring.style).not.toBe('none')
    expect(ring.width).toBeGreaterThan(0)
    return
  }
  expect(ring.style).toBe('solid')
  expect(ring.width).toBeGreaterThanOrEqual(2)
}

/** Tab to a control, check its ring, and press a key on it. */
export async function pressOn(page: Page, target: Locator, key = 'Enter', browserRing = false) {
  await tabTo(page, target)
  await expectFocusRing(target, browserRing)
  await page.keyboard.press(key)
}

export interface RouteOptions {
  /** True: drop the server's workspace pushes (the stale view of C1 and RC6). */
  hold?: { frozen: boolean }
  /** Command types recorded but never forwarded to the server. */
  swallow?: ReadonlySet<string>
  /** Items appended to every workspace frame of this team. */
  extra?: { teamPath: string; items: AttentionItem[] }
}

/** Record the frames a page sends, by type, with the time each left. Install before `page.goto`. */
export async function recordSent(page: Page, types: ReadonlySet<string>, options: RouteOptions = {}) {
  const sent: Array<{ at: number; message: ClientMessage }> = []
  await page.routeWebSocket(/\/ws(?:\?|$)/, socket => {
    const server = socket.connectToServer()
    socket.onMessage(raw => {
      if (typeof raw === 'string') {
        const message = JSON.parse(raw) as ClientMessage
        if (types.has(message.type)) sent.push({ at: Date.now(), message })
        if (options.swallow?.has(message.type)) return
      }
      server.send(raw)
    })
    server.onMessage(raw => {
      if (typeof raw !== 'string') { socket.send(raw); return }
      const message = JSON.parse(raw) as ServerMessage
      const workspace = message.type === 'team-workspace' || message.type === 'team-workspace-snapshot'
      if (workspace && options.hold?.frozen) return
      const extra = options.extra
      if (workspace && extra && message.teamPath === extra.teamPath) {
        socket.send(JSON.stringify({ ...message, attention: [...message.attention, ...extra.items] }))
        return
      }
      socket.send(raw)
    })
  })
  return sent
}
