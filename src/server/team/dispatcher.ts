// Durable mailbox dispatch, serialized across asynchronous agent startup.
// A dispatcher may start held, recording requests without dispatching until
// its owner's startup recovery has run.
// Idleness is checked again inside the atomic claim; SDK queues receive only
// idle turns, except urgent direct mail after an acknowledged interrupt.
// Order per pass: urgent direct, urgent group, aged normal group, normal
// direct, normal group (group-mail-task-affinity D4): normal group mail due
// for at least GROUP_AGING_MS, measured from `deliver_at ?? created_at`, is
// routed before normal direct mail, so an idle member chosen for it is
// claimed before its own direct mail is offered and a steady direct stream
// cannot starve the group.
// Direct mail goes to its recipient; group mail is routed one message at a
// time (profile-routing D5): the router sees the group's eligible members —
// idle, available, request-free, not parked, and in the target worktree of
// the message's task (team-tasks D4) — and answers with a member, a spawned
// member (the reserved message becomes its first turn), a hold, or nothing.
// Groups route concurrently; within a group one decision runs at a time. A
// pick that went stale before the claim is routed again (attempt 1), then by
// the built-in strategy (attempt 2). Without a router the longest-idle
// eligible member takes the message.
// Task owner (group-mail-task-affinity D1): each pass resolves a group
// message's task owner afresh — its affinity task's current owner, kept only
// when it is a session of the target group — once per message per pass, and
// hands it to the router in the route view.
// Waiting reasons (team-waiting-reasons D2): a cause reporter over the
// shared recipient fields sits beneath the eligibility and claim predicates,
// which keep their exact boolean shapes by rejecting different subsets of
// its causes; every pass ends in an `afterPass` outcome carrying fresh
// constraints per still-waiting message plus the waiting surface itself.
import type { ChatPeerMessage } from '../../shared/chat'
import type { ChatPeerTaskContext } from '../../shared/teamTasks'
import type { WaitingConstraint } from '../../shared/team'
import type { TeamMessage } from './mailboxStore'
import { MailboxStore } from './mailboxStore'
import { messageEnvelope } from './envelope'
import { memberExclusions, messageExclusions, messageMemberCauses, type MemberExclusion, type MemberExclusionKind } from './memberCauses'
import { groupPathEligible, urgentDirectDeliverable } from './routing/workerEligibility'

export interface MailRecipient {
  sessionId: string
  teamId: string
  groupId: string | null
  idle: boolean
  pendingRequest: boolean
  available: boolean
  /** The manager's start refusal text when `available` is false (D2: unavailable reason). */
  blockedBy?: string | null
  /** The worktree root containing the member's current project path. */
  worktree?: string
  /** Holds a parked message: takes no group mail (profile-routing). */
  parked?: boolean
  /** Flagged context-exhausted (chat-context-exhaustion D7): takes no mail, still counts toward caps. */
  contextExhausted?: boolean
  /**
   * Holds the human's queued messages (chat-held-messages D5): busy for normal
   * and group mail and outside the idle order; urgent direct mail still
   * reaches it through `urgentDirectDeliverable`.
   */
  heldInput?: boolean
  profileId?: string
  /** Direct mail waits for provider recovery; custom group rules may override cooling. */
  cooldownUntil?: string | null
  cooldownTimeWindow?: true
  cooldownRecheckAt?: number
  /** The provider whose cooldown decided that end (providers-and-workers D15), when it did. */
  cooldownProvider?: string | null
  /** That end is a credit limit's (openrouter-provider D8): out of credit, ending by then at the latest. */
  cooldownCredit?: boolean
  /** That provider's catalog label, for the waiting reason (providers-and-workers O1). */
  cooldownProviderLabel?: string
}

// The member-state cause reporter lives beside the predicates it sits beneath.
export { memberExclusions }
export type { MemberExclusion, MemberExclusionKind }

/** Mail reserved for a freshly spawned member, to deliver as its first turn. */
export interface SpawnAssignment {
  message: TeamMessage
  sessionId: string
}

/** An eligible member as the router sees it. */
export interface EligibleMember extends MailRecipient {
  idleForMs: number
}

export interface RouteView {
  /** Eligible members of the message's group, longest idle first. */
  eligible: EligibleMember[]
  /** 0 first decision, 1 after a stale pick, 2 built-in only. */
  attempt: number
  /** Why each live member of the group cannot take the message (D2). */
  exclusions?: MemberExclusion[]
  /** The message's task owner resolved this pass (group-mail-task-affinity D1); null = none. */
  taskOwner?: string | null
  /** Every cause of each member in `exclusions`, cooling included (group-mail-task-affinity D3). */
  memberCauses?: MemberExclusion[]
  /**
   * One session's member causes read at call time with the router's clock,
   * this pass's start failures included; null when it is no recipient
   * (fix-round-session-affinity D3: the preferred session after a rule's await).
   */
  memberNow?: (sessionId: string, now: number) => MemberExclusion[] | null
  /** Reports an explicit rule pick, which can override group cooling. */
  rulePicked?: () => void
}

/** `byRule`: a configured rule chose it on this attempt; its claim journals a spent preference as `rule` (fix-round-session-affinity D4). */
export type RouteResult =
  | { kind: 'member'; sessionId: string; byRule?: boolean }
  | { kind: 'spawned'; assignment: SpawnAssignment; byRule?: boolean }
  /** Leave it queued; `retryAt` (epoch ms) re-arms the timer. */
  | { kind: 'hold'; retryAt: number | null; diagnosis?: WaitingConstraint[] }
  | { kind: 'none'; diagnosis?: WaitingConstraint[] }

/** What one dispatch pass learned about waiting mail (team-waiting-reasons D3). */
export interface PassOutcome {
  /** Fresh constraints per still-waiting message the pass diagnosed. */
  reasons: Map<string, WaitingConstraint[]>
  /** Every message still on the waiting surface (queued due, awaiting-request, spawning). */
  waiting: Set<string>
}

export interface GroupRouter {
  route(message: TeamMessage, view: RouteView): Promise<RouteResult>
}

/** Normal group mail due this long is routed before normal direct mail (D4). */
export const GROUP_AGING_MS = 15 * 60_000

const longestIdle: GroupRouter = {
  route: async (_message, view) => (view.eligible[0] ? { kind: 'member', sessionId: view.eligible[0].sessionId } : { kind: 'none' }),
}

export class MailDispatcher {
  /** Idle order and the time each recipient became idle. */
  private idleSince = new Map<string, { ordinal: number; at: number }>()
  /** This pass's sessions idle by status but holding the human's queued messages (D5). */
  private heldIdle: string[] = []
  private ordinal = 0
  /** Held group messages and when to route them again. */
  private holds = new Map<string, number | null>()
  /** Recipients whose startup failed this pass: routing skips them. */
  private failedThisPass = new Set<string>()
  /** Router diagnoses collected this pass, per message (D2/D3). */
  private passDiagnoses = new Map<string, WaitingConstraint[]>()
  /** Task owners resolved this pass, per message (group-mail-task-affinity D1). */
  private ownersThisPass = new Map<string, string | null>()
  /** Agent-start failures with their error text, until the message leaves the queued surface (D2). */
  private readonly startFailures = new Map<string, { sessionId: string; error: string }>()
  private requested = false
  private running: Promise<void> | null = null
  private closed = false
  /** Held: requests are recorded but nothing dispatches until release(). */
  private held: boolean
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly store: MailboxStore, private readonly options: {
    recipients: () => MailRecipient[]
    recipient?: (id: string) => MailRecipient | undefined
    /** Cycle start (member-release D5): awaited before this pass's diagnoses clear and routing begins. */
    beginCycle?: () => void | Promise<void>
    prepare: (sessionId: string) => Promise<void>
    interrupt: (sessionId: string) => Promise<void>
    deliver: (sessionId: string, envelope: ChatPeerMessage) => void
    watchReceipt: (message: TeamMessage) => void
    /** The task section for a delivery, read now (team-tasks D3). */
    taskContext?: (taskId: string | null) => ChatPeerTaskContext | null
    /** A task message was pushed to this session: it now works on that task. */
    associateTask?: (sessionId: string, taskId: string) => void
    /** Target worktree root of group mail under a worktree task; null = any member. */
    targetWorktree?: (message: TeamMessage) => string | null
    /** The message's task owner now, a session of its target group; null = none (group-mail-task-affinity D1). */
    taskOwner?: (message: TeamMessage) => string | null
    /** Decides who takes group mail (profile routing); default longest idle. */
    router?: GroupRouter
    /** A claim was won (profile routing records the claim commit). */
    claimed?: (message: TeamMessage, sessionId: string) => void
    /** Mail was pushed as the session's next turn. */
    delivered?: (sessionId: string, message: TeamMessage) => void
    /** Another time the dispatcher must wake (e.g. a recovery note), epoch ms. */
    wakeAt?: () => number | null
    /** Pass end: fresh waiting constraints and the waiting surface (D3). */
    afterPass?: (outcome: PassOutcome) => void
    onError?: (error: unknown) => void
    /** Start held (see release): the owner still has recovery to run first. */
    held?: boolean
    now?: () => number
  }) {
    this.held = options.held ?? false
  }

  private now() { return this.options.now?.() ?? Date.now() }

  /** The message's target worktree root, or null when any member may take it. */
  private targetOf(message: TeamMessage): string | null {
    if (message.toKind !== 'group' || !this.options.targetWorktree) return null
    return this.options.targetWorktree(message)
  }

  /** Whether a member may take a message given its task's target worktree. */
  private inWorktree(recipient: MailRecipient | undefined, message: TeamMessage): boolean {
    const target = this.targetOf(message)
    return target === null || recipient?.worktree === target
  }

  notify(): void {
    if (this.closed) return
    this.requested = true
    if (this.held || this.running) return
    this.running = Promise.resolve().then(async () => {
      while (this.requested && !this.closed) {
        this.requested = false
        await this.dispatch()
      }
    }).catch(error => this.options.onError?.(error)).finally(() => {
      this.running = null
      this.armTimer()
      if (this.requested) this.notify()
    })
  }

  /** Lift the hold; requests recorded while held dispatch now. */
  release(): void {
    if (!this.held) return
    this.held = false
    if (this.requested) this.notify()
  }

  /** Tests and startup callers can await all work requested so far. */
  async settled(): Promise<void> {
    while (this.running) await this.running
  }

  close(): void {
    this.closed = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  private current(id: string) { return this.options.recipient ? this.options.recipient(id) : this.options.recipients().find(row => row.sessionId === id) }

  private async dispatch() {
    // Awaited (member-release D5): release evaluation and closed-task
    // dead-lettering finish before this pass's diagnoses are cleared and
    // collected, so `afterPass` never reports a dead-lettered row as waiting.
    await this.options.beginCycle?.()
    this.failedThisPass.clear()
    this.passDiagnoses.clear()
    this.ownersThisPass.clear()
    const recipients = this.options.recipients()
    const ids = new Set(recipients.map(row => row.sessionId))
    for (const id of this.idleSince.keys()) if (!ids.has(id)) this.idleSince.delete(id)
    this.heldIdle = recipients.filter(row => row.idle && row.available && !row.pendingRequest && row.heldInput).map(row => row.sessionId)
    for (const row of recipients) {
      // Held input (chat-held-messages D5) keeps a session out of the idle
      // order, so normal direct and group mail never pick it (I3).
      if (row.idle && row.available && !row.pendingRequest && !row.heldInput) {
        if (!this.idleSince.has(row.sessionId)) this.idleSince.set(row.sessionId, { ordinal: ++this.ordinal, at: this.now() })
      } else this.idleSince.delete(row.sessionId)
    }
    // Urgent direct mail is the only path that may stop a busy recipient.
    for (const row of recipients.filter(row => row.available)) {
      for (const held of this.store.awaitingRequestFor(row.sessionId)) {
        if (!row.pendingRequest) this.store.requeue(held.id)
      }
      if (this.cooling(this.current(row.sessionId))) continue
      const urgent = this.store.urgentDirectFor(row.sessionId)
      for (const message of urgent) {
        if (this.current(row.sessionId)?.pendingRequest) {
          this.store.holdForRequest(message.id)
          continue
        }
        if (!this.current(row.sessionId)?.idle) {
          await this.push(message, row, true)
          break
        }
      }
    }
    const groupMail = this.store.dueGroupMail()
    const live = new Set(groupMail.map(message => message.id))
    for (const id of this.holds.keys()) if (!live.has(id)) this.holds.delete(id)
    const now = this.now()
    const aged = (message: TeamMessage) => now - Date.parse(message.deliverAt ?? message.createdAt) >= GROUP_AGING_MS
    const normal = groupMail.filter(message => message.priority === 'normal')
    const steps: Array<() => Promise<void>> = [
      () => this.directPass('urgent'),
      () => this.groupPass(groupMail.filter(message => message.priority === 'urgent')),
      () => this.groupPass(normal.filter(aged)),
      () => this.directPass('normal'),
      () => this.groupPass(normal.filter(message => !aged(message))),
    ]
    for (const step of steps) {
      if (this.closed) return
      await step()
    }
    this.finishPass()
  }

  /**
   * Pass end (team-waiting-reasons D3): merge the router diagnoses and the
   * direct-mail reasons into one outcome, plus the waiting surface so the
   * owner can clear ledger entries and start-failure backoffs for messages
   * that left it (delivered, cancelled, dead-lettered, discarded).
   */
  private finishPass() {
    if (!this.options.afterPass) return
    const reasons = this.directWaiting(this.now())
    for (const [id, constraints] of this.passDiagnoses) {
      if (reasons.has(id)) continue
      if (this.store.get(id)?.state === 'queued') reasons.set(id, constraints)
    }
    const waiting = new Set<string>(reasons.keys())
    for (const message of this.store.waitingRows()) waiting.add(message.id)
    for (const id of this.startFailures.keys()) if (!waiting.has(id)) this.startFailures.delete(id)
    this.options.afterPass({ reasons, waiting })
  }

  /** Direct-mail waiting constraints from the recipient view (D2). */
  private directWaiting(now: number): Map<string, WaitingConstraint[]> {
    const out = new Map<string, WaitingConstraint[]>()
    for (const message of this.store.waitingDirectMail()) {
      const constraints: WaitingConstraint[] = []
      const row = message.toId !== null ? this.current(message.toId) : undefined
      const failure = this.startFailures.get(message.id)
      if (failure && (!row || failure.sessionId === row.sessionId)) {
        constraints.push({ kind: 'startup-failed', ...(failure.error ? { detail: failure.error } : {}) })
      }
      if (message.state === 'awaiting-request') constraints.push({ kind: 'recipient-pending-request' })
      else if (!row || row.teamId !== message.teamId) {
        constraints.push({ kind: 'recipient-unavailable', detail: 'the recipient is not a live member of this team' })
      } else {
        // Parked recipients still take direct mail; every other cause is a reason.
        for (const cause of memberExclusions(row, message, { targetWorktree: null, now, startupFailed: false })) {
          if (cause.kind === 'unavailable') {
            constraints.push({ kind: 'recipient-unavailable', ...(row.blockedBy ? { detail: row.blockedBy } : {}) })
          } else if (cause.kind === 'pending-card') constraints.push({ kind: 'recipient-pending-request' })
          else if (cause.kind === 'busy') constraints.push({ kind: 'recipient-busy', ...(cause.detail ? { detail: cause.detail } : {}) })
          else if (cause.kind === 'context-exhausted') {
            constraints.push({ kind: 'recipient-unavailable', sessionIds: [row.sessionId], detail: 'the recipient\'s context is exhausted' })
          }
          else if (cause.kind === 'excluded-profile') {
            constraints.push({ kind: 'recipient-unavailable', detail: `the recipient is on the excluded profile ${message.excludedProfile}` })
          } else if (cause.kind === 'outside-role') {
            constraints.push({ kind: 'outside-role', ...(cause.detail ? { detail: cause.detail } : {}) })
          } else if (cause.kind === 'profile-cooling') {
            constraints.push({
              kind: 'profile-cooling',
              ...(row.cooldownUntil ? { retryAt: row.cooldownUntil } : {}),
              ...(cause.detail ? { detail: cause.detail } : {}),
              ...(row.cooldownCredit ? { credit: true as const } : {}),
              ...(row.cooldownProviderLabel ? { providerLabel: row.cooldownProviderLabel } : {}),
            })
          }
        }
      }
      if (constraints.length > 0) out.set(message.id, constraints)
    }
    return out
  }

  /** Idle recipients in idle order (longest idle first). */
  private idleRecipients(): MailRecipient[] {
    return [...this.idleSince.entries()].sort(([, a], [, b]) => a.ordinal - b.ordinal)
      .flatMap(([id]) => { const row = this.current(id); return row ? [row] : [] })
  }

  private cooling(recipient: MailRecipient | undefined): boolean {
    return Date.parse(recipient?.cooldownUntil ?? '') > this.now()
  }

  /**
   * The idle urgent direct pass's recipients: the idle order, then the rows
   * idle by status but holding the human's queued messages (D5), which only
   * urgent direct mail may claim.
   */
  private urgentRecipients(): MailRecipient[] {
    const held = this.heldIdle.flatMap(id => { const row = this.current(id); return row ? [row] : [] })
    return [...this.idleRecipients(), ...held]
  }

  private async directPass(priority: 'urgent' | 'normal') {
    for (const row of priority === 'urgent' ? this.urgentRecipients() : this.idleRecipients()) {
      if (this.cooling(row)) continue
      const message = this.store.nextEligible({ teamId: row.teamId, sessionId: row.sessionId, groupId: null },
        undefined, candidate => candidate.toKind === 'session' && candidate.priority === priority)
      if (message) await this.push(message, row, false)
    }
  }

  /** Groups route concurrently; one decision at a time within a group. */
  private async groupPass(messages: TeamMessage[]) {
    const buckets = new Map<string, TeamMessage[]>()
    for (const message of messages) {
      const key = `${message.teamId}\0${message.toId}`
      buckets.set(key, [...(buckets.get(key) ?? []), message])
    }
    await Promise.all([...buckets.values()].map(async bucket => {
      for (const message of bucket) {
        if (this.closed) return
        try {
          await this.routeOne(message)
        } catch (error) {
          this.options.onError?.(error)
        }
      }
    }))
  }

  /**
   * Eligible members, rebuilt unchanged on the cause reporter: the group
   * path rejects every cause except the direct-only ones (`excluded-profile`
   * is the candidate builder's filter; cooling members stay candidates).
   */
  private eligibleFor(message: TeamMessage): EligibleMember[] {
    const now = this.now()
    const target = this.targetOf(message)
    return this.idleRecipients().flatMap(row => {
      const idle = this.idleSince.get(row.sessionId)
      if (!idle) return []
      if (row.teamId !== message.teamId || row.groupId !== message.toId) return []
      return groupPathEligible(row, message, { targetWorktree: target, now, startupFailed: this.failedThisPass.has(row.sessionId) })
        ? [{ ...row, idleForMs: now - idle.at }] : []
    })
  }

  /**
   * Why each live member of the message's group cannot take it (D2): the
   * router's `none`/`hold` diagnosis is built from this breakdown. A member
   * that missed this pass's idle order reports busy — it was working when
   * the pass began.
   */
  private exclusionsFor(message: TeamMessage): MemberExclusion[] {
    return messageExclusions(this.causesInput(message))
  }

  /** The member-cause inputs for one message this pass. */
  private causesInput(message: TeamMessage) {
    const failure = this.startFailures.get(message.id)
    return {
      message,
      recipients: this.options.recipients(),
      eligibleIds: new Set(this.eligibleFor(message).map(row => row.sessionId)),
      targetWorktree: this.targetOf(message),
      startFailure: failure ?? null,
      now: this.now(),
      startupFailed: (sessionId: string) => this.failedThisPass.has(sessionId),
    }
  }

  /** The task owner and, with one, every member cause the owner hold judges (D1/D3). */
  private ownerView(message: TeamMessage): Pick<RouteView, 'taskOwner' | 'memberCauses'> {
    const taskOwner = this.ownerOf(message)
    if (taskOwner === null) return { taskOwner }
    return { taskOwner, memberCauses: [...messageMemberCauses(this.causesInput(message)).values()].flat() }
  }

  /** The message's task owner, resolved once per pass (D1). */
  private ownerOf(message: TeamMessage): string | null {
    if (!this.options.taskOwner) return null
    if (!this.ownersThisPass.has(message.id)) this.ownersThisPass.set(message.id, this.options.taskOwner(message))
    return this.ownersThisPass.get(message.id)!
  }

  private async routeOne(message: TeamMessage) {
    const router = this.options.router ?? longestIdle
    for (let attempt = 0; attempt <= 2; attempt++) {
      if (this.store.get(message.id)?.state !== 'queued') return
      let rulePicked = false
      const result = await router.route(message, {
        eligible: this.eligibleFor(message), attempt, exclusions: this.exclusionsFor(message), ...this.ownerView(message),
        memberNow: (sessionId, now) => {
          const recipient = this.current(sessionId)
          return recipient ? memberExclusions(recipient, message, { targetWorktree: this.targetOf(message), now, startupFailed: this.failedThisPass.has(sessionId) }) : null
        },
        rulePicked: () => { rulePicked = true },
      })
      if (result.kind === 'hold') {
        this.holds.set(message.id, result.retryAt)
        this.passDiagnoses.set(message.id, result.diagnosis ?? [])
        return
      }
      this.holds.delete(message.id)
      if (result.kind === 'none') {
        this.passDiagnoses.set(message.id, result.diagnosis ?? [])
        return
      }
      this.passDiagnoses.delete(message.id)
      if (result.kind === 'spawned') {
        const { assignment } = result
        const recipient = this.current(assignment.sessionId)
        if (recipient) await this.push(assignment.message, recipient, false, true, rulePicked || result.byRule === true)
        // Not delivered as the first turn (the member was not ready or went
        // away): back to the queue, where the member can still pick it up.
        if (this.store.get(assignment.message.id)?.state === 'spawning') this.store.requeue(assignment.message.id)
        return
      }
      const recipient = this.current(result.sessionId)
      // A stale pick (busy, gone, parked, moved) is routed again.
      if (recipient && await this.push(message, recipient, false, false, rulePicked || result.byRule === true)) return
    }
  }

  /** Claim and deliver; false when the claim was refused (the pick went stale). */
  private async push(message: TeamMessage, recipient: MailRecipient, interrupt: boolean, reserved = false, byRule = false): Promise<boolean> {
    try {
      await this.options.prepare(recipient.sessionId)
      if (this.closed) return true
      const eligible = () => {
        // A built-in group pick can have gone stale while preparing the agent.
        // Rule picks retain their ability to override group cooling.
        const current = this.current(recipient.sessionId)
        if (!current || current.teamId !== message.teamId) return false
        const causes = memberExclusions(current, message, { targetWorktree: this.targetOf(message), now: this.now(), startupFailed: false })
        const has = (kind: MemberExclusionKind) => causes.some(cause => cause.kind === kind)
        if (has('unavailable') || has('pending-card') || has('other-worktree') || has('context-exhausted')) return false
        // Busy only from held input still takes urgent direct mail (D5).
        if (!interrupt && has('busy') && !urgentDirectDeliverable(current, message, this.now())) return false
        if (message.excludedProfile && has('excluded-profile')) return false
        if ((message.toKind === 'session' || (!byRule && current.cooldownTimeWindow)) && has('profile-cooling')) return false
        if (message.toKind === 'group' && (current.groupId !== message.toId || (!reserved && has('parked')))) return false
        return true
      }
      if (!this.store.claimWhen(message.id, recipient.sessionId, eligible, reserved, byRule)) return false
      this.idleSince.delete(recipient.sessionId)
      this.options.claimed?.(message, recipient.sessionId)
      if (interrupt) await this.options.interrupt(recipient.sessionId)
      const current = this.current(recipient.sessionId)
      // The awaited interrupt allows a human turn/card to arrive. Re-check
      // before recording a push so a refused submission cannot strand mail.
      if (this.closed || !current?.available || !current.idle || current.pendingRequest) {
        this.store.requeue(message.id)
        if (current?.pendingRequest) this.store.holdForRequest(message.id)
        return true
      }
      const task = this.options.taskContext?.(message.taskId)
      const envelope = messageEnvelope(message, message.attachThread ? this.store.thread(message.threadId) : undefined, task)
      const beforePush = this.current(recipient.sessionId)
      if (!byRule && beforePush?.cooldownTimeWindow && this.cooling(beforePush)) {
        this.store.requeue(message.id)
        return false
      }
      // The awaited interrupt can also let a turn end or the driver die, which
      // settles the recipient and requeues this claim. A refused markPushed
      // means exactly that: the row is queued again, so delivering here would
      // duplicate it on the next pass.
      if (!this.store.markPushed(message.id, undefined, task?.revision ?? null)) return true
      this.startFailures.delete(message.id)
      this.options.deliver(recipient.sessionId, envelope)
      this.options.delivered?.(recipient.sessionId, message)
      if (message.taskId) this.options.associateTask?.(recipient.sessionId, message.taskId)
      const pushed = this.store.get(message.id)!
      if (!this.current(recipient.sessionId)?.available) this.store.holdUncertain(message.id, 'recipient-unavailable-after-push')
      this.options.watchReceipt(pushed)
      return true
    } catch (error) {
      // A pushed claim must be reconciled from its transcript; it cannot be
      // requeued merely because a display observer or submit call threw.
      const claimed = this.store.get(message.id)
      if (claimed?.state === 'claimed') {
        if (claimed.pushedAt) {
          this.store.holdUncertain(message.id, 'delivery-submit-failed')
          try { this.options.watchReceipt(this.store.get(message.id)!) } catch (receiptError) { this.options.onError?.(receiptError) }
        }
        else this.store.requeue(message.id)
      }
      this.options.onError?.(error)
      // Failed before claiming (e.g. the agent would not start): let routing
      // try someone else this pass, and keep the error with the message until
      // it leaves the queued surface (D2).
      if (this.store.get(message.id)?.state === 'queued') {
        this.failedThisPass.add(recipient.sessionId)
        this.startFailures.set(message.id, { sessionId: recipient.sessionId, error: error instanceof Error ? error.message : String(error) })
        return false
      }
      return true
    }
  }

  private armTimer() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (this.closed) return
    const due = this.store.nextDueAt()
    const cooldowns = this.options.recipients().map(row => row.cooldownRecheckAt ?? Date.parse(row.cooldownUntil ?? ''))
      .filter(at => Number.isFinite(at) && at > this.now())
    const times = [due ? Date.parse(due) : null, ...cooldowns, ...this.holds.values(), this.options.wakeAt?.() ?? null]
      .filter((at): at is number => at !== null)
    if (times.length === 0) return
    this.timer = setTimeout(() => this.notify(), Math.min(2147483647, Math.max(0, Math.min(...times) - Date.now())))
    this.timer.unref?.()
  }
}
