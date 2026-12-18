// The four renderings of one mailbox message (team-pending-feedback D1,
// "Renderings and their data") and the pure release rule over them. Each
// rendering's accepted data decides which delivery commands exist for M:
// Delivery's applied `team-mailbox-snapshot`, the Threads list's applied
// page and pushes, the Threads selected-thread detail's applied
// `team-thread`, and Today's accepted full workspace frame (whose delivery
// item exists only while M is uncertain, and offers Retry, Discard and Hand
// off). `mailboxRowState` reads a rendering's current data from its store,
// so `teamCommandStore.begin` judges eligibility on the data as it is now,
// never on a row a stale handler captured. `mailboxControlView` is what a
// rendering shows for M given the target's entry and its observations.
import type { MessageState } from '@shared/team'
import { useTeamMailboxStore } from './teamMailboxStore'
import { useTeamMessageStore } from './teamMessageStore'
import { useTeamWorkspaceDataStore } from './teamWorkspaceDataStore'
import { todayControlOf } from '../components/team/today/todayControlKind'

export type MailboxRendering = 'delivery' | 'threads-list' | 'threads-detail' | 'today'
export const MAILBOX_RENDERINGS: readonly MailboxRendering[] = ['delivery', 'threads-list', 'threads-detail', 'today']
export type MailboxAction = 'cancel' | 'retry' | 'discard' | 'hand-off'

/** M's state in a rendering's current data; null when the rendering has no data for M. */
export function mailboxRowState(rendering: MailboxRendering, teamPath: string, messageId: string): MessageState | null {
  switch (rendering) {
    case 'delivery': {
      const view = useTeamMailboxStore.getState().views[teamPath]
      return view?.open ? view.messages.find(row => row.id === messageId)?.state ?? null : null
    }
    case 'threads-list': {
      const view = useTeamMessageStore.getState().views[teamPath]
      return view?.open ? view.messages.find(row => row.id === messageId)?.state ?? null : null
    }
    case 'threads-detail': {
      const view = useTeamMessageStore.getState().views[teamPath]
      return view?.open ? view.thread?.find(entry => entry.message.id === messageId)?.message.state ?? null : null
    }
    case 'today': {
      const attention = useTeamWorkspaceDataStore.getState().views[teamPath]?.snapshot?.attention ?? []
      return attention.some(item => todayControlOf(item) === 'delivery' && item.link.id === messageId) ? 'uncertain' : null
    }
  }
}

/** The delivery commands a rendering offers for M in `state` (null: none, M absent). */
export function offeredActions(rendering: MailboxRendering, state: MessageState | null): MailboxAction[] {
  if (state === null) return []
  if (rendering === 'today') return state === 'uncertain' ? ['retry', 'discard', 'hand-off'] : []
  if (state === 'parked') return ['cancel', 'hand-off']
  if (state === 'queued' || state === 'awaiting-request') return ['cancel']
  if (state === 'dead' || state === 'uncertain') return ['retry', 'discard']
  return []
}

/**
 * D1's named successful transition for `action`, or M removed. Today knows
 * M only by its delivery item, so there only the item's removal counts. Hand
 * off's "no longer parked" counts only in a rendering that showed M parked at
 * the click (`before`); elsewhere any other state would read as the change.
 */
export function showsTransition(rendering: MailboxRendering, action: MailboxAction, state: MessageState | null, before: MessageState | null): boolean {
  if (state === null) return true
  if (rendering === 'today') return false
  switch (action) {
    case 'retry': return state === 'queued'
    case 'cancel': return state === 'cancelled'
    case 'discard': return state === 'discarded'
    case 'hand-off': return before === 'parked' && state !== 'parked'
  }
}

/** One success not yet released in every rendering. */
export interface MailboxSuccess {
  requestId: string
  action: MailboxAction
  clickSeq: number
  resultSeq: number
  /** Renderings that released it at the result (a pre-result observation showed the transition). */
  early: MailboxRendering[]
}

/** A rendering's latest observation of M since the click: its sequence and the state it showed. */
export interface SeenState {
  seq: number
  state: MessageState | null
}

export interface MailboxEntry {
  kind: 'mailbox'
  requestId: string
  action: MailboxAction
  state: 'idle' | 'pending' | 'done' | 'refused'
  error: string | null
  /** The rendering that clicked. */
  rendering: MailboxRendering
  /** The calling rendering's state for M at the click. */
  fromState: MessageState | null
  /** Every rendering's state for M at the click (null: no data). */
  atClick: Partial<Record<MailboxRendering, MessageState | null>>
  clickSeq: number
  /** The observation sequence at the result; null until it arrives. */
  resultSeq: number | null
  /** Per rendering, the latest observation of M since the click, with the value it showed then. */
  seen: Partial<Record<MailboxRendering, SeenState>>
  early: MailboxRendering[]
  /** Renderings whose refusal alert an observation after the result has cleared (latched). */
  cleared: MailboxRendering[]
  /** Earlier successes some rendering has not released. */
  held: MailboxSuccess[]
  /**
   * Other requests still in flight for M, kept when a team key move merged
   * two entries (`mailboxRekey.ts`): each leads in turn as the one before it
   * settles, so the control stays locked until every one has.
   */
  companions?: MailboxEntry[]
}

/** One rendering's observation marks for a team: a full replacement, and pushes per message id. */
export interface RenderingObservations {
  replacedAt: number
  pushedAt: Record<string, number>
}

export const observedAt = (marks: RenderingObservations | undefined, messageId: string): number =>
  Math.max(marks?.replacedAt ?? 0, marks?.pushedAt[messageId] ?? 0)

/** The success as a held record, when the entry holds one. */
export function successOf(entry: MailboxEntry): MailboxSuccess | null {
  if (entry.state !== 'done' || entry.resultSeq === null) return null
  return { requestId: entry.requestId, action: entry.action, clickSeq: entry.clickSeq, resultSeq: entry.resultSeq, early: entry.early }
}

/** D1 release: at the result (early) or by an observation of M after the result. */
export const releasedIn = (success: MailboxSuccess, rendering: MailboxRendering, observed: number): boolean =>
  success.early.includes(rendering) || observed > success.resultSeq

/** Every success, newest first, that rendering `rendering` still holds. */
export function heldSuccesses(entry: MailboxEntry | undefined, rendering: MailboxRendering, observed: number): MailboxSuccess[] {
  if (!entry) return []
  const current = successOf(entry)
  return [...(current ? [current] : []), ...entry.held].filter(success => !releasedIn(success, rendering, observed))
}

export interface MailboxControlView {
  /** Every delivery command for M is disabled. */
  locked: boolean
  /** The action showing its pending label (and busy), when it is offered. */
  pendingAction: MailboxAction | null
  /** The action showing its done label, when it is offered. */
  doneAction: MailboxAction | null
  /** The refusal shown under the row's controls. */
  alert: string | null
  /** The action the shown refusal answers (Hand off's shows in its own form). */
  alertAction: MailboxAction | null
}

const IDLE: MailboxControlView = { locked: false, pendingAction: null, doneAction: null, alert: null, alertAction: null }

/**
 * What `rendering` shows for M. Pending blocks everything everywhere; a
 * held success locks with the done label and suppresses any refusal; a
 * refusal shows until the next click, or until this rendering latched its
 * clear (an observation after the result showing M in another state than
 * `fromState`, or without M).
 */
export function mailboxControlView(entry: MailboxEntry | undefined, rendering: MailboxRendering, observed: number): MailboxControlView {
  if (!entry) return IDLE
  if (entry.state === 'pending') return { ...IDLE, locked: true, pendingAction: entry.action }
  const held = heldSuccesses(entry, rendering, observed)
  if (held.length > 0) return { ...IDLE, locked: true, doneAction: held[0]!.action }
  if (entry.state === 'refused' && !entry.cleared.includes(rendering)) return { ...IDLE, alert: entry.error, alertAction: entry.action }
  return IDLE
}
