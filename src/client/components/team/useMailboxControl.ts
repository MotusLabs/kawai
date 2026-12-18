// One rendering's view of a mailbox message's command target
// (team-pending-feedback D1), and the click that begins a command there.
// The view comes from `teamCommandStore` alone, so it is the same whether the
// control stayed mounted or mounted after its result; the click asks the
// store's send-time guard and sends nothing when it refuses.
import type { SendClientMessage } from '@shared/types'
import { mailboxTarget, useTeamCommandStore } from '../../stores/teamCommandStore'
import {
  mailboxControlView, observedAt,
  type MailboxAction, type MailboxControlView, type MailboxEntry, type MailboxRendering,
} from '../../stores/mailboxRenderings'
import type { PendingButtonState } from './PendingButton'

export const MAILBOX_LABELS: Record<MailboxAction, { label: string; pending: string; done: string }> = {
  cancel: { label: 'Cancel', pending: 'Cancelling…', done: 'Cancelled' },
  retry: { label: 'Retry', pending: 'Retrying…', done: 'Retried' },
  discard: { label: 'Discard', pending: 'Discarding…', done: 'Discarded' },
  'hand-off': { label: 'Hand off', pending: 'Handing off…', done: 'Handed off' },
}

export function useMailboxControl(teamPath: string, messageId: string, rendering: MailboxRendering): MailboxControlView {
  const entry = useTeamCommandStore(state => state.entries[mailboxTarget(teamPath, messageId)] as MailboxEntry | undefined)
  const observed = useTeamCommandStore(state => observedAt(state.observed[teamPath]?.[rendering], messageId))
  return mailboxControlView(entry, rendering, observed)
}

/** The button state of `action` under `view`. */
export const mailboxButtonState = (view: MailboxControlView, action: MailboxAction): PendingButtonState =>
  view.pendingAction === action ? 'pending' : view.doneAction === action ? 'done' : 'idle'

const COMMAND = {
  cancel: 'team-mailbox-cancel', retry: 'team-mailbox-retry', discard: 'team-mailbox-discard',
} as const

/** Begin and send a cancel, retry or discard; nothing is sent when the store's guard refuses. */
export function sendMailboxCommand(sendMessage: SendClientMessage, teamPath: string, messageId: string,
  action: Exclude<MailboxAction, 'hand-off'>, rendering: MailboxRendering): void {
  const requestId = useTeamCommandStore.getState().beginMailbox(teamPath, messageId, action, rendering)
  if (requestId) sendMessage({ type: COMMAND[action], teamPath, messageId, requestId })
}
