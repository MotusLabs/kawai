// @reads: src/client/styles/index.css
// The Sessions top bar's layout (team-workspace-redesign D1, fix round 1).
// The bar sits above the navigator and the terminal, so its height enters
// two pieces of page geometry: the desktop chrome the navigator is measured
// against, which must stay a whole pixel count (`h-10` is 2.5rem, 32.5 px at
// the app's 13 px root size), and the iOS terminal overlay, which is sized
// to the visual viewport and must leave the bar's height free, or the key
// deck is pushed below the screen (tests/e2e/arrow-keys.spec.ts and
// workspace-panes.spec.ts measure both in a browser).
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import TestRenderer from 'react-test-renderer'
import TopBar from '../components/team/shell/TopBar'

const css = readFileSync(join(import.meta.dir, '..', 'styles', 'index.css'), 'utf8')

function barClass(compact: boolean): string {
  const renderer = TestRenderer.create(<TopBar mode="sessions" markers={{ team: 0, sessions: 0 }}
    onSessions={() => {}} onTeam={() => {}} teamAvailable connectionStatus="connected" heading="kawai" compact={compact} />)
  const header = renderer.root.findByProps({ 'data-testid': 'top-bar-sessions' })
  return String(header.props.className)
}

test('the full-size top bar is a whole 40 px, never a rem height', () => {
  const classes = barClass(false).split(/\s+/)
  expect(classes).toContain('h-[40px]')
  expect(classes.filter(name => /^h-\d/.test(name))).toEqual([])
})

test('the Sessions shell declares the bar height that the iOS terminal overlay subtracts', () => {
  const declared = /\.sessions-shell\s*\{[^}]*--shell-top-bar-height:\s*(\d+)px;/.exec(css)?.[1]
  expect(declared).toBe('40')
  const overlay = /\.ios \.terminal-mobile-overlay\s*\{([^}]*)\}/.exec(css)?.[1] ?? ''
  expect(overlay).toContain('calc(var(--visual-viewport-height, 100dvh) - var(--shell-top-bar-height, 0px))')
})
