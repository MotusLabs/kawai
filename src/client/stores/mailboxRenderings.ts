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

/** A rendering's latest observation of M since the click: its sequence and the state it showed. */
export interface SeenState {
  seq: number
  state: MessageState | null
}

/**
 * One request sent for M, owned by that request from its click until it
 * retires (review finding F2, the Lead's resolution note-3699a159): every
 * observation, result, dropped connection and key move applies to every
 * live record alike, and the view below is a pure function of them.
 */
export interface MailboxRecord {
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
  /** The strict click order across every key of the team (never ties). */
  click: number
  /** The observation sequence at the click. */
  clickSeq: number
  /** The observation sequence at the result; null until it arrives. */
  resultSeq: number | null
  /** Per rendering, the latest observation of M since the click, with the value it showed then. */
  seen: Partial<Record<MailboxRendering, SeenState>>
  /** Renderings that released the success at its result, or latched a release across a key move. */
  early: MailboxRendering[]
  /** Renderings whose refusal alert an observation after the result has cleared (latched). */
  cleared: MailboxRendering[]
}

export interface MailboxEntry {
  kind: 'mailbox'
  /** Every live request for M, in click order. */
  records: MailboxRecord[]
}

/** One rendering's observation marks for a team: a full replacement, and pushes per message id. */
export interface RenderingObservations {
  replacedAt: number
  pushedAt: Record<string, number>
}

export const observedAt = (marks: RenderingObservations | undefined, messageId: string): number =>
  Math.max(marks?.replacedAt ?? 0, marks?.pushedAt[messageId] ?? 0)

/** D1 release of a success: at the result (early) or by an observation of M after the result. */
export const releasedIn = (record: MailboxRecord, rendering: MailboxRendering, observed: number): boolean =>
  record.state === 'done' && record.resultSeq !== null && (record.early.includes(rendering) || observed > record.resultSeq)

/** The success records `rendering` still holds, newest click first. */
export function heldSuccesses(entry: MailboxEntry | undefined, rendering: MailboxRendering, observed: number): MailboxRecord[] {
  return newestFirst(entry).filter(record => record.state === 'done' && !releasedIn(record, rendering, observed))
}

const newestFirst = (entry: MailboxEntry | undefined): MailboxRecord[] =>
  [...(entry?.records ?? [])].sort((a, b) => b.click - a.click)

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
 * What `rendering` shows for M, from the records alone. Any pending request
 * locks everything, with the newest pending click's label; else a success
 * this rendering has not released locks, with the newest such click's done
 * label, and no refusal shows; else the newest click's refusal shows until
 * this rendering latched its clear (an observation after the result showing
 * M in another state than `fromState`, or without M). An older refusal never
 * shows.
 */
export function mailboxControlView(entry: MailboxEntry | undefined, rendering: MailboxRendering, observed: number): MailboxControlView {
  const records = newestFirst(entry)
  const pending = records.find(record => record.state === 'pending')
  if (pending) return { ...IDLE, locked: true, pendingAction: pending.action }
  const held = records.find(record => record.state === 'done' && !releasedIn(record, rendering, observed))
  if (held) return { ...IDLE, locked: true, doneAction: held.action }
  const newest = records[0]
  if (newest?.state === 'refused' && !newest.cleared.includes(rendering)) return { ...IDLE, alert: newest.error, alertAction: newest.action }
  return IDLE
}
