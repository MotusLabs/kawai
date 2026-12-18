// Seed a chat session's transcript with its pending requests, as the
// session's chat snapshot does in production. A chat request control sends
// only for a request its session still lists (teamCommandStore's send-time
// guard, team-pending-feedback I1), so a test that renders `ChatRequests`
// with a request list seeds the same list here.
import type { ChatPendingRequest } from '@shared/chat'
import type { ServerMessage } from '@shared/types'
import { act } from 'react-test-renderer'
import { useChatStore } from '../../stores/chatStore'

export function seedPending(sessionId: string, pendingRequests: readonly ChatPendingRequest[]): void {
  act(() => {
    useChatStore.getState().snapshot({
      type: 'chat-snapshot', sessionId, profileId: 'default', status: 'waiting', throughSequence: 0, events: [],
      pendingRequests: [...pendingRequests], commands: { status: 'unavailable', commands: [] }, activity: null,
      contextUsage: null, usage: null, workers: [], backgroundTasks: [], notifications: [], model: null,
    } as unknown as Extract<ServerMessage, { type: 'chat-snapshot' }>)
  })
}

/** Forget every seeded transcript. */
export const clearPending = (): void => { act(() => { useChatStore.setState({ sessions: {} }) }) }
