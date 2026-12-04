// Diagnostic redaction before every sink (relay-setup-flow 3.5; umbrella D8):
// the redactor holds the exact credential snapshot — every store and seed
// value, the composed token, every composed header value — and removes each
// occurrence, then applies the shape-based outbound redaction, which alone
// cannot remove an arbitrary known secret. Overlapping values are removed as
// the union of their spans, so no fragment of either survives. The stream
// form is chunk-safe: it holds back the last (longest value − 1) characters,
// so a value split across reads is still whole when it is matched, and its
// buffer stays bounded by that carry. Every nonempty value counts: a value
// shorter than MIN_SPAN_LENGTH cannot be cut out of prose without leaving it
// inferable from what surrounds the gap, so a text holding one is withheld
// whole: the stream emits the notice once and nothing after it, and its
// `withheld()` tells the consumer to replace what it already emitted.
import { redact as redactShapes, REDACTED } from '../outbound/redact'

/** Values at least this long are cut out exactly; a shorter one withholds the whole text. */
export const MIN_SPAN_LENGTH = 4

/** What a withheld text reads as: fixed, so it says nothing about the value. */
export const WITHHELD = '‹output withheld: it contains a short credential value›'

/** The secret values of one launch: snapshot values plus the composed token and header values. */
export function snapshotSecrets(input: {
  snapshotEnv?: Readonly<Record<string, string | undefined>>
  childEnv?: Readonly<Record<string, string | undefined>>
}): string[] {
  const values = new Set<string>()
  const add = (value: string | undefined) => {
    if (typeof value === 'string' && value !== '') values.add(value)
  }
  for (const value of Object.values(input.snapshotEnv ?? {})) add(value)
  const child = input.childEnv ?? {}
  for (const name of ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN']) add(child[name])
  const headers = child.ANTHROPIC_CUSTOM_HEADERS
  if (headers) {
    add(headers)
    for (const line of headers.split('\n')) {
      const colon = line.indexOf(':')
      if (colon > 0) add(line.slice(colon + 1).trim())
    }
  }
  return [...values]
}

/**
 * Exact-value redaction over the union of every value's spans. A `lead` span
 * (a leading fragment) joins the union; when it stays a span of its own it is
 * dropped without a marker.
 */
function redactExact(text: string, values: readonly string[], lead = 0): { text: string; spans: Array<[number, number]> } {
  const spans: Array<[number, number]> = lead > 0 ? [[0, lead]] : []
  for (const value of values) {
    let at = text.indexOf(value)
    while (at >= 0) {
      spans.push([at, at + value.length])
      at = text.indexOf(value, at + 1)
    }
  }
  if (spans.length === 0) return { text, spans }
  spans.sort((a, b) => a[0] - b[0] || b[1] - a[1])
  const merged: Array<[number, number]> = []
  for (const span of spans) {
    const last = merged.at(-1)
    if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1])
    else merged.push([span[0], span[1]])
  }
  let out = ''
  let cursor = 0
  for (const [start, end] of merged) {
    out += text.slice(cursor, start) + (start === 0 && end === lead ? '' : REDACTED)
    cursor = end
  }
  return { text: out + text.slice(cursor), spans: merged }
}

export class ConnectionRedactor {
  /** Values cut out as spans, longest first. */
  private readonly values: string[]
  /** Values too short to cut: any occurrence withholds the text. */
  private readonly short: string[]
  readonly maxLength: number

  constructor(secrets: Iterable<string>) {
    const all = [...new Set([...secrets].filter(v => typeof v === 'string' && v !== ''))].sort((a, b) => b.length - a.length)
    this.values = all.filter(v => v.length >= MIN_SPAN_LENGTH)
    this.short = all.filter(v => v.length < MIN_SPAN_LENGTH)
    this.maxLength = all[0]?.length ?? 0
  }

  private withholds(text: string): boolean {
    return this.short.some(value => text.includes(value))
  }

  /** Redact one complete text: withheld whole if it holds a short value, else exact values then the outbound shape patterns. */
  redact(text: string): string {
    if (this.withholds(text)) return WITHHELD
    return redactShapes(redactExact(text, this.values).text)
  }

  /**
   * Redact a tail that may begin mid-value (a bounded buffer cut its front):
   * a leading proper suffix of any value is that value's fragment, which no
   * exact match can find. Its span joins the complete-value spans found on the
   * same original text, so a fragment that is also the front of another
   * complete value never hides that value's remainder; short-value
   * withholding reads the original text too.
   */
  redactTail(text: string): string {
    if (this.withholds(text)) return WITHHELD
    let drop = 0
    for (const value of [...this.values, ...this.short]) {
      for (let k = Math.min(value.length - 1, text.length); k > drop; k--) {
        if (text.startsWith(value.slice(value.length - k))) {
          drop = k
          break
        }
      }
    }
    return redactShapes(redactExact(text, this.values, drop).text)
  }

  /** A chunk-safe stream: push chunks, read safe output, flush at the end. */
  stream(): { push(chunk: string): string; flush(): string; withheld(): boolean } {
    let carry = ''
    let withheld = false
    // The carry covers every value's length, short ones included, so a
    // value split across chunks is whole in some buffer before any of it is emitted.
    const hold = Math.max(0, this.maxLength - 1)
    const withhold = () => {
      carry = ''
      if (withheld) return ''
      withheld = true
      return WITHHELD
    }
    return {
      push: (chunk: string) => {
        if (withheld) return ''
        const buffer = carry + chunk
        if (this.withholds(buffer)) return withhold()
        let cut = Math.max(0, buffer.length - hold)
        // A span starting before the cut ends inside the buffer; emit through its end.
        const { spans } = redactExact(buffer, this.values)
        for (const [start, end] of spans) if (start < cut && end > cut) cut = end
        carry = buffer.slice(cut)
        return redactExact(buffer.slice(0, cut), this.values).text
      },
      flush: () => {
        if (withheld) return ''
        if (this.withholds(carry)) return withhold()
        const rest = redactExact(carry, this.values).text
        carry = ''
        return rest
      },
      // What was emitted before a withholding still shows where the value was
      // not: a consumer replaces its whole output with the notice.
      withheld: () => withheld,
    }
  }
}

/** Keep the last `max` characters of a growing text (the tail cap before storage). */
export function tailCap(text: string, max = 4096): string {
  return text.length <= max ? text : text.slice(text.length - max)
}
