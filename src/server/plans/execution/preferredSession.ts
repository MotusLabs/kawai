// Table N of fix-round-session-affinity (D2): the preferred session a fix,
// update, or review dispatch names, decided over rows the sending
// transaction read. Pure: it reads no attempt kind, no timestamp, and no
// carried answers; it reads the run's Restarts and Adapts before any result
// or claimant, and never orders them. The caller (preferredSessionRead.ts)
// collects the rows inside the dispatch transaction.
import type { AttemptStatus } from '../../../shared/planExecution'

/** A usable revision pin: a positive safe integer; anything else makes the history unprovable. */
export const revisionPin = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0

/** One attempt of the change's incarnation, the attempt being sent included. */
export interface NAttempt {
  id: string
  number: number
  status: AttemptStatus
  /** The plan revision and task revision its manifest pins. */
  planRevision: number
  taskRevision: number
  /** The request key of its sent instruction (stamped, else the anchored send key); null while owed. */
  requestKey: string | null
}

/** A pause target of the change. */
export interface NPauseTarget {
  pauseId: string
  stage: string
  attemptId: string | null
  assignmentId: string
  decision: string | null
  commandId: string | null
}

/** One assignment of the task: its key, what superseded it, and its holder at the end of its forward chain. */
export interface NAssignment {
  id: string
  requestKey: string
  supersededBy: string | null
  /** The forward chain's end claimant; null when the end is unclaimed or nothing was sent. */
  holder: string | null
}

export interface FixNInput {
  kind: 'fix' | 'update'
  /** A pending Reassign or a group override routes this send (N2). */
  reassigned: boolean
  attempts: readonly NAttempt[]
  /** The attempt being sent (`A`). */
  attemptId: string
  /** attempt id → the agent session that submitted the result of the round answering it; null for the human or Kawai. Absent: no round. */
  answeredBy: ReadonlyMap<string, string | null>
  /** Apply's publication choice for this change at the plan revision Apply moved to; null when none. */
  applyChoice: (planRevision: number) => string | null
  /** The plan revisions at which a committed Apply chose `restart` for this change, from the execution's recorded history (finite rows, unordered). Absent: none. */
  applyRestarts?: readonly number[]
  /** Apply's publication choice for this change under a command id; null when none. */
  applyChoiceByCommand: (commandId: string) => string | null
  pauseTargets: readonly NPauseTarget[]
  /** A task revision's request key; null when none. */
  taskRevisionKey: (taskRevision: number) => string | null
  change: string
  assignments: readonly NAssignment[]
}

const lowestOf = <T extends { number: number }>(attempts: readonly T[], same: (attempt: T) => boolean): T | undefined =>
  attempts.filter(same).sort((a, b) => a.number - b.number)[0]

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The Adapts of the run: each one's own key, and for a pause Adapt the target's recorded assignment. */
function adaptsOf(input: FixNInput, ordered: readonly NAttempt[], run: readonly NAttempt[]): Array<{ key: string; assignmentId: string | null }> {
  const adapts: Array<{ key: string; assignmentId: string | null }> = []
  const applyKey = new RegExp(`^apply:(.+):${escape(input.change)}$`)
  for (const attempt of run) {
    if (lowestOf(ordered, other => other.taskRevision === attempt.taskRevision)?.id !== attempt.id) continue
    const key = input.taskRevisionKey(attempt.taskRevision)
    if (key === null) continue
    const apply = applyKey.exec(key)
    if (apply && input.applyChoiceByCommand(apply[1]!) === 'adapt') adapts.push({ key: `apply:${apply[1]}`, assignmentId: null })
    const pause = /^pause:(.+)$/.exec(key)
    if (pause) {
      for (const target of input.pauseTargets) {
        if (target.decision === 'adapt' && target.commandId === pause[1]) adapts.push({ key: target.pauseId, assignmentId: target.assignmentId })
      }
    }
  }
  return adapts
}

/** N2–N10 for a fix or update attempt. */
export function fixPreferredSession(input: FixNInput): string | null {
  if (input.reassigned) return null // N2
  const ordered = [...input.attempts].sort((a, b) => a.number - b.number)
  const index = ordered.findIndex(attempt => attempt.id === input.attemptId)
  if (index < 0) return null
  const d = ordered.slice(0, index).filter(attempt => attempt.status !== 'owed').at(-1)
  if (d === undefined) return null // N3
  // Unprovable history (r2's guard) names nobody: every pin through the sending attempt must be a
  // positive safe integer, and an Apply Restart recorded after D's pin, through the sending pin, must
  // have an attempt pinned to its revision. Only the recorded choices are visited, never the
  // revisions between them.
  const sending = ordered[index]!
  if (!ordered.slice(0, index + 1).every(attempt => revisionPin(attempt.planRevision) && revisionPin(attempt.taskRevision))) return null
  if ((input.applyRestarts ?? []).some(revision => revision > d.planRevision && revision <= sending.planRevision
    && !ordered.some(attempt => attempt.planRevision === revision))) return null
  const run = ordered.slice(ordered.indexOf(d) + 1, index + 1)
  const inRun = new Set(run.map(attempt => attempt.id))
  // N4: a pause Restart recording D or an attempt of the run.
  if (input.pauseTargets.some(target => target.stage === 'attempt' && target.decision === 'restart'
    && target.attemptId !== null && (target.attemptId === d.id || inRun.has(target.attemptId)))) return null
  // N5: an Apply Restart on the first attempt of a plan revision in the run.
  if (run.some(attempt => lowestOf(ordered, other => other.planRevision === attempt.planRevision)?.id === attempt.id
    && input.applyChoice(attempt.planRevision) === 'restart')) return null
  const adapts = adaptsOf(input, ordered, run)
  // N6, N7: D answered by a round with a result.
  if (input.answeredBy.has(d.id)) return input.answeredBy.get(d.id) ?? null
  if (input.kind !== 'fix' || adapts.length === 0 || d.requestKey === null) return null // N10
  // N8, N9: the endpoint of D's lineage an Adapt of the run superseded under its own key.
  const retry = new RegExp(`^${escape(d.requestKey)}:retry:\\d+$`)
  const lineage = input.assignments.filter(entry => entry.requestKey === d.requestKey || retry.test(entry.requestKey))
  const endpoint = lineage.find(entry => adapts.some(adapt => entry.supersededBy === adapt.key
    && (adapt.assignmentId === null || adapt.assignmentId === entry.id)))
  return endpoint?.holder ?? null
}

export interface ReviewNInput {
  /** Sent through the restarted-review helper (N11). */
  restarted: boolean
  /** The holder of the change's newest counted review in this execution; undefined when there is none (N12), null when unclaimed. */
  newestCountedReviewer: string | null | undefined
  /** Sessions that submitted a result of the change. */
  authors: ReadonlySet<string>
}

/** N11–N14 for a review handoff. */
export function reviewPreferredSession(input: ReviewNInput): string | null {
  if (input.restarted || input.newestCountedReviewer === undefined || input.newestCountedReviewer === null) return null
  return input.authors.has(input.newestCountedReviewer) ? null : input.newestCountedReviewer
}
