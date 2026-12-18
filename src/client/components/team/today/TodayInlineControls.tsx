// Today's inline controls that need only the item (team-workspace-redesign
// D3): the approval (TD1) and question (TD2) answer the chat request the
// item's `detail` names with the chat's own commands — the question reuses
// the chat's form — and the uncertain delivery (TD5) sends the Mailbox's
// Retry / Discard / Hand off. Each is disabled while disconnected, carries a
// request id, and settles on its correlated result through
// `teamCommandStore` (team-pending-feedback D1): pending and done labels on
// the button, the refusal inline. Delivery renders from Today's accepted
// full workspace data (the item exists only while the message is uncertain).
import type { AttentionDetail } from '@shared/teamWorkspace'
import type { SendClientMessage } from '@shared/types'
import type { ChatPendingRequest } from '@shared/chat'
import ChatRequests from '../../chat/ChatRequests'
import ParkedHandOff from '../ParkedHandOff'
import PendingButton, { Refusal } from '../PendingButton'
import { chatButtonState, chatTarget, commandLocked, commandRefusal, useTeamCommandStore } from '../../../stores/teamCommandStore'
import { MAILBOX_LABELS, mailboxButtonState, sendMailboxCommand, useMailboxControl } from '../useMailboxControl'

export { Refusal }

export function ApprovalControl({ teamPath, detail, connected, sendMessage }: {
  /** The team whose Today shows the item. */
  teamPath: string
  detail: Extract<AttentionDetail, { kind: 'approval' }>
  connected: boolean
  sendMessage: SendClientMessage
}) {
  const entry = useTeamCommandStore(state => state.entries[chatTarget(detail.sessionId, detail.requestId)])
  const answer = (decision: 'allow' | 'deny') => {
    const clientRequestId = useTeamCommandStore.getState().beginChat(detail.sessionId, detail.requestId, decision, teamPath)
    if (clientRequestId) sendMessage({ type: 'chat-approval', sessionId: detail.sessionId, requestId: detail.requestId, decision, clientRequestId })
  }
  const locked = !connected || commandLocked(entry)
  return <div data-testid="today-approval">
    <p className="text-sm font-medium">Approve {detail.tool}?</p>
    <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-team-bg p-2 text-xs" data-testid="today-approval-command">
      {detail.command}{detail.truncated ? '…' : ''}
    </pre>
    <div className="mt-2 flex gap-2">
      <PendingButton className="btn btn-primary text-sm" testId="today-approve" state={chatButtonState(entry, 'allow')}
        label="Approve once" pendingLabel="Approving…" doneLabel="Approved" disabled={locked} onClick={() => answer('allow')} />
      <PendingButton className="btn text-sm" testId="today-deny" state={chatButtonState(entry, 'deny')}
        label="Deny" pendingLabel="Denying…" doneLabel="Denied" disabled={locked} onClick={() => answer('deny')} />
    </div>
    <Refusal text={commandRefusal(entry)} />
  </div>
}

export function QuestionControl({ teamPath, detail, connected, sendMessage }: {
  teamPath: string
  detail: Extract<AttentionDetail, { kind: 'question' }>
  connected: boolean
  sendMessage: SendClientMessage
}) {
  const request: Extract<ChatPendingRequest, { kind: 'question' }> = { kind: 'question', requestId: detail.requestId, questions: detail.questions, at: '' }
  // The chat's own form: its answer settles through the same store, its refusal shows in the form.
  return <div data-testid="today-question">
    <ChatRequests requests={[request]} sessionId={detail.sessionId} sendMessage={sendMessage} disabled={!connected} todayTeam={teamPath} />
  </div>
}

export function DeliveryControl({ teamPath, messageId, groups, connected, sendMessage }: {
  teamPath: string
  messageId: string
  groups: string[]
  connected: boolean
  sendMessage: SendClientMessage
}) {
  const view = useMailboxControl(teamPath, messageId, 'today')
  const button = (action: 'retry' | 'discard', testId: string) => <PendingButton className="btn text-sm" testId={testId}
    state={mailboxButtonState(view, action)} label={MAILBOX_LABELS[action].label} pendingLabel={MAILBOX_LABELS[action].pending}
    doneLabel={MAILBOX_LABELS[action].done} disabled={!connected || view.locked}
    onClick={() => sendMailboxCommand(sendMessage, teamPath, messageId, action, 'today')} />
  return <div data-testid="today-delivery">
    <div className="flex gap-2">
      {button('retry', 'today-retry')}
      {button('discard', 'today-discard')}
    </div>
    <div className="mt-2"><ParkedHandOff teamPath={teamPath} messageId={messageId} groups={groups} sendMessage={sendMessage}
      disabled={!connected} rendering="today" view={view} /></div>
    <Refusal text={view.alertAction === 'hand-off' ? null : view.alert} />
  </div>
}
