// Today's control for a task stuck in rework (team-workspace-redesign D3 TD8,
// D5): a decision note sent with Send to the task's accountable agent as
// task mail (`team-message-send`, the composer's command), Take over in chat
// (opens that agent's chat), or Let it continue — the human's acknowledgement
// of the current round count through the rework store
// (`team-workspace-rework-ack`). Refusals of either render inline; every
// control is disabled while disconnected.
import { useEffect, useRef, useState } from 'react'
import type { TeamTaskRow } from '@shared/teamWorkspace'
import type { SendClientMessage, ServerMessage } from '@shared/types'
import { useTeamReworkStore } from '../../../stores/teamReworkStore'
import { openParticipantChat } from '../../chat/openParticipant'
import { Refusal } from './TodayInlineControls'
import { newClientId } from '../../../utils/clientId'

type Subscribe = (listener: (message: ServerMessage) => void) => () => void

export default function ReworkControl({ teamPath, row, connected, sendMessage, subscribe }: {
  teamPath: string
  /** The task's row from the snapshot; null when the snapshot no longer lists it. */
  row: TeamTaskRow | null
  connected: boolean
  sendMessage: SendClientMessage
  subscribe?: Subscribe
}) {
  const [note, setNote] = useState('')
  const [sendError, setSendError] = useState<string | null>(null)
  const [sent, setSent] = useState(false)
  const request = useRef<string | null>(null)
  const ack = useTeamReworkStore(state => row ? state.acks[teamPath]?.[row.id] : undefined)
  useEffect(() => subscribe?.(message => {
    if (message.type !== 'team-message-send-result' || message.requestId !== request.current) return
    request.current = null
    if (message.error) setSendError(message.error)
    else { setSent(true); setNote('') }
  }), [subscribe])
  if (!row) return <p className="text-sm text-team-text-2">This task is no longer listed.</p>
  const agentId = row.accountable?.kind === 'session' ? row.accountable.id : null
  // The note goes to the agent side that holds the task: a session or a group, never the human.
  const holder = row.accountable
  const recipient = holder && holder.kind !== 'human' && holder.id !== null ? { kind: holder.kind, id: holder.id } : null
  const send = () => {
    if (!recipient) return
    const requestId = newClientId()
    request.current = requestId
    setSendError(null)
    setSent(false)
    sendMessage({ type: 'team-message-send', teamPath, requestId, body: note.trim(), taskId: row.id,
      to: recipient })
  }
  return <div data-testid="today-rework">
    <p className="text-sm">Sent back {row.reworkRounds ?? 0} times. Make the call: say what to change, take it over, or let it continue.</p>
    <label className="mt-2 flex flex-col gap-1 text-sm">
      <span>Decision note{recipient && holder ? ` to ${holder.label}` : ''}</span>
      <textarea className="input min-h-16 text-sm" aria-label="Decision note" data-testid="today-rework-note" value={note}
        disabled={!connected} onChange={event => setNote(event.target.value)} />
    </label>
    {!recipient && <p className="text-xs text-team-text-2">No agent holds this task, so there is no one to send the note to.</p>}
    <div className="mt-2 flex flex-wrap gap-2">
      <button type="button" className="btn btn-primary text-sm" data-testid="today-rework-send"
        disabled={!connected || !recipient || note.trim() === ''} onClick={send}>Send</button>
      <button type="button" className="btn text-sm" data-testid="today-rework-take-over" disabled={agentId === null}
        onClick={() => { if (agentId !== null) openParticipantChat(agentId) }}>Take over in chat</button>
      <button type="button" className="btn text-sm" data-testid="today-rework-continue" disabled={!connected || ack?.pending === true}
        onClick={() => useTeamReworkStore.getState().acknowledge(sendMessage, teamPath, row.id, row.reworkRounds ?? 0, note)}>Let it continue</button>
    </div>
    {sent && <p role="status" className="mt-1 text-sm text-team-done">Note sent.</p>}
    <Refusal text={sendError ?? ack?.error ?? null} />
  </div>
}
