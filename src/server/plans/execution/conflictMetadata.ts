// Pre-review decisions use the optional round metadata column. Legacy rows
// still hold just the extra-check array, and readers still see that array.
import type { ConflictProof } from './conflictProof'
import type { RoundRow } from './executionRows'
import type { ExecutionStore } from './executionStore'

export type PreReviewConflict = ConflictProof & (
  | { kind: 'update'; updateAttemptId: string }
  | { kind: 'omitted-base'; namedBase: string; updateAttemptId: string; answeringAttemptId: string }
)

export interface ConflictRoundMetadata {
  extra: RoundRow['extra']
  preReviewConflict: PreReviewConflict
}

/** Both the decision and its evidence belong to the still-open pre-review round. */
export function recordPreReviewDecision(store: ExecutionStore, round: RoundRow, decision: PreReviewConflict, at: string): boolean {
  const metadata: ConflictRoundMetadata = { extra: round.extra, preReviewConflict: decision }
  return store.db.prepare(`UPDATE plan_execution_rounds SET outcome = ?, extra_json = ?, decided_at = ?
    WHERE id = ? AND outcome IS NULL AND review_assignment_id IS NULL`)
    .run(decision.kind === 'update' ? 'superseded' : 'fail', JSON.stringify(metadata), at, round.id).changes === 1
}
