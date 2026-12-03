// The daily digest scheduler (process-workflow-observability D5, Table D,
// property PP2). Per team: a time zone and local time (default 09:00 UTC).
// Two durable checkpoints decide what is due:
// - `heartbeat`, written by every minute tick and at stop, marks the last
//   instant the scheduler was known to run;
// - `cursor:<team>`, advanced in the same transaction as the team's digests,
//   marks the instant up to which the team's due dates are handled.
// A tick writes one `scheduled` digest for each local date whose scheduled
// instant fell in (cursor, now] — every date due while running gets its own
// (DG-1, DG-9). At startup, dates due in (cursor, heartbeat] were due while
// running and get their own digest; dates due in (max(cursor, heartbeat),
// now] fell in downtime: only the latest gets a `catch-up` digest, and one
// missed-interval record names the downtime span and the earlier skipped
// dates, possibly none (DG-4, DG-8, DG-10); they are never backfilled. No
// heartbeat (a fresh database) means no known downtime. A team seen for the
// first time starts at the heartbeat (else now). `UNIQUE(team, local_date)`
// and the cursor make every write idempotent across crashes; a failed
// composition rolls the team's transaction back and is retried next tick.
// Nothing here starts, switches, compacts, or interrupts a chat, needs a
// running lead, or reads Prometheus (I1).
import type { Database } from 'bun:sqlite'
import { logger } from '../../logger'
import { dueDates } from './digestTime'
import { DigestStore, type DigestContent } from './digestStore'
import type { WorkflowSettingsStore } from './settings'

export const DIGEST_TICK_MS = 60_000

export interface DigestSchedulerDeps {
  db: Database
  settings: WorkflowSettingsStore
  /** Every team the server knows now. */
  teams: () => string[]
  /** The digest's content for a team's local date due at `at` (epoch ms). */
  compose: (teamId: string, date: string, at: number) => DigestContent
  now?: () => number
  onDigest?: (teamId: string) => void
}

export class DigestScheduler {
  readonly store: DigestStore
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(private readonly deps: DigestSchedulerDeps) {
    this.store = new DigestStore(deps.db)
  }

  private now() { return (this.deps.now ?? Date.now)() }

  /**
   * Startup catch-up, then a tick every minute. Neither may escape: a failure
   * outside one team's write (the team list, the heartbeat, a closed
   * database) is logged and leaves the heartbeat where it was, so the next
   * tick or startup still sees the dates as owed.
   */
  start(): void {
    this.guarded('startup', () => this.startup())
    this.timer = setInterval(() => this.guarded('tick', () => this.tick()), DIGEST_TICK_MS)
    this.timer.unref?.()
  }

  /** Stops ticking; the heartbeat records that the scheduler ran until now. */
  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.guarded('stop', () => this.store.setState('heartbeat', String(this.now())))
  }

  private guarded(phase: string, work: () => void): void {
    try {
      work()
    } catch (error) {
      logger.warn('process_digest_scheduler_failed', { phase, error: error instanceof Error ? error.message : String(error) })
    }
  }

  startup(): void {
    const now = this.now()
    const heartbeat = this.store.state('heartbeat')
    const beat = heartbeat === null ? null : Number(heartbeat)
    for (const teamId of this.deps.teams()) this.safe(teamId, () => this.catchUp(teamId, beat, now))
    this.store.setState('heartbeat', String(now))
  }

  tick(): void {
    const now = this.now()
    for (const teamId of this.deps.teams()) this.safe(teamId, () => this.runDue(teamId, now))
    this.store.setState('heartbeat', String(now))
  }

  private safe(teamId: string, work: () => boolean): void {
    try {
      if (work()) this.deps.onDigest?.(teamId)
    } catch (error) {
      logger.warn('process_digest_failed', { teamId, error: error instanceof Error ? error.message : String(error) })
    }
  }

  private cursorOf(teamId: string, fallback: number): number {
    const stored = this.store.state(`cursor:${teamId}`)
    return stored === null ? fallback : Number(stored)
  }

  /** Dates due while running get their digests; returns whether any was written. */
  private runDue(teamId: string, now: number): boolean {
    const beat = this.store.state('heartbeat')
    const cursor = this.cursorOf(teamId, beat === null ? now : Number(beat))
    const { timeZone, localTime } = this.deps.settings.get(teamId)
    return this.deps.db.transaction(() => {
      let wrote = false
      for (const due of dueDates(cursor, now, localTime, timeZone)) {
        wrote = this.store.insertDigest(teamId, due.date, 'scheduled', due.at, now, timeZone, localTime,
          this.deps.compose(teamId, due.date, due.at)) || wrote
      }
      this.store.setState(`cursor:${teamId}`, String(now))
      return wrote
    })()
  }

  private catchUp(teamId: string, beat: number | null, now: number): boolean {
    if (beat === null) {
      this.store.setState(`cursor:${teamId}`, String(now))
      return false
    }
    const cursor = this.cursorOf(teamId, beat)
    const { timeZone, localTime } = this.deps.settings.get(teamId)
    return this.deps.db.transaction(() => {
      let wrote = false
      // Due while running, before the last heartbeat: each gets its own digest.
      for (const due of dueDates(cursor, beat, localTime, timeZone)) {
        wrote = this.store.insertDigest(teamId, due.date, 'scheduled', due.at, now, timeZone, localTime,
          this.deps.compose(teamId, due.date, due.at)) || wrote
      }
      const downFrom = Math.max(cursor, beat)
      if (now > downFrom) {
        const missed = dueDates(downFrom, now, localTime, timeZone)
        const latest = missed.at(-1)
        let digestId: string | null = null
        if (latest && this.store.insertDigest(teamId, latest.date, 'catch-up', latest.at, now, timeZone, localTime,
          this.deps.compose(teamId, latest.date, latest.at))) {
          digestId = this.store.digestIdFor(teamId, latest.date)
          wrote = true
        }
        this.store.insertMiss(teamId, downFrom, now, missed.slice(0, -1).map(d => d.date), digestId, now)
      }
      this.store.setState(`cursor:${teamId}`, String(now))
      return wrote
    })()
  }
}
