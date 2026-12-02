// Diagnostic redaction before every sink (relay-setup-flow 3.5; umbrella D8):
// the redactor holds the exact credential snapshot — every store and seed
// value, the composed token, every composed header value — and removes each
// occurrence, then applies the shape-based outbound redaction, which alone
// cannot remove an arbitrary known secret. Overlapping values are removed as
// the union of their spans, so no fragment of either survives. The stream
// form is chunk-safe: it holds back the last (longest value − 1) characters,
// so a value split across reads is still whole when it is matched, and its
// buffer stays bounded by that carry.
import { redact as redactShapes, REDACTED } from '../outbound/redact'

/** Values shorter than this are not treated as secrets (they would erase ordinary text). */
export const MIN_SECRET_LENGTH = 4

/** The secret values of one launch: snapshot values plus the composed token and header values. */
export function snapshotSecrets(input: {
  snapshotEnv?: Readonly<Record<string, string | undefined>>
  childEnv?: Readonly<Record<string, string | undefined>>
}): string[] {
  const values = new Set<string>()
  const add = (value: string | undefined) => {
    if (typeof value === 'string' && value.length >= MIN_SECRET_LENGTH) values.add(value)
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

/** Exact-value redaction over the union of every value's spans. */
function redactExact(text: string, values: readonly string[]): { text: string; spans: Array<[number, number]> } {
  const spans: Array<[number, number]> = []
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
    out += text.slice(cursor, start) + REDACTED
    cursor = end
  }
  return { text: out + text.slice(cursor), spans: merged }
}

export class ConnectionRedactor {
  private readonly values: string[]
  readonly maxLength: number

  constructor(secrets: Iterable<string>) {
    this.values = [...new Set([...secrets].filter(v => v.length >= MIN_SECRET_LENGTH))].sort((a, b) => b.length - a.length)
    this.maxLength = this.values[0]?.length ?? 0
  }

  /** Redact one complete text: exact values, then the outbound shape patterns. */
  redact(text: string): string {
    return redactShapes(redactExact(text, this.values).text)
  }

  /** A chunk-safe stream: push chunks, read safe output, flush at the end. */
  stream(): { push(chunk: string): string; flush(): string } {
    let carry = ''
    const hold = Math.max(0, this.maxLength - 1)
    return {
      push: (chunk: string) => {
        const buffer = carry + chunk
        let cut = Math.max(0, buffer.length - hold)
        // A span starting before the cut ends inside the buffer; emit through its end.
        const { spans } = redactExact(buffer, this.values)
        for (const [start, end] of spans) if (start < cut && end > cut) cut = end
        carry = buffer.slice(cut)
        return redactExact(buffer.slice(0, cut), this.values).text
      },
      flush: () => {
        const rest = redactExact(carry, this.values).text
        carry = ''
        return rest
      },
    }
  }
}

/** Keep the last `max` characters of a growing text (the tail cap before storage). */
export function tailCap(text: string, max = 4096): string {
  return text.length <= max ? text : text.slice(text.length - max)
}
