// The Mailbox's actions on one unsettled message (team-workspace-redesign D6,
// CV2): Cancel while it waits (queued, awaiting a request, parked), Hand off
// while it is parked, Retry and Discard once it is dead-lettered or uncertain
// — each the Mailbox's existing command. The Delivery view's rows and the
// Threads view's list and thread detail all render this one component, each
// naming its rendering, so the three never drift. Each command carries a
// request id and settles on its correlated result through `teamCommandStore`
// (team-pending-feedback D1): pending, a held success, and a refusal shown
// inline under the buttons follow the store's mailbox rule for this rendering.
import type { MessageState, TeamMessage } from '@shared/team'
import type { SendClientMessage } from '@shared/types'
import type { MailboxRendering } from '../../stores/mailboxRenderings'
import ParkedHandOff from './ParkedHandOff'
import PendingButton, { Refusal } from './PendingButton'
import { MAILBOX_LABELS, mailboxButtonState, sendMailboxCommand, useMailboxControl } from './useMailboxControl'

type MailboxCommand = 'team-mailbox-cancel' | 'team-mailbox-retry' | 'team-mailbox-discard'

/** The commands that apply to a message in `state`, in button order. */
export function mailboxCommandsFor(state: MessageState): MailboxCommand[] {
  if (state === 'queued' || state === 'awaiting-request' || state === 'parked') return ['team-mailbox-cancel']
  if (state === 'dead' || state === 'uncertain') return ['team-mailbox-retry', 'team-mailbox-discard']
  return []
}

const ACTION = { 'team-mailbox-cancel': 'cancel', 'team-mailbox-retry': 'retry', 'team-mailbox-discard': 'discard' } as const
const TEST_ID: Record<MailboxCommand, string> = {
  'team-mailbox-cancel': 'mailbox-cancel', 'team-mailbox-retry': 'mailbox-retry', 'team-mailbox-discard': 'mailbox-discard',
}

export default function MailboxActions({ teamPath, row, sendMessage, disabled, groups, rendering }: {
  teamPath: string
  row: TeamMessage
  sendMessage: SendClientMessage
  disabled: boolean
  /** Group ids offered by a parked message's Hand off. */
  groups: string[]
  /** Which rendering of the message this is (D1 "Renderings and their data"). */
  rendering: MailboxRendering
}) {
  const view = useMailboxControl(teamPath, row.id, rendering)
  const commands = mailboxCommandsFor(row.state)
  if (commands.length === 0) return null
  return <div data-testid="mailbox-actions" data-for-message={row.id}>
    {row.state === 'parked' && <ParkedHandOff teamPath={teamPath} messageId={row.id} groups={groups} sendMessage={sendMessage}
      disabled={disabled} rendering={rendering} view={view} />}
    <div className="mt-2 flex gap-2">
      {commands.map(type => {
        const action = ACTION[type]
        return <PendingButton key={type} testId={TEST_ID[type]} state={mailboxButtonState(view, action)}
          label={MAILBOX_LABELS[action].label} pendingLabel={MAILBOX_LABELS[action].pending} doneLabel={MAILBOX_LABELS[action].done}
          disabled={disabled || view.locked} onClick={() => sendMailboxCommand(sendMessage, teamPath, row.id, action, rendering)} />
      })}
    </div>
    <Refusal text={view.alertAction === 'hand-off' ? null : view.alert} />
  </div>
}
