// Digest schedule time math (process-workflow-observability D5, Table D
// DG-2/DG-3): the instant a local date's digest is due in an IANA time zone.
// A local time the zone repeats (DST fall-back) is due at its first
// occurrence; one the zone skips (spring-forward) at the next valid minute,
// the transition itself. Settings are validated here: a zone `Intl` does not
// know, a time that is not HH:MM in 00:00–23:59, or a cadence other than
// `daily` is refused (DG-7). Pure.

export const DIGEST_CADENCES = ['daily'] as const
export const DEFAULT_TIME_ZONE = 'UTC'
export const DEFAULT_LOCAL_TIME = '09:00'
const MINUTE = 60_000
const DAY = 86_400_000
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/

const formatters = new Map<string, Intl.DateTimeFormat>()
function formatter(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    })
    formatters.set(zone, f)
  }
  return f
}

export function validTimeZone(zone: unknown): zone is string {
  if (typeof zone !== 'string' || zone.length === 0 || zone.length > 64) return false
  try {
    formatter(zone).format(0)
    return true
  } catch {
    return false
  }
}

export function validLocalTime(time: unknown): time is string {
  return typeof time === 'string' && TIME.test(time)
}

/** The local wall clock of `ms` in `zone`, as UTC-epoch minutes of the same wall reading. */
function wallMs(ms: number, zone: string): number {
  const parts: Record<string, number> = {}
  for (const p of formatter(zone).formatToParts(ms)) if (p.type !== 'literal') parts[p.type] = Number(p.value)
  return Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour!, parts.minute!)
}

/** The zone's UTC offset at `ms`, in ms (wall − UTC), at minute resolution. */
function offsetAt(ms: number, zone: string): number {
  const floored = Math.floor(ms / MINUTE) * MINUTE
  return wallMs(floored, zone) - floored
}

/** The local date (`YYYY-MM-DD`) of an instant in `zone`. */
export function localDateOf(ms: number, zone: string): string {
  return new Date(wallMs(ms, zone)).toISOString().slice(0, 10)
}

/** `date` plus `days` calendar days. */
export function addDays(date: string, days: number): string {
  const m = DATE.exec(date)!
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) + days * DAY).toISOString().slice(0, 10)
}

/** The instant `date`'s digest is due at `time` in `zone`: first occurrence, or the next valid minute. */
export function scheduledInstant(date: string, time: string, zone: string): number {
  const d = DATE.exec(date)!, t = TIME.exec(time)!
  const wall = Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(t[1]), Number(t[2]))
  const offsets = [...new Set([offsetAt(wall - DAY, zone), offsetAt(wall, zone), offsetAt(wall + DAY, zone)])]
  const matches = offsets.map(o => wall - o).filter(ms => wallMs(ms, zone) === wall).sort((a, b) => a - b)
  if (matches.length > 0) return matches[0]!
  // Skipped: the first instant whose wall reading passes `wall` is the transition.
  let lo = wall - Math.max(...offsets), hi = wall - Math.min(...offsets)
  if (wallMs(lo, zone) > wall) [lo, hi] = [hi, lo]
  while (hi - lo > MINUTE) {
    const mid = Math.floor((lo + hi) / 2 / MINUTE) * MINUTE
    if (wallMs(mid, zone) > wall) hi = mid
    else lo = mid
  }
  return hi
}

/** Every local date whose scheduled instant falls in `(from, to]`, oldest first. */
export function dueDates(fromMs: number, toMs: number, time: string, zone: string): Array<{ date: string; at: number }> {
  if (!(toMs > fromMs)) return []
  const out: Array<{ date: string; at: number }> = []
  for (let date = addDays(localDateOf(fromMs, zone), -1); date <= addDays(localDateOf(toMs, zone), 1); date = addDays(date, 1)) {
    const at = scheduledInstant(date, time, zone)
    if (at > fromMs && at <= toMs) out.push({ date, at })
  }
  return out
}
