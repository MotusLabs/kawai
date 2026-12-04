// Property PP2 (process-workflow-observability D5): the digests and
// missed-interval records the production scheduler stores equal the
// running/downtime model. Each case runs three teams — `Europe/Berlin`,
// `America/New_York` and `UTC` — over one database, from a start day strided
// across 2026 (so a reduced run still spreads over the year) through random
// alternating running and downtime spans: some several days long, some
// minutes, and in a quarter of the cases one boundary exactly on a DST
// transition. Ticks land at random instants inside running spans, sometimes
// exactly on a due instant; a span ends with a stop or a crash after its last
// tick. The model ignores ticks: a date whose instant falls in a running span
// (start, end] gets one `scheduled` digest; the dates of a downtime span
// (end, next start] give one `catch-up` digest for the latest and one
// missed-interval record [end, next start] naming the others, which never
// get a digest. Due instants come from the harness's independent wall-clock
// scan, never from the scheduler's time math.
import { afterEach, expect, test } from 'bun:test'
import type { Database } from 'bun:sqlite'
import { addDays, localDateOf } from '../metrics/workflow/digestTime'
import { schemaCopy } from './schemaDb'
import { DAY, DigestHarness, HOUR, MIN, modelInstant, mulberry32 } from './helpers/digestHarness'
import { propertyCases } from './helpers/propertyCases'

const SEED = 0xD16E
const CASES = 365
const ZONES = ['Europe/Berlin', 'America/New_York', 'UTC'] as const
const TIMES = ['09:00', '02:30', '00:00', '23:59', '02:00', '03:00', '01:30']
/** 2026's transitions in the swept zones (UTC instants). */
const TRANSITIONS = ['2026-03-08T07:00:00Z', '2026-03-29T01:00:00Z', '2026-10-25T01:00:00Z', '2026-11-01T06:00:00Z'].map(Date.parse)
const YEAR_START = Date.parse('2026-01-01T00:00:00Z')

let db: Database
afterEach(() => db?.close())

interface Span { start: number; end: number; ticks: number[]; stop: 'stop' | 'crash' }
interface ModelDigest { date: string; kind: 'scheduled' | 'catch-up'; at: string }
interface ModelMiss { from: string; until: string; skipped: string[]; digest: boolean }

function generate(index: number): { spans: Span[]; times: string[] } {
  const rng = mulberry32(SEED + index)
  const int = (n: number) => Math.floor(rng() * n)
  const times = ZONES.map(() => (rng() < 0.7 ? TIMES[int(TIMES.length)]! : `${String(int(24)).padStart(2, '0')}:${String(int(60)).padStart(2, '0')}`))
  let t = YEAR_START + ((index * 97) % 365) * DAY + int(DAY / MIN) * MIN
  const pinned = index % 4 === 0 ? TRANSITIONS[int(TRANSITIONS.length)]! : null
  if (pinned !== null) t = pinned - (1 + int(3)) * DAY + int(DAY / MIN) * MIN
  const length = () => (rng() < 0.4 ? (1 + int(20 * 60)) * MIN : rng() < 0.7 ? (1 + int(4 * 24)) * HOUR : (1 + int(5)) * DAY + int(DAY / MIN) * MIN)
  const bounds = [t]
  const horizon = t + (2 + int(20)) * DAY
  while (bounds.at(-1)! < horizon && bounds.length < 14) bounds.push(bounds.at(-1)! + length())
  if (pinned !== null && pinned > bounds[0]! && !bounds.includes(pinned)) {
    // Snap the boundary nearest the transition onto it, keeping order.
    const i = bounds.reduce((best, b, j) => (j > 0 && Math.abs(b - pinned) < Math.abs(bounds[best]! - pinned) ? j : best), 1)
    if ((bounds[i - 1] ?? -Infinity) < pinned && (bounds[i + 1] ?? Infinity) > pinned) bounds[i] = pinned
  }
  if (bounds.length % 2 === 1) bounds.push(bounds.at(-1)! + length())
  const spans: Span[] = []
  for (let i = 0; i < bounds.length; i += 2) {
    const [start, end] = [bounds[i]!, bounds[i + 1]!]
    const ticks = new Set<number>()
    for (let k = int(4); k > 0; k--) ticks.add(start + 1 + int(end - start - 1))
    if (rng() < 0.5) {
      const zone = int(ZONES.length)
      for (const due of dueInstants(start, end, times[zone]!, ZONES[zone]!)) if (due > start && due < end) ticks.add(due)
    }
    spans.push({ start, end, ticks: [...ticks].sort((a, b) => a - b), stop: rng() < 0.5 ? 'stop' : 'crash' })
  }
  return { spans, times }
}

/** The model's due instants in (from, to], as [date, instant]. */
function dueEntries(from: number, to: number, time: string, zone: string): Array<[string, number]> {
  const out: Array<[string, number]> = []
  for (let date = addDays(localDateOf(from, zone), -1); ; date = addDays(date, 1)) {
    const at = modelInstant(date, time, zone)
    if (at > to) break
    if (at > from) out.push([date, at])
  }
  return out
}
const dueInstants = (from: number, to: number, time: string, zone: string) => dueEntries(from, to, time, zone).map(([, at]) => at)

function model(spans: Span[], time: string, zone: string) {
  const digests: ModelDigest[] = []
  const misses: ModelMiss[] = []
  spans.forEach((span, i) => {
    if (i > 0) {
      const from = spans[i - 1]!.end
      const missed = dueEntries(from, span.start, time, zone)
      const latest = missed.at(-1)
      if (latest) digests.push({ date: latest[0], kind: 'catch-up', at: new Date(latest[1]).toISOString() })
      misses.push({ from: new Date(from).toISOString(), until: new Date(span.start).toISOString(), skipped: missed.slice(0, -1).map(([d]) => d), digest: !!latest })
    }
    for (const [date, at] of dueEntries(span.start, span.end, time, zone)) digests.push({ date, kind: 'scheduled', at: new Date(at).toISOString() })
  })
  return { digests, misses }
}

test('PP2, digests match the running/downtime model (seed 0xD16E, 365 cases × Europe/Berlin, America/New_York, UTC)', () => {
  for (let index = 0; index < propertyCases(CASES); index++) {
    const { spans, times } = generate(index)
    db = schemaCopy()
    const teams = ZONES.map((_, z) => `team-${z}`)
    const h = new DigestHarness(db, teams)
    ZONES.forEach((zone, z) => h.settings.update(teams[z]!, {
      timeZone: zone, localTime: times[z]!, cadence: 'daily', usageRetentionDays: 90, detailRetentionDays: 14, commandId: `s${z}`,
    }))
    for (const span of spans) h.run(span.start, span.end, span.ticks, span.stop)
    // A final stop leaves its last dates to the next startup; observe through one.
    const last = spans.at(-1)!
    if (last.stop === 'stop') h.run(last.end, last.end)
    ZONES.forEach((zone, z) => {
      const label = `case ${index} ${zone} ${times[z]} spans ${JSON.stringify(spans.map(s => [new Date(s.start).toISOString(), new Date(s.end).toISOString(), s.stop]))}`
      const want = model(spans, times[z]!, zone)
      const got = db.prepare('SELECT local_date AS date, kind, scheduled_at AS at, generated_at FROM process_digests WHERE team_id = ? ORDER BY scheduled_at')
        .all(teams[z]!) as Array<ModelDigest & { generated_at: string }>
      expect(got.map(({ date, kind, at }) => ({ date, kind, at })), label).toEqual(want.digests)
      expect(got.every(d => d.generated_at >= d.at), `${label}: dated before its schedule`).toBe(true)
      expect(h.misses(teams[z]).map(m => ({ ...m, digest: m.digest !== null })), label).toEqual(want.misses)
    })
    db.close()
  }
})
