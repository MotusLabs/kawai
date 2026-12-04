// A message's delivery state as Conversations shows it (team-workspace-
// redesign D6, CV1, CV3): every state reads as words — Delivered, Pending,
// Uncertain, Dead letter, and the rest by name — never as a raw enum alone,
// and the states the Delivery issues filter keeps: a message held after a
// provider limit (parked), dead-lettered, or uncertain. A queued, claimed, or
// spawning message is pending, not an issue.
import type { MessageState, TeamMessage } from '@shared/team'

const LABELS: Record<MessageState, string> = {
  queued: 'Pending',
  claimed: 'Pending',
  spawning: 'Pending',
  'awaiting-request': 'Pending',
  delivered: 'Delivered',
  uncertain: 'Uncertain',
  dead: 'Dead letter',
  parked: 'Held',
  forwarded: 'Forwarded',
  cancelled: 'Cancelled',
  discarded: 'Discarded',
}

export function deliveryLabel(state: MessageState): string {
  return LABELS[state] ?? state
}

export const DELIVERY_ISSUE_STATES: ReadonlySet<MessageState> = new Set(['parked', 'dead', 'uncertain'])

/** Whether a thread's loaded messages hold a delivery issue (CV3). */
export function hasDeliveryIssue(rows: readonly Pick<TeamMessage, 'state'>[]): boolean {
  return rows.some(row => DELIVERY_ISSUE_STATES.has(row.state))
}
