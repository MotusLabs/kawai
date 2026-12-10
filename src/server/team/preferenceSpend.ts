// The one outcome of a preferred session (fix-round-session-affinity D4):
// `team_messages.preferred_session` is its own durable check. The
// transaction that first claims the message, by any session, or an earlier
// permanent clear by routing, sets the column to NULL and journals the
// outcome on the message's task in the same commit; whatever is still
// stored is spent, never a value captured at routing. A later claim finds
// NULL and writes nothing; a refused or rolled-back claim leaves the column
// set and no entry. Reasons come from a fixed set; no transcript or error
// text enters a line.
import type { Database } from 'bun:sqlite'
import type { TeamMessage } from '../../shared/team'
import type { MemberExclusionKind } from './routing/workerEligibility'

/** Why a preferred session was not used (D4's fixed set). */
export type PreferenceReason =
  | Exclude<MemberExclusionKind, 'busy' | 'pending-card' | 'profile-cooling' | 'excluded-profile' | 'outside-role' | 'worker-choice' | 'cross-model'>
  | 'archived' | 'filtered' | 'wait-over' | 'rule' | 'other-member'

export type PreferenceOutcome =
  | { session: string; took: true }
  | { session: string; took: false; reason: PreferenceReason }

/** Writes the outcome's journal entry inside the spending transaction. */
export type PreferenceJournal = (message: TeamMessage, outcome: PreferenceOutcome) => void

/**
 * Inside the caller's transaction: NULL the stored preference when it is
 * set (and, with `expected`, still names that session) and journal its
 * outcome. False, writing nothing, when there is none to spend.
 */
export function spendPreference(db: Database, message: TeamMessage | null, outcomeOf: (stored: string) => PreferenceOutcome,
  journal: PreferenceJournal | undefined, expected?: string): boolean {
  if (message === null) return false
  const row = db.prepare('SELECT preferred_session FROM team_messages WHERE id = ?').get(message.id) as { preferred_session: string | null } | null
  const stored = row?.preferred_session ?? null
  if (stored === null || (expected !== undefined && stored !== expected)) return false
  if (db.prepare('UPDATE team_messages SET preferred_session = NULL WHERE id = ? AND preferred_session = ?').run(message.id, stored).changes !== 1) return false
  journal?.(message, outcomeOf(stored))
  return true
}

/** The claim's outcome: `took` for the preferred session, else why another member took it. */
export function claimOutcome(claimant: string, byRule: boolean): (stored: string) => PreferenceOutcome {
  return stored => stored === claimant ? { session: stored, took: true } : { session: stored, took: false, reason: byRule ? 'rule' : 'other-member' }
}

/** The journal line (D4): `preferred session <id> took <kind>` or `… not used for <kind>: <reason>`. */
export function preferenceLine(outcome: PreferenceOutcome, kind: string): string {
  return outcome.took ? `preferred session ${outcome.session} took ${kind}` : `preferred session ${outcome.session} not used for ${kind}: ${outcome.reason}`
}
