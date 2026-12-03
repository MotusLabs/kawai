// The pre-review CI read (pre-review-conflict-update D1). GitHub identifies
// the PR and reports a conflict. Git pins origin's refs and proves it, then
// the PR identity and origin pins are rechecked.
import type { GhCommandOptions } from '../landing/ghCommand'
import { ghPrPins, isGithubCommitOid, type PrPins } from '../landing/github'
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
  const headRef = `refs/heads/${pin.branch}`
  const baseRef = `refs/heads/${pin.baseBranch}`
  const originPins = () => Promise.all([reads.ref(pin.cwd, headRef), reads.ref(pin.cwd, baseRef)])
  const [headPin, basePin] = await originPins()
  if (!headPin.ok || headPin.sha !== pin.head || !basePin.ok || !isGithubCommitOid(basePin.sha)) return null
  const base = basePin.sha
  // Fetch serially: linked worktrees share Git's local ref store.
  if (!(await reads.fetch(pin.cwd, 'origin', headRef)).ok || !(await reads.fetch(pin.cwd, 'origin', baseRef)).ok) return null
  const prediction = await reads.predict(pin.cwd, pin.head, base)
  if (!prediction.ok || prediction.conflicts.length === 0) return null
  const current = await reads.pr(pin.repo, pin.prNumber, 'identity', ghOptions)
  if (!current.ok || !identifies(current.data, pin)) return null
  const [currentHead, currentBase] = await originPins()
  if (!currentHead.ok || currentHead.sha !== pin.head || !currentBase.ok || currentBase.sha !== base) return null
  return { head: pin.head, base, files: prediction.conflicts }
}
