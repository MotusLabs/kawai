// A digest scheduler harness (process-workflow-observability D5, Table D,
// PP2): the production `DigestScheduler` and `WorkflowSettingsStore` over
// one database and a fake clock. A running span is a startup at its start,
// ticks at chosen instants inside it, and a stop (or a crash after the last
// tick) at its end; a restart is a new scheduler over the same database.
// The reference model computes due instants independently of the
// scheduler's time math: it scans the zone's wall clock hour by hour, then
// minute by minute.
import type { Database } from 'bun:sqlite'
import { DigestScheduler } from '../../metrics/workflow/digestScheduler'
import { WorkflowSettingsStore } from '../../metrics/workflow/settings'
import type { DigestContent } from '../../../shared/processRecommendations'

export const MIN = 60_000
export const HOUR = 60 * MIN
export const DAY = 24 * HOUR

export function stubContent(at: number): DigestContent {
  return { periodStart: new Date(at - DAY).toISOString(), periodEnd: new Date(at).toISOString(), evidenceHash: `h${at}`,
    noChange: false, recommendations: [], unchangedFrom: null, bottlenecks: [], experiments: [] }
}

export class DigestHarness {
  now = 0
  readonly settings: WorkflowSettingsStore
  scheduler: DigestScheduler

  constructor(readonly db: Database, readonly teams: string[] = ['team'],
    readonly compose: (teamId: string, date: string, at: number) => DigestContent = (_t, _d, at) => stubContent(at)) {
    this.settings = new WorkflowSettingsStore(db, () => this.now)
    this.scheduler = this.make()
  }

  /** While set, the scheduler's team list throws (a transient startup or tick fault). */
  failTeams = false

  private make() {
    const teams = () => {
      if (this.failTeams) throw new Error('teams unavailable')
      return this.teams
    }
    return new DigestScheduler({ db: this.db, settings: this.settings, teams, now: () => this.now, compose: this.compose })
  }

  /** A restart at `at` through the production `start()` (guarded startup); the minute timer is cleared, ticks are driven by the test. */
  restart(at: number) {
    this.scheduler = this.make()
    this.now = at
    this.scheduler.start()
    clearInterval((this.scheduler as unknown as { timer: ReturnType<typeof setInterval> }).timer)
  }

  /** Startup at `start`, ticks at `ticks` (sorted, inside the span), then a stop or a crash at `end`. */
  run(start: number, end: number, ticks: number[] = [], stop: 'stop' | 'crash' = 'stop') {
    this.scheduler = this.make()
    this.now = start
    this.scheduler.startup()
    for (const t of ticks) {
      this.now = t
      this.scheduler.tick()
    }
    this.now = end
    if (stop === 'stop') this.scheduler.stop()
    else this.scheduler.tick()
  }

  digests(team = 'team'): Array<{ date: string; kind: string }> {
    return (this.db.prepare('SELECT local_date AS date, kind FROM process_digests WHERE team_id = ? ORDER BY local_date').all(team) as Array<{ date: string; kind: string }>)
  }

  misses(team = 'team'): Array<{ from: string; until: string; skipped: string[]; digest: string | null }> {
    return (this.db.prepare('SELECT * FROM process_digest_misses WHERE team_id = ? ORDER BY rowid').all(team) as Array<Record<string, string | null>>)
      .map(r => ({ from: r.down_from!, until: r.down_until!, skipped: JSON.parse(r.skipped_dates_json!) as string[], digest: r.catch_up_digest_id }))
  }
}

const wallFormat = new Map<string, Intl.DateTimeFormat>()
function wall(ms: number, zone: string): string {
  let f = wallFormat.get(zone)
  if (!f) {
    f = new Intl.DateTimeFormat('sv-SE', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    wallFormat.set(zone, f)
  }
  return f.format(ms).replace(' ', 'T') // YYYY-MM-DDTHH:MM
}

/** The model's due instant of `date` at `time` in `zone`: the first instant whose wall reading is at or after it. */
export function modelInstant(date: string, time: string, zone: string): number {
  const target = `${date}T${time}`
  const naive = Date.parse(`${target}:00Z`)
  let t = naive - 16 * HOUR
  while (wall(t + HOUR, zone) < target) t += HOUR
  while (wall(t, zone) < target) t += MIN
  return t
}

/** A small seeded generator (mulberry32) for the digest property. */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6D2B79F5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}
