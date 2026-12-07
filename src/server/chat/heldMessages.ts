// Held human messages (chat-held-messages D2): per chat session, the ordered
// list of messages the human sent while a turn ran, plus whether a release is
// handing them to the agent right now. Memory only (D4): a restart loses the
// list, and nothing recovers or resends it.
//
// `holdsInput` is the single derivation of "this session holds human input".
// The hold decision (D1), the release gate (D3), the mail recipient view and
// member release (D5) all read it; none keeps its own copy.
import { randomUUID } from 'node:crypto'
import type { ChatHeldMessage } from '../../shared/chat'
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

  /** Drop every entry without returning it (archive, kill). */
  discard(sessionId: string): void {
    this.takeAll(sessionId)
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

  /** Remove and return the first entry for the release loop, if any. */
  shift(sessionId: string): HeldEntry | undefined {
    const held = this.sessions.get(sessionId)
    if (!held || held.entries.length === 0) return undefined
    const [first] = held.entries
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
