// Diagnostic redaction before every sink (relay-setup-flow 3.5; umbrella D8):
// the redactor holds the exact credential snapshot — every store and seed
// value, the composed token, every composed header value — and removes each
// occurrence, then applies the shape-based outbound redaction, which alone
// cannot remove an arbitrary known secret. Overlapping values are removed as
// the union of their spans, so no fragment of either survives. The stream
// form is chunk-safe: it keeps the last (longest value − 1) raw characters
// behind its emission cursor, so a value split across reads, or one that
// began inside an already emitted match, is still whole when it is matched,
// and its buffer stays bounded by that window. A capture that ended without
// a clean end of file withholds its trailing value prefix; a retained window
// that cannot show its text is safe is withheld whole, as is a stream chunk
// holding a replacement character while a value is not ASCII. Every nonempty value counts: a value
// shorter than MIN_SPAN_LENGTH cannot be cut out of prose without leaving it
// inferable from what surrounds the gap, so a text holding one is withheld
// whole: the stream emits the notice once and nothing after it, and its
// `withheld()` tells the consumer to replace what it already emitted.
// Release has one boundary on top of that: a text is shown only when its
// literal characters are its only reading for the credentials (`literalOnly`).
// A JSON escape that decodes, at any nesting level, to a character of a
// value would spell part of that value in a form no exact match sees, so
// such a text is withheld whole; when no escape does, every value character
// of every decoded reading is a literal one, which the exact pass covers.
import { redact as redactShapes, REDACTED } from '../outbound/redact'

/** Values at least this long are cut out exactly; a shorter one withholds the whole text. */
export const MIN_SPAN_LENGTH = 4

/** What a withheld text reads as: fixed, so it says nothing about the value. */
export const WITHHELD = '‹output withheld: it may contain a credential value›'

/** JSON nesting levels decoded before a text still holding escapes counts as unreadable. */
const MAX_ESCAPE_LEVELS = 8
const SIMPLE_ESCAPES: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' }

/**
 * Whether a text's literal characters are its only reading for the given
 * value characters: decode its JSON string escapes level by level; false when
 * a decoded escape is one of `chars`, when escapes remain after
 * MAX_ESCAPE_LEVELS, or (an undecided end) when a level ends in an
 * unfinished escape, which could still become any character.
 */
export function literalOnly(text: string, chars: ReadonlySet<string>, end: { undecided?: boolean } = {}): boolean {
  if (chars.size === 0) return true
  let level = text
  for (let depth = 0; depth < MAX_ESCAPE_LEVELS; depth++) {
    let out = ''
    let decoded = false
    for (let i = 0; i < level.length; i++) {
      const ch = level[i]!
      if (ch !== '\\') {
        out += ch
        continue
      }
      const next = level[i + 1]
      let value: string | undefined
      let width = 2
      if (next !== undefined && next in SIMPLE_ESCAPES) value = SIMPLE_ESCAPES[next]
      else if (next === 'u' && /^[0-9a-fA-F]{4}$/.test(level.slice(i + 2, i + 6))) {
        value = String.fromCharCode(parseInt(level.slice(i + 2, i + 6), 16))
        width = 6
      } else if (end.undecided && (next === undefined || (next === 'u' && /^[0-9a-fA-F]{0,3}$/.test(level.slice(i + 2))))) {
        return false
      }
      if (value === undefined) {
        out += ch
        continue
      }
      if (chars.has(value)) return false
      out += value
      decoded = true
      i += width - 1
    }
    if (!decoded) return true
    level = out
  }
  return false
}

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

/** Every occurrence of every value, plus `extra` spans, merged where they overlap or touch. */
function mergedSpans(text: string, values: readonly string[], extra: ReadonlyArray<[number, number]> = []): Array<[number, number]> {
  const spans: Array<[number, number]> = extra.filter(([start, end]) => end > start).map(([start, end]) => [start, end])
  for (const value of values) {
    let at = text.indexOf(value)
    while (at >= 0) {
      spans.push([at, at + value.length])
      at = text.indexOf(value, at + 1)
    }
  }
  spans.sort((a, b) => a[0] - b[0] || b[1] - a[1])
  const merged: Array<[number, number]> = []
  for (const span of spans) {
    const last = merged.at(-1)
    if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1])
    else merged.push([span[0], span[1]])
  }
  return merged
}

/**
 * Exact-value redaction over the union of every value's spans. A `lead` span
 * (a leading fragment) joins the union; when it stays a span of its own it is
 * dropped without a marker. A `trail` span (a trailing value prefix of an
 * interrupted capture) joins it too and reads as a marker.
 */
function redactExact(text: string, values: readonly string[], lead = 0, trail = 0): string {
  const extra: Array<[number, number]> = [[0, lead], [text.length - trail, text.length]]
  let out = ''
  let cursor = 0
  for (const [start, end] of mergedSpans(text, values, extra)) {
    out += text.slice(cursor, start) + (start === 0 && end === lead ? '' : REDACTED)
    cursor = end
  }
  return out + text.slice(cursor)
}

/** The longest proper prefix of any value that ends `text` (a value an interrupted capture may have cut). */
function trailingPrefix(text: string, values: readonly string[]): number {
  let trail = 0
  for (const value of values) {
    for (let k = Math.min(value.length - 1, text.length); k > trail; k--) {
      if (text.endsWith(value.slice(0, k))) {
        trail = k
        break
      }
    }
  }
  return trail
}

/** How a bounded capture ended: whether its front was cut, and whether its end is a clean EOF. */
export interface CaptureEnd {
  /** The retained window dropped earlier text (its front may begin mid-value). */
  frontCut?: boolean
  /** The capture stopped before a clean end of file: its last characters may begin a value. */
  interrupted?: boolean
}

export class ConnectionRedactor {
  /** Values cut out as spans, longest first. */
  private readonly values: string[]
  /** Values too short to cut: any occurrence withholds the text. */
  private readonly short: string[]
  readonly maxLength: number
  /** Every character of every value (code units, as JSON escapes spell them). */
  private readonly chars: Set<string>

  constructor(secrets: Iterable<string>) {
    const all = [...new Set([...secrets].filter(v => typeof v === 'string' && v !== ''))].sort((a, b) => b.length - a.length)
    this.values = all.filter(v => v.length >= MIN_SPAN_LENGTH)
    this.short = all.filter(v => v.length < MIN_SPAN_LENGTH)
    this.maxLength = all[0]?.length ?? 0
    this.chars = new Set(all.flatMap(value => value.split('')))
  }

  /** The text as shown, or the notice when it is not literal-only: the check reads what is displayed. */
  private released(shown: string, end: { undecided?: boolean } = {}): string {
    return this.literalOnly(shown, end) ? shown : WITHHELD
  }

  /** Whether the text's literal characters are its only reading (see `literalOnly`). */
  literalOnly(text: string, end: { undecided?: boolean } = {}): boolean {
    return literalOnly(text, this.chars, end)
  }

  private withholds(text: string): boolean {
    return this.short.some(value => text.includes(value))
  }

  /** A replacement character while a value is not ASCII: a lost decode may have split that value, so no exact match is sure. */
  private decodeUncertain(text: string): boolean {
    // eslint-disable-next-line no-control-regex
    return text.includes('\uFFFD') && [...this.values, ...this.short].some(value => /[^\x00-\x7f]/.test(value))
  }

  /** Redact one complete text: withheld whole if it holds a short value, else exact values then the outbound shape patterns. */
  redact(text: string): string {
    if (this.withholds(text)) return WITHHELD
    return this.released(redactShapes(redactExact(text, this.values)))
  }

  /**
   * Redact a retained raw window of a capture (the owned stderr tail). A
   * leading proper suffix of any value is that value's fragment, which no
   * exact match can find; its span joins the complete-value spans found on the
   * same original text, so a fragment that is also the front of another
   * complete value never hides that value's remainder. An interrupted
   * capture's trailing value prefix joins them the same way. When the window
   * cannot show the text is safe it is withheld whole: a short value anywhere
   * in it; a cut front with a short value (an evicted one decides nothing
   * now) or with a value longer than the window (an interior-only fragment
   * matches neither edge); a replacement character while a value is not
   * ASCII (a per-chunk decode split it, so no exact match finds its parts);
   * a text that is not literal-only. A cut front shows whole lines only.
   */
  redactTail(text: string, end: CaptureEnd = {}): string {
    if (end.frontCut && this.chars.size > 0) {
      // A cut inside an escape leaves remnants no reading can place: only whole lines show.
      const newline = text.indexOf('\n')
      if (newline < 0) return WITHHELD
      text = text.slice(newline + 1)
    }
    if (this.withholds(text)) return WITHHELD
    if (end.frontCut && (this.short.length > 0 || this.maxLength >= text.length)) return WITHHELD
    if (this.decodeUncertain(text)) return WITHHELD
    const all = [...this.values, ...this.short]
    let drop = 0
    for (const value of all) {
      for (let k = Math.min(value.length - 1, text.length); k > drop; k--) {
        if (text.startsWith(value.slice(value.length - k))) {
          drop = k
          break
        }
      }
    }
    const trail = end.interrupted ? trailingPrefix(text, all) : 0
    return this.released(redactShapes(redactExact(text, this.values, drop, trail)), { undecided: end.interrupted })
  }

  /**
   * A chunk-safe stream: push chunks, read safe output, flush at the end.
   * Matching always runs on raw text. The stream keeps the last (longest
   * value − 1) raw characters behind an emission cursor, already emitted or
   * not, so an occurrence that began in emitted text (two values sharing
   * characters) is still found whole when its end arrives. Text is emitted
   * only where no unfinished occurrence can still cover it: before that raw
   * window, or inside a span. A span that continues across emissions reads as
   * one marker, as the one-shot redaction merges it. A chunk holding a
   * replacement character while a value is not ASCII withholds the whole
   * text, as `redactTail` does: the consumer pushes decoded characters only.
   * Each finished line, and at the flush the unfinished one, must be
   * literal-only; otherwise the stream withholds.
   */
  stream(): { push(chunk: string): string; flush(end?: CaptureEnd): string; withheld(): boolean } {
    let raw = ''
    // The current unfinished line, for the literal-only check: an escape never spans a raw newline.
    let line = ''
    let emitted = 0
    let markerAtEnd = false
    let withheld = false
    // The window covers every value's length, short ones included, so a
    // value split across chunks is whole in some buffer before any of it is emitted.
    const hold = Math.max(0, this.maxLength - 1)
    const withhold = () => {
      raw = ''
      line = ''
      emitted = 0
      if (withheld) return ''
      withheld = true
      return WITHHELD
    }
    // Emit raw[emitted, cut) with the merged spans clipped to it.
    const emit = (cut: number, spans: ReadonlyArray<[number, number]>) => {
      let out = ''
      let cursor = emitted
      for (const [spanStart, spanEnd] of spans) {
        const start = Math.max(spanStart, emitted)
        const end = Math.min(spanEnd, cut)
        if (end <= start) continue
        out += raw.slice(cursor, start)
        if (!(start === emitted && markerAtEnd)) out += REDACTED
        cursor = end
      }
      out += raw.slice(cursor, cut)
      if (cut > emitted) markerAtEnd = cursor === cut && spans.some(([start, end]) => start < cut && end >= cut)
      emitted = cut
      return out
    }
    return {
      push: (chunk: string) => {
        if (withheld) return ''
        raw += chunk
        line += chunk
        const newline = line.lastIndexOf('\n')
        const whole = newline < 0 ? '' : line.slice(0, newline)
        if (newline >= 0) line = line.slice(newline + 1)
        if (this.withholds(raw) || this.decodeUncertain(chunk) || !this.literalOnly(whole)) return withhold()
        const spans = mergedSpans(raw, this.values)
        let cut = Math.max(emitted, raw.length - hold)
        // A span starting before the cut ends inside the buffer; emit through its end.
        for (const [start, end] of spans) if (start < cut && end > cut) cut = end
        const out = emit(cut, spans)
        // Keep the raw lookbehind: an occurrence still open starts inside it.
        const keep = Math.max(0, raw.length - hold)
        raw = raw.slice(keep)
        emitted -= keep
        return out
      },
      // An interrupted capture's trailing value prefix is withheld as a span,
      // never released as text: no clean end shows it is not a value's front.
      flush: (end: CaptureEnd = {}) => {
        if (withheld) return ''
        if (!this.literalOnly(line, { undecided: end.interrupted })) return withhold()
        const trail = end.interrupted ? trailingPrefix(raw, [...this.values, ...this.short]) : 0
        const out = emit(raw.length, mergedSpans(raw, this.values, [[raw.length - trail, raw.length]]))
        raw = ''
        line = ''
        emitted = 0
        return out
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
