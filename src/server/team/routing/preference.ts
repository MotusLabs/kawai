// The preferred session's built-in routing step (fix-round-session-affinity
// D3, Table P rows P1–P7): what one routing decision does for a message's
// preferred session when no rule decides. Pure: the router states the
// session's record, whether it is a live member of the target group, its
// member causes this pass, whether a message filter or the group's workers
// drop it, whether its profile cools, the message's due time, the group's
// affinity wait, and the clock that `route()` call read. Causes are judged
// in D3's order: a permanent cause clears the preference for good (P1, P2,
// P4, a failed start this pass included); else a cooling profile keeps it
// with no hold (P5); else a positive busy or pending-card cause holds until
// the due time plus the wait (P6) and clears at or after it (P7); else a
// session that is a candidate now is picked (P3). All facts are the ones
// the router reads after any rule's await.
import type { MemberExclusionKind } from './workerEligibility'
import type { PreferenceReason } from '../preferenceSpend'

export interface PreferenceInput {
  /** The preferred session's record; null when there is none. */
  record: { archived: boolean; teamId: string | null; groupId: string | null } | null
  /** The message's team and target group. */
  teamId: string
  groupId: string
  /** The session is a live (non-archived) member of the target group. */
  live: boolean
  /** It is a routing candidate now (its causes and filters re-evaluated at this decision). */
  candidate: boolean
  /** A message filter, or the group's workers, drops its profile. */
  filtered: boolean
  /** Its member causes this pass; empty when it passed the member predicates. */
  causes: readonly MemberExclusionKind[]
  /** Its profile cools at `now`. */
  cooling: boolean
  /** `deliver_at ?? created_at`, epoch ms. */
  dueAt: number
  /** The group's affinity wait, ms. */
  waitMs: number
  /** The clock this routing decision read, epoch ms. */
  now: number
}

export type PreferenceDecision =
  | { kind: 'pick' }
  | { kind: 'hold'; until: number }
  /** Ordinary routing, the preference kept (P5). */
  | { kind: 'keep' }
  /** Ordinary routing, the preference cleared with its one outcome (P1, P2, P4, P7). */
  | { kind: 'clear'; reason: PreferenceReason }

const TRANSIENT: ReadonlySet<MemberExclusionKind> = new Set(['busy', 'pending-card', 'profile-cooling'])
const FILTERS: ReadonlySet<MemberExclusionKind> = new Set(['excluded-profile', 'outside-role', 'worker-choice', 'cross-model'])

export function preferenceDecision(input: PreferenceInput): PreferenceDecision {
  const { record } = input
  // P1: no record, or not of the message's team and target group.
  if (record === null) return { kind: 'clear', reason: 'unavailable' }
  if (record.teamId !== input.teamId || record.groupId !== input.groupId) return { kind: 'clear', reason: 'filtered' }
  // P2: archived — never restored.
  if (record.archived || !input.live) return { kind: 'clear', reason: 'archived' }
  // P4: a permanent cause wins over cooling and the wait.
  if (input.filtered || input.causes.some(cause => FILTERS.has(cause))) return { kind: 'clear', reason: 'filtered' }
  const permanent = input.causes.find(cause => !TRANSIENT.has(cause))
  if (permanent !== undefined) return { kind: 'clear', reason: permanent as PreferenceReason }
  // P5: cooling keeps the preference, before and after the deadline, with no hold.
  if (input.cooling || input.causes.includes('profile-cooling')) return { kind: 'keep' }
  // P6/P7: a positive busy or pending-card cause alone, until the due time plus the wait.
  if (input.causes.includes('busy') || input.causes.includes('pending-card')) {
    const until = input.dueAt + input.waitMs
    return input.now < until ? { kind: 'hold', until } : { kind: 'clear', reason: 'wait-over' }
  }
  // P3: live, no cause, and a candidate now; with no cause yet no candidate, a filter dropped it.
  return input.candidate ? { kind: 'pick' } : { kind: 'clear', reason: 'filtered' }
}
