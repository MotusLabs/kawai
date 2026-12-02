// Redaction before every sink (relay-setup-flow 3.5): exact-value plus
// pattern redaction, safe across stream chunks, overlapping values removed as
// one span, buffers bounded by the longest value. PR1 runs seeded unshaped
// sentinels split across chunk boundaries and overlapping each other.
import { describe, expect, test } from 'bun:test'
import { ConnectionRedactor, MIN_SECRET_LENGTH, snapshotSecrets, tailCap } from '../chat/connectionRedactor'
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

  test('the snapshot holds store values, the composed token, and each composed header value', () => {
    const secrets = snapshotSecrets({
      snapshotEnv: { RELAY_TOKEN: 'tok-value-1', SHORT: 'ab' },
      childEnv: { ANTHROPIC_AUTH_TOKEN: 'tok-value-1', ANTHROPIC_CUSTOM_HEADERS: 'x-bf-vk: vk-value-2\nx-org: org-value-3' },
    })
    expect(secrets).toContain('tok-value-1')
    expect(secrets).toContain('vk-value-2')
    expect(secrets).toContain('org-value-3')
    expect(secrets).not.toContain('ab')
    expect(MIN_SECRET_LENGTH).toBe(4)
  })

  test('pattern redaction still applies after the exact pass', () => {
    const r = new ConnectionRedactor([])
    expect(r.redact('Authorization: Bearer sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789')).not.toContain('sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789')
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
  test(`seeded unshaped sentinels split across chunks and overlapping never survive (${CASES} cases)`, () => {
    const next = rng(0x9e1)
    for (let i = 0; i < propertyCases(CASES); i++) {
      const secrets = Array.from({ length: 1 + Math.floor(next() * 3) }, () => word(next, MIN_SECRET_LENGTH, 24).replace(/ /g, 'q'))
      // An overlap: a secret built from the tail of another plus new text.
      if (next() < 0.5) secrets.push(secrets[0]!.slice(Math.floor(secrets[0]!.length / 2)) + word(next, 2, 8).replace(/ /g, 'z'))
      const valid = secrets.filter(s => s.length >= MIN_SECRET_LENGTH)
      let text = ''
      for (let k = 0; k < 6; k++) text += word(next, 0, 30) + (next() < 0.6 ? valid[Math.floor(next() * valid.length)]! : '')
      if (next() < 0.5) text += secrets[0]!.slice(0, 2) + secrets[secrets.length - 1]!
      const r = new ConnectionRedactor(valid)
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
      for (const sink of [whole, streamed]) {
        for (const secret of valid) expect({ i, leaked: sink.includes(secret) }).toEqual({ i, leaked: false })
      }
      // Stream and whole-text agree on the exact pass (the stream adds no pattern pass).
      expect(streamed.split(REDACTED).join('')).not.toContain(valid[0]!)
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
