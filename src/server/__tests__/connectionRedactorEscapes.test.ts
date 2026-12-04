// The release boundary under a changed representation (F7 of relay-setup-flow
// round 8, I2): a credential value echoed inside JSON (the CLI's stream-JSON
// around a relay's plaintext or JSON body) is no longer its literal spelling,
// so a text is shown only when its literal characters are its only reading.
// The oracle here is independent of the redactor: a test-side JSON unescaper
// applied level by level to everything the redactor releases, which must hold
// no credential character at any level. Values always carry a distinctive
// character (A-D, é, 😀) that neither the filler nor the frame structure uses.
import { describe, expect, test } from 'bun:test'
import { ConnectionRedactor, WITHHELD } from '../chat/connectionRedactor'
import { REDACTED } from '../outbound/redact'
import { propertyCases } from './helpers/propertyCases'

function rng(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const pick = <T,>(next: () => number, from: readonly T[]): T => from[Math.floor(next() * from.length)]!

/** One JSON string-literal unescape pass, written apart from the production reader. */
function unescapeOnce(text: string): string {
  const simple: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' }
  return text.replace(/\\(u[0-9a-fA-F]{4}|["\\/bfnrt])/g, (_, esc: string) => esc.length === 5 ? String.fromCharCode(parseInt(esc.slice(1), 16)) : simple[esc]!)
}
/** Every reading of a released text: itself and up to six unescape levels. */
const readings = (text: string): string[] => {
  const out = [text]
  for (let i = 0; i < 6; i++) out.push(unescapeOnce(out.at(-1)!))
  return out
}
const DISTINCT = /[A-D\u00e9]|\ud83d\ude00/
const leaks = (text: string) => readings(text).some(reading => DISTINCT.test(reading))

/** Encoders a CLI or relay may apply to a string body. */
const ENCODERS: ReadonlyArray<(text: string) => string> = [
  text => JSON.stringify(text).slice(1, -1),
  // Python ensure_ascii: every non-ASCII code unit as a lowercase \u escape.
  text => JSON.stringify(text).slice(1, -1).replace(/[\u0080-\uffff]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`),
  // Uppercase hex (Jackson-style).
  text => JSON.stringify(text).slice(1, -1).replace(/[\u0080-\uffff]/g, c => `\\u${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`),
  // Go's HTML-safe encoder.
  text => JSON.stringify(text).slice(1, -1).replace(/[<>&\u2028\u2029]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`),
]
const SPECIAL = ['\\', '"', '/', '\t', '\x01', '<', '&', '\u2028']
const DISTINCTIVE = ['A', 'B', 'C', 'D', 'é', '😀']
const FILL = 'mnoqvwy '

function drawValue(next: () => number, special: boolean): string {
  const length = 4 + Math.floor(next() * 8)
  let out = pick(next, DISTINCTIVE)
  while (out.length < length) out += special && next() < 0.4 ? pick(next, SPECIAL) : pick(next, DISTINCTIVE)
  return out
}

/** A stream-JSON stdout: frames whose text echoes values through 0-2 relay encodings, plus plain lines. */
function drawStdout(next: () => number, values: string[]): string {
  const lines: string[] = []
  const count = 1 + Math.floor(next() * 3)
  for (let k = 0; k < count; k++) {
    let body = `${FILL.slice(0, 1 + Math.floor(next() * 4))}${pick(next, values)}${FILL.slice(2, 4)}`
    const relayLevels = Math.floor(next() * 3)
    for (let level = 0; level < relayLevels; level++) body = `{"m":"${pick(next, ENCODERS)(body)}"}`
    // The CLI's frame: one more JSON level, by one encoder.
    lines.push(`{"type":"assistant","text":"${pick(next, ENCODERS)(`q ${body}`)}"}`)
    if (next() < 0.5) lines.push(`{"type":"system","note":"${FILL}"}`)
  }
  return lines.join('\n') + (next() < 0.5 ? '\n' : '')
}

describe('F7 — a credential value in a changed representation never reaches a sink', () => {
  test.each([
    ['plain value, literal echo', 'ABCDvalue', 'x ABCDvalue y', `x ${REDACTED} y`],
    ['plain value inside escaped JSON', 'ABCDvalue', '{"t":"API Error: 403 {\\"m\\":\\"ABCDvalue\\"}"}', `{"t":"API Error: 403 {\\"m\\":\\"${REDACTED}\\"}"}`],
    ['backslash value, JSON-escaped', 'vkAB\\CD', '{"t":"vkAB\\\\CD"}', WITHHELD],
    ['quote value, JSON-escaped', 'vkAB"CD', '{"t":"vkAB\\"CD"}', WITHHELD],
    ['tab value, JSON-escaped', 'vkAB\tCD', '{"t":"vkAB\\tCD"}', WITHHELD],
    ['non-ASCII value, \\u escape', 'vkABéCD', '{"t":"vkAB\\u00e9CD"}', WITHHELD],
    ['non-ASCII value, uppercase \\u escape twice nested', 'vkABéCD', '{"t":"vkAB\\\\u00E9CD"}', WITHHELD],
    ['backslash value, literal: the exact pass removes it', 'vkAB\\CD', 'x vkAB\\CD y', `x ${REDACTED} y`],
    ['escapes of characters no value holds stay readable', 'ABCDvalue', 'a\\"b\\nc\\u0078', 'a\\"b\\nc\\u0078'],
    ['an escape spelling one value character withholds', 'ABCDvalue', 'c\\u0041x', WITHHELD],
  ])('%s', (_label, value, text, expected) => {
    expect(new ConnectionRedactor([value]).redact(text)).toBe(expected)
  })

  test('an undecided end inside an escape withholds; a clean end keeps the literal backslash', () => {
    const r = new ConnectionRedactor(['vkABéCD'])
    for (const tail of ['x \\', 'x \\u', 'x \\u00', 'x \\u00e']) {
      expect(r.redactTail(tail, { interrupted: true })).toBe(WITHHELD)
      const stream = r.stream()
      stream.push(tail)
      stream.flush({ interrupted: true })
      expect(stream.withheld()).toBe(true)
    }
    expect(r.redactTail('x \\', { interrupted: false })).toBe('x \\')
  })

  test('a front-cut tail shows whole lines only: a cut inside an escape leaves no remnant', () => {
    const r = new ConnectionRedactor(['vkAB"CD'])
    // The cut removed the backslash of "; the remnant is on the dropped first line.
    expect(r.redactTail('u0022CD rest\nsafe line', { frontCut: true })).toBe('safe line')
    expect(r.redactTail('u0022CD rest, no newline', { frontCut: true })).toBe(WITHHELD)
  })

  // @covers: provider-setup › Diagnostic output is redacted before any sink › Echoed secret is redacted
  test('seeded values with special characters, echoed through nested encoders, never reach the stream, tail, or text at any split or end (200 cases)', () => {
    const next = rng(0xf7e5)
    let shown = 0
    for (let i = 0; i < propertyCases(200); i++) {
      const special = next() < 0.75
      const values = Array.from({ length: 1 + Math.floor(next() * 2) }, () => drawValue(next, special))
      const stdout = drawStdout(next, values)
      const r = new ConnectionRedactor(values)
      for (const end of [stdout.length, Math.floor(next() * (stdout.length + 1))]) {
        const text = stdout.slice(0, end)
        const interrupted = end < stdout.length || next() < 0.5
        for (let t = 0; t < 4; t++) {
          const stream = r.stream()
          let out = ''
          for (let at = 0; at < text.length;) {
            const size = 1 + Math.floor(next() * 9)
            out += stream.push(text.slice(at, at + size))
            at += size
          }
          out += stream.flush({ interrupted })
          // The consumer's rule: a withheld stream replaces the whole output.
          const card = r.redact(stream.withheld() ? WITHHELD : out)
          if (card !== WITHHELD) shown++
          expect({ i, end, t, leak: leaks(card) }).toEqual({ i, end, t, leak: false })
        }
        const cut = Math.floor(next() * (text.length + 1))
        const tail = r.redact(r.redactTail(text.slice(cut), { frontCut: cut > 0, interrupted: true }))
        expect({ i, end, cut, leak: leaks(tail) }).toEqual({ i, end, cut, leak: false })
        // A complete text only: redact() reads no cut.
        if (end === stdout.length) expect({ i, leak: leaks(r.redact(text)) }).toEqual({ i, leak: false })
      }
    }
    // Not vacuous: plain-value cases release redacted output.
    expect(shown).toBeGreaterThan(0)
  })
})
