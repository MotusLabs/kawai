// connectionWaits.ts - waits a dropped socket strands, released app-wide on
// every status change away from connected, whichever view is mounted: an
// in-flight history page (chat-history-window D3; the reconnect's fresh
// attach reloads the window) and in-flight team default approval saves
// (team-approval-default D7; their result never arrives, and a Members tab
// opened after the reconnect must not find its control still waiting), and
// in-flight Set up team previews and runs (starter-team-setup D3), and
// pending Team commands (team-pending-feedback D1: `pending` turns `idle`;
// a held success stays until the reconnect's data), and the Threads
// composer's sends and Load more pages (D7a: their results never arrive),
// and the Metrics tab's keyed Refresh (team-pending-feedback D10: back to
// idle with no alert, since its result never arrives) and its waiting
// proposal and workflow commands (team-pending-feedback D1: released, not
// busy and with no refusal, keeping their command id so a resend replays).
import type { ConnectionStatus } from '../stores/sessionStore'
import { useChatStore } from '../stores/chatStore'
import { useTeamWorkspaceDataStore } from '../stores/teamWorkspaceDataStore'
import { useTeamSetupStore } from '../stores/teamSetupStore'
import { useTeamCommandStore } from '../stores/teamCommandStore'
import { useTeamMessageStore } from '../stores/teamMessageStore'
import { useMetricsStore } from '../stores/metricsStore'

export function releaseStrandedWaits(status: ConnectionStatus): void {
  if (status === 'connected') return
  useChatStore.getState().clearHistoryLoading()
  useTeamWorkspaceDataStore.getState().dropPendingApprovalSaves()
  useTeamSetupStore.getState().dropPending()
  useTeamCommandStore.getState().dropPending()
  useTeamMessageStore.getState().dropPending()
  useMetricsStore.getState().dropPendingRefresh()
  useMetricsStore.getState().dropPendingCommands()
}
