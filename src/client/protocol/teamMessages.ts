// Store dispatches and notifications for the team mailbox/task message family
// the Messages read model (team-message-threads 5.2), and the Plans view
// (durable-plans D12): one paged list, its
// thread replies, and the human composer's send result. The view is
// host-agnostic and drives the wire itself; this is the host that feeds its
// store. A reply for a team key whose views moved (a rekey) is routed to
// the new key, so an in-flight result still settles its action.
// Correlated mailbox results and team message send results settle
// `teamCommandStore` here, before any other consumer, and every frame a mailbox rendering applies stamps that
// rendering's observation (team-pending-feedback D1): Delivery's snapshot,
// the Threads list's page and pushes (only the rows they actually changed),
// the selected thread's replacement, and Today's accepted full workspace frame.
import { useTeamMailboxStore } from '../stores/teamMailboxStore'
import { useTeamMessageStore } from '../stores/teamMessageStore'
import { useTeamTaskStore } from '../stores/teamTaskStore'
import { useTeamPlanStore } from '../stores/teamPlanStore'
import { useTeamAuditStore } from '../stores/teamAuditStore'
import { handlePlanWorkspaceMessage } from './planWorkspaceMessages'
import { notifyDeliveredToHuman, notifyMailboxDeadLetter } from '../utils/teamMailboxNotification'
import { handleTeamApprovalDefaultResult, handleTeamWorkspaceMessage, handleTeamSetupMessage } from './teamWorkspaceMessages'
import { routedTeamPath } from '../utils/teamKeyAliases'
import { useTeamReworkStore } from '../stores/teamReworkStore'
import { useTeamWorkspaceDataStore } from '../stores/teamWorkspaceDataStore'
import { useTeamCommandStore } from '../stores/teamCommandStore'
import type { ServerMessage } from '@shared/types'
import type { MessageRouterDeps } from './types'

type TeamMessage = Extract<ServerMessage, { type: `team-${string}` }>

const routed = <M extends { teamPath: string }>(message: M, views: Record<string, unknown>): M => {
  const teamPath = routedTeamPath(message.teamPath, views)
  return teamPath === message.teamPath ? message : { ...message, teamPath }
}

export function handleTeamMessage(message: TeamMessage, _deps: MessageRouterDeps): void {
  const mailbox = useTeamMailboxStore.getState()
  const messages = useTeamMessageStore.getState()
  const tasks = useTeamTaskStore.getState()
  const plans = useTeamPlanStore.getState()
  const audits = useTeamAuditStore.getState()
  switch (message.type) {
    case 'team-mailbox-snapshot': {
      const snapshot = routed(message, mailbox.views)
      mailbox.apply(snapshot)
      if (useTeamMailboxStore.getState().views[snapshot.teamPath] !== mailbox.views[snapshot.teamPath]) {
        useTeamCommandStore.getState().observe('delivery', snapshot.teamPath, { replaced: true })
      }
      return
    }
    case 'team-mailbox-rules-result': mailbox.applyRulesResult(routed(message, mailbox.views)); return
    case 'team-mailbox-hand-off-result': {
      if (message.requestId) useTeamCommandStore.getState().settle(message.ok
        ? { requestId: message.requestId, ok: true } : { requestId: message.requestId, ok: false, error: message.error })
      mailbox.applyHandOffResult(routed(message, mailbox.views))
      return
    }
    // The correlated answer of a keyed cancel, retry or discard (D2).
    case 'team-mailbox-result':
      useTeamCommandStore.getState().settle(message.ok
        ? { requestId: message.requestId, ok: true } : { requestId: message.requestId, ok: false, error: message.error })
      return
    case 'team-mailbox-dead-letter': notifyMailboxDeadLetter(message); return
    case 'team-mailbox-delivered-to-human': notifyDeliveredToHuman(message); return
    case 'team-tasks-snapshot': tasks.applySnapshot(routed(message, tasks.views)); return
    case 'team-task-detail': tasks.applyDetail(routed(message, tasks.views)); return
    case 'team-task-result': tasks.applyResult(routed(message, tasks.views)); return
    case 'team-task-preview-result': tasks.applyPreviewResult(routed(message, tasks.views)); return
    case 'team-task-targets-result': tasks.applyTargetsResult(routed(message, tasks.views)); return
    case 'team-task-capacity-result': tasks.applyCapacityResult(routed(message, tasks.views)); return
    // The open reply (sent on every open and reconnect) is authoritative: a
    // rework save or ack still waiting from before it can no longer be answered
    // on that subscription, so its wait is released (D5; the reconnect path
    // never delivers the old command's result).
    case 'team-workspace-snapshot':
      if (handleTeamWorkspaceMessage(message)) {
        const teamPath = routed(message, useTeamWorkspaceDataStore.getState().views).teamPath
        useTeamReworkStore.getState().dropPending(teamPath)
        observeToday(teamPath)
      }
      return
    case 'team-workspace':
      if (handleTeamWorkspaceMessage(message)) observeToday(routed(message, useTeamWorkspaceDataStore.getState().views).teamPath)
      return
    // Attention-only: Today's delivery item reads the full snapshot, so this observes nothing.
    case 'team-workspace-attention': handleTeamWorkspaceMessage(message); return
    case 'team-workspace-approval-default-result': handleTeamApprovalDefaultResult(message); return
    // The rework alert's answers (team-workspace-redesign D5), keyed like the snapshot.
    case 'team-workspace-rework-threshold-result':
      useTeamReworkStore.getState().applyThresholdResult(routed(message, useTeamWorkspaceDataStore.getState().views)); return
    case 'team-workspace-rework-ack-result':
      useTeamReworkStore.getState().applyAckResult(routed(message, useTeamWorkspaceDataStore.getState().views)); return
    case 'team-workspace-setup-preview-result':
    case 'team-workspace-setup-result': handleTeamSetupMessage(message); return
    case 'team-messages-snapshot': {
      const snapshot = routed(message, messages.views)
      const before = messages.views[snapshot.teamPath]
      messages.applySnapshot(snapshot)
      const after = useTeamMessageStore.getState().views[snapshot.teamPath]
      if (!before || after === before) return
      // A cursor page appends only rows not already loaded; those are the rows it observed.
      useTeamCommandStore.getState().observe('threads-list', snapshot.teamPath, before.loadingMore
        ? { ids: snapshot.messages.filter(row => !before.messages.some(known => known.id === row.id)).map(row => row.id) }
        : { replaced: true })
      return
    }
    case 'team-messages': {
      const push = routed(message, messages.views)
      const before = messages.views[push.teamPath]
      messages.applyPush(push)
      const after = useTeamMessageStore.getState().views[push.teamPath]
      if (!before || !after || after === before) return
      // Rows the push left out of the list both before and after are untouched.
      const ids = push.messages.map(row => row.id).filter(id => before.messages.some(row => row.id === id) || after.messages.some(row => row.id === id))
      if (ids.length > 0) useTeamCommandStore.getState().observe('threads-list', push.teamPath, { ids })
      return
    }
    case 'team-thread': {
      const thread = routed(message, messages.views)
      const before = messages.views[thread.teamPath]
      messages.applyThread(thread)
      if (before && useTeamMessageStore.getState().views[thread.teamPath] !== before) {
        useTeamCommandStore.getState().observe('threads-detail', thread.teamPath, { replaced: true })
      }
      return
    }
    // Two senders share this result: ReworkControl's `rework:` entry settles
    // first, by request id, then the composer, which ignores ids it did not mint (D7a).
    case 'team-message-send-result':
      useTeamCommandStore.getState().settle(message.error === undefined
        ? { requestId: message.requestId, ok: true } : { requestId: message.requestId, ok: false, error: message.error })
      messages.applyResult(routed(message, messages.views))
      return
    // Durable plans (durable-plans D12).
    case 'team-plans-snapshot': plans.applySnapshot(routed(message, plans.views)); return
    case 'team-plan-detail': plans.applyDetail(routed(message, plans.views)); return
    case 'team-plan-result': plans.applyResult(routed(message, plans.views)); return
    // The plan workspace (plan-workspace §5).
    case 'team-plan-workspace-snapshot':
    case 'team-plan-workspace-checklist':
    case 'team-plan-workspace-document':
    case 'team-plan-workspace-artifacts':
    case 'team-plan-workspace-bindings':
    case 'team-plan-workspace-result': handlePlanWorkspaceMessage(message); return
    // The Audit tab (execution-safety-recovery D9).
    case 'team-audit-page': audits.applyPage(routed(message, audits.views)); return
    case 'team-audit-changed': audits.applyChanged(routed(message, audits.views)); return
    case 'team-audit-result': audits.applyResult(routed(message, audits.views)); return
  }
}

/** Today's rendering applied an accepted full workspace frame. */
function observeToday(teamPath: string): void {
  const commands = useTeamCommandStore.getState()
  commands.observe('today', teamPath, { replaced: true })
  commands.retireToday()
}
