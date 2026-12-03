// A single ordinary CI stage. Pre-review conflict proof has one budget per
// key per team tick, before the existing D10 decision on the same evidence.
import { evaluateCi } from '../../../shared/planExecutionGates'
import type { CiCheck, StopDetail, StopReason } from '../../../shared/planExecution'
import { currentCiAuthority, readCiAuthority, type CiAuthority, type CiAuthorityReads } from './ciAuthority'
import { proveConflict, type ConflictPin, type ConflictReads } from './conflictProof'
import type { RoundDeps } from './executionRounds'
import type { RoundRow } from './executionRows'
import { mintPreReviewUpdate } from './preReviewUpdate'
import { conflictDisposition, governingUpdate, sameGoverningUpdate } from './conflictLineage'
import { failPreReviewRound } from './conflictFailure'

export interface ConflictTick {
  active: () => boolean
  /** Absent: unread. 'defer': a conclusive disposition could not commit. */
  observations: Map<string, 'ordinary' | 'defer'>
}

export interface CiConflictDeps {
  reads: ConflictReads
  tick: ConflictTick
  sendUpdate: (change: Pick<CiAuthority['change'], 'executionId' | 'change'>) => void
}

function conflictPin(repo: string, read: CiAuthority): ConflictPin | null {
  const { change, execution, round } = read
  if (repo === '' || change.state !== 'gating' || change.prNumber === null || change.prNumber < 1
    || change.branch === null || change.worktree === null || round.pushedAt === null || read.reviewDispatched
    || round.carriedFrom !== null || round.regateOf !== null || change.step === 'review-restart') return null
  return { repo, prNumber: change.prNumber, cwd: change.worktree, branch: change.branch, baseBranch: execution.baseBranch, head: round.commitSha }
}

/** True when this poll must yield to a new pass, leaving ordinary CI unapplied. */
async function tryPreReviewConflict(deps: RoundDeps, reads: CiAuthorityReads, read: CiAuthority, checks: CiCheck[], rerunAt: string | null): Promise<boolean> {
  const conflict = deps.ciConflict
  if (conflict === undefined) return false
  const pin = conflictPin(deps.repo, read)
  if (pin === null) return false
  const key = JSON.stringify([pin.repo, pin.prNumber, read.round.id, pin.head])
  const observed = conflict.tick.observations.get(key)
  if (observed !== undefined) return observed === 'defer'
  conflict.tick.observations.set(key, 'ordinary')
  const proof = await proveConflict(conflict.reads, pin, deps.ghOptions)
  if (proof === null) return false
  if (!conflict.tick.active() || !currentCiAuthority(reads, read)) return true
  const governing = governingUpdate(reads.executions, read)
  const disposition = await conflictDisposition(conflict.reads, pin.cwd, proof, governing)
  if (disposition === 'ordinary') return false
  conflict.tick.observations.set(key, 'defer')
  if (disposition === 'omitted-base' && governing.kind === 'pre-review') {
    failPreReviewRound(reads, read, { proof, governing, checks, rerunAt, now: deps.now, active: conflict.tick.active })
  } else if (disposition === 'update') {
    const current = () => conflict.tick.active() && sameGoverningUpdate(governing, governingUpdate(reads.executions, read))
    const minted = await mintPreReviewUpdate({ ...reads, plans: deps.plans, now: deps.now }, read, proof, checks, rerunAt, current)
    // The CI read can finish on the tick's last planner pass.
    if (minted && conflict.tick.active()) conflict.sendUpdate(read.change)
  }
  return true
}

export async function readRoundCi(deps: RoundDeps, round: RoundRow, actions: {
  pass: (round: RoundRow) => Promise<void>
  stop: (reason: StopReason, detail: StopDetail) => Promise<void>
}): Promise<void> {
  const store = deps.executions
  const reads = { executions: store, tasks: deps.tasks.store }
  // D13 authorizes carried CI from its landing round even when a newer
  // result is submitted while landing holds the slot.
  const ordinary = round.carriedFrom === null && round.regateOf === null
  const read = ordinary ? readCiAuthority(reads, round) : null
  if (ordinary && read === null) return
  const execution = read?.execution ?? store.execution(round.executionId)
  if (execution === null) return
  const runs = await deps.adapters.checkRuns(deps.repo, round.commitSha, deps.ghOptions)
  const statuses = await deps.adapters.statuses(deps.repo, round.commitSha, deps.ghOptions)
  const isCurrent = () => deps.ciConflict?.tick.active() !== false && (read === null || currentCiAuthority(reads, read))
  if (!runs.ok || !statuses.ok || !isCurrent()) return
  const checks: CiCheck[] = [...runs.data, ...statuses.data]
  // The round has one rerun across generations. One still settling keeps the stage due.
  const rerunEffect = store.effectsOf(round.executionId)
    .filter(effect => effect.roundId === round.id && effect.kind === 'rerun' && effect.state !== 'cancelled').at(-1) ?? null
  if (rerunEffect !== null && rerunEffect.state !== 'done' && rerunEffect.state !== 'failed') return
  const rerunOutcome = rerunEffect !== null && rerunEffect.state === 'done' && rerunEffect.outcome !== null && typeof rerunEffect.outcome === 'object'
    ? rerunEffect.outcome as { at?: string; runIds?: number[] } : null
  const rerunAt = rerunOutcome?.at ?? null
  if (read !== null && await tryPreReviewConflict(deps, reads, read, checks, rerunAt)) return
  if (!isCurrent()) return
  const evaluation = evaluateCi(checks, execution.floor.map, {
    windowFrom: round.ciWindowFrom ?? round.pushedAt ?? deps.now(), now: deps.now(),
    rerun: rerunOutcome?.at && Array.isArray(rerunOutcome.runIds) ? { at: rerunOutcome.at, runIds: rerunOutcome.runIds } : null,
  })
  store.setRoundCi(round.id, checks, rerunAt)
  if (evaluation.kind === 'pending') return
  if (evaluation.kind === 'pass') return actions.pass(store.round(round.id)!)
  if (evaluation.kind === 'fail') return store.decideRound(round.id, 'fail')
  if (evaluation.kind === 'rerun') {
    const change = store.change(round.executionId, round.change)
    if (change === null) return
    store.insertEffect({ executionId: change.executionId, change: change.change, roundId: round.id, kind: 'rerun',
      effectKey: `${change.executionId}:${change.change}:rerun:${round.number}:${change.generation}`,
      command: { repo: deps.repo, runIds: evaluation.runIds },
    })
    return
  }
  return actions.stop(evaluation.reason, evaluation.detail)
}
