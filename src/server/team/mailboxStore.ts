// Durable team mail (agent-teams design D1/D5/D10): every message lives in
// the `team_messages` table from send to settle, so the queue survives
// restarts and the mailbox view reads the same rows the dispatcher does.
// Claims are atomic (`UPDATE … WHERE state='queued'` — the changed-row count
// picks the one winner), and delivery is recorded as three durable facts:
// claimed → pushed_at (just before the turn push) → delivered_at (the
// recipient transcript carried the id). Threads count hops along the reply
// chain; a send past the limit is stored dead-lettered instead of queued.
import type { Database } from 'bun:sqlite'
import { mailboxSql, worktreeTaskMailSql } from './mailboxSql'
import { mapRow } from './messageRow'
import { MessageEventLog, storeActor, type StoreActor } from './messageEvents'
import { retryMessage } from './mailboxRetry'
import { ParkedCancel, actionReason, type CancelResult } from './parkedCancel'
import { MailboxCommitObservers } from './mailboxCommitObservers'
import { advanceRecoveredWaits, hasRecoveredWaits } from './mailboxCooldownWaits'
import { claimOutcome, spendPreference, type PreferenceJournal, type PreferenceReason } from './preferenceSpend'
export type { CancelResult } from './parkedCancel'

import type {
  MessageEvent,
  MessageEventKind,
  MessageState,
  TeamMessage,
} from '../../shared/team'
export type { MessageState, MessagePriority, TeamMessage, MessageEvent } from '../../shared/team'
import type { EnqueueInput } from './enqueueInput'
export type { EnqueueInput } from './enqueueInput'

export const DEFAULT_HOP_LIMIT = 20

const nowIso = () => new Date().toISOString()
const SYSTEM: StoreActor = { kind: 'system' }

export class MailboxStore {
  private readonly listeners = new Set<(teamId: string, message?: TeamMessage) => void>()

  subscribe(listener: (teamId: string, message?: TeamMessage) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private readonly enqueuedListeners = new Set<(message: TeamMessage) => void>()

  /**
   * New messages only (manual-task-stall-alerts D2): called from `enqueue`
   * with the inserted row, never for a claim, push, delivery, or any other
   * transition. Ordinary callers may enqueue inside their transaction, so
   * a listener must defer its work and re-read the row.
   */
  subscribeEnqueued(listener: (message: TeamMessage) => void): () => void {
    this.enqueuedListeners.add(listener)
    return () => this.enqueuedListeners.delete(listener)
  }

  private changed(id: string, changed: boolean): boolean {
    if (changed) this.observers.observe(id, 'changed')
    return changed
  }

  private emitObservation(id: string, kind: 'changed' | 'enqueued', committed: boolean): void {
    const message = this.get(id)
    if (!message) return
    const announce = (listener: () => void) => {
      if (!committed) return listener()
      try { listener() } catch { /* persisted mail remains available to the dispatcher on restart */ }
    }
    if (kind === 'changed') for (const listener of this.listeners) announce(() => listener(message.teamId, message))
    else for (const listener of this.enqueuedListeners) announce(() => listener(message))
  }

  private readonly observers: MailboxCommitObservers
  writeWithCommittedObservations<T>(write: () => T): T { return this.observers.write(write) }
  get deferringCommitObservations(): boolean { return this.observers.deferring }
  /** The store's connection, for a caller's rows written in its committed-observation writes (team-pending-feedback D5). */
  get database(): Database { return this.db }

  private readonly statements: Record<keyof typeof mailboxSql, ReturnType<Database['prepare']>>
  private readonly dynamicStatements = new Map<string, ReturnType<Database['prepare']>>()
  /** Append-only history of every transition (team-message-threads D2). */
  readonly events: MessageEventLog
  private readonly parkedCancel: ParkedCancel
  constructor(private readonly db: Database, private readonly options: {
    recipientExists?: (id: string) => boolean
    recipientFlagged?: (id: string) => boolean
  } = {}) {
    this.observers = new MailboxCommitObservers(db, (id, kind, committed) => this.emitObservation(id, kind, committed))
    this.events = new MessageEventLog(db)
    this.parkedCancel = new ParkedCancel({
      // Every writing transaction begins IMMEDIATE: in rollback-journal mode a
      // deferred transaction that already read holds SHARED, and its first
      // write gets SQLITE_BUSY at once — SQLite skips the busy handler on that
      // upgrade path (db.ts keeps its pragma for plain writer-vs-writer waits).
      // Nested transaction calls use savepoints, so only the outermost call's
      // mode applies and the store's own transitions compose inside unchanged.
      transaction: run => db.transaction(run).immediate(),
      get: id => this.get(id),
      parkedFor: id => this.parkedFor(id),
      transition: (id, from, set, kind, actor) => this.transition(id, from, set, kind, actor),
      unlinkResume: id => {
        this.cachedStatement('UPDATE team_messages SET resume_message_id = NULL WHERE id = $id').run({ $id: id })
        this.changed(id, true)
      },
    })
    this.statements = Object.fromEntries(Object.entries(mailboxSql).map(([key, sql]) => [key, db.prepare(sql)])) as typeof this.statements
  }

  private cachedStatement(sql: string) {
    let statement = this.dynamicStatements.get(sql)
    if (!statement) { statement = this.db.prepare(sql); this.dynamicStatements.set(sql, statement) }
    return statement
  }

  /**
   * Store a new message. It is queued — or dead-lettered with reason
   * `hop-limit` when its hop along the reply chain exceeds the limit.
   */
  enqueue(input: EnqueueInput, now = nowIso()): TeamMessage {
    const id = crypto.randomUUID()
    // Provider recovery continues accepted work; it is not another agent reply.
    const hop = input.inReplyTo ? input.inReplyTo.hop + (input.handoff ? 0 : 1) : 1
    const limit = input.hopLimit ?? DEFAULT_HOP_LIMIT
    const overLimit = !input.handoff && hop > limit
    const insert = () => this.statements.enqueue.run({
      $id: id,
      $teamId: input.teamId,
      $toKind: input.toKind,
      $toId: input.toId,
      $fromSession: input.fromSession,
      // A sender with no session is the human; anything else is an agent.
      $fromKind: input.fromKind ?? (input.fromSession === null ? 'human' : 'agent'),
      $fromGroup: input.fromGroup,
      $originPath: input.originPath,
      $priority: input.priority ?? 'normal',
      $tags: JSON.stringify([...new Set(input.tags ?? [])]),
      $threadId: input.inReplyTo?.threadId ?? id,
      $inReplyTo: input.inReplyTo?.id ?? null,
      $hop: hop,
      $body: input.body,
      $state: overLimit ? 'dead' : 'queued',
      $deliverAt: input.deliverAt ?? null,
      $createdAt: now,
      $reason: overLimit ? 'hop-limit' : null,
      $attachThread: input.attachThread ? 1 : 0,
      $taskId: input.taskId ?? null,
      $handoff: input.handoff ? JSON.stringify(input.handoff) : null,
      $excludedProfile: input.excludedProfile ?? null,
      $revisionNotice: input.revisionNotice ? JSON.stringify(input.revisionNotice) : null,
      $allowedProfiles: input.allowedProfiles ? JSON.stringify(input.allowedProfiles) : null,
    })
    // The choice is written at call time, never in the eagerly prepared
    // insert, so a store opened on a database before migration 18 (`worker-choice`) still
    // prepares (D1); with the insert in one transaction.
    // The affinity task likewise (migration 27, `task-affinity`), and the
    // preferred session (migration 35, `preferred-session`).
    if (input.workerChoice || input.affinityTask || input.preferredSession) {
      const choice = input.workerChoice
      const affinityTask = input.affinityTask
      const preferred = input.toKind === 'group' ? input.preferredSession : null
      this.db.transaction(() => {
        insert()
        if (choice) this.cachedStatement('UPDATE team_messages SET worker_choice = $choice WHERE id = $id').run({ $choice: choice, $id: id })
        if (affinityTask) this.cachedStatement('UPDATE team_messages SET affinity_task = $task WHERE id = $id').run({ $task: affinityTask, $id: id })
        if (preferred) this.cachedStatement('UPDATE team_messages SET preferred_session = $session WHERE id = $id').run({ $session: preferred, $id: id })
      }).immediate()
    } else insert()
    this.changed(id, true)
    const message = this.get(id)!
    this.observers.observe(id, 'enqueued')
    // A new row: nothing was overwritten; the hop-limit reason is the one written.
    this.events.record({
      messageId: id, teamId: message.teamId, kind: overLimit ? 'dead-lettered' : 'sent',
      actor: storeActor(input.actor), at: now,
      facts: { prevState: null, prevClaimedBy: null, prevRecipient: null, prevReason: null, reason: message.reason },
    })
    return message
  }

  get(id: string): TeamMessage | null {
    const row = this.statements.get.get({ $id: id })
    return row ? mapRow(row as Record<string, unknown>) : null
  }

  /**
   * The next message an idle recipient should get: urgent before normal,
   * direct before group, a parked message's resume before other mail (so the
   * held work continues first and its success unparks), then oldest.
   * Scheduled rows count once due. An
   * `accept` filter (worktree staffing, team-tasks D4) skips rows this
   * recipient may not take, keeping that order for the rest.
   */
  nextEligible(
    recipient: { teamId: string; sessionId: string; groupId: string | null },
    now = nowIso(),
    accept?: (message: TeamMessage) => boolean
  ): TeamMessage | null {
    // all(), not iterate(): leaving an iteration early would leave the shared
    // prepared statement mid-step for its next caller.
    const rows = this.statements.nextEligible.all({
      $teamId: recipient.teamId, $sessionId: recipient.sessionId,
      $groupId: recipient.groupId, $now: now,
    }) as Record<string, unknown>[]
    for (const row of rows) {
      const message = mapRow(row)
      if (!accept || accept(message)) return message
    }
    return null
  }

  /** Due queued group mail of every team, urgent first then oldest (routing). */
  dueGroupMail(now = nowIso()): TeamMessage[] {
    return (this.statements.dueGroupMail.all({ $now: now }) as Record<string, unknown>[]).map(mapRow)
  }

  /** Claim a row reserved for a spawn by the session spawned for it; `byRule` when a rule chose the slot (D4). */
  claimSpawned(id: string, sessionId: string, now = nowIso(), byRule = false): boolean {
    return this.logged(id, () => this.spentOnClaim(id, sessionId, byRule, this.changed(id, this.statements.claimSpawned.run({
      $id: id, $sessionId: sessionId, $now: now,
    }).changes === 1)), 'claimed', SYSTEM, now)
  }

  /** The preference's journal writer (fix-round-session-affinity D4), registered by the task store on this handle. */
  private preferenceJournal: PreferenceJournal | undefined
  setPreferenceJournal(journal: PreferenceJournal): void { this.preferenceJournal = journal }

  /** A won claim spends whatever preference is still stored, in its own transaction (D4); mail without one reads nothing more. */
  private spentOnClaim(id: string, sessionId: string, byRule: boolean, claimed: boolean): boolean {
    if (!claimed) return false
    const message = this.get(id)
    if (message?.preferredSession != null) spendPreference(this.db, message, claimOutcome(sessionId, byRule), this.preferenceJournal)
    return true
  }

  /**
   * Routing's permanent clear (D3/D4): NULL the preference and journal its
   * reason, only while the message is queued and still names `expected`.
   */
  clearPreference(id: string, expected: string, reason: PreferenceReason): boolean {
    const cleared = this.db.transaction(() => {
      const message = this.get(id)
      if (message?.state !== 'queued') return false
      return spendPreference(this.db, message, session => ({ session, took: false, reason }), this.preferenceJournal, expected)
    }).immediate()
    return this.changed(id, cleared)
  }

  /** Reserve queued mail for a spawn (inside the cap transaction). */
  reserveForSpawn(id: string): boolean {
    return this.transition(id, ['queued'], { state: 'spawning' }, 'reserved')
  }

  /**
   * Due queued group mail whose task targets a worktree, urgent first then
   * oldest, with that target (staffing candidates, team-tasks D4).
   */
  worktreeTaskMail(now = nowIso()): Array<{ message: TeamMessage; worktree: string }> {
    return (this.cachedStatement(worktreeTaskMailSql).all({ $now: now }) as Record<string, unknown>[])
      .map(row => ({ message: mapRow(row), worktree: String(row.task_worktree) }))
  }

  /** Rows left reserved by an interrupted spawn (startup reconciliation). */
  spawningRows(): TeamMessage[] {
    return this.select(`state = 'spawning'`, {})
  }

  /** Atomic claim: true for exactly one caller per queued (or held) message. */
  claim(id: string, sessionId: string, now = nowIso(), byRule = false): boolean {
    return this.logged(id, () => this.spentOnClaim(id, sessionId, byRule, this.changed(id, this.statements.claim.run({
      $id: id, $sessionId: sessionId, $now: now,
    }).changes === 1)), 'claimed', SYSTEM, now)
  }

  /** Re-check recipient availability inside the transaction that wins the claim. */
  claimWhen(id: string, sessionId: string, isEligible: () => boolean, reserved = false, byRule = false): boolean {
    // IMMEDIATE: the eligibility read must not take SHARED before the claim's
    // write lock, or the upgrade would bypass the busy handler (see above).
    return this.db.transaction(() => isEligible() &&
      (reserved ? this.claimSpawned(id, sessionId, undefined, byRule) : this.claim(id, sessionId, undefined, byRule))).immediate()
  }

  /** Urgent direct mail held while the recipient's card awaits the human. */
  holdForRequest(id: string): boolean {
    return this.transition(id, ['queued'], { state: 'awaiting-request' }, 'held-for-request')
  }

  /**
   * Written immediately before the turn push (D10 step 2). `taskRevision` is
   * the revision the delivered task context carried (team-message-threads D6);
   * it is snapshotted here so a later amendment never rewrites it.
   */
  markPushed(id: string, now = nowIso(), taskRevision: number | null = null): boolean {
    return this.logged(id, () => this.changed(id, this.statements.markPushed.run({
      $id: id, $now: now, $taskRevision: taskRevision,
    }).changes === 1), 'pushed', SYSTEM, now)
  }

  /**
   * Human-directed mail has no agent to claim or push it: recorded delivered
   * on send (team-message-threads D5), still carrying the task revision the
   * delivery would have.
   */
  deliverOnSend(id: string, taskRevision: number | null = null, now = nowIso()): boolean {
    return this.transition(id, ['queued'], {
      state: 'delivered', delivered_at: now, task_revision: taskRevision,
    }, 'delivered')
  }

  /** The acknowledgement boundary (D10 step 3): the transcript carried the id. */
  markDelivered(id: string, now = nowIso()): boolean {
    return this.logged(id, () => this.changed(id, this.statements.markDelivered.run({ $id: id, $now: now }).changes === 1), 'delivered', SYSTEM, now)
  }

  /** Back to the queue; the claim, push, and any spawn reservation are forgotten. */
  requeue(id: string): boolean {
    return this.transition(id, ['claimed', 'awaiting-request', 'spawning'], {
      state: 'queued', claimed_by: null, claimed_at: null, pushed_at: null,
    }, 'requeued')
  }

  deadLetter(id: string, reason: string, actor: StoreActor = SYSTEM): boolean {
    return this.transition(id, ['queued', 'claimed', 'awaiting-request', 'spawning'], { state: 'dead', reason }, 'dead-lettered', actor)
  }

  /**
   * Pushed mail its recipient never processed (chat-context-exhaustion D4):
   * the turn that carried it failed with the context exhausted, whether its
   * receipt was confirmed (`delivered`) or not (`uncertain` — a retry would
   * only wait on a session that takes no mail). A narrow transition, so
   * `deadLetter` keeps its undelivered states.
   */
  deadLetterDelivered(id: string, reason: string): boolean {
    return this.transition(id, ['delivered', 'uncertain'], { state: 'dead', reason }, 'dead-lettered')
  }

  /** Receipt neither confirmed nor refuted (D10): out of automatic delivery. */
  holdUncertain(id: string, reason: string): boolean {
    return this.transition(id, ['claimed'], { state: 'uncertain', reason }, 'held-uncertain')
  }

  /** HEAD of the claimant's directory, recorded once after the claim. */
  setClaimCommit(id: string, commit: string): boolean {
    return this.changed(id, this.cachedStatement('UPDATE team_messages SET claim_commit = $commit WHERE id = $id AND claim_commit IS NULL')
      .run({ $id: id, $commit: commit }).changes === 1)
  }

  /** Keep handled work on its agent after a limit, with a resume scheduled. */
  park(id: string, until: string, resumeMessageId: string, countPark = true, cooldownEventId: string | null = null): boolean {
    const message = this.get(id)
    if (!message) return false
    return this.transition(id, ['delivered', 'parked'], {
      state: 'parked', parked_until: until, resume_message_id: resumeMessageId, park_count: message.parkCount + (countPark ? 1 : 0),
      cooldown_event_id: cooldownEventId,
    }, 'parked')
  }

  /** The parked agent worked again successfully: the work is simply delivered. */
  unpark(id: string): boolean {
    return this.transition(id, ['parked'], { state: 'delivered', parked_until: null, resume_message_id: null, cooldown_event_id: null }, 'unparked')
  }

  /**
   * Back to a group's queue after a limit: claim and delivery are forgotten,
   * and direct mail is retargeted to the group of the agent that held it.
   * With no group, keep the direct target and schedule it after recovery.
   */
  release(id: string, groupId: string | null, deliverAt: string | null = null, cooldownEventId: string | null = null): boolean {
    return this.transition(id, ['delivered', 'parked'], {
      state: 'queued', ...(groupId ? { to_kind: 'group', to_id: groupId } : {}),
      deliver_at: deliverAt, claimed_by: null, claimed_at: null, pushed_at: null,
      delivered_at: null, parked_until: null, resume_message_id: null, claim_commit: null, cooldown_event_id: groupId ? null : cooldownEventId,
    }, 'released')
  }

  /** Publish date changes after both writes commit, leaving the park episode open. */
  reconcileCooldownWaits(now: number): void {
    if (!hasRecoveredWaits(this.db, now)) return
    this.writeWithCommittedObservations(() => {
      for (const id of advanceRecoveredWaits(this.db, now)) this.changed(id, true)
    })
  }

  /** Handed off: `reason` names the message that carries the work on. */
  markForwarded(id: string, reason: string): boolean {
    return this.transition(id, ['delivered', 'parked'], { state: 'forwarded', reason, parked_until: null, resume_message_id: null }, 'forwarded')
  }

  /** Messages an agent holds parked. */
  parkedBy(sessionId: string): TeamMessage[] {
    return this.select(`state = 'parked' AND claimed_by = $sessionId`, { $sessionId: sessionId })
  }

  /** Work the session still holds: delivered to it or parked on it. */
  heldBy(sessionId: string): TeamMessage[] {
    return this.select(`claimed_by = $sessionId AND state IN ('delivered', 'parked')`, { $sessionId: sessionId })
  }

  /** The parked message a resume message belongs to. */
  parkedFor(resumeMessageId: string): TeamMessage | null {
    return this.select(`state = 'parked' AND resume_message_id = $resume`, { $resume: resumeMessageId })[0] ?? null
  }

  /**
   * The session's pending limit-resume (limit-resume-unheld-sessions D4):
   * still queued, so neither claimed nor delivered. At most one exists.
   */
  pendingLimitResume(sessionId: string): TeamMessage | null {
    return this.select(`to_kind = 'session' AND to_id = $sessionId AND state = 'queued' AND tags LIKE '%"limit-resume"%'`, {
      $sessionId: sessionId,
    }).at(-1) ?? null
  }

  /** Boolean form of {@link cancelResult}: whether the message was cancelled. */
  cancel(id: string, actor: StoreActor, reason?: string): boolean {
    return this.cancelResult(id, actor, reason).ok
  }

  /** Cancel undelivered or parked mail; see `parkedCancel.ts` for the resume rules. */
  cancelResult(id: string, actor: StoreActor, reason?: string): CancelResult {
    return this.parkedCancel.cancel(id, actor, reason)
  }

  /** Kawai's own resume bookkeeping (re-park, unpark, release, forward). */
  replaceResume(parkedId: string): void {
    this.parkedCancel.replaceResume(parkedId)
  }

  /** The user retries a dead or uncertain message; see `mailboxRetry.ts`. */
  retry(id: string): boolean {
    return retryMessage({
      get: key => this.get(key), transition: (...args) => this.transition(...args),
      ...(this.options.recipientExists ? { recipientExists: this.options.recipientExists } : {}),
      ...(this.options.recipientFlagged ? { recipientFlagged: this.options.recipientFlagged } : {}),
    }, id)
  }

  /** Discard a dead or uncertain message for good (human, or a mailbox manager). */
  discard(id: string, actor: StoreActor, reason?: string): boolean {
    return this.transition(id, ['dead', 'uncertain'], { state: 'discarded', ...actionReason(actor, 'discarded', reason) }, 'discarded', actor)
  }

  /** Direct mail queued for a killed session can never arrive: dead-letter it. */
  deadLetterDirectTo(sessionId: string, reason: string): number {
    return this.db.transaction(() => {
      const affected = this.select(`to_kind = 'session' AND to_id = $sessionId AND state IN ('queued', 'awaiting-request')`, {
        $sessionId: sessionId,
      })
      const count = this.statements.deadLetterDirectTo.run({
        $sessionId: sessionId, $reason: reason,
      }).changes
      for (const before of affected) {
        this.changed(before.id, true)
        this.recordEvent(before, 'dead-lettered', SYSTEM, nowIso(), reason)
      }
      return count
    }).immediate()
  }

  /** Claimed rows not yet acknowledged (startup reconciliation, D10). */
  unacknowledgedClaims(): TeamMessage[] {
    return this.select(`state = 'claimed'`, {})
  }

  /**
   * Due urgent direct mail for one recipient, oldest first. Backs the
   * dispatcher's interrupt pass without walking the team's whole mailbox.
   */
  urgentDirectFor(sessionId: string, now = nowIso()): TeamMessage[] {
    return (this.statements.urgentDirectFor.all({ $sessionId: sessionId, $now: now }) as Record<string, unknown>[])
      .map(mapRow)
  }

  /** A session's claimed, unacknowledged rows (turn-end settlement). */
  claimsFor(sessionId: string): TeamMessage[] {
    return (this.statements.claimsFor.all({ $sessionId: sessionId }) as Record<string, unknown>[])
      .map(mapRow)
  }

  /** Confirmed conversation history only; undelivered mail is not context. */
  thread(threadId: string): TeamMessage[] {
    return this.select("thread_id = $threadId AND state = 'delivered'", { $threadId: threadId })
  }

  /** Every message referencing a task, in any state (task detail view). */
  forTask(taskId: string): TeamMessage[] {
    return this.select('task_id = $taskId', { $taskId: taskId })
  }

  /**
   * The newest `limit` messages of a task in any state, newest first
   * (bounded-log-reads D4, bounded-task-reads D6), strictly older than
   * `before` by `(created_at, rowid)` when given. The body reaches JavaScript
   * only as a byte projection: its stored length and its first
   * `previewBytes` bytes, or all of them with `previewBytes` null. `message`
   * carries every other field; its `body` is empty.
   */
  forTaskNewest(taskId: string, limit: number, options: { before?: { at: string; rowid: number } | null; previewBytes: number | null }):
    Array<{ message: TeamMessage; bodyBytes: number; body: unknown }> {
    const columns = (this.db.prepare('PRAGMA table_info(team_messages)').all() as Array<{ name: string }>)
      .map(column => column.name).filter(name => name !== 'body').map(name => `"${name}"`).join(', ')
    const body = options.previewBytes === null ? 'CAST(body AS BLOB)' : `substr(CAST(body AS BLOB), 1, ${options.previewBytes})`
    const older = options.before ? 'AND (created_at < $at OR (created_at = $at AND rowid < $rowid))' : ''
    const rows = this.cachedStatement(`SELECT ${columns}, length(CAST(body AS BLOB)) AS kawai_body_bytes, ${body} AS kawai_body
      FROM team_messages WHERE task_id = $taskId ${older} ORDER BY created_at DESC, rowid DESC LIMIT $limit`)
      .all({ $taskId: taskId, $limit: limit, ...(options.before ? { $at: options.before.at, $rowid: options.before.rowid } : {}) }) as Record<string, unknown>[]
    return rows.map(row => ({ message: mapRow({ ...row, body: '' }), bodyBytes: Number(row.kawai_body_bytes ?? 0), body: row.kawai_body }))
  }

  /** A message's `(created_at, rowid)` when it belongs to the task; null otherwise (bounded-task-reads D6). */
  taskAnchor(taskId: string, messageId: string): { at: string; rowid: number } | null {
    return this.cachedStatement('SELECT created_at AS at, rowid FROM team_messages WHERE id = $id AND task_id = $taskId')
      .get({ $id: messageId, $taskId: taskId }) as { at: string; rowid: number } | null
  }

  /** Urgent direct mail held for a session's pending request. */
  awaitingRequestFor(sessionId: string): TeamMessage[] {
    return this.select(`state = 'awaiting-request' AND to_kind = 'session' AND to_id = $sessionId`, {
      $sessionId: sessionId,
    })
  }

  /** Teams with mail that may be deliverable now. */
  teamsWithQueuedMail(now = nowIso()): string[] {
    return (this.statements.teamsWithQueuedMail.all({ $now: now }) as Array<{ team_id: string }>)
      .map(row => row.team_id)
  }

  /**
   * Direct mail on the waiting surface (team-waiting-reasons D2): queued and
   * due now, or held for the recipient's pending approval or answer. The
   * dispatcher's pass-end reason computation walks exactly these rows.
   */
  waitingDirectMail(now = nowIso()): TeamMessage[] {
    return this.select(
      `to_kind = 'session' AND (state = 'awaiting-request' OR (state = 'queued' AND (deliver_at IS NULL OR deliver_at <= $now)))`,
      { $now: now }
    )
  }

  /** Every row on the waiting surface, every team (queued, awaiting-request, spawning). */
  waitingRows(): TeamMessage[] {
    return this.select(`state IN ('queued', 'awaiting-request', 'spawning')`, {})
  }

  /** Earliest future due time among scheduled rows; null when none. */
  nextDueAt(now = nowIso()): string | null {
    const row = this.statements.nextDueAt.get({ $now: now }) as { due: string | null }
    return row.due
  }

  /** The mailbox view: everything not settled, plus dead and uncertain. */
  listForTeam(teamId: string): TeamMessage[] {
    return this.select(`team_id = $teamId AND state IN ('queued', 'awaiting-request', 'spawning', 'claimed', 'parked', 'dead', 'uncertain')`, {
      $teamId: teamId,
    })
  }

  private select(where: string, params: Record<string, string>): TeamMessage[] {
    return (this.cachedStatement(`SELECT * FROM team_messages WHERE ${where} ORDER BY created_at, rowid`)
      .all(params) as Record<string, unknown>[]).map(mapRow)
  }

  /**
   * Run one state change and log it. The before-row is read inside the same
   * transaction so the event keeps the facts the update overwrites.
   */
  private logged(id: string, run: () => boolean, kind: MessageEventKind, actor: StoreActor = SYSTEM, at = nowIso(), reason: string | null = null): boolean {
    // The read-then-write at the heart of every transition: IMMEDIATE takes
    // RESERVED at BEGIN, where the busy handler applies (see the constructor).
    return this.db.transaction(() => {
      const before = this.get(id)
      const changed = run()
      if (changed && before) this.recordEvent(before, kind, actor, at, reason)
      return changed
    }).immediate()
  }

  private recordEvent(before: TeamMessage, kind: MessageEventKind, actor: StoreActor, at: string, reason: string | null = null) {
    this.events.record({
      messageId: before.id, teamId: before.teamId, kind, actor, at,
      facts: {
        prevState: before.state,
        prevClaimedBy: before.claimedBy,
        prevRecipient: before.toId,
        prevReason: before.reason,
        reason,
      },
    })
  }

  /** One message's append-only history, oldest first. */
  eventsFor(messageId: string): MessageEvent[] {
    return this.events.forMessage(messageId)
  }

  /** Every recorded event of a thread's messages. */
  threadEvents(threadId: string): MessageEvent[] {
    return this.events.forThread(threadId)
  }

  private transition(
    id: string,
    from: MessageState[],
    set: Record<string, string | number | null>,
    kind: MessageEventKind,
    actor: StoreActor = SYSTEM
  ): boolean {
    const assignments = Object.keys(set).map(column => `${column} = $${column}`).join(', ')
    const states = from.map((_, index) => `$from${index}`).join(', ')
    const params: Record<string, string | number | null> = { $id: id }
    for (const [column, value] of Object.entries(set)) params[`$${column}`] = value
    from.forEach((state, index) => { params[`$from${index}`] = state })
    const newReason = 'reason' in set ? (set.reason as string | null) : null
    return this.logged(id, () => this.changed(id, this.cachedStatement(
      `UPDATE team_messages SET ${assignments} WHERE id = $id AND state IN (${states})`
    ).run(params).changes === 1), kind, actor, nowIso(), newReason)
  }
}
