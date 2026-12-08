// GET /api/chat/sessions/:sessionId/tool-output/:eventId (bounded-chat-snapshot
// D3): the full stored payload behind a delivered preview, read-only and
// scoped to the path's session. A result is served as text, a call's input as
// its JSON serialization; any other id is 404, never an empty success.
import { Hono } from 'hono'
import type { ChatSessionManager } from '../chat/ChatSessionManager'

const CONTENT_TYPES = { text: 'text/plain; charset=utf-8', json: 'application/json; charset=utf-8' } as const

export function createChatToolOutputRoutes(manager: Pick<ChatSessionManager, 'getToolOutput'>) {
  const routes = new Hono()
  routes.get('/:sessionId/tool-output/:eventId', async c => {
    const { sessionId, eventId } = c.req.param()
    const document = await manager.getToolOutput(sessionId, eventId)
    if (document === null) return c.text('Tool output not found', 404, { 'Cache-Control': 'no-store' })
    // A lone surrogate in result text encodes as U+FFFD, matching totalBytes.
    const bytes = new TextEncoder().encode(document.body)
    return c.body(bytes, 200, {
      'Content-Type': CONTENT_TYPES[document.kind],
      'Cache-Control': 'no-store',
      'Content-Length': String(bytes.byteLength),
    })
  })
  return routes
}
