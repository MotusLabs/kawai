// Publication detail per published revision (task-revision-publication 5.3,
// D4/D5): rationale and author, then per assignment holder three separate
// facts — the notice state (Not notified, Queued, Delivered, Failed with its
// reason, Uncertain), the delivered revision, and the acknowledged revision.
// Receipt is not acknowledgement, so they are never merged into one label.
// **Notify** reaches holders without a notice; **Retry notification** resends
// after a failure — one keyed command, never a new revision. Uncertain
// notices are the mailbox's to resolve (Retry or Discard), so they link there.
// Each publication names its revision's identity (implementation-contract D7).
import type { Session } from '@shared/types'
import type { RevisionRecipient, TaskAcknowledgement, TaskPublication, TeamTaskSummary } from '@shared/teamTasks'
import type { TaskActFn, TaskWorkingFn } from './TaskDirectionEditor'
import { actorLabel, sessionLabel } from './teamTaskLabels'
import PendingButton from './PendingButton'

const NOTICE_LABELS: Record<RevisionRecipient['noticeState'], string> = {
  'not-notified': 'Not notified', queued: 'Queued', delivered: 'Delivered', failed: 'Failed', uncertain: 'Uncertain',
}

export function noticeLabel(recipient: RevisionRecipient): string {
  const label = NOTICE_LABELS[recipient.noticeState]
  return recipient.noticeState === 'failed' && recipient.reason ? `${label} (${recipient.reason})` : label
}

export default function TaskPublications({ task, publications, acknowledgements, sessions, disabled, working, act, onOpenMailbox, identities = {} }: {
  task: TeamTaskSummary
  /** Each revision's identity (`r<revision>#<hash>`), by revision number. */
  identities?: Record<number, string>
  publications: TaskPublication[]
  acknowledgements: TaskAcknowledgement[]
  sessions: Session[]
  disabled: boolean
  working: TaskWorkingFn
  act: TaskActFn
  /** Open the team mailbox, where an uncertain notice is retried or discarded. */
  onOpenMailbox?: () => void
}) {
  if (publications.length === 0) return null
  // Notify and Retry notification are separate intents with their own keys: a
  // Retry after a lost Notify result must not replay that Notify (which sent
  // the notice that failed). A double click of either still reuses its key.
  const notifyButton = (revision: number, intent: 'notify' | 'retry') => {
    const slot = `notify:${task.id}:${revision}`
    const action = `notify:${task.id}:${revision}:${intent}` as const
    return <PendingButton className="btn text-chat-meta" testId={intent === 'notify' ? 'task-notify' : 'task-retry-notification'}
      disabled={disabled} state={working(action) ? 'pending' : 'idle'}
      label={intent === 'notify' ? 'Notify' : 'Retry notification'} pendingLabel="Working…"
      onClick={() => act(action, { type: 'team-task-notify', revision }, { slot, payload: intent })} />
  }
  return <div data-testid="task-publications">
    <h5 className="font-medium">Publications</h5>
    {[...publications].reverse().map(publication => {
      const missing = publication.recipients.some(recipient => recipient.noticeState === 'not-notified')
      const failed = publication.recipients.some(recipient => recipient.noticeState === 'failed')
      return <article key={publication.revision} className="mt-2 border border-border p-2" data-testid="task-publication" data-revision={publication.revision}>
        <p className="text-chat-meta text-secondary">Revision {publication.revision}
          {identities[publication.revision] ? <> · <code data-testid="publication-identity">{identities[publication.revision]}</code></> : null} · published by {actorLabel(publication.author, sessions)} · {new Date(publication.publishedAt).toLocaleString()}
          {publication.notify === null ? ' · published before notifications' : ''}</p>
        <p className="text-chat-body" data-testid="task-publication-rationale">{publication.rationale ?? 'No rationale given'}</p>
        {publication.recipients.length === 0
          ? <p className="text-chat-meta text-secondary">No claimed agent holds the assignment; a queued instruction carries the current revision when delivered.</p>
          : publication.recipients.map(recipient => <p key={recipient.sessionId} className="text-chat-meta" data-testid="task-publication-recipient"
            data-session-id={recipient.sessionId} data-notice-state={recipient.noticeState}>
            {sessionLabel(recipient.sessionId, sessions)} · <span data-testid="recipient-notice">{noticeLabel(recipient)}</span>
            {' · '}<span data-testid="recipient-delivered">{recipient.deliveredRevision === null ? 'nothing delivered' : `delivered revision ${recipient.deliveredRevision}`}</span>
            {' · '}<span data-testid="recipient-acknowledged">{recipient.acknowledgedRevision === null ? 'not acknowledged' : `acknowledged revision ${recipient.acknowledgedRevision}`}</span>
            {recipient.noticeState === 'uncertain' && <> · {onOpenMailbox
              ? <button type="button" className="hover:underline" data-testid="recipient-open-mailbox" onClick={onOpenMailbox}>Resolve in the Mailbox</button>
              : 'resolve it in the Mailbox (Retry or Discard)'}</>}
          </p>)}
        <div className="mt-1 flex gap-2">
          {missing && notifyButton(publication.revision, 'notify')}
          {failed && notifyButton(publication.revision, 'retry')}
        </div>
      </article>
    })}
    {acknowledgements.length > 0 && <details className="mt-2 text-chat-meta" data-testid="task-acknowledgement-history">
      <summary>Acknowledgement history ({acknowledgements.length})</summary>
      {acknowledgements.map(row => <p key={`${row.sessionId}:${row.revision}`} className="mt-1 border-l-2 border-border pl-2">
        {sessionLabel(row.sessionId, sessions)} acknowledged revision {row.revision} · {new Date(row.createdAt).toLocaleString()}
      </p>)}
    </details>}
  </div>
}
