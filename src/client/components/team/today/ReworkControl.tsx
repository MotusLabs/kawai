// Today's control for a task stuck in rework (team-workspace-redesign D3 TD8,
// D5): a decision note sent with Send to the task's accountable agent as
// task mail (`team-message-send`, the composer's command), Take over in chat
// (opens that agent's chat), or Let it continue — the human's acknowledgement
// of the current round count through the rework store
// (`team-workspace-rework-ack`). Refusals of either render inline; every
// control is disabled while disconnected.
// Send is a `teamCommandStore` command under `rework:<teamPath>:<taskId>`
// (team-pending-feedback D1, D5): the store mints the request id, and the
// replay key `commandId` while the note is unchanged, and the protocol
// router settles it, so a Send collapsed while pending still settles. It
// reads "Sending…" while any of its requests is pending (two only after a
// team key move merged two keys' Sends), then the shown outcome: a refusal,
// else "Note sent."; typing a new note retires the sent requests. Let it
// continue reads "Continuing…" while its acknowledgement waits (D8).
import { useEffect, useState } from 'react'
import type { TeamTaskRow } from '@shared/teamWorkspace'
import type { SendClientMessage } from '@shared/types'
import { useTeamReworkStore } from '../../../stores/teamReworkStore'
import { useTeamCommandStore } from '../../../stores/teamCommandStore'
import { reworkTarget, reworkView, type ReworkCommandEntry } from '../../../stores/reworkCommand'
import { openParticipantChat } from '../../chat/openParticipant'
import PendingButton, { Refusal } from '../PendingButton'

export default function ReworkControl({ teamPath, row, connected, sendMessage }: {
  teamPath: string
  /** The task's row from the snapshot; null when the snapshot no longer lists it. */
  row: TeamTaskRow | null
  connected: boolean
  sendMessage: SendClientMessage
}) {
  const [note, setNote] = useState('')
  const ack = useTeamReworkStore(state => row ? state.acks[teamPath]?.[row.id] : undefined)
  const entry = useTeamCommandStore(state => row ? state.entries[reworkTarget(teamPath, row.id)] as ReworkCommandEntry | undefined : undefined)
  const view = reworkView(entry)
  const sendState = view?.state ?? 'idle'
  // A sent note clears; the entry keeps reading "Note sent." until a new note is typed.
  useEffect(() => { if (sendState === 'done') setNote('') }, [sendState, view?.requestId])
  if (!row) return <p className="text-sm text-team-text-2">This task is no longer listed.</p>
  const agentId = row.accountable?.kind === 'session' ? row.accountable.id : null
  // The note goes to the agent side that holds the task: a session or a group, never the human.
  const holder = row.accountable
  const recipient = holder && holder.kind !== 'human' && holder.id !== null ? { kind: holder.kind, id: holder.id } : null
  const send = () => {
    if (!recipient || note.trim() === '') return
    const payload = { to: recipient, body: note.trim(), taskId: row.id }
    const ids = useTeamCommandStore.getState().beginRework(teamPath, payload)
    if (!ids) return
    sendMessage({ type: 'team-message-send', teamPath, requestId: ids.requestId, commandId: ids.commandId,
      body: payload.body, taskId: row.id, to: recipient })
  }
  const edit = (value: string) => {
    setNote(value)
    if (value.trim() !== '') useTeamCommandStore.getState().retireReworkDone(teamPath, row.id)
  }
  return <div data-testid="today-rework">
    <p className="text-sm">Sent back {row.reworkRounds ?? 0} times. Make the call: say what to change, take it over, or let it continue.</p>
    <label className="mt-2 flex flex-col gap-1 text-sm">
      <span>Decision note{recipient && holder ? ` to ${holder.label}` : ''}</span>
      <textarea className="input min-h-16 text-sm" aria-label="Decision note" data-testid="today-rework-note" value={note}
        disabled={!connected} onChange={event => edit(event.target.value)} />
    </label>
    {!recipient && <p className="text-xs text-team-text-2">No agent holds this task, so there is no one to send the note to.</p>}
    <div className="mt-2 flex flex-wrap gap-2">
      <PendingButton state={sendState} label="Send" pendingLabel="Sending…" doneLabel="Note sent." className="btn btn-primary text-sm"
        testId="today-rework-send" disabled={!connected || !recipient || note.trim() === ''} onClick={send} />
      <button type="button" className="btn text-sm" data-testid="today-rework-take-over" disabled={agentId === null}
        onClick={() => { if (agentId !== null) openParticipantChat(agentId) }}>Take over in chat</button>
      <PendingButton className="btn text-sm" testId="today-rework-continue" disabled={!connected}
        state={ack?.pending === true ? 'pending' : 'idle'} label="Let it continue" pendingLabel="Continuing…"
        onClick={() => useTeamReworkStore.getState().acknowledge(sendMessage, teamPath, row.id, row.reworkRounds ?? 0, note)} />
    </div>
    <Refusal text={(view?.state === 'refused' ? view.error : null) ?? ack?.error ?? null} />
  </div>
}
