// Today's inline controls that need only the item (team-workspace-redesign
// D3): the approval (TD1) and question (TD2) answer the chat request the
// item's `detail` names with the chat's own commands — the question reuses
// the chat's form — and the uncertain delivery (TD5) sends the Mailbox's
// Retry / Discard / Hand off. Each is disabled while disconnected and shows
// its refusal inline; a success needs nothing here, as the item leaves with
// the next workspace push.
import type { AttentionDetail } from '@shared/teamWorkspace'
import type { SendClientMessage, ServerMessage } from '@shared/types'
import type { ChatPendingRequest } from '@shared/chat'
import ChatRequests from '../../chat/ChatRequests'
import { useEffect, useState } from 'react'
import type { HandOffResult } from '../../../stores/teamMailboxStore'
import ParkedHandOff from '../ParkedHandOff'
import { useCommandRefusal } from './useCommandRefusal'

type Subscribe = (listener: (message: ServerMessage) => void) => () => void

export function Refusal({ text }: { text: string | null }) {
  if (!text) return null
  return <p role="alert" data-testid="today-refusal" className="mt-1 text-sm text-team-stopped">Refused: {text}</p>
}

export function ApprovalControl({ detail, connected, sendMessage, subscribe }: {
  detail: Extract<AttentionDetail, { kind: 'approval' }>
  connected: boolean
  sendMessage: SendClientMessage
  subscribe?: Subscribe
}) {
  const { refusal, arm } = useCommandRefusal(subscribe)
  const answer = (decision: 'allow' | 'deny') => {
    arm(detail.requestId)
    sendMessage({ type: 'chat-approval', sessionId: detail.sessionId, requestId: detail.requestId, decision })
  }
  return <div data-testid="today-approval">
    <p className="text-sm font-medium">Approve {detail.tool}?</p>
    <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-team-bg p-2 text-xs" data-testid="today-approval-command">
      {detail.command}{detail.truncated ? '…' : ''}
    </pre>
    <div className="mt-2 flex gap-2">
      <button type="button" className="btn btn-primary text-sm" data-testid="today-approve" disabled={!connected}
        onClick={() => answer('allow')}>Approve once</button>
      <button type="button" className="btn text-sm" data-testid="today-deny" disabled={!connected}
        onClick={() => answer('deny')}>Deny</button>
    </div>
    <Refusal text={refusal} />
  </div>
}

export function QuestionControl({ detail, connected, sendMessage, subscribe }: {
  detail: Extract<AttentionDetail, { kind: 'question' }>
  connected: boolean
  sendMessage: SendClientMessage
  subscribe?: Subscribe
}) {
  const { refusal, arm } = useCommandRefusal(subscribe)
  const request: Extract<ChatPendingRequest, { kind: 'question' }> = { kind: 'question', requestId: detail.requestId, questions: detail.questions, at: '' }
  // The chat's own form: its answer goes through the same command, armed here for the refusal.
  const send: SendClientMessage = message => {
    if (message.type === 'chat-answer') arm(detail.requestId)
    sendMessage(message)
  }
  return <div data-testid="today-question">
    <ChatRequests requests={[request]} sessionId={detail.sessionId} sendMessage={send} disabled={!connected} />
    <Refusal text={refusal} />
  </div>
}

export function DeliveryControl({ teamPath, messageId, groups, connected, sendMessage, subscribe }: {
  teamPath: string
  messageId: string
  groups: string[]
  connected: boolean
  sendMessage: SendClientMessage
  subscribe?: Subscribe
}) {
  const { refusal, arm } = useCommandRefusal(subscribe)
  // Hand off answers with its own result frame, which the form shows.
  const [handOff, setHandOff] = useState<HandOffResult | undefined>(undefined)
  useEffect(() => subscribe?.(message => {
    if (message.type === 'team-mailbox-hand-off-result' && message.messageId === messageId) setHandOff(message)
  }), [subscribe, messageId])
  const act = (type: 'team-mailbox-retry' | 'team-mailbox-discard') => {
    arm(null)
    sendMessage({ type, teamPath, messageId })
  }
  return <div data-testid="today-delivery">
    <div className="flex gap-2">
      <button type="button" className="btn text-sm" data-testid="today-retry" disabled={!connected} onClick={() => act('team-mailbox-retry')}>Retry</button>
      <button type="button" className="btn text-sm" data-testid="today-discard" disabled={!connected} onClick={() => act('team-mailbox-discard')}>Discard</button>
    </div>
    <div className="mt-2"><ParkedHandOff teamPath={teamPath} messageId={messageId} groups={groups} sendMessage={sendMessage} disabled={!connected}
      {...(handOff ? { result: handOff } : {})} /></div>
    <Refusal text={refusal} />
  </div>
}
