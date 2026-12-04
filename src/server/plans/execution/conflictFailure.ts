// D4 records a fix round's failure and pinned evidence together. D12 owns
// the later accounting and handoff; the round keeps the actual CI evidence.
import type { CiCheck } from '../../../shared/planExecution'
import { currentCiAuthority, type CiAuthority, type CiAuthorityReads } from './ciAuthority'
import { governingUpdate, sameGoverningUpdate, type GoverningUpdate } from './conflictLineage'
import { recordPreReviewDecision } from './conflictMetadata'
import type { ConflictProof } from './conflictProof'
import type { ChangeRow, RoundRow } from './executionRows'

export function failPreReviewRound(deps: CiAuthorityReads, read: CiAuthority, input: {
  proof: ConflictProof
  governing: Extract<GoverningUpdate, { kind: 'pre-review' }>
  checks: CiCheck[]
  rerunAt: string | null
  now: () => string
  active: () => boolean
}): boolean {
  const store = deps.executions
  return store.atomically(() => {
    if (!input.active() || !currentCiAuthority(deps, read) || !sameGoverningUpdate(input.governing, governingUpdate(store, read))) return false
    if (!recordPreReviewDecision(store, read.round, {
      ...input.proof, kind: 'omitted-base', namedBase: input.governing.base,
      updateAttemptId: input.governing.updateAttemptId, answeringAttemptId: read.attempt.id,
    }, input.now())) return false
    store.setRoundCi(read.round.id, input.checks, input.rerunAt)
    return true
  })
}

/** The failed round still owns D12 accounting even if a new result was submitted. */
export function conflictCorrectionDue({ executions, tasks }: CiAuthorityReads, change: ChangeRow, round: RoundRow, attemptId: string): boolean {
  const current = executions.change(change.executionId, change.change)
  if (current?.owns !== true || current.state !== 'gating' || current.generation !== change.generation
    || current.taskId === null || current.taskId !== change.taskId || executions.execution(change.executionId)?.state !== 'running') return false
  const task = tasks.get(current.taskId)
  if (!task || task.status === 'done' || task.status === 'cancelled') return false
  const latest = executions.rounds(change.executionId, change.change).at(-1)
  if (latest?.id !== round.id || latest.outcome !== 'fail' || latest.preReviewConflict?.kind !== 'omitted-base') return false
  const attempt = executions.latestAttemptForChange(change.executionId, change.change)
  return attempt?.id === attemptId && attempt.kind === 'fix' && attempt.manifest.answers?.roundId === round.id
    && attempt.manifest.answers.resultId === round.resultId
}
