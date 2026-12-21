// A task detail with the records needed to exercise table C through the Tasks UI.
import type { TaskHandoff } from '@shared/taskHandoffs'
import type { HumanTaskDetail, LedgerRow, TaskDraft, TaskResult } from '@shared/teamTasks'
import { detail, publication } from './teamTaskRekeyFixtures'

export const sectionResult = (id = 'R1', taskId = 'A', extra: Partial<TaskResult> = {}): TaskResult => ({
  id, taskId, summary: `Result ${id}`, commit: null, diff: null, worktree: null, tests: [], limitations: null,
  taskRevision: 2, submittedBy: { kind: 'agent', sessionId: 'dev' }, supersedesResultId: null, supersededBy: null,
  acceptedBy: null, acceptedAt: null, needsReevaluation: true, findings: [], createdAt: '2026-10-14T00:00:00.000Z', ...extra,
})

const finding = (id: string): LedgerRow => ({
  id, level: 'P1', state: 'disputed', clause: 'A1', clauseId: 'A1', locus: 'CSV header', regressed: false,
  preDispute: 'accepted', disputeEventId: `dispute-${id}`, disputedThisEntry: true, resolvedSeq: null, transitions: [],
})

export const sectionDraft = (baseRevision = 3): TaskDraft => ({
  taskId: 'A', baseRevision, direction: 'Saved direction', acceptance: null, rationale: 'Saved rationale', updatedAt: 'now',
})

const prepared = (taskId: string, notify: boolean): TaskHandoff => ({
  id: `H-${taskId}`, taskId, teamId: 'team', requesterSession: 'dev', requesterGroup: null,
  baseRevision: 3, baseContractHash: null, baseCommit: null, evidenceRefs: [], payloadHash: 'b'.repeat(64),
  direction: 'Prepared direction', acceptance: null, rationale: 'Prepared rationale', contract: null, notify,
  state: 'open', stateReason: null, stateActor: null, requestKey: 'prepare', publishedRevision: null, publishedPayloadHash: null, supersededBy: null,
  createdAt: 'now', updatedAt: 'now',
})

export function sectionDetail(id = 'A', draft: TaskDraft | null = null, notify = false): HumanTaskDetail {
  const [missing] = publication('not-notified')
  const [failed] = publication('failed')
  const current = { ...missing!, recipients: [...missing!.recipients, { ...failed!.recipients[0]!, sessionId: 'other' }] }
  return {
    ...detail(id), draft, results: id === 'A'
      ? [sectionResult(), sectionResult('R0', id, { supersededBy: 'R1' })]
      : [sectionResult(`R-${id}`, id)],
    findingsLedger: [finding('F1'), finding('F2')],
    publications: [current, { ...current, revision: 2, previousRevision: 1 }],
    release: { members: [{ sessionId: 'dev', name: 'Developer', ready: true, reason: null }],
      others: [], outstandingResultId: id === 'A' ? 'R1' : `R-${id}`, unavailable: null },
    handoffs: [prepared(id, notify)],
  }
}
