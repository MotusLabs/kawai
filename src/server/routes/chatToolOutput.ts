import { Hono } from 'hono'
import type { ChatSessionManager } from '../chat/ChatSessionManager'

export function createChatToolOutputRoutes(manager: Pick<ChatSessionManager, 'getToolOutput'>) {
  const routes = new Hono()
  routes.get('/:sessionId/tool-output/:eventId', async c => {
    const { sessionId, eventId } = c.req.param()
    const output = await manager.getToolOutput(sessionId, eventId)
    if (output === null) return c.text('Tool output not found', 404, { 'Cache-Control': 'no-store' })
    const bytes = new TextEncoder().encode(output)
    return c.body(bytes, 200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Length': String(bytes.byteLength),
    })
  })
  return routes
}
