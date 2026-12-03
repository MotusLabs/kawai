// Read the local authority for a CI poll before it awaits the remote. The
// task's newest submitted result can move before the planner inserts a round.
import type { TaskStore } from '../../team/taskStore'
import type { AttemptRow, ChangeRow, ExecutionRow, RoundRow } from './executionRows'
import type { ExecutionStore } from './executionStore'

export interface CiAuthorityReads {
  executions: ExecutionStore
  tasks: TaskStore
}

export interface CiAuthority {
  execution: ExecutionRow
  change: ChangeRow & { taskId: string }
  round: RoundRow
  attempt: AttemptRow
  taskRevision: number
  reviewDispatched: boolean
}

export function readCiAuthority({ executions, tasks }: CiAuthorityReads, expected: RoundRow): CiAuthority | null {
  const { executionId, change: name } = expected
  const execution = executions.execution(executionId)
  const change = executions.change(executionId, name)
  if (execution?.state !== 'running' || change?.owns !== true || change.taskId === null
    || (change.state !== 'gating' && change.state !== 'landing')) return null
  const taskId = change.taskId
  const task = tasks.get(taskId)
  if (task === null || task === undefined || task.status === 'done' || task.status === 'cancelled') return null
  const result = tasks.results.listByTask(taskId)[0]
  const round = executions.rounds(executionId, name).at(-1)
  const attempt = executions.latestAttemptForChange(executionId, name)
  if (round?.id !== expected.id || round.outcome !== null || result?.id !== round.resultId
    || result.taskRevision !== task.revision || attempt?.id !== round.attemptId) return null
  const reviewDispatched = round.reviewAssignmentId !== null || tasks.assignmentsOf(taskId)
    .some(assignment => assignment.handoffKind === 'review' && assignment.resultId === round.resultId)
  return { execution, change: { ...change, taskId }, round, attempt, taskRevision: task.revision, reviewDispatched }
}

/** Re-read in the committing transaction, or immediately before synchronous ordinary CI writes. */
export function currentCiAuthority(reads: CiAuthorityReads, read: CiAuthority): boolean {
  const fresh = readCiAuthority(reads, read.round)
  return fresh !== null && fresh.execution.revision === read.execution.revision
    && fresh.execution.contentHash === read.execution.contentHash && fresh.execution.baseBranch === read.execution.baseBranch
    && fresh.change.generation === read.change.generation && fresh.change.state === read.change.state
    && fresh.change.taskId === read.change.taskId && fresh.change.branch === read.change.branch
    && fresh.change.prNumber === read.change.prNumber && fresh.change.worktree === read.change.worktree
    && fresh.taskRevision === read.taskRevision && fresh.attempt.id === read.attempt.id && fresh.attempt.manifestHash === read.attempt.manifestHash
    && fresh.round.pushedAt === read.round.pushedAt && fresh.round.ciWindowFrom === read.round.ciWindowFrom
    && fresh.round.commitSha === read.round.commitSha && fresh.reviewDispatched === read.reviewDispatched
}
