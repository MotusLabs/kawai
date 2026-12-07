// The daily digest scheduler (process-workflow-observability D5, Table D,
// property PP2). Per team: a time zone and local time (default 09:00 UTC).
// Durable checkpoints decide what is due:
// - `heartbeat`, written by every minute tick and at stop, marks the last
//   instant the scheduler was known to run;
// - `cursor:<team>`, advanced in the same transaction as the team's digests,
//   marks the instant up to which the team's due dates are handled;
// - `pending:<team>`, the downtime spans [heartbeat, startup) a startup
//   recorded for the team and its catch-up has not yet handled.
// A tick writes one `scheduled` digest for each local date whose scheduled
// instant fell in (cursor, now] — every date due while running gets its own
// (DG-1, DG-9). A startup records its downtime span for every known team and
// advances the heartbeat in one transaction, then runs each team. A team's
// run walks its pending spans in order: dates due before a span's start were
// due while running and get their own digest; of the dates due inside the
// span only the latest gets a `catch-up` digest, and one missed-interval
// record names the span and the earlier skipped dates, possibly none (DG-4,
// DG-8, DG-10); they are never backfilled. A team whose run fails keeps its
// spans and is retried at the next tick with the same bounds; a startup whose
// own transaction fails is retried by the next tick, and until it succeeds a
// stop leaves the heartbeat alone, so a later start still sees the whole
// downtime. No heartbeat (a fresh database) means no known downtime. A team
// seen for the first time starts at the heartbeat (else now).
// `UNIQUE(team, local_date)` and the cursor make every write idempotent
// across crashes. Nothing here starts, switches, compacts, or interrupts a
// chat, needs a running lead, or reads Prometheus (I1).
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
  /** Whether this run's startup transaction committed; until then ticks retry it and stop keeps the heartbeat. */
  private started = false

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

  /** Stops ticking; the heartbeat records that the scheduler ran until now, once its startup committed. */
  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    if (this.started) this.guarded('stop', () => this.store.setState('heartbeat', String(this.now())))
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
    const teams = this.deps.teams()
    this.deps.db.transaction(() => {
      if (heartbeat !== null && now > Number(heartbeat)) {
        for (const teamId of teams) {
          this.store.setState(`pending:${teamId}`, JSON.stringify([...this.pending(teamId), [Number(heartbeat), now]]))
        }
      }
      this.store.setState('heartbeat', String(now))
    })()
    this.started = true
    this.runAll(teams, now)
  }

  tick(): void {
    if (!this.started) return this.startup()
    const now = this.now()
    this.runAll(this.deps.teams(), now, () => this.store.setState('heartbeat', String(now)))
  }

  /**
   * Every team's run, then `last`, in one transaction: one commit per pass,
   * not one per team. With hundreds of known teams, a commit each (three
   * fsyncs in rollback-journal mode) held the event loop for many seconds a
   * minute. Each run's own transaction nests as a savepoint, so a team whose
   * run fails rolls back only its own writes and keeps its owed spans, as
   * before. Some failures (a RAISE(ROLLBACK), a full disk, an I/O error)
   * make SQLite roll back the whole batch instead: later teams and `last`
   * would then autocommit outside it, so the pass stops and the guarded
   * caller logs it, every team's work still owed to the next tick.
   * `onDigest` fires after the commit, for the teams that wrote.
   */
  private runAll(teams: string[], now: number, last?: () => void): void {
    const db = this.deps.db
    const wrote: string[] = []
    db.transaction(() => {
      for (const teamId of teams) {
        try {
          if (this.run(teamId, now)) wrote.push(teamId)
        } catch (error) {
          if (!db.inTransaction) throw error
          this.warn(teamId, error)
        }
      }
      last?.()
    })()
    for (const teamId of wrote) this.safe(teamId, () => this.deps.onDigest?.(teamId))
  }

  private safe(teamId: string, work: () => void): void {
    try {
      work()
    } catch (error) {
      this.warn(teamId, error)
    }
  }

  private warn(teamId: string, error: unknown): void {
    logger.warn('process_digest_failed', { teamId, error: error instanceof Error ? error.message : String(error) })
  }

  private pending(teamId: string): Array<[number, number]> {
    const stored = this.store.state(`pending:${teamId}`)
    return stored === null ? [] : JSON.parse(stored) as Array<[number, number]>
  }

  /** The team's pending downtime spans, then the dates due while running up to now; returns whether any digest was written. */
  private run(teamId: string, now: number): boolean {
    const spans = this.pending(teamId)
    const beat = this.store.state('heartbeat')
    const stored = this.store.state(`cursor:${teamId}`)
    // A team first seen at a startup starts at that downtime's start, else at the heartbeat (else now).
    let cursor = stored !== null ? Number(stored) : spans.length > 0 ? spans[0]![0] : beat === null ? now : Number(beat)
    const { timeZone, localTime } = this.deps.settings.get(teamId)
    const scheduled = (from: number, to: number) => {
      let wrote = false
      for (const due of dueDates(from, to, localTime, timeZone)) {
        wrote = this.store.insertDigest(teamId, due.date, 'scheduled', due.at, now, timeZone, localTime,
          this.deps.compose(teamId, due.date, due.at)) || wrote
      }
      return wrote
    }
    return this.deps.db.transaction(() => {
      let wrote = false
      for (const [from, until] of spans) {
        if (until <= cursor) continue
        // Due while running, before the downtime: each gets its own digest.
        wrote = scheduled(cursor, from) || wrote
        const downFrom = Math.max(cursor, from)
        const missed = dueDates(downFrom, until, localTime, timeZone)
        const latest = missed.at(-1)
        let digestId: string | null = null
        if (latest && this.store.insertDigest(teamId, latest.date, 'catch-up', latest.at, now, timeZone, localTime,
          this.deps.compose(teamId, latest.date, latest.at))) {
          digestId = this.store.digestIdFor(teamId, latest.date)
          wrote = true
        }
        this.store.insertMiss(teamId, downFrom, until, missed.slice(0, -1).map(d => d.date), digestId, now)
        cursor = until
      }
      wrote = scheduled(cursor, now) || wrote
      if (spans.length > 0) this.store.setState(`pending:${teamId}`, '[]')
      this.store.setState(`cursor:${teamId}`, String(Math.max(cursor, now)))
      return wrote
    })()
  }
}
