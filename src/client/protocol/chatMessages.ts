// One-line store dispatches for the chat-* and debug message families,
// mirroring the server's additive chat message naming.
import { useChatStore } from '../stores/chatStore'
import { useChatDebugStore } from '../stores/chatDebugStore'
import { consumeSendAnswer } from '../stores/pendingSendRecovery'
import type { ServerMessage } from '@shared/types'
import type { MessageRouterDeps } from './types'

type ChatMessage = Extract<ServerMessage, { type: `chat-${string}` }>

export function handleChatMessage(message: ChatMessage, _deps: MessageRouterDeps): void {
  const chat = useChatStore.getState()
  switch (message.type) {
    case 'chat-events': chat.apply(message.sessionId, message.events); return
    case 'chat-snapshot': chat.snapshot(message); return
    // One history page (chat-history-window D3): the store folds, dedupes,
    // and prepends it; on `stale` it re-attaches plain through the sender.
    case 'chat-history-page': chat.applyHistoryPage(message, _deps.sendClient); return
    case 'chat-commands': chat.setCommands(message); return
    case 'chat-activity': chat.setActivity(message.sessionId, message.activity); return
    case 'chat-context-usage': chat.setContextUsage(message.sessionId, message.usage); return
    case 'chat-usage': chat.setUsage(message.profileId, message.report); return
    case 'chat-workers': chat.setWorkers(message.sessionId, message.workers); return
    case 'chat-background-tasks': chat.setBackgroundTasks(message.sessionId, message.tasks); return
    // Held messages (chat-held-messages D6): the broadcast list replaces the
    // session's; a return (Stop, Edit) reaches this connection only and goes
    // back into its draft.
    case 'chat-held-messages': chat.setHeld(message.sessionId, message.held); return
    case 'chat-held-returned': chat.restoreHeld(message.sessionId, message.entries); return
    case 'chat-notifications': chat.setNotifications(message.sessionId, message.notifications); return
    case 'chat-worker-transcript': chat.setWorkerBody(message); return
    case 'chat-task-output': chat.setTaskOutput(message); return
    case 'chat-model': chat.setModel(message.sessionId, message.model); return
    case 'chat-debug-frames': useChatDebugStore.getState().apply(message); return
    // The sender-only acceptance answer (plan-workspace §6.3, B1): settles
    // the pending contextual send at the connection consumer, never in a
    // mounted surface.
    case 'chat-send-result': consumeSendAnswer(message); return
    // The correlated answer of a keyed chat request command
    // (team-pending-feedback D4). Accepted and ignored here until the client
    // settles its controls from it; it never reaches the error banner.
    case 'chat-request-result': return
  }
}
