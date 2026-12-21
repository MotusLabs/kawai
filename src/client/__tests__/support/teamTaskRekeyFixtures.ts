import type { HumanTaskDetail, RevisionRecipient, TaskDispatchPreview, TaskPublication, TeamTaskSummary } from '@shared/teamTasks'
import type { ServerMessage } from '@shared/types'
import { useTeamTaskStore, type TaskCreatePayload, type TaskView } from '../../stores/teamTaskStore'

export const M = '/repo/worktree'
export const K = '/repo'
export const REFUSED = 'Refused E'
export const store = useTeamTaskStore.getState
export const view = (teamPath = K): TaskView => store().views[teamPath]!
export const resetTaskViews = () => useTeamTaskStore.setState({ views: {} })

export const task = (id: string): TeamTaskSummary => ({
  id, teamId: 'team', title: `Task ${id}`, status: 'open', creator: { kind: 'human', sessionId: null },
  parentId: null, worktree: null, openspecChange: null, revision: 3, direction: `Direction ${id}`, acceptance: null,
  createdAt: '', updatedAt: '', participants: [], assignment: null,
})
export const detail = (id: string): HumanTaskDetail =>
  ({ task: task(id), revisions: [], journal: [], subtasks: [], assignments: [], messages: [] })
export const preview = (id: string): TaskDispatchPreview => ({
  target: { kind: 'group', id }, worktree: null, role: id, profile: null, approval: 'manual',
  sessionWorktree: null, idleMembers: [], spawn: { allowed: false, profile: null, blockedBy: null }, warning: null,
})
export const publication = (noticeState: RevisionRecipient['noticeState']): TaskPublication[] => [{
  revision: 3, previousRevision: 2, author: { kind: 'human', sessionId: null },
  rationale: 'Ready', notify: true, publishedAt: '2026-10-14T00:00:00.000Z',
  recipients: [{ assignmentId: 'A', sessionId: 'dev', noticeState, noticeMessageId: null,
    reason: null, deliveredRevision: null, acknowledgedRevision: null }],
}]

export type TaskResultFrame = Extract<ServerMessage, { type: 'team-task-result' }>
export const resultFrame = (requestId: string, fields: Omit<Partial<TaskResultFrame>, 'type' | 'teamPath' | 'requestId'> = {}, teamPath = K): TaskResultFrame =>
  ({ type: 'team-task-result', teamPath, requestId, ...fields })
export const reply = (requestId: string, error?: string, teamPath = K) =>
  store().applyResult(resultFrame(requestId, error === undefined ? {} : { error }, teamPath))

export const createFields = { title: 'Title X', direction: 'Direction X' }
export const createPayload: TaskCreatePayload = {
  ...createFields, acceptance: null, contract: null, parentId: null, worktree: null, openspecChange: null, planId: null, planChange: null,
}
export const originalAssignment = { targetKind: 'group' as const, targetId: 'G', worker: 'w1', instruction: 'I' }
export const editedAssignment = { ...originalAssignment, worker: 'w2', instruction: 'I2' }

export function formState({ draft, flow, selectedTaskId, detail: currentDetail, preview: currentPreview, assignResult }: TaskView) {
  return { draft, flow, selectedTaskId, detail: currentDetail, preview: currentPreview, assignResult }
}
