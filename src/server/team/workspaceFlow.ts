// The workspace snapshot's task flow projection (team-workspace-redesign D4,
// D5): per task, the stage clock (`stageSince`), the rework rounds, the plan
// link, and whether a rework-stuck item is raised, plus the facts the
// `rework-stuck` source reads and the team's threshold. Gathered here from
// the task, result, finding, assignment, and status-event stores and the
// rework store, so `workspaceRead` only merges the result; every rule lives
// in the pure functions of `taskFlowFacts.ts` and the shared predicate.
import type { TeamTaskRow, TeamTaskStage } from '../../shared/teamWorkspace'
import type { TeamTaskSummary } from '../../shared/teamTasks'
import { teamTaskStage } from '../../shared/teamTaskStage'
import type { MessageState } from '../../shared/team'
import { TaskStore } from './taskStore'
import { ReworkStore } from './reworkStore'
import { reworkStuckRaisedFor, type ReworkStuckFact } from './reworkStuck'
import { DEFAULT_REWORK_ALERT_ROUNDS } from '../../shared/flowStrip'
import { reworkRoundsOf, stageSinceOf, type FlowFacts } from './taskFlowFacts'

export type TaskFlowFields = Required<Pick<TeamTaskRow, 'stageSince' | 'reworkRounds' | 'planId' | 'reworkStuck'>>

export interface TaskFlow {
  threshold: number
  fields: Map<string, TaskFlowFields>
  stuck: ReworkStuckFact[]
}

const FAILED_MAIL: ReadonlySet<MessageState> = new Set(['dead', 'cancelled', 'discarded'])

/**
 * When a failed assignment stopped standing: the first durable transition of
 * its instruction mail into a failed state (a queued review handoff cancelled
 * at t4 leaves review at t4, not at its last write). Each event names the
 * state it left, so the state it entered is the next event's `prevState`, or
 * the mail's current state for the newest. Falls back to the row's update.
 */
function failedAt(store: TaskStore, messageId: string | null, fallback: string): string {
  const message = messageId ? store.mail?.get(messageId) ?? null : null
  if (!message || !messageId) return fallback
  const events = store.mail!.eventsFor(messageId)
  const index = events.findIndex((_, i) => FAILED_MAIL.has(events[i + 1]?.prevState ?? message.state))
  return index >= 0 ? events[index]!.createdAt : fallback
}

/** The replay facts of one task, read from its stores. */
export function flowFactsOf(store: TaskStore, summary: TeamTaskSummary): FlowFacts {
  const assignments = store.assignmentsOf(summary.id)
  const createdOf = new Map(assignments.map(row => [row.id, row.createdAt]))
  // The store lists newest first; the replay reads submission order.
  const results = [...store.results.listByTask(summary.id)].reverse()
  const counted = store.findings.countedSubmissionsEver(summary.id)
  const countedIds = new Set(counted.map(row => row.id))
  return {
    createdAt: summary.createdAt,
    statusEvents: store.statusEvents(summary.id).map(event => ({ to: event.toStatus, at: event.at })),
    assignments: assignments.map(row => ({
      createdAt: row.createdAt,
      claimedAt: row.claimedAt,
      supersededAt: row.supersededBy ? createdOf.get(row.supersededBy) ?? row.updatedAt
        : row.state === 'failed' ? failedAt(store, row.messageId, row.updatedAt) : null,
      handoffKind: row.handoffKind ?? null,
    })),
    results: results.map(row => ({ id: row.id, createdAt: row.createdAt, acceptedAt: row.acceptedAt })),
    findings: results.flatMap(row => store.results.findingsFor(row.id).map(finding => ({
      resultId: row.id, createdAt: finding.createdAt, verdict: finding.verdict, id: finding.id,
      structured: finding.structured, counted: countedIds.has(finding.id), replacedBy: finding.replacedBy,
    }))),
    ledger: { submissions: counted, events: store.findings.events(summary.id) },
  }
}

/**
 * The flow of the given rows. The projection reads the task store's history
 * and the rework tables, so it runs over the real `TaskStore`; a read built
 * on a narrower task store (the composition tests' stubs) projects nothing —
 * its rows carry no flow fields, the threshold is the default, and no
 * rework-stuck item is raised.
 */
export function taskFlow(store: TaskStore, teamId: string, summaries: readonly TeamTaskSummary[]): TaskFlow {
  if (!(store instanceof TaskStore)) return { threshold: DEFAULT_REWORK_ALERT_ROUNDS, fields: new Map(), stuck: [] }
  const rework = new ReworkStore(store.db)
  const threshold = rework.threshold(teamId)
  const acked = rework.ackedRounds(teamId)
  const fields = new Map<string, TaskFlowFields>()
  const stuck: ReworkStuckFact[] = []
  for (const summary of summaries) {
    const stage: TeamTaskStage | null = teamTaskStage(summary, summary.assignment, summary.outstandingResult ?? null)
    const results = store.results.listByTask(summary.id)
    const rounds = reworkRoundsOf(results, resultId => store.results.findingsFor(resultId))
    const fact: ReworkStuckFact = {
      taskId: summary.id, title: summary.title, open: stage !== null, stage, rounds, threshold,
      ackedRounds: acked.get(summary.id) ?? null,
    }
    stuck.push(fact)
    fields.set(summary.id, {
      stageSince: stageSinceOf(flowFactsOf(store, summary), stage),
      reworkRounds: rounds,
      planId: summary.planId ?? null,
      reworkStuck: reworkStuckRaisedFor(fact),
    })
  }
  return { threshold, fields, stuck }
}

/** Rows with their flow fields; a row the flow did not project carries none (readers take the neutral values). */
export function withFlow<Row extends Omit<TeamTaskRow, keyof TaskFlowFields>>(rows: Row[], flow: TaskFlow): Array<Row & Partial<TaskFlowFields>> {
  return rows.map(row => {
    const fields = flow.fields.get(row.id)
    return fields ? { ...row, ...fields } : row
  })
}
