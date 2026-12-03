// A granted pre-review mint (D2): remote reads and manifest Git facts are
// gathered first. No round supersession or owed row can commit without the other.
import type { CiCheck } from '../../../shared/planExecution'
import type { PlanStore } from '../planStore'
import { commitAttemptInsert } from './attemptSend'
import { currentCiAuthority, type CiAuthority, type CiAuthorityReads } from './ciAuthority'
import { recordPreReviewDecision } from './conflictMetadata'
import type { ConflictProof } from './conflictProof'
import { gatherStartFacts } from './executionDispatch'

const mintRefused = Symbol('pre-review conflict mint refused')

export async function mintPreReviewUpdate(deps: CiAuthorityReads & { plans: PlanStore; now: () => string }, read: CiAuthority,
  proof: ConflictProof, checks: CiCheck[], rerunAt: string | null, active: () => boolean): Promise<boolean> {
  const { round, change, attempt, taskRevision } = read
  const { executionId, change: name, taskId, worktree, baselineCommit } = change
  if (worktree === null || baselineCommit === null) return false
  const start = await gatherStartFacts(worktree, baselineCommit)
  const store = deps.executions
  try {
    return store.atomically(() => {
      if (!active() || !currentCiAuthority(deps, read)) return false
      const update = commitAttemptInsert({ executions: store, plans: deps.plans, taskRevisionOf: id => deps.tasks.get(id)?.revision ?? null },
        { executionId, change: name, kind: 'update' }, { newestId: attempt.id, roundId: round.id, taskRevision }, {
          ...start, taskId, baseline: baselineCommit,
          answers: { roundId: round.id, resultId: round.resultId, failingChecks: [], findingsIds: [] },
          update: { base: proof.base, files: proof.files },
        })
      if (update === null || !recordPreReviewDecision(store, round, { ...proof, kind: 'update', updateAttemptId: update.id }, deps.now())) throw mintRefused
      store.setRoundCi(round.id, checks, rerunAt)
      store.cancelLiveRoundEffects(executionId, round.id)
      if (store.transition(executionId, name, change, { step: null, passedAt: null, stopDetail: null }) === null) throw mintRefused
      return true
    })
  } catch (error) {
    if (error === mintRefused) return false
    throw error
  }
}
