// @reads: src/client/styles/index.css, tailwind.config.js
// Table K of team-workspace-redesign/design.md (D8): the Team mode tokens are
// read from the `.team-shell` block of index.css — the values the browser
// gets — and every text/surface pair meets WCAG contrast: body text 4.5:1
// (K1), and the pairs drawn only large or as non-text marks (the focus ring,
// state dots and badges at 24 px and above) 3:1 (K2). Tailwind exposes each
// token as a `team-*` color reading the same variable.
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dir, '..', '..', '..')
const css = readFileSync(join(root, 'src/client/styles/index.css'), 'utf8')

function teamTokens(): Record<string, string> {
  const block = /\.team-shell\s*\{([^}]*)\}/.exec(css)?.[1]
  if (!block) throw new Error('no .team-shell block in index.css')
  const tokens: Record<string, string> = {}
  for (const match of block.matchAll(/--(team-[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/g)) tokens[match[1]!] = match[2]!.toLowerCase()
  return tokens
}

const channel = (hex: string, at: number) => {
  const value = parseInt(hex.slice(at, at + 2), 16) / 255
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
}
const luminance = (hex: string) => 0.2126 * channel(hex, 1) + 0.7152 * channel(hex, 3) + 0.0722 * channel(hex, 5)
const contrast = (a: string, b: string) => {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
  return (light + 0.05) / (dark + 0.05)
}

const SURFACES = ['team-bg', 'team-panel'] as const
/** Tokens drawn as body text: primary, secondary, and the four state labels. */
const TEXT = ['team-text', 'team-text-2', 'team-attention', 'team-agent', 'team-done', 'team-stopped'] as const
/** Tokens drawn only large or as non-text marks (focus ring, state dots). */
const LARGE = ['team-focus', 'team-attention', 'team-agent', 'team-done', 'team-stopped'] as const

describe('K — Team mode tokens', () => {
  test('the contrast function matches WCAG reference values', () => {
    expect(contrast('#ffffff', '#000000')).toBeCloseTo(21, 5)
    expect(contrast('#777777', '#ffffff')).toBeCloseTo(4.48, 2)
  })

  test('K1: every text/surface token pair is at least 4.5:1', () => {
    const tokens = teamTokens()
    const failing = SURFACES.flatMap(surface => TEXT.map(text => ({ text, surface, ratio: contrast(tokens[text]!, tokens[surface]!) })))
      .filter(pair => !(pair.ratio >= 4.5))
    expect(failing).toEqual([])
  })

  test('K2: every large or non-text mark pair is at least 3:1', () => {
    const tokens = teamTokens()
    const failing = SURFACES.flatMap(surface => LARGE.map(mark => ({ mark, surface, ratio: contrast(tokens[mark]!, tokens[surface]!) })))
      .filter(pair => !(pair.ratio >= 3))
    expect(failing).toEqual([])
  })

  test('every D8 token is declared, and Tailwind exposes it as a team-* color', () => {
    const tokens = teamTokens()
    const config = readFileSync(join(root, 'tailwind.config.js'), 'utf8')
    for (const name of ['team-bg', 'team-panel', 'team-border', 'team-text', 'team-text-2', 'team-attention', 'team-agent', 'team-done', 'team-stopped', 'team-focus']) {
      expect([name, typeof tokens[name]]).toEqual([name, 'string'])
      expect([name, config.includes(`var(--${name})`)]).toEqual([name, true])
    }
  })
})

// AX1's visible-focus half as a unit oracle: every focusable element inside
// Team mode draws a 2 px outline in the focus token on keyboard focus (the
// browser walk in tests/e2e/team-mode.spec.ts measures it on real controls).
test('AX1: Team mode draws a 2 px focus-visible outline in --team-focus on every focusable element', () => {
  const rule = /\.team-shell\s+:focus-visible\s*\{([^}]*)\}/.exec(css)?.[1] ?? ''
  expect(rule).toMatch(/outline:\s*2px solid var\(--team-focus\)\s*;/)
  expect(rule).toMatch(/outline-offset:\s*2px\s*;/)
  expect(teamTokens()['team-focus']).toMatch(/^#[0-9a-f]{6}$/)
})

// N1's rule for expanded phone items (round-2 F1): the desktop control an item
// expands to keeps its own sizing, so the `phone-targets` container holds each
// button, select, summary, link, text field, and the label a radio or
// checkbox is tapped through to 44 by 44 px (round-5 F4; the browser walk in
// tests/e2e/team-mode.spec.ts measures today-approve, today-deny, and a
// question's Left and Right labels).
const topLevel = (list: string) => {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < list.length; i++) {
    if (list[i] === '(') depth++
    else if (list[i] === ')') depth--
    else if (list[i] === ',' && depth === 0) { parts.push(list.slice(start, i).trim()); start = i + 1 }
  }
  return [...parts, list.slice(start).trim()].map(part => part.replace(/\s+/g, ' '))
}
test('N1: the phone-targets rule holds every action target in an expanded item to 44×44 px', () => {
  const match = /\.phone-targets\s+:is\(([\s\S]*?)\)\s*\{([^}]*)\}/.exec(css)
  expect(topLevel(match?.[1] ?? '')).toEqual(['button', 'select', 'summary', 'a[href]', 'textarea', 'label:has(input)',
    'input:not([type="radio"], [type="checkbox"], [type="hidden"])'])
  expect(match?.[2]).toMatch(/min-height:\s*44px\s*;/)
  expect(match?.[2]).toMatch(/min-width:\s*44px\s*;/)
})
