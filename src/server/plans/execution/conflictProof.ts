// The pre-review CI read (pre-review-conflict-update D1). GitHub proposes
// pins. Git must prove the conflict on those pins, and both systems must
// still report them after the prediction.
import type { GhCommandOptions } from '../landing/ghCommand'
import { ghPrPins, type PrPins } from '../landing/github'
import { gitFetch, isAncestor, lsRemoteHead, mergeTree } from '../landing/gitRemote'

export const conflictReads = { pr: ghPrPins, ref: lsRemoteHead, fetch: gitFetch, predict: mergeTree, isAncestor }
export type ConflictReads = typeof conflictReads

export interface ConflictPin {
  repo: string
  prNumber: number
  cwd: string
  branch: string
  baseBranch: string
  head: string
}

export interface ConflictProof {
  head: string
  base: string
  files: string[]
}

function identifies(pr: PrPins, pin: ConflictPin): boolean {
  return pr.state === 'OPEN' && pr.number === pin.prNumber && !pr.isCrossRepository
    && pr.headRepository.toLowerCase() === pin.repo.toLowerCase()
    && pr.headRefName === pin.branch && pr.baseRefName === pin.baseBranch && pr.headRefOid === pin.head
}

export async function proveConflict(reads: ConflictReads, pin: ConflictPin, ghOptions?: GhCommandOptions): Promise<ConflictProof | null> {
  const pr = await reads.pr(pin.repo, pin.prNumber, 'mergeability', ghOptions)
  if (!pr.ok || !identifies(pr.data, pin) || pr.data.mergeable !== 'CONFLICTING') return null
  const base = pr.data.baseRefOid
  const headRef = `refs/heads/${pin.branch}`
  const baseRef = `refs/heads/${pin.baseBranch}`
  const refsMatch = async (): Promise<boolean> => {
    const [h, b] = await Promise.all([reads.ref(pin.cwd, headRef), reads.ref(pin.cwd, baseRef)])
    return h.ok && b.ok && h.sha === pin.head && b.sha === base
  }
  if (!(await refsMatch())) return null
  // Fetch serially: linked worktrees share Git's local ref store.
  if (!(await reads.fetch(pin.cwd, 'origin', headRef)).ok || !(await reads.fetch(pin.cwd, 'origin', baseRef)).ok) return null
  const prediction = await reads.predict(pin.cwd, pin.head, base)
  if (!prediction.ok || prediction.conflicts.length === 0) return null
  const current = await reads.pr(pin.repo, pin.prNumber, 'identity', ghOptions)
  if (!current.ok || !identifies(current.data, pin) || current.data.baseRefOid !== base || !(await refsMatch())) return null
  return { head: pin.head, base, files: prediction.conflicts }
}
