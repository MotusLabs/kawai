// Held human messages (chat-held-messages D2): per chat session, the ordered
// list of messages the human sent while a turn ran, plus whether a release is
// handing them to the agent right now. Memory only (D4): a restart loses the
// list, and nothing recovers or resends it.
//
// `holdsInput` is the single derivation of "this session holds human input".
// The hold decision (D1), the release gate (D3), the mail recipient view and
// member release (D5) all read it; none keeps its own copy.
//
// `HeldRelease` is the release gate and loop (D3). Order rule: urgent direct
// mail goes before any entry not yet handed to the driver; held entries go
// before normal and group mail. The gate check and `beginRelease` are one
// synchronous step. The loop prepares the driver while the head entry is
// still listed, then — with no await in between — re-checks the entry and
// the gate, removes the entry and calls the driver. An entry is therefore
// either still listed (Stop, cancel and take see it) or already handed over,
// never both (I1, I2).
import { randomUUID } from 'node:crypto'
import type { ChatHeldMessage } from '../../shared/chat'
import type { SessionStatus } from '../../shared/types'
import { publicChatImage, type TrustedChatImage } from './images/ChatImageStore'

/** One held message with its trusted (server-side) image descriptors. */
export interface HeldEntry {
  id: string
  text: string
  images: TrustedChatImage[]
  createdAt: string
}

/** The refusal for a cancel or take of an id that is no longer listed (D2). */
export const HELD_GONE_ERROR = 'That message was already sent or removed.'

export type HeldResult = { ok: true; entry: HeldEntry } | { ok: false; error: string }

interface SessionHeld {
  entries: HeldEntry[]
  releasing: boolean
}

export interface HeldMessagesOptions {
  /** Every list mutation publishes the full public list once (D6). */
  publish: (sessionId: string, held: ChatHeldMessage[]) => void
  /** `holdsInput` may have flipped: mail eligibility must be re-read (D5). */
  onHoldsInputChange?: (sessionId: string) => void
  now?: () => Date
}

/** The wire form of an entry: public image descriptors, never bytes or paths. */
export function publicHeld(entry: HeldEntry): ChatHeldMessage {
  return { id: entry.id, text: entry.text, images: entry.images.map(publicChatImage), createdAt: entry.createdAt }
}

export class HeldMessages {
  private readonly sessions = new Map<string, SessionHeld>()
  private readonly tails = new Map<string, Promise<void>>()

  constructor(private readonly options: HeldMessagesOptions) {}

  /** The list is not empty or a release is running (the one derivation). */
  holdsInput(sessionId: string): boolean {
    const held = this.sessions.get(sessionId)
    return held !== undefined && (held.entries.length > 0 || held.releasing)
  }

  /** Whether a release loop is handing entries over now. */
  releasing(sessionId: string): boolean {
    return this.sessions.get(sessionId)?.releasing ?? false
  }

  /** The current list, in order (the public wire form). */
  list(sessionId: string): ChatHeldMessage[] {
    return (this.sessions.get(sessionId)?.entries ?? []).map(publicHeld)
  }

  /** How many entries the session holds now. */
  count(sessionId: string): number {
    return this.sessions.get(sessionId)?.entries.length ?? 0
  }

  /**
   * Run `task` after every earlier task of this session settled, so
   * `when-idle` sends decide in frame-arrival order (A11) whatever their own
   * awaits cost. A failed task never blocks the next one.
   */
  inOrder<T>(sessionId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(sessionId) ?? Promise.resolve()
    const run = previous.then(task)
    const tail = run.then(() => undefined, () => undefined)
    this.tails.set(sessionId, tail)
    void tail.then(() => { if (this.tails.get(sessionId) === tail) this.tails.delete(sessionId) })
    return run
  }

  /** Sessions with a non-empty list (the release sweep on mail changes). */
  sessionsWithEntries(): string[] {
    return [...this.sessions].filter(([, held]) => held.entries.length > 0).map(([id]) => id)
  }

  /** Append one message; the id is server-minted. */
  hold(sessionId: string, text: string, images: TrustedChatImage[] = []): HeldEntry {
    const entry: HeldEntry = { id: randomUUID(), text, images, createdAt: (this.options.now?.() ?? new Date()).toISOString() }
    this.mutate(sessionId, held => { held.entries.push(entry) })
    return entry
  }

  /** Remove one entry without sending it. */
  cancel(sessionId: string, id: string): HeldResult {
    return this.remove(sessionId, id)
  }

  /** Remove one entry and hand it back to the requester (Edit). */
  take(sessionId: string, id: string): HeldResult {
    return this.remove(sessionId, id)
  }

  /** Remove and return every entry (Stop); publishes only when one existed. */
  takeAll(sessionId: string): HeldEntry[] {
    const held = this.sessions.get(sessionId)
    if (!held || held.entries.length === 0) return []
    const taken = held.entries
    this.mutate(sessionId, current => { current.entries = [] })
    return taken
  }

  /** Drop every entry without returning it (archive). */
  discard(sessionId: string): void {
    this.takeAll(sessionId)
  }

  /**
   * Forget the session entirely (kill, A5): its entries and its release
   * flag, so `holdsInput` reads false at once. A release loop still awaiting
   * a send finds nothing more to shift.
   */
  drop(sessionId: string): void {
    const held = this.sessions.get(sessionId)
    if (!held) return
    this.sessions.delete(sessionId)
    if (held.entries.length > 0) this.options.publish(sessionId, [])
    this.options.onHoldsInputChange?.(sessionId)
  }

  /**
   * Mark a release running. Refused (false) while one already runs, so a
   * second trigger never starts a parallel loop (R6, I1).
   */
  beginRelease(sessionId: string): boolean {
    const held = this.state(sessionId)
    if (held.releasing) return false
    held.releasing = true
    return true
  }

  /** The first entry, still listed (the release prepares the driver for it). */
  peek(sessionId: string): HeldEntry | undefined {
    return this.sessions.get(sessionId)?.entries[0]
  }

  /**
   * Remove the first entry for the release's handoff step, only while `id`
   * is still first: an entry Stop, cancel, take, archive or kill removed
   * meanwhile is never returned.
   */
  removeHead(sessionId: string, id: string): HeldEntry | undefined {
    const first = this.peek(sessionId)
    if (!first || first.id !== id) return undefined
    this.mutate(sessionId, current => { current.entries = current.entries.slice(1) })
    return first
  }

  /** The release loop finished (always, from a `finally`). */
  endRelease(sessionId: string): void {
    const held = this.sessions.get(sessionId)
    if (!held || !held.releasing) return
    held.releasing = false
    this.forgetIfEmpty(sessionId)
    this.options.onHoldsInputChange?.(sessionId)
  }

  private remove(sessionId: string, id: string): HeldResult {
    const entry = this.sessions.get(sessionId)?.entries.find(candidate => candidate.id === id)
    if (!entry) return { ok: false, error: HELD_GONE_ERROR }
    this.mutate(sessionId, held => { held.entries = held.entries.filter(candidate => candidate.id !== id) })
    return { ok: true, entry }
  }

  private state(sessionId: string): SessionHeld {
    let held = this.sessions.get(sessionId)
    if (!held) {
      held = { entries: [], releasing: false }
      this.sessions.set(sessionId, held)
    }
    return held
  }

  private mutate(sessionId: string, change: (held: SessionHeld) => void): void {
    change(this.state(sessionId))
    const list = this.list(sessionId)
    this.forgetIfEmpty(sessionId)
    this.options.publish(sessionId, list)
    this.options.onHoldsInputChange?.(sessionId)
  }

  private forgetIfEmpty(sessionId: string): void {
    const held = this.sessions.get(sessionId)
    if (held && held.entries.length === 0 && !held.releasing) this.sessions.delete(sessionId)
  }
}

/** A driver send's outcome. */
export type HeldSendOutcome = { ok: true } | { ok: false; error: string }

/**
 * A prepared handoff: `handOver` calls the driver in its first synchronous
 * step, so removing the entry and calling it are one step (D3).
 */
export type HeldPrepared = { ok: true; handOver: () => Promise<HeldSendOutcome> } | { ok: false; error: string }

/** What the release gate and loop read and do, supplied by the manager. */
export interface HeldReleaseDeps {
  /** The session's status, or undefined once it is gone. */
  status: (sessionId: string) => SessionStatus | undefined
  pendingRequest: (sessionId: string) => boolean
  /** Any mail in the `claimed` state for the session (R7). */
  claimed: (sessionId: string) => boolean
  /**
   * Urgent direct mail due and deliverable now, or claimed (R9, the loop's
   * stop). `releaseTurn`: the loop already handed an entry over, so the
   * session is busy only with its own release's turn.
   */
  urgentAhead: (sessionId: string, releaseTurn: boolean) => boolean
  /**
   * Make the driver ready for `entry` while it stays listed (start guard,
   * spawn or respawn). A refusal resolves `ok: false`.
   */
  prepare: (sessionId: string, entry: HeldEntry) => Promise<HeldPrepared>
  /** Show a refused or thrown send with the entry's full text (D3). */
  refused: (sessionId: string, entry: HeldEntry, error: string) => void
  onError?: (error: unknown) => void
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** The release gate (table R) and the live-list release loop (D3). */
export class HeldRelease {
  constructor(private readonly held: HeldMessages, private readonly deps: HeldReleaseDeps) {}

  /**
   * Start a release when table R says so; true when one started. The gate
   * and `beginRelease` run without an await between them, so a second
   * trigger sees `releasing` and defers (R6).
   */
  maybeRelease(sessionId: string): boolean {
    if (this.held.count(sessionId) === 0 || this.held.releasing(sessionId)) return false
    if (!this.mayHandOver(sessionId, false)) return false
    if (!this.held.beginRelease(sessionId)) return false
    void this.run(sessionId)
    return true
  }

  /**
   * Table R's conditions, asked by the gate and again right before every
   * handoff. Before the release's first accepted send the session must be
   * idle (waiting or unknown); after it, the busy status is the release's
   * own turn, and urgent direct mail is judged as the idle pass would (the
   * loop's stop). A failed read fails closed: the entries stay held.
   */
  private mayHandOver(sessionId: string, handed: boolean): boolean {
    if (!handed) {
      const status = this.deps.status(sessionId)
      if (status !== 'waiting' && status !== 'unknown') return false
    }
    return this.read(() => !this.deps.pendingRequest(sessionId) && !this.deps.claimed(sessionId) && !this.deps.urgentAhead(sessionId, handed))
  }

  private async run(sessionId: string): Promise<void> {
    try {
      // The live list is re-read after every await: entries held meanwhile
      // join this loop, and entries Stop or cancel removed are never sent.
      let handed = false
      for (;;) {
        const head = this.held.peek(sessionId)
        if (!head || !this.mayHandOver(sessionId, handed)) break
        let prepared: HeldPrepared
        try {
          prepared = await this.deps.prepare(sessionId, head)
        } catch (error) {
          prepared = { ok: false, error: messageOf(error) }
        }
        // No await from here to the driver call. The entry must still be
        // first: Stop, cancel, take, archive or kill may have removed it.
        if (this.held.peek(sessionId)?.id !== head.id) continue
        if (!prepared.ok) {
          if (this.held.removeHead(sessionId, head.id)) this.deps.refused(sessionId, head, prepared.error)
          continue
        }
        // The gate again: a status change, a card, a claim or due urgent
        // direct mail during preparation leaves every entry held.
        if (!this.mayHandOver(sessionId, handed)) break
        const entry = this.held.removeHead(sessionId, head.id)
        if (!entry) continue
        try {
          const outcome = await prepared.handOver()
          if (outcome.ok) handed = true
          else this.deps.refused(sessionId, entry, outcome.error)
        } catch (error) {
          this.deps.refused(sessionId, entry, messageOf(error))
        }
      }
    } finally {
      this.held.endRelease(sessionId)
    }
  }

  private read(check: () => boolean): boolean {
    try {
      return check()
    } catch (error) {
      this.deps.onError?.(error)
      return false
    }
  }
}
