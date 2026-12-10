// The rows Table N reads (fix-round-session-affinity D2), collected inside
// the dispatch's sending transaction through existing accessors: the
// change's current-incarnation attempts with their status, the rounds and
// their results' authors, Apply's history and publication rows, the plan's
// pause targets of the change, the task's assignments with each holder at
// the end of its forward chain, and a task revision's request key. Nothing
// here writes; nothing under revisionControl is written.
import { ExecutionRevisionStore } from '../revisionControl/executionRevisionStore'
import { PauseStore } from '../revisionControl/pauseStore'
import { forwardEnd } from '../../team/forwardChain'
import type { TaskStore } from '../../team/taskStore'
import type { TeamTaskAssignment } from '../../../shared/teamTasks'
import { attemptPins } from './attemptPins'
import { attemptStatus } from './attemptStatus'
import type { ExecutionStore } from './executionStore'
import { fixPreferredSession, reviewPreferredSession, type NAssignment } from './preferredSession'

/** The stores the reads go through, all on the dispatch's one handle. */
export interface PreferenceReads {
  executions: Pick<ExecutionStore, 'db' | 'execution' | 'rounds'>
  /** The task store; its mailbox follows forwards (without one no holder is read, so nobody is named). */
  tasks: Pick<TaskStore, 'assignmentsOf' | 'results' | 'revisionRequestKey' | 'mail'>
}

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The holder at the end of an assignment's forward chain; null when unsent or unclaimed. */
function holderOf(reads: PreferenceReads, assignment: TeamTaskAssignment): string | null {
  const mail = reads.tasks.mail
  return assignment.messageId === null || mail === undefined ? null : forwardEnd(mail, reads.executions.db, assignment.messageId)?.claimedBy ?? null
}

/** Table N for a fix or update attempt `attemptId` (number `attemptNumber`) of the change (N2–N10); null when its pins are unreadable. */
export function fixSessionFor(reads: PreferenceReads, input: { executionId: string; change: string; taskId: string; attemptId: string; attemptNumber: number; kind: 'fix' | 'update'; reassigned: boolean }): string | null {
  const execution = reads.executions.execution(input.executionId)
  if (execution === null) return null
  const pinned = attemptPins(reads.executions.db, { ...input, throughNumber: input.attemptNumber })
  if (pinned === null) return null
  const { rounds } = pinned
  const assignments = reads.tasks.assignmentsOf(input.taskId)
  const sendKey = (number: number) => new RegExp(`^exec:${escape(input.executionId)}:${escape(input.change)}:attempt:${number}:\\d+$`)
  const attempts = pinned.attempts.map(row => {
    const stamped = row.assignmentId === null ? undefined : assignments.find(entry => entry.id === row.assignmentId)
    const sent = stamped ?? assignments.find(entry => sendKey(row.number).test(entry.requestKey))
    return {
      id: row.id, number: row.number, status: attemptStatus(row, assignments, rounds),
      planRevision: row.planRevision, taskRevision: row.taskRevision, requestKey: sent?.requestKey ?? null,
    }
  })
  const answeredBy = new Map<string, string | null>()
  for (const round of rounds) {
    const result = reads.tasks.results.get(round.resultId)
    if (result) answeredBy.set(round.attemptId, result.submittedBy.kind === 'agent' ? result.submittedBy.sessionId : null)
  }
  const revisions = new ExecutionRevisionStore(reads.executions.db)
  const history = revisions.history(input.executionId)
  const choiceAt = (seq: number) => revisions.publications(input.executionId, seq).find(row => row.change === input.change)?.choice ?? null
  const pauses = new PauseStore(reads.executions.db)
  const pauseTargets = pauses.forPlan(execution.teamId, execution.planId).filter(pause => pause.executionId === input.executionId)
    .flatMap(pause => pauses.targets(pause.id).filter(target => target.change === input.change).map(target => ({
      pauseId: pause.id, stage: target.stage, attemptId: target.attemptId, assignmentId: target.assignmentId,
      decision: target.decision, commandId: target.decisionCommandId,
    })))
  const lineage: NAssignment[] = assignments.map(entry => ({
    id: entry.id, requestKey: entry.requestKey, supersededBy: entry.supersededBy, holder: holderOf(reads, entry),
  }))
  return fixPreferredSession({
    kind: input.kind, reassigned: input.reassigned, attempts, attemptId: input.attemptId, answeredBy,
    applyRestarts: history.filter(entry => entry.commandId !== null && choiceAt(entry.seq) === 'restart').map(entry => entry.revision),
    applyChoice: planRevision => {
      const row = history.find(entry => entry.revision === planRevision && entry.commandId !== null)
      return row === undefined ? null : choiceAt(row.seq)
    },
    applyChoiceByCommand: commandId => {
      const row = revisions.byCommand(input.executionId, commandId)
      return row === null ? null : choiceAt(row.seq)
    },
    pauseTargets, taskRevisionKey: revision => reads.tasks.revisionRequestKey(input.taskId, revision),
    change: input.change, assignments: lineage,
  })
}

/** Table N for a review handoff (N11–N14): the newest counted review's holder, unless it authored a result of the change. */
export function reviewSessionFor(reads: PreferenceReads, input: { executionId: string; change: string; taskId: string; restarted: boolean }): string | null {
  if (input.restarted) return null
  const counted = reads.executions.rounds(input.executionId, input.change)
    .filter(round => round.reviewAssignmentId !== null && round.verdictFindingsId !== null).at(-1)
  const review = counted === undefined ? undefined : reads.tasks.assignmentsOf(input.taskId).find(entry => entry.id === counted.reviewAssignmentId)
  const authors = new Set(reads.tasks.results.authorsOf(input.taskId).map(author => author.sessionId))
  return reviewPreferredSession({ restarted: false, newestCountedReviewer: review === undefined ? undefined : holderOf(reads, review), authors })
}
