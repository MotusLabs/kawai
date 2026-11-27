// The Mailbox's actions on one unsettled message (team-workspace-redesign D6,
// CV2): Cancel while it waits (queued, awaiting a request, parked), Hand off
// while it is parked, Retry and Discard once it is dead-lettered or uncertain
// — each the Mailbox's existing command. The Delivery view's rows and the Threads view's messages both
// render this one component, so the two never drift. Given the chat
// subscription, a refusal (a plain `error` frame to the sender) shows inline
// under the buttons; a success shows as the message's next state.
import type { TeamMessage } from '@shared/team'
import type { SendClientMessage, ServerMessage } from '@shared/types'
import type { HandOffResult } from '../../stores/teamMailboxStore'
import ParkedHandOff from './ParkedHandOff'
import { useCommandRefusal } from './today/useCommandRefusal'
import { Refusal } from './today/TodayInlineControls'

type MailboxCommand = 'team-mailbox-cancel' | 'team-mailbox-retry' | 'team-mailbox-discard'

/** The commands that apply to a message in `state`, in button order. */
export function mailboxCommandsFor(state: TeamMessage['state']): MailboxCommand[] {
  if (state === 'queued' || state === 'awaiting-request' || state === 'parked') return ['team-mailbox-cancel']
  if (state === 'dead' || state === 'uncertain') return ['team-mailbox-retry', 'team-mailbox-discard']
  return []
}

const LABEL: Record<MailboxCommand, string> = {
  'team-mailbox-cancel': 'Cancel', 'team-mailbox-retry': 'Retry', 'team-mailbox-discard': 'Discard',
}
const TEST_ID: Record<MailboxCommand, string> = {
  'team-mailbox-cancel': 'mailbox-cancel', 'team-mailbox-retry': 'mailbox-retry', 'team-mailbox-discard': 'mailbox-discard',
}

export default function MailboxActions({ teamPath, row, sendMessage, disabled, subscribe, groups, handOffResult }: {
  teamPath: string
  row: TeamMessage
  sendMessage: SendClientMessage
  disabled: boolean
  subscribe?: (listener: (message: ServerMessage) => void) => () => void
  /** Group ids offered by a parked message's Hand off. */
  groups: string[]
  /** The Mailbox's newest hand-off result for the team. */
  handOffResult?: HandOffResult | undefined
}) {
  const { refusal, arm } = useCommandRefusal(subscribe)
  const commands = mailboxCommandsFor(row.state)
  if (commands.length === 0) return null
  return <div data-testid="mailbox-actions" data-for-message={row.id}>
    {row.state === 'parked' && <ParkedHandOff teamPath={teamPath} messageId={row.id} groups={groups} sendMessage={sendMessage}
      disabled={disabled} {...(handOffResult ? { result: handOffResult } : {})} />}
    <div className="mt-2 flex gap-2">
      {commands.map(type => <button key={type} type="button" className="btn" data-testid={TEST_ID[type]} disabled={disabled}
        onClick={() => { arm(null); sendMessage({ type, teamPath, messageId: row.id }) }}>{LABEL[type]}</button>)}
    </div>
    <Refusal text={refusal} />
  </div>
}
