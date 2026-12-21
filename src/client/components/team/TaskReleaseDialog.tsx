// **Release worktree and hand off** (task-results-handoffs 7.2, design D7):
// the confirmation lists every session it would archive with its readiness,
// every other live session working in the task's worktree — never archived,
// and not covered by the spawned-writer cap — and the review request. The
// server refuses with an actionable reason while any member is busy, awaits
// a request, holds mail, or runs a background worker; the dialog keeps its
// input through that, and closes once every member it listed is released.
// Offered only while the preview says it applies. A claimed or delivered
// review of the outstanding result is named beside the members: it stays
// live, and a review naming another worker runs beside it (Q2b).
import { useEffect, useState } from 'react'
import type { Session } from '@shared/types'
import type { HumanTaskDetail } from '@shared/teamTasks'
import { sessionLabel } from './teamTaskLabels'
import type { TaskActFn, TaskWorkingFn } from './TaskDirectionEditor'
import PendingButton from './PendingButton'
import { RoleRequestFields, emptyRoleRequest, requestPayload, requestReady, workerField, type RoleRequest, type WorkerPickerHost } from './TaskHandoffForm'
import type { TeamGroupOption } from '../chat/useTeamGroups'

export default function TaskReleaseDialog({ detail, groups, sessions, connected, disabled, working, act, host }: {
  detail: HumanTaskDetail
  sessions: Session[]
  /** Where the review request's worker picker reads capacity. */
  host: WorkerPickerHost
  groups: TeamGroupOption[]
  connected: boolean
  disabled: boolean
  working: TaskWorkingFn
  act: TaskActFn
}) {
  const release = detail.release
  const action = `release:${detail.task.id}` as const
  const pending = working(action)
  /** Open, with the members it listed when opened; null while closed. */
  const [openedWith, setOpenedWith] = useState<string[] | null>(null)
  const [request, setRequest] = useState<RoleRequest>(() => emptyRoleRequest())
  // The groups load after mount: default the role to reviewers once they do, unless one was chosen.
  useEffect(() => {
    if (!pending && groups.some(group => group.id === 'reviewers')) {
      setRequest(current => (current.target ? current : { ...current, target: 'reviewers' }))
    }
  }, [groups, pending])
  // Released: none of the listed members remains (a reviewer spawned into the freed worktree is not one of them).
  const current = release?.members.map(member => member.sessionId) ?? []
  const released = openedWith !== null && openedWith.length > 0 && !openedWith.some(id => current.includes(id))
  useEffect(() => { if (released) setOpenedWith(null) }, [released])
  // A standing review of the outstanding result that can no longer be
  // cancelled (claimed, delivered, parked): a release naming a different
  // worker dispatches a new review beside it (dispatch-worker-choice Q2b).
  const outstanding = detail.task.assignment
  const liveReview = outstanding && outstanding.handoffKind === 'review' && outstanding.resultId === release?.outstandingResultId &&
    (outstanding.state === 'claimed' || outstanding.state === 'delivered' || outstanding.state === 'parked') ? outstanding : null
  if (!release) return null
  if (release.unavailable) {
    return <p className="mt-2 text-chat-meta text-secondary" data-testid="task-release-unavailable">Release worktree and hand off: {release.unavailable}</p>
  }
  if (openedWith === null || released) {
    return <button type="button" className="btn mt-2 text-chat-meta" data-testid="task-release" disabled={disabled}
      onClick={() => setOpenedWith(current)}>Release worktree and hand off</button>
  }
  return <div className="mt-2 border border-border p-2" data-testid="task-release-confirm">
    <p className="font-medium">Release the worktree and hand result {release.outstandingResultId} to review</p>
    <p className="text-chat-meta text-secondary">These sessions are archived (never killed) — their results and transcripts stay:</p>
    {release.members.map(member => <p key={member.sessionId} className="text-chat-meta" data-testid="release-member" data-ready={member.ready}>
      · {member.name} — {member.ready ? 'ready' : `not ready: ${member.reason}`}
    </p>)}
    {release.others.length > 0 && <div className="text-chat-meta" data-testid="release-others">
      <p>Other live sessions in this worktree are not archived and can still edit it — the spawned-writer cap does not cover them:</p>
      {release.others.map(other => <p key={other.sessionId}>· {other.name}</p>)}
    </div>}
    {liveReview && <p className="text-chat-meta" data-testid="release-live-review">
      A review of this result is already {liveReview.state}{liveReview.claimedBy ? ` by ${sessionLabel(liveReview.claimedBy, sessions)}` : ''}
      {liveReview.workerChoice ? ` (worker ${liveReview.workerChoice})` : ''}. It stays live: a review naming another worker is
      dispatched beside it, so two reviews can run.</p>}
    <RoleRequestFields value={request} onChange={next => { if (!pending) setRequest(next) }} groups={groups}
      disabled={!connected || pending} label="Review" host={host} connected={connected} />
    <div className="mt-2 flex gap-2">
      <PendingButton className="btn btn-primary" testId="task-release-confirm-button" disabled={disabled || !requestReady(request)}
        state={pending ? 'pending' : 'idle'} label="Release and hand off" pendingLabel="Working…"
        onClick={() => act(action, {
          type: 'team-task-release', target: request.target, instructions: request.instructions.trim(),
          ...(request.expectedResponse.trim() ? { expectedResponse: request.expectedResponse.trim() } : {}),
          ...workerField(request),
        }, { slot: action, payload: requestPayload('release', release.outstandingResultId ?? '', request) })} />
      <button type="button" className="btn" disabled={pending} onClick={() => { if (!pending) setOpenedWith(null) }}>Cancel</button>
    </div>
  </div>
}
