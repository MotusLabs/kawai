// The Results section of task detail (task-results-handoffs 7.1/7.2, design
// D5/D8): the outstanding result first, superseded ones readable beneath.
// **Accept result** opens a confirmation showing the task's acceptance
// criteria and its open child tasks, and asks for a stated reason when the
// result needs re-evaluation or children are open (the server enforces the
// same). **Request review**, **Request QA**, and **Return for fixes** act on
// the outstanding result through a role request whose key is armed per
// payload. Inputs survive a refusal; every control disables while
// disconnected. A task a running execution owns has no **Accept result**:
// Kawai accepts it when the change lands, and a human accept would stop it.
import type { Session } from '@shared/types'
import type { HumanTaskDetail, TaskHandoffKind, TaskResult } from '@shared/teamTasks'
import { TASK_HANDOFF_KINDS } from '@shared/teamTasks'
import { useTeamTaskStore, type AcceptResultForm, type ResultHandoffForm } from '../../stores/teamTaskStore'
import { resultHandoffAction } from '../../stores/taskViewMerge'
import type { TaskActFn, TaskWorkingFn } from './TaskDirectionEditor'
import PendingButton from './PendingButton'
import TaskResultCard from './TaskResultCard'
import { HANDOFF_ACTIONS, HANDOFF_ROLE_HINT, RoleRequestFields, emptyRoleRequest, requestPayload, requestReady, workerField, type WorkerPickerHost } from './TaskHandoffForm'
import type { TeamGroupOption } from '../chat/useTeamGroups'

export default function TaskResultsSection({ detail, groups, sessions, connected, disabled, working, act, host }: {
  detail: HumanTaskDetail
  /** Where the handoff form's worker picker reads capacity. */
  host: WorkerPickerHost
  groups: TeamGroupOption[]
  sessions: Session[]
  connected: boolean
  /** Disconnected, or an action awaits its result. */
  disabled: boolean
  working: TaskWorkingFn
  act: TaskActFn
}) {
  const task = detail.task
  const results = detail.results ?? []
  const forms = useTeamTaskStore(state => state.views[host.teamPath]?.resultForms?.[task.id])
  const accepting = forms?.accepting
  const handoff = forms?.handoff
  const setAccepting = (entry: AcceptResultForm | null) =>
    useTeamTaskStore.getState().setAccepting(host.teamPath, task.id, entry)
  const setHandoff = (entry: ResultHandoffForm | null) =>
    useTeamTaskStore.getState().setResultHandoff(host.teamPath, task.id, entry)
  const openChildren = detail.subtasks.filter(child => child.status !== 'done' && child.status !== 'cancelled')
  const roleFor = (kind: TaskHandoffKind) => groups.some(group => group.id === HANDOFF_ROLE_HINT[kind]) ? HANDOFF_ROLE_HINT[kind] : ''

  const ownedByExecution = detail.executionOwned === true
  const acceptConfirm = (result: TaskResult, reason: string) => {
    const needsReason = result.needsReevaluation || openChildren.length > 0
    const action = `accept:${result.id}` as const
    const pending = working(action)
    return <div className="mt-2 border border-border p-2" data-testid="task-accept-confirm">
      <p className="font-medium">Accept this result and close the task as done?</p>
      <p className="text-chat-meta text-secondary">Acceptance criteria</p>
      <p className="whitespace-pre-wrap text-chat-body" data-testid="accept-criteria">{task.acceptance ?? 'No acceptance criteria were set.'}</p>
      {openChildren.length > 0 && <div className="text-chat-meta" data-testid="accept-open-children">
        <p>Open child tasks — a parent never closes them:</p>
        {openChildren.map(child => <p key={child.id}>· {child.title} ({child.status})</p>)}
      </div>}
      {result.needsReevaluation && <p className="text-chat-meta text-chat-danger">This result was submitted at revision {result.taskRevision}; the task is at revision {task.revision}.</p>}
      {(needsReason || reason !== '') && <input className="input mt-1 text-chat-body" aria-label="Acceptance reason"
        placeholder={needsReason ? 'Reason (required)' : 'Reason'}
        value={reason} disabled={!connected || pending} onChange={event => setAccepting({ resultId: result.id, reason: event.target.value })} />}
      <div className="mt-2 flex gap-2">
        <PendingButton className="btn btn-primary" testId="task-accept-confirm-button" disabled={disabled || (needsReason && !reason.trim())}
          state={pending ? 'pending' : 'idle'} label="Accept result" pendingLabel="Working…"
          onClick={() => act(action, { type: 'team-task-accept-result', resultId: result.id, ...(reason.trim() ? { reason: reason.trim() } : {}) })} />
        <button type="button" className="btn" disabled={pending} onClick={() => setAccepting(null)}>Cancel</button>
      </div>
    </div>
  }

  const handoffForm = (entry: ResultHandoffForm) => {
    const { kind, request, resultId } = entry
    const action = resultHandoffAction(entry)
    const pending = working(action)
    return <div className="mt-2 border border-border p-2" data-testid="task-handoff-form" data-kind={kind}>
      <p className="font-medium">{HANDOFF_ACTIONS[kind]} — result {resultId}</p>
      <RoleRequestFields value={request} onChange={next => setHandoff({ ...entry, request: next })} groups={groups}
        disabled={!connected || pending} label={HANDOFF_ACTIONS[kind]} host={host} connected={connected} />
      <div className="mt-2 flex gap-2">
        <PendingButton className="btn btn-primary" testId="task-handoff-send" disabled={disabled || !requestReady(request)}
          state={pending ? 'pending' : 'idle'} label={`Send ${HANDOFF_ACTIONS[kind].toLowerCase()}`} pendingLabel="Working…"
          onClick={() => act(action, {
            type: 'team-task-handoff', kind, resultId, target: { kind: 'group', id: request.target },
            instructions: request.instructions.trim(), ...(request.expectedResponse.trim() ? { expectedResponse: request.expectedResponse.trim() } : {}),
            ...workerField(request),
          }, { slot: `handoff:${task.id}:${kind}`, payload: requestPayload(kind, resultId, request) })} />
        <button type="button" className="btn" disabled={pending} onClick={() => setHandoff(null)}>Close</button>
      </div>
    </div>
  }

  return <div data-testid="task-results">
    <h5 className="font-medium">Results</h5>
    {results.length === 0 && <p className="text-chat-meta text-secondary">No result submitted yet</p>}
    {ownedByExecution && <p className="text-chat-meta text-secondary" data-testid="task-execution-owned-note">
      A running execution owns this change: Kawai accepts this task when the change lands. To stop the change, use the Plans view.
    </p>}
    {results.map(result => <TaskResultCard key={result.id} result={result} sessions={sessions}
      reviewVerdict={task.outstandingResult?.id === result.id ? task.outstandingResult.reviewVerdict : undefined}>
      <div className="mt-2 flex flex-wrap gap-2">
        {!ownedByExecution && <button type="button" className="btn text-chat-meta" data-testid="task-accept" disabled={disabled || result.acceptedAt !== null}
          title={!connected ? 'Reconnect to accept' : result.acceptedAt !== null ? 'Already accepted' : undefined}
          onClick={() => setAccepting({ resultId: result.id, reason: '' })}>Accept result</button>}
        {/* Recheck (independent-verification D4): asks Kawai to check again; idempotent
            while a check is pending, so no request key is armed. */}
        <span title={!connected ? 'Reconnect to recheck' : undefined}>
          <PendingButton className="btn text-chat-meta" testId="task-recheck" disabled={disabled}
            state={working(`recheck:${result.id}`) ? 'pending' : 'idle'} label="Recheck" pendingLabel="Working…"
            onClick={() => act(`recheck:${result.id}`, { type: 'team-task-recheck', resultId: result.id })} />
        </span>
        {result.supersededBy === null && TASK_HANDOFF_KINDS.map(kind => <button key={kind} type="button" className="btn text-chat-meta"
          data-testid={`task-handoff-${kind}`} disabled={disabled}
          onClick={() => {
            if (handoff?.resultId !== result.id || handoff.kind !== kind) {
              setHandoff({ resultId: result.id, kind, request: emptyRoleRequest(roleFor(kind)), openedOver: task.assignment?.id ?? null })
            }
          }}>{HANDOFF_ACTIONS[kind]}</button>)}
      </div>
      {!ownedByExecution && accepting?.resultId === result.id && acceptConfirm(result, accepting.reason)}
      {result.supersededBy === null && handoff?.resultId === result.id && handoffForm(handoff)}
    </TaskResultCard>)}
  </div>
}
