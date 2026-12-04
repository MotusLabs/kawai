// What Today's inline control needs from an approval or question item
// (team-workspace-redesign D3, AD1–AD2): the request ids, and the approval's
// command redacted the way outbound records are (no secret reaches a view)
// and cut, or the question set as the chat shows it. Pure; `workspaceRead`'s
// request source attaches it to each item.
import type { ChatPendingRequest } from '../../shared/chat'
import type { AttentionDetail } from '../../shared/teamWorkspace'
import { redactForStore } from '../outbound/redact'

/** Approval commands shown on Today are cut to this many characters. */
export const DETAIL_COMMAND_MAX = 2000

export function requestDetail(sessionId: string, request: ChatPendingRequest): AttentionDetail {
  if (request.kind === 'question') return { kind: 'question', sessionId, requestId: request.requestId, questions: request.questions }
  const input = request.input as Record<string, unknown> | undefined
  const raw = typeof input?.command === 'string' ? input.command : JSON.stringify(input ?? {})
  const { text, truncated } = redactForStore(raw, DETAIL_COMMAND_MAX)
  return { kind: 'approval', sessionId, requestId: request.requestId, tool: request.tool, command: text, truncated }
}
