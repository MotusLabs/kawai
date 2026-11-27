// Conversations (team-workspace-redesign D6): one area for the team's mail
// with two sub-views — Threads (the Messages view: list, search, composer,
// thread view) and Delivery (the Mailbox's sections, routing state, and
// Reload routing rules). Threads shows each message's delivery state in
// words and, on an unsettled message, the Mailbox's own actions
// (`MailboxActions`, the component the Delivery rows render), so a held or
// dead-lettered message is retried, handed off, or discarded where it is read. Its
// **Delivery issues** filter keeps the loaded threads holding a held,
// dead-lettered, or uncertain message, and is kept with the team's view
// state. Both stores stay as they are; the URL names the sub-view and the
// selected thread.
import { useCallback, useEffect, useMemo } from 'react'
import type { TeamMessage } from '@shared/team'
import type { LiveParticipant } from '@shared/participants'
import type { SendClientMessage, ServerMessage } from '@shared/types'
import { useTeamMessageStore } from '../../stores/teamMessageStore'
import { useTeamMailboxStore } from '../../stores/teamMailboxStore'
import { useTeamWorkspaceStore } from '../../stores/teamWorkspaceStore'
import type { ConversationSubView, TeamLocation } from '../../utils/teamLocation'
import { openParticipantChat } from '../chat/openParticipant'
import MailboxActions from './MailboxActions'
import TeamMailboxView from './TeamMailboxView'
import TeamMessagesView from './TeamMessagesView'
import { hasDeliveryIssue } from './deliveryState'

export default function ConversationsView({ teamKey, sub, selectedId, sendMessage, subscribe, connected, connectionEpoch, sessions, groups, navigate }: {
  teamKey: string
  sub: ConversationSubView
  /** The thread the URL names (Threads only). */
  selectedId: string | undefined
  sendMessage: SendClientMessage
  subscribe?: (listener: (message: ServerMessage) => void) => () => void
  connected: boolean
  connectionEpoch: number
  sessions: ReadonlyArray<LiveParticipant>
  groups: ReadonlyArray<{ id: string; label: string }>
  navigate: (location: TeamLocation) => void
}) {
  const threadsOpen = sub === 'threads'
  const messages = useTeamMessageStore(state => state.views[teamKey])
  useEffect(() => {
    if (!threadsOpen) return
    useTeamMessageStore.getState().open(teamKey)
  }, [threadsOpen, teamKey])
  useEffect(() => {
    if (!threadsOpen) return
    // URL → store: a reloaded or linked location selects its thread.
    const store = useTeamMessageStore.getState()
    if ((selectedId ?? null) !== store.views[teamKey]?.selectedThreadId) store.select(teamKey, selectedId ?? null)
  }, [threadsOpen, teamKey, selectedId])
  // Delivery: the Mailbox's snapshot subscription, mirroring the chat host.
  const deliveryOpen = sub === 'delivery'
  const mailbox = useTeamMailboxStore(state => state.views[teamKey])
  useEffect(() => {
    if (!connected || !deliveryOpen) return
    useTeamMailboxStore.getState().open(teamKey)
    sendMessage({ type: 'team-mailbox-open', teamPath: teamKey })
    return () => sendMessage({ type: 'team-mailbox-close', teamPath: teamKey })
  }, [teamKey, connected, connectionEpoch, deliveryOpen, sendMessage])

  const issuesOnly = useTeamWorkspaceStore(state => state.views[teamKey]?.tabs.messages.filters.deliveryIssues === true)
  const handOffResult = useTeamMailboxStore(state => state.views[teamKey]?.handOffResult)
  const groupIds = useMemo(() => groups.map(group => group.id), [groups])
  const renderActions = useCallback((row: TeamMessage) => <MailboxActions teamPath={teamKey} row={row} sendMessage={sendMessage}
    disabled={!connected} {...(subscribe ? { subscribe } : {})} groups={groupIds} handOffResult={handOffResult} />,
  [teamKey, sendMessage, connected, subscribe, groupIds, handOffResult])

  return <div className="flex min-h-0 flex-1 flex-col" data-testid="conversations">
    <nav aria-label="Conversations views" className="flex gap-1 px-3 pt-2" data-testid="conversations-subviews">
      {(['threads', 'delivery'] as const).map(next => <button key={next} type="button" aria-pressed={sub === next}
        data-testid={`conversations-sub-${next}`} className={`btn text-sm ${sub === next ? 'btn-primary' : ''}`}
        onClick={() => navigate({ teamKey, tab: 'conversations', sub: next })}>{next === 'threads' ? 'Threads' : 'Delivery'}</button>)}
    </nav>
    {threadsOpen && messages && <TeamMessagesView
      teamPath={teamKey} view={messages} sendMessage={sendMessage} connected={connected}
      connectionEpoch={connectionEpoch} sessions={sessions} groups={groups}
      onOpenSession={openParticipantChat} renderActions={renderActions}
      {...(issuesOnly ? { threadFilter: hasDeliveryIssue } : {})}
      toolbar={<button type="button" className="btn" data-testid="messages-delivery-issues" aria-pressed={issuesOnly}
        onClick={() => useTeamWorkspaceStore.getState().setFilters(teamKey, 'messages', { deliveryIssues: issuesOnly ? undefined : true })}>
        Delivery issues
      </button>}
      onThreadSelected={threadId => navigate(threadId
        ? { teamKey, tab: 'conversations', sub: 'threads', id: threadId }
        : { teamKey, tab: 'conversations', sub: 'threads' })}
    />}
    {deliveryOpen && mailbox && <TeamMailboxView
      teamPath={teamKey} view={mailbox} sendMessage={sendMessage} connected={connected}
      groups={groups.map(group => group.id)} sessions={sessions} onOpenSession={openParticipantChat}
      {...(subscribe ? { subscribe } : {})}
    />}
  </div>
}
