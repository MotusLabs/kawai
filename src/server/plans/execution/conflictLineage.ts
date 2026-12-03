// D4 follows the immutable answer links. Ordinary fixes can answer an
// update, another fix, or a revision fix that itself answered either.
import { isGithubCommitOid } from '../landing/github'
import type { CiAuthority } from './ciAuthority'
import type { ConflictProof, ConflictReads } from './conflictProof'
import type { AttemptRow, RoundRow } from './executionRows'
import type { ExecutionStore } from './executionStore'

type NamedBase = { kind: 'pre-review'; base: string; updateAttemptId: string }
export type GoverningUpdate = NamedBase | { kind: 'absent' } | { kind: 'indeterminate' }

function belongsTo(attempt: AttemptRow, round: RoundRow, taskId: string): boolean {
  return attempt.manifest.execution === round.executionId && attempt.manifest.task?.id === taskId
}

function namesUpdate(attempt: AttemptRow, source: RoundRow): boolean {
  const marker = source.preReviewConflict
  const update = attempt.manifest.update
  return marker?.kind === 'update' && source.outcome === 'superseded'
    && attempt.manifest.answers?.roundId === source.id && attempt.manifest.answers.resultId === source.resultId
    && update != null && isGithubCommitOid(update.base) && update.base === marker.base && marker.head === source.commitSha
    && Array.isArray(update.files) && Array.isArray(marker.files) && marker.files.length > 0
    && update.files.length === marker.files.length && update.files.every((file, index) => typeof file === 'string' && file === marker.files[index])
}

export function governingUpdate(store: Pick<ExecutionStore, 'attempts' | 'rounds'>, authority: CiAuthority): GoverningUpdate {
  const { round, change: { taskId } } = authority
  const attempts = new Map(store.attempts(round.executionId, round.change).map(attempt => [attempt.id, attempt]))
  const rounds = new Map(store.rounds(round.executionId, round.change).map(entry => [entry.id, entry]))
  let attempt = attempts.get(round.attemptId)
  if (attempt === undefined || round.fixRound !== (attempt.kind !== 'implement')) return { kind: 'indeterminate' }
  while (attempt !== undefined && belongsTo(attempt, round, taskId)) {
    const { answers, update } = attempt.manifest
    if (answers === undefined) {
      // Adapt or a replacement may deliberately start work without an answer
      // link. A bare fix or implement attempt then carries no obligation.
      return attempt.kind !== 'update' && update === undefined ? { kind: 'absent' } : { kind: 'indeterminate' }
    }
    if (answers === null) return { kind: 'indeterminate' }
    const answered = rounds.get(answers.roundId)
    if (answered === undefined || answers.resultId !== answered.resultId) return { kind: 'indeterminate' }
    const previous = attempts.get(answered.attemptId)
    if (previous === undefined || previous.number >= attempt.number || !belongsTo(previous, round, taskId)) return { kind: 'indeterminate' }
    if (attempt.kind === 'update' || update !== undefined) {
      if (attempt.kind !== 'update' && attempt.kind !== 'fix') return { kind: 'indeterminate' }
      // Pause Adapt can carry an update into a fix. A post-pass update or
      // D9's fix of its reviewed round instead starts a D13 obligation.
      const marker = answered.preReviewConflict
      if (marker === undefined) {
        const postPass = answered.outcome === 'pass'
          || (attempt.kind === 'fix' && answered.outcome === 'superseded' && answered.reviewAssignmentId !== null)
        return postPass && isGithubCommitOid(update?.base) ? { kind: 'absent' } : { kind: 'indeterminate' }
      }
      if (marker?.kind !== 'update' || !namesUpdate(attempt, answered)) return { kind: 'indeterminate' }
      const original = attempts.get(marker.updateAttemptId)
      if (original?.kind !== 'update' || original.number > attempt.number || !belongsTo(original, round, taskId) || !namesUpdate(original, answered)) return { kind: 'indeterminate' }
      return { kind: 'pre-review', base: marker.base, updateAttemptId: original.id }
    }
    if (attempt.kind !== 'fix') return { kind: 'indeterminate' }
    attempt = previous
  }
  return { kind: 'indeterminate' }
}

export function sameGoverningUpdate(a: GoverningUpdate, b: GoverningUpdate): boolean {
  if (a.kind === 'pre-review') return b.kind === 'pre-review' && a.base === b.base && a.updateAttemptId === b.updateAttemptId
  return a.kind === b.kind
}

/** A pinned earlier base can be absent, contained, or unreadable on exact Git objects. */
export async function conflictDisposition(reads: Pick<ConflictReads, 'isAncestor'>, cwd: string, proof: ConflictProof, governing: GoverningUpdate): Promise<'update' | 'omitted-base' | 'ordinary'> {
  if (governing.kind === 'absent') return 'update'
  if (governing.kind === 'indeterminate') return 'ordinary'
  const inHead = await reads.isAncestor(cwd, governing.base, proof.head)
  if (!inHead.ok) return 'ordinary'
  if (!inHead.ancestor) return 'omitted-base'
  if (governing.base === proof.base) return 'ordinary'
  const inBase = await reads.isAncestor(cwd, governing.base, proof.base)
  return inBase.ok && inBase.ancestor ? 'update' : 'ordinary'
}
