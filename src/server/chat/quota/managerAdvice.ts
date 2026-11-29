// The manager's incident advice composition (process-quota-history-and-
// incident-advice D4–D6, tasks 3.5 and 4.2–4.4). It turns the two incident
// commits Kawai already makes into advice episodes:
//
// - a final limit event (`LimitEventStore.subscribe`) is a quota incident.
//   While the team's quota recommendation for that provider is unresolved,
//   later final events of the provider join it (one episode, re-evaluated);
// - a context-exhausted flag is a context incident, keyed by the existing
//   episode's attention id `context-exhausted:<session>:<flaggedAt>`, so the
//   advice attaches to it (D6) instead of raising another alert.
//
// A quota incident on a task of a plan change with a stall alert attaches to
// that alert's attention id (`plan-stall:<execution>:<change>:<episode>`,
// R6); a stall raised after the episode opened is attached on the next limit
// event, quota history write or startup. The routing facts are frozen from
// `TeamCapacity.readTeam` — read-only and fetch-free (I4) — when the incident
// commits (`snapshot_basis` `incident`). The limit event commits before its
// subscriber runs, so a crash in between leaves a durable final event with no
// recommendation: at startup, and again once each session's team resolves,
// the team's quota episode still cooling (`adviceEpisodes.ts`, the rule the
// live join uses too; an episode closed with its witness — the members its
// first resolved version recorded — is never repartitioned or replayed; an
// admitted limit retention removed is stood in for by its recorded facts) and every flagged context are
// replayed through the same path (`reconstructed`, idempotent per episode,
// R5). Every in-force question reads the router's cooldown as of its own time
// (`LimitEventStore.cooldownAt`, I5), never the present aggregate. Quota
// history writes and limit updates re-evaluate the team's open episodes. Nothing here sends mail,
// routes, or changes a login (X3, I1).
import type { Database } from 'bun:sqlite'
import type { TeamCapacityAnswer } from '../../../shared/teamCapacity'
import type { ChatSessionRecord } from '../../db'
import { logger } from '../../logger'
import type { LimitEvent } from '../../../shared/routing'
import type { IncidentCandidate, WriterFacts } from '../../metrics/recommendations/evaluator'
import { ProcessAdviceService, type AdviceServiceDeps } from '../../metrics/recommendations/service'
import { incidentSnapshot } from '../../metrics/recommendations/snapshot'
import { RecommendationStore, type EpisodeAdmission, type StoredRecommendation } from '../../metrics/recommendations/store'
import type { QuotaObservationStore } from '../../metrics/observations/quotaObservations'
import { LIMIT_EVENT_READ_WINDOW_MS } from '../../team/routing/limitEvents'
import { episodeFrom, episodeInForce, quotaEpisodes, type EpisodeClosures, type EpisodeEvent, type QuotaEpisode } from './adviceEpisodes'

/** A durable `profile_limit_events` row (the limit store's own table). */
interface LimitEventRow {
  id: string; profile_id: string; session_id: string; group_id: string | null; at: string; kind: LimitEvent['kind']; final: number
  status: number | null; message: string | null; resets_at: string | null; provider_id: string | null; limit_window: string | null
}

/** An episode event over its limit row (for a pruned one, rebuilt from what was recorded of it). */
type EpisodeRow = EpisodeEvent & { row: LimitEventRow }

const limitEventOf = (row: LimitEventRow): LimitEvent => ({
  id: row.id, profileId: row.profile_id, sessionId: row.session_id, groupId: row.group_id, at: row.at, kind: row.kind,
  final: row.final === 1, status: row.status, message: row.message, resetsAt: row.resets_at, providerId: row.provider_id,
  window: row.limit_window,
})

export interface ManagerAdviceDeps {
  db: Database
  history: QuotaObservationStore
  limits: {
    subscribe: (listener: (event: LimitEvent) => void) => () => void
    forProvider: (providerId: string) => LimitEvent[]
    /** The router's cooldown end as of a time (`LimitEventStore.cooldownAt`, I5), null when not cooling then. */
    cooldownAt: (profileId: string, providerId: string | null, atMs: number) => string | null
  }
  record: (sessionId: string) => ChatSessionRecord | undefined
  /** Every tracked record (startup reconstruction of flagged sessions). */
  records: () => Iterable<ChatSessionRecord>
  teamOf: (sessionId: string) => string | null
  /** The session's team capacity as `team_capacity` reads it; null without a team catalog. */
  capacity: (sessionId: string) => TeamCapacityAnswer | null
  providerOf: (profileId: string, projectPath: string) => string
  /** A profile's account scope at a project path in this process (B12); null when unresolved. */
  scopeOf: (profileId: string, projectPath: string) => string | null
  /** The task and hard restrictions of the group message the session holds. */
  heldWork: (sessionId: string) => { taskId: string | null; restriction: (profileId: string) => IncidentCandidate['restriction'] }
  /** Staffing's writer facts for the session's worktree: every spawned holder (the session itself included) and pending reservations. */
  writerSlot: (sessionId: string) => { occupants: string[]; pending: number }
  onChange?: (teamId: string) => void
  now?: () => number
  /** Test seam: the evaluator (production: `evaluateIncident`). */
  evaluate?: AdviceServiceDeps['evaluate']
}

export class ManagerAdvice {
  readonly store: RecommendationStore
  readonly service: ProcessAdviceService
  private readonly unsubscribe: () => void
  private stopped = false

  constructor(private readonly deps: ManagerAdviceDeps) {
    this.store = new RecommendationStore(deps.db, deps.now)
    this.service = new ProcessAdviceService({
      store: this.store,
      history: deps.history,
      limitsFor: providers => providers.flatMap(providerId => deps.limits.forProvider(providerId))
        .map(event => ({ id: event.id, providerId: event.providerId, at: event.at, final: event.final, window: event.window })),
      isOpen: (rec, cutoff) => this.isOpen(rec, cutoff),
      // The closing episode's members as committed now, read before its resolved version exists (R5).
      closure: rec => (rec.kind === 'quota' ? this.episodeOf(rec, this.now())?.events.map(event => event.id) ?? null : null),
      comparisons: (teamId, cutoffIso) => (deps.db.prepare(`SELECT COUNT(*) AS n FROM team_messages
        WHERE team_id = ? AND handoff IS NOT NULL AND delivered_at IS NOT NULL AND delivered_at <= ?`).get(teamId, cutoffIso) as { n: number }).n,
      ...(deps.onChange ? { onChange: deps.onChange } : {}),
      ...(deps.now ? { now: deps.now } : {}),
      ...(deps.evaluate ? { evaluate: deps.evaluate } : {}),
    })
    this.unsubscribe = deps.limits.subscribe(event => this.guard(() => this.limitEvent(event)))
  }

  /** Startup: reconstruct incidents in force without a recommendation, then enqueue the open ones (R5). */
  start(): void {
    this.guard(() => {
      for (const record of this.deps.records()) this.reconstruct(record.sessionId)
      this.service.reconcile()
    })
  }

  /**
   * The session's team is now known (startup resolution is asynchronous):
   * reconstruct its incidents still in force (R5) and attach stalls (R6).
   */
  teamResolved(sessionId: string): void {
    this.guard(() => this.reconstruct(sessionId))
  }

  /** The session's turn ended context-exhausted and the flag was just set. */
  contextFlagged(sessionId: string): void {
    this.guard(() => this.contextIncident(sessionId, 'incident'))
  }

  /** Quota history was written for these teams: their open episodes may change. */
  historyWritten(teams: string[]): void {
    for (const teamId of teams) {
      this.guard(() => this.attachStalls(teamId))
      this.service.enqueueTeam(teamId)
    }
  }

  shutdown(): void {
    this.stopped = true
    this.unsubscribe()
    this.service.shutdown()
  }

  private guard(run: () => void): void {
    if (this.stopped) return
    try {
      run()
    } catch (error) {
      logger.warn('process_advice_hook_failed', { error: error instanceof Error ? error.name : 'unknown' })
    }
  }

  private limitEvent(event: LimitEvent): void {
    const teamId = this.deps.teamOf(event.sessionId)
    if (!teamId) return
    if (!event.final) {
      this.attachStalls(teamId)
      this.service.enqueueTeam(teamId)
      return
    }
    this.quotaIncident(teamId, event, 'incident')
  }

  /**
   * Replay the session's incidents still in force: its context flag, and for
   * each provider it hit a final limit on, the team's episode of that
   * provider still cooling now — only that one, its members oldest first, so
   * they coalesce exactly as they did live (an earlier, ended episode is
   * never revived). An episode that already has a recommendation is left
   * alone.
   */
  private reconstruct(sessionId: string): void {
    const teamId = this.deps.teamOf(sessionId)
    if (!teamId) return
    const record = this.deps.record(sessionId)
    if (record?.contextExhausted && !record.archivedAt) this.contextIncident(sessionId, 'reconstructed')
    const now = this.now()
    const since = new Date(now - LIMIT_EVENT_READ_WINDOW_MS).toISOString()
    const own = this.finalRows(since).filter(row => row.session_id === sessionId)
    for (const providerId of new Set(own.map(row => this.rowProvider(row)))) {
      const active = quotaEpisodes(this.teamEpisodeEvents(teamId, providerId, since, now), this.closures(teamId, providerId)).at(-1)
      // A closed episode stays closed whatever the profile's cooldown now (another team's limit may keep it cooling).
      if (!active || active.closed || !this.inForce(active.events, now)) continue
      for (const entry of active.events) this.quotaIncident(teamId, limitEventOf(entry.row), 'reconstructed')
    }
    this.attachStalls(teamId)
  }

  private finalRows(sinceIso: string): LimitEventRow[] {
    return this.deps.db.prepare(`SELECT * FROM profile_limit_events
      WHERE final = 1 AND at >= ? ORDER BY at, rowid`).all(sinceIso) as LimitEventRow[]
  }

  /** The provider a limit event counts against (as `quotaIncident` derives it). */
  private rowProvider(row: LimitEventRow): string {
    return row.provider_id ?? this.deps.providerOf(row.profile_id, this.deps.record(row.session_id)?.projectPath ?? '')
  }

  /**
   * The team's final limits of the provider at or after `sinceIso` and at or
   * before `untilMs`, as episode events, oldest first. An admitted limit that
   * retention removed is stood in for by its admission's facts (D5), so its
   * episode keeps it and its own end.
   */
  private teamEpisodeEvents(teamId: string, providerId: string, sinceIso: string, untilMs: number): EpisodeRow[] {
    const rows: EpisodeRow[] = this.finalRows(sinceIso)
      .filter(row => Date.parse(row.at) <= untilMs && this.deps.teamOf(row.session_id) === teamId && this.rowProvider(row) === providerId)
      .map(row => ({ id: row.id, at: row.at, resetsAt: row.resets_at, row }))
    const present = new Set(rows.map(row => row.id))
    const pruned = this.store.admissions(teamId, providerId, sinceIso)
      .filter(admission => !present.has(admission.id) && Date.parse(admission.at) <= untilMs)
      .map(admission => this.standIn(admission))
    // Retention removes the oldest rows first; the stable sort keeps the store's commit order within an instant.
    return [...pruned, ...rows].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  }

  /**
   * The quota episode `rec` opened, by its own cooldown, over the team's
   * events up to `untilMs` other than `exceptId`. A pruned anchor is stood in
   * for by what the recommendation froze of it (its id, time, profile, window
   * and reset), so its surviving members keep their episode; null when the
   * anchor itself is excluded or lies after `untilMs`.
   */
  private episodeOf(rec: StoredRecommendation, untilMs: number, exceptId?: string): QuotaEpisode<EpisodeRow> | null {
    if (rec.providerId === null) return null
    const firstId = rec.episodeKey.slice(`quota:${rec.providerId}:`.length)
    const events = this.teamEpisodeEvents(rec.teamId, rec.providerId, rec.cutoff, untilMs).filter(event => event.id !== exceptId)
    if (firstId !== exceptId && Date.parse(rec.cutoff) <= untilMs && !events.some(event => event.id === firstId)) events.unshift(this.frozenAnchor(rec, firstId))
    return episodeFrom(events, firstId, this.closures(rec.teamId, rec.providerId))
  }

  /** A pruned anchor as its recommendation recorded it (also when it was never admitted: a crash between the two writes). */
  private frozenAnchor(rec: StoredRecommendation, firstId: string): EpisodeRow {
    const { limited } = rec.snapshot
    const row: LimitEventRow = {
      id: firstId, profile_id: limited.profileId, session_id: rec.sessionId ?? '', group_id: rec.groupId, at: rec.cutoff, kind: 'rate_limit', final: 1,
      status: null, message: null, resets_at: limited.resetsAt, provider_id: limited.providerId, limit_window: limited.window,
    }
    return { id: firstId, at: rec.cutoff, resetsAt: limited.resetsAt, row }
  }

  /** An admitted limit retention removed, from the facts its admission recorded (D5). */
  private standIn(admission: EpisodeAdmission): EpisodeRow {
    const row: LimitEventRow = {
      id: admission.id, profile_id: admission.profileId, session_id: '', group_id: null, at: admission.at, kind: 'rate_limit', final: 1,
      status: null, message: null, resets_at: admission.resetsAt, provider_id: admission.providerId, limit_window: null,
    }
    return { id: admission.id, at: admission.at, resetsAt: admission.resetsAt, row }
  }

  /** The team's recorded closures of the provider's episodes (D5): witnesses first, else a witness-less resolution's instant. */
  private closures(teamId: string, providerId: string): EpisodeClosures {
    const { witness, unwitnessed } = this.store.closures(teamId, providerId)
    return {
      witnessOf: eventId => witness.get(eventId) ?? null,
      closedAt: eventId => unwitnessed.get(`quota:${providerId}:${eventId}`) ?? null,
    }
  }

  /** The limit event ids of a quota recommendation's episode up to now, oldest first; null when unknown or its first event is pruned. */
  members(recommendationId: string): string[] | null {
    const rec = this.store.byId(recommendationId)
    if (!rec || rec.kind !== 'quota') return null
    return this.episodeOf(rec, this.now())?.events.map(event => event.id) ?? null
  }

  private episodeEnd(rec: StoredRecommendation, untilMs: number, exceptId?: string): number | null {
    return this.episodeOf(rec, untilMs, exceptId)?.end ?? null
  }

  /**
   * The team's unresolved quota episode of the provider that `event` joins:
   * one whose own cooldown still runs at the event's time. Episodes that ended
   * before it are re-evaluated (they resolve) and never absorb it.
   */
  private joinable(teamId: string, providerId: string, event: LimitEvent): StoredRecommendation | null {
    const at = Date.parse(event.at)
    let joined: StoredRecommendation | null = null
    for (const rec of this.store.unresolved()) {
      if (rec.teamId !== teamId || rec.kind !== 'quota' || rec.providerId !== providerId) continue
      const end = this.episodeEnd(rec, at, event.id)
      // null: the event is this episode's own anchor (a replay), which is its episode.
      if (joined === null && (end === null || end > at)) joined = rec
      else if (end !== null && end <= at) this.service.enqueue(rec.id)
    }
    return joined
  }

  /** Attach the team's unresolved quota advice to its task's current plan stall (R6), whichever came first. */
  private attachStalls(teamId: string): void {
    let changed = false
    for (const rec of this.store.unresolved()) {
      if (rec.teamId !== teamId || rec.kind !== 'quota') continue
      const attention = this.planStallAttention(rec.taskId)
      if (attention && this.store.attach(rec.id, attention)) changed = true
    }
    if (changed) this.deps.onChange?.(teamId)
  }

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  private quotaIncident(teamId: string, event: LimitEvent, basis: 'incident' | 'reconstructed'): void {
    const record = this.deps.record(event.sessionId)
    const projectPath = record?.projectPath ?? ''
    const providerId = event.providerId ?? this.deps.providerOf(event.profileId, projectPath)
    const episodeKey = `quota:${providerId}:${event.id}`
    const open = this.joinable(teamId, providerId, event)
    if (open) {
      // A final limit within the open episode's own cooldown joins it; a stall raised since it opened attaches now (R6).
      this.admit(open.id, event)
      const attention = this.planStallAttention(open.taskId)
      if (attention && this.store.attach(open.id, attention)) this.deps.onChange?.(teamId)
      this.service.enqueue(open.id)
      return
    }
    if (basis === 'reconstructed' && this.store.byEpisode(teamId, 'quota', episodeKey)) return
    const held = this.deps.heldWork(event.sessionId)
    const created = this.service.incident({
      teamId, kind: 'quota', episodeKey, sessionId: event.sessionId, taskId: held.taskId,
      groupId: event.groupId, profileId: event.profileId, providerId, attentionId: this.planStallAttention(held.taskId),
      cutoff: event.at, snapshotBasis: basis,
      snapshot: incidentSnapshot({
        limited: { profileId: event.profileId, providerId, window: event.window, resetsAt: event.resetsAt },
        groupId: event.groupId, capacity: this.deps.capacity(event.sessionId),
        scopeOf: profileId => this.deps.scopeOf(profileId, projectPath), restriction: held.restriction,
        writer: this.writerFacts(event.sessionId, held.taskId !== null),
      }),
    })
    if (created) this.admit(created.id, event)
  }

  /** Record the episode's admission of a final limit (D5): its first admission stands, so a replay never moves it. */
  private admit(recommendationId: string, event: LimitEvent): void {
    this.store.admit(recommendationId, { id: event.id, at: event.at, resetsAt: event.resetsAt, profileId: event.profileId, providerId: event.providerId })
  }

  private contextIncident(sessionId: string, basis: 'incident' | 'reconstructed'): void {
    const record = this.deps.record(sessionId)
    const teamId = this.deps.teamOf(sessionId)
    if (!record?.contextExhausted || !teamId) return
    const profileId = record.claudeProfileId ?? 'default'
    const providerId = this.deps.providerOf(profileId, record.projectPath)
    const attentionId = `context-exhausted:${sessionId}:${record.contextExhausted.at}`
    const held = this.deps.heldWork(sessionId)
    this.service.incident({
      teamId, kind: 'context', episodeKey: attentionId, sessionId, taskId: held.taskId, groupId: record.groupId ?? null,
      profileId, providerId, attentionId, cutoff: record.contextExhausted.at, snapshotBasis: basis,
      snapshot: incidentSnapshot({
        limited: { profileId, providerId, window: null, resetsAt: null },
        groupId: record.groupId ?? null, capacity: this.deps.capacity(sessionId),
        scopeOf: id => this.deps.scopeOf(id, record.projectPath), restriction: held.restriction,
        writer: this.writerFacts(sessionId, held.taskId !== null),
      }),
    })
  }

  /** The writer slot as routing counts it (occupants + pending), split into other holders and the incident's own hold (E5). */
  private writerFacts(sessionId: string, required: boolean): WriterFacts {
    const slot = this.deps.writerSlot(sessionId)
    return {
      required, occupants: slot.occupants.filter(id => id !== sessionId), pending: slot.pending,
      heldByIncident: slot.occupants.includes(sessionId),
    }
  }

  private isOpen(rec: StoredRecommendation, cutoff: number): boolean {
    if (rec.kind === 'context') {
      const flag = rec.sessionId ? this.deps.record(rec.sessionId)?.contextExhausted : null
      return flag ? `context-exhausted:${rec.sessionId}:${flag.at}` === rec.episodeKey : false
    }
    // A recorded resolution is final: the episode admits nothing after it (R5).
    const resolvedAt = this.store.resolvedAt(rec.teamId, 'quota', rec.episodeKey)
    if (resolvedAt !== null && cutoff >= resolvedAt) return false
    // The episode's own members decide (R5): a later, separate episode keeps
    // the aggregate cooling but never this one; reconstruction applies the same rule.
    const episode = this.episodeOf(rec, cutoff)
    if (episode === null) {
      const { profileId, providerId } = rec.snapshot.limited
      return this.deps.limits.cooldownAt(profileId, providerId, cutoff) !== null
    }
    return this.inForce(episode.events, cutoff)
  }

  /** The shared in-force rule (`episodeInForce`) over each member's router cooldown as of the time asked (I5). */
  private inForce(members: readonly EpisodeRow[], atMs: number): boolean {
    return episodeInForce(members, atMs, (member, at) => this.deps.limits.cooldownAt(member.row.profile_id, member.row.provider_id, at) !== null)
  }

  /** The newest stall alert of the plan change that owns the task (R6), as its attention id. */
  private planStallAttention(taskId: string | null): string | null {
    if (!taskId) return null
    try {
      const row = this.deps.db.prepare(`SELECT a.execution_id, a.change, a.episode_key FROM plan_stall_alerts a
        JOIN plan_execution_changes c ON c.execution_id = a.execution_id AND c.change = a.change
        WHERE c.task_id = ? ORDER BY a.raised_at DESC LIMIT 1`).get(taskId) as { execution_id: string; change: string; episode_key: string } | null
      return row ? `plan-stall:${row.execution_id}:${row.change}:${row.episode_key}` : null
    } catch {
      return null
    }
  }
}
