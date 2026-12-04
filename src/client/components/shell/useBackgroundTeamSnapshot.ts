// The Team marker's subscription in Sessions mode (team-workspace-redesign
// D1): the mode switch's Team count reads the last team's workspace snapshot,
// so while Sessions is shown App keeps that one team subscribed — the same
// `team-workspace-open` the Team page sends, opened on connect and every
// reconnect. In Team mode the area router owns the subscription instead, so
// the two never overlap. A key the server would refuse (no discovered
// repository or chat names it) opens nothing.
import { useEffect, useMemo } from 'react'
import type { SendClientMessage } from '@shared/types'
import { useSessionStore } from '../../stores/sessionStore'
import { useTeamWorkspaceDataStore } from '../../stores/teamWorkspaceDataStore'
import { useWorkspaceStore } from '../../stores/workspaceStore'
import { knownTeamKeys } from '../../utils/teamKey'

export function useBackgroundTeamSnapshot(teamKey: string | null, input: {
  sendMessage: SendClientMessage
  connected: boolean
  connectionEpoch: number
}): void {
  const { sendMessage, connected, connectionEpoch } = input
  const liveRows = useSessionStore(state => state.sessions)
  const repositories = useWorkspaceStore(state => state.snapshot?.repositories)
  const known = useMemo(() => teamKey !== null && knownTeamKeys(repositories, liveRows).has(teamKey),
    [teamKey, repositories, liveRows])
  useEffect(() => {
    if (!connected || !known || teamKey === null) return
    useTeamWorkspaceDataStore.getState().open(teamKey)
    sendMessage({ type: 'team-workspace-open', teamPath: teamKey })
    return () => sendMessage({ type: 'team-workspace-close', teamPath: teamKey })
  }, [teamKey, known, connected, connectionEpoch, sendMessage])
}
