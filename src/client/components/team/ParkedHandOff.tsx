// Hand off a parked message (profile routing): forward it, with a handoff
// package, to a group or session the human chooses, whatever the rule
// decided; the parked agent's resume is cancelled server-side. The button
// shares the message's `teamCommandStore` target with Cancel, Retry and
// Discard (team-pending-feedback D3): it carries a request id, is pending
// until its correlated result, and the message's sticky per-message result
// shows "Handed off"; with no stored success, a correlated refusal shows by
// D1's rule and an uncorrelated one from the sticky result.
import { useState } from 'react'
import type { SendClientMessage } from '@shared/types'
import { useTeamMailboxStore } from '../../stores/teamMailboxStore'
import { useTeamCommandStore } from '../../stores/teamCommandStore'
import type { MailboxControlView, MailboxRendering } from '../../stores/mailboxRenderings'
import PendingButton from './PendingButton'
import { MAILBOX_LABELS, mailboxButtonState } from './useMailboxControl'

export default function ParkedHandOff({ teamPath, messageId, groups, sendMessage, disabled, rendering, view }: {
  teamPath: string
  messageId: string
  /** Group ids of the team, offered as suggestions. */
  groups: string[]
  sendMessage: SendClientMessage
  disabled: boolean
  rendering: MailboxRendering
  /** The message's command view in this rendering. */
  view: MailboxControlView
}) {
  const [kind, setKind] = useState<'group' | 'session'>('group')
  const [target, setTarget] = useState('')
  const result = useTeamMailboxStore(state => state.handOffResults[teamPath]?.[messageId])
  // A stored success for M wins over any later refusal (D3, row H3). Otherwise a
  // correlated refusal follows D1's visibility rule (the command view: cleared once
  // this rendering observes M changed, hidden under a held success, gone at the next
  // click); an uncorrelated one (an older sender) shows from the sticky result as before.
  const failure = result?.ok ? null : view.alertAction === 'hand-off' ? view.alert
    : result && !result.ok && result.requestId === undefined ? result.error : null
  const listId = `handoff-groups-${messageId}`
  const send = () => {
    const requestId = useTeamCommandStore.getState().beginMailbox(teamPath, messageId, 'hand-off', rendering)
    if (requestId) sendMessage({ type: 'team-mailbox-hand-off', teamPath, messageId, requestId, target: { kind, id: target.trim() } })
  }
  // `.input` is full width: the kind picker takes its own line, the target
  // and the button share the next one.
  return <div className="mt-2 flex flex-col gap-1" data-testid="parked-hand-off">
    <select aria-label="Hand off to" className="input" value={kind} disabled={disabled}
      onChange={event => setKind(event.target.value === 'session' ? 'session' : 'group')}>
      <option value="group">Group</option>
      <option value="session">Session</option>
    </select>
    <div className="flex gap-2">
      <input aria-label="Hand off target" className="input min-w-0 flex-1" value={target} disabled={disabled}
        placeholder={kind === 'group' ? 'group id' : 'session id'} list={kind === 'group' ? listId : undefined}
        onChange={event => setTarget(event.target.value)} />
      <datalist id={listId}>{groups.map(id => <option key={id} value={id} />)}</datalist>
      <PendingButton className="btn shrink-0" testId="hand-off" state={mailboxButtonState(view, 'hand-off')}
        label={MAILBOX_LABELS['hand-off'].label} pendingLabel={MAILBOX_LABELS['hand-off'].pending} doneLabel={MAILBOX_LABELS['hand-off'].done}
        disabled={disabled || view.locked || target.trim() === ''} onClick={send} />
    </div>
    {result?.ok && <p role="status" className="text-chat-meta text-secondary" data-testid="hand-off-done">Handed off</p>}
    {failure && <p role="alert" className="text-chat-meta text-red-400">{failure}</p>}
  </div>
}
