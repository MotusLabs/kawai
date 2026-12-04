// Redaction before every sink (relay-setup-flow 3.5): exact-value plus
// pattern redaction, safe across stream chunks, overlapping values removed as
// one span, buffers bounded by the longest value. PR1 runs seeded unshaped
// sentinels split across chunk boundaries and overlapping each other, short
// (1-3 character) values included: a text holding one is withheld whole.
// The F7 property cuts a stderr tail at every front offset against a reference model.
import { describe, expect, test } from 'bun:test'
import { ConnectionRedactor, MIN_SPAN_LENGTH, snapshotSecrets, tailCap, WITHHELD } from '../chat/connectionRedactor'
import { REDACTED } from '../outbound/redact'
import { propertyCases } from './helpers/propertyCases'

describe('exact-value redaction', () => {
  test('an unshaped value pattern redaction would miss is removed', () => {
    const r = new ConnectionRedactor(['plainword42'])
    expect(r.redact('relay said: plainword42 is invalid')).toBe(`relay said: ${REDACTED} is invalid`)
  })

  test('overlapping values leave no fragment of either', () => {
    const r = new ConnectionRedactor(['abcdef', 'defghi'])
    const out = r.redact('xxabcdefghiyy')
    expect(out).toBe(`xx${REDACTED}yy`)
  })

  test('the snapshot holds every nonempty store value, the composed token, and each composed header value', () => {
    const secrets = snapshotSecrets({
      snapshotEnv: { RELAY_TOKEN: 'tok-value-1', SHORT: 'ab', EMPTY: '' },
      childEnv: { ANTHROPIC_AUTH_TOKEN: 'tok-value-1', ANTHROPIC_CUSTOM_HEADERS: 'x-bf-vk: vk-value-2\nx-org: org-value-3\nx-k: Q7' },
    })
    expect(secrets).toContain('tok-value-1')
    expect(secrets).toContain('vk-value-2')
    expect(secrets).toContain('org-value-3')
    expect(secrets).toContain('ab')
    expect(secrets).toContain('Q7')
    expect(secrets).not.toContain('')
  })

  // @covers: provider-setup › Diagnostic output is redacted before any sink › Echoed secret is redacted
  test('a short value (1-3 characters) withholds the whole text; the notice is the same for every value', () => {
    for (const value of ['x', 'Q7', 'k9z']) {
      const r = new ConnectionRedactor([value, 'long-value-123'])
      for (const text of [`relay said: ${value} is invalid`, `${value}`, `prefix-${value}-suffix and long-value-123`]) {
        expect({ value, text, out: r.redact(text) }).toEqual({ value, text, out: WITHHELD })
      }
      // A text without the short value is redacted as before.
      expect(r.redact('relay said: long-value-123 is invalid')).toBe('relay said: ‹redacted› is invalid')
    }
    expect(MIN_SPAN_LENGTH).toBe(4)
  })

  test('the stream withholds at the first buffer holding a short value, even split across chunks, and emits nothing after', () => {
    const r = new ConnectionRedactor(['k9z'])
    const stream = r.stream()
    let out = stream.push('safe text then k')
    out += stream.push('9')
    out += stream.push('z and more text after it')
    out += stream.flush()
    expect(out.endsWith(WITHHELD)).toBe(true)
    expect(out.slice(0, out.length - WITHHELD.length)).not.toContain('k9')
    expect(out.split(WITHHELD)).toHaveLength(2)
    expect(out).not.toContain('more text')
  })

  test('pattern redaction still applies after the exact pass', () => {
    const r = new ConnectionRedactor([])
    expect(r.redact('Authorization: Bearer sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789')).not.toContain('sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789')
  })

  test('a tail whose front cut lands inside a value drops the fragment, for every value and cut offset', () => {
    const values = ['tok-secret-123', 'vk-composed-2207', 'Q7z', 'ab']
    const r = new ConnectionRedactor(values)
    for (const value of values) {
      for (let k = 1; k < value.length; k++) {
        const fragment = value.slice(k)
        expect({ value, k, out: r.redactTail(`${fragment} rest of stderr`) }).toEqual({ value, k, out: ' rest of stderr' })
      }
    }
    // A whole value at the front is redacted, not dropped; a text without a fragment is redact's.
    expect(r.redactTail('tok-secret-123 rest')).toBe(`${REDACTED} rest`)
    expect(r.redactTail('plain stderr')).toBe(r.redact('plain stderr'))
  })

  test('a leading fragment that is also the front of a complete value never hides its remainder', () => {
    // F7 round 5: a proper suffix of one value begins another complete value.
    const r = new ConnectionRedactor(['other-FRONT-', 'FRONT-private-fixture-tail'])
    expect(r.redactTail('FRONT-private-fixture-tail warning')).toBe(`${REDACTED} warning`)
    // Every cut of the first value whose suffix overlaps the second's front, and the reverse order of values.
    for (const values of [['other-FRONT-', 'FRONT-private-fixture-tail'], ['FRONT-private-fixture-tail', 'other-FRONT-']]) {
      const red = new ConnectionRedactor(values)
      for (let k = 1; k <= 'other-FRONT-'.length; k++) {
        const text = `${'other-FRONT-'.slice(k)}FRONT-private-fixture-tail warning`
        const out = red.redactTail(text)
        expect({ k, leak: out.includes('private') || out.includes('tail') || out.includes('FRONT'), end: out.endsWith(' warning') }).toEqual({ k, leak: false, end: true })
      }
    }
    // A short value is withheld on the original text, even inside a dropped fragment.
    const short = new ConnectionRedactor(['long-Q7-value', 'Q7'])
    expect(short.redactTail('Q7-value rest')).toBe(WITHHELD)
  })

  test('the tail cap keeps the last characters', () => {
    expect(tailCap('0123456789', 4)).toBe('6789')
    expect(tailCap('ab', 4)).toBe('ab')
  })
})

/** mulberry32: a reduced run executes the first cases of the full run. */
function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.:/ '

function word(next: () => number, min: number, max: number): string {
  const length = min + Math.floor(next() * (max - min + 1))
  let out = ''
  for (let i = 0; i < length; i++) out += ALPHABET[Math.floor(next() * (ALPHABET.length - 1))]!
  return out
}

describe('PR1 — redaction before every sink', () => {
  const CASES = 200
  test('seeded unshaped sentinels split across chunks and overlapping never survive (200 cases)', () => {
    const next = rng(0x9e1)
    for (let i = 0; i < propertyCases(CASES); i++) {
      const secrets = Array.from({ length: 1 + Math.floor(next() * 3) }, () => word(next, next() < 0.25 ? 1 : MIN_SPAN_LENGTH, 24).replace(/ /g, 'q'))
      // An overlap: a secret built from the tail of another plus new text.
      if (next() < 0.5) secrets.push(secrets[0]!.slice(Math.floor(secrets[0]!.length / 2)) + word(next, 2, 8).replace(/ /g, 'z'))
      const valid = secrets.filter(s => s.length >= MIN_SPAN_LENGTH)
      const short = secrets.filter(s => s.length < MIN_SPAN_LENGTH)
      let text = ''
      for (let k = 0; k < 6; k++) text += word(next, 0, 30) + (next() < 0.6 ? secrets[Math.floor(next() * secrets.length)]! : '')
      if (next() < 0.5) text += secrets[0]!.slice(0, 2) + secrets[secrets.length - 1]!
      const r = new ConnectionRedactor(secrets)
      // Whole-text sink.
      const whole = r.redact(text)
      // Stream sink: random chunk boundaries, every split position possible.
      const stream = r.stream()
      let streamed = ''
      let at = 0
      while (at < text.length) {
        const size = 1 + Math.floor(next() * 7)
        streamed += stream.push(text.slice(at, at + size))
        at += size
      }
      streamed += stream.flush()
      if (short.some(value => text.includes(value))) {
        // Withheld: the whole text is the fixed notice; the stream ends in it
        // and what it emitted before holds no value, short or long.
        expect({ i, whole }).toEqual({ i, whole: WITHHELD })
        expect({ i, ends: streamed.endsWith(WITHHELD) }).toEqual({ i, ends: true })
        const before = streamed.slice(0, streamed.length - WITHHELD.length)
        for (const secret of secrets) expect({ i, leaked: before.includes(secret) }).toEqual({ i, leaked: false })
        continue
      }
      for (const sink of [whole, streamed]) {
        for (const secret of valid) expect({ i, leaked: sink.includes(secret) }).toEqual({ i, leaked: false })
      }
      // Stream and whole-text agree on the exact pass (the stream adds no pattern pass).
      if (valid[0]) expect(streamed.split(REDACTED).join('')).not.toContain(valid[0])
    }
  })

  test('the stream buffer stays bounded by the longest value', () => {
    const r = new ConnectionRedactor(['sentinel-value'])
    const stream = r.stream()
    let emitted = ''
    for (let k = 0; k < 1000; k++) emitted += stream.push('x'.repeat(50))
    // Everything but the carry has been emitted.
    expect(50_000 - emitted.length).toBeLessThan('sentinel-value'.length)
    emitted += stream.flush()
    expect(emitted.length).toBe(50_000)
  })
})

describe('F7 — a front-cut stderr tail against the reference model', () => {
  // Values use uppercase letters only and filler uses lowercase letters that
  // match no shape pattern, so every uppercase character of the uncapped
  // stream S is a credential byte. For every front cut c the production order
  // (redactTail, then the final redact) must leak none of them and drop no filler.
  const CASES = 200
  const upper = (next: () => number, min: number, max: number, letters: string) => {
    const length = min + Math.floor(next() * (max - min + 1))
    let out = ''
    for (let i = 0; i < length; i++) out += letters[Math.floor(next() * letters.length)]!
    return out
  }
  test('seeded overlapping values cut at every front offset never leak a credential byte (200 cases)', () => {
    const next = rng(0xf7c)
    for (let i = 0; i < propertyCases(CASES); i++) {
      const values = Array.from({ length: 1 + Math.floor(next() * 3) }, () => upper(next, MIN_SPAN_LENGTH, 14, 'ABCD'))
      // An overlap: a value that begins with a proper suffix of another.
      if (next() < 0.7) {
        const base = values[Math.floor(next() * values.length)]!
        values.push(base.slice(1 + Math.floor(next() * (base.length - 1))) + upper(next, 1, 8, 'ABCD'))
      }
      if (next() < 0.25) values.push(upper(next, 1, MIN_SPAN_LENGTH - 1, 'EF'))
      let text = ''
      for (let k = 0; k < 5; k++) {
        text += upper(next, 0, 8, 'mnoqvwy ')
        const value = values[Math.floor(next() * values.length)]!
        const roll = next()
        if (roll < 0.4) text += value
        else if (roll < 0.8) {
          // A chained pair: a value whose suffix is another value's prefix, both whole in S.
          const second = values.find(v => v !== value && [...Array(value.length).keys()].some(j => j > 0 && v.startsWith(value.slice(j))))
          if (second) {
            const j = [...Array(value.length).keys()].find(j => j > 0 && second.startsWith(value.slice(j)))!
            text += value + second.slice(value.length - j)
          } else text += value
        }
      }
      const short = values.filter(v => v.length < MIN_SPAN_LENGTH)
      const r = new ConnectionRedactor(values)
      for (let c = 0; c < text.length; c++) {
        const tail = text.slice(c)
        const out = r.redact(r.redactTail(tail))
        if (short.some(v => tail.includes(v))) {
          expect({ i, c, out }).toEqual({ i, c, out: WITHHELD })
          continue
        }
        // The reference model: every uppercase run removed, the filler kept whole.
        expect({ i, c, upper: /[A-Z]/.test(out), filler: out.split(REDACTED).join('') }).toEqual({ i, c, upper: false, filler: tail.replace(/[A-Z]+/g, '') })
      }
    }
  })
})
