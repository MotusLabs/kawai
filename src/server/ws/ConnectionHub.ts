// WebSocket connection hub: the set of open sockets plus the broadcast/send
// primitives every server module uses to reach clients, the registry ->
// broadcast wiring, and the connection-id/fire-and-forget helpers. `send`
// routes terminal output through the per-connection coalescer and drains it
// before any other message, so ordering holds across both paths; `broadcast`
// drains every socket's pending output first for the same reason.
import type { ServerWebSocket } from 'bun'
import { logger } from '../logger'
import type { ServerMessage } from '../../shared/types'
import type { SessionRegistry } from '../SessionRegistry'
import type { WSData } from './wsTypes'
import { compressFor, type WsDeflateMode } from './compression'

export const WS_BACKPRESSURE_LIMIT = 16 * 1024 * 1024

export class ConnectionHub {
  /** Registered sockets. A rejected send stops delivery before close cleanup. */
  readonly sockets = new Set<ServerWebSocket<WSData>>()
  private readonly lastBuffered = new WeakMap<ServerWebSocket<WSData>, number>()
  // A number records a rejection awaiting close. Null means close ran.
  private readonly closeState = new WeakMap<ServerWebSocket<WSData>, number | null>()

  readonly backpressureLimit: number
  readonly wsDeflate: WsDeflateMode

  constructor({ backpressureLimit = WS_BACKPRESSURE_LIMIT, wsDeflate = 'large' }: {
    backpressureLimit?: number
    wsDeflate?: WsDeflateMode
  } = {}) {
    this.backpressureLimit = backpressureLimit
    this.wsDeflate = wsDeflate
  }

  canSend(ws: ServerWebSocket<WSData>): boolean {
    return !this.closeState.has(ws)
  }

  sendFrame(ws: ServerWebSocket<WSData>, type: ServerMessage['type'], payload: string, encodedLength = () => Buffer.byteLength(payload)): void {
    if (!this.canSend(ws)) return
    const lastBuffered = this.lastBuffered.get(ws)
    let bytes: number | undefined
    const length = () => bytes ??= encodedLength()
    const compress = compressFor(this.wsDeflate, type, length)
    const status = ws.send(payload, compress)
    if (status === -1) {
      // Bun accepted the frame. This sample can be lost on the next send if
      // Bun closes the socket before returning its rejection status.
      const bufferedAmount = ws.getBufferedAmount()
      this.lastBuffered.set(ws, bufferedAmount)
      if (bufferedAmount > this.backpressureLimit) {
        logger.warn('ws_backpressure_limit', {
          connectionId: ws.data.connectionId, type, bytes: length(), bufferedAmount, compress,
        })
      }
    } else if (status === 0) {
      const bufferedAmount = lastBuffered ?? ws.getBufferedAmount()
      const nativeClosed = this.closeState.has(ws)
      this.closeState.set(ws, bufferedAmount)
      logger.warn('ws_send_dropped', {
        connectionId: ws.data.connectionId, type, bytes: length(), bufferedAmount, compress,
      })
      if (nativeClosed) this.closed(ws)
      else ws.terminate()
    }
  }

  closed(ws: ServerWebSocket<WSData>): void {
    this.sockets.delete(ws)
    this.lastBuffered.delete(ws)
    const bufferedAmount = this.closeState.get(ws)
    this.closeState.set(ws, null)
    if (typeof bufferedAmount === 'number') {
      logger.warn('ws_backpressure_close', { connectionId: ws.data.connectionId, bufferedAmount })
    }
  }

  readonly broadcast = (message: ServerMessage): void => {
    const payload = JSON.stringify(message)
    let bytes: number | undefined
    const length = () => bytes ??= Buffer.byteLength(payload)
    for (const socket of this.sockets) {
      // Drain pending terminal output first so a broadcast cannot overtake
      // output already queued for that connection.
      socket.data.outputCoalescer?.flush()
      this.sendFrame(socket, message.type, payload, length)
    }
  }

  readonly send = (ws: ServerWebSocket<WSData>, message: ServerMessage): void => {
    if (!this.canSend(ws)) return
    const coalescer = ws.data.outputCoalescer
    if (coalescer && message.type === 'terminal-output') {
      // Coalesced per connection: one frame per event-loop turn, with every
      // non-output message draining pending output first.
      coalescer.enqueue(message.sessionId, message.data)
      return
    }
    coalescer?.flush()
    this.sendFrame(ws, message.type, JSON.stringify(message))
  }

  /** Only the initial unavailable-snapshot comparison is deferred. */
  publishWorkspaceSnapshot(snapshot: import('../../shared/types').WorkspaceSnapshot, digest: string): void {
    for (const socket of this.sockets) {
      const deferred = socket.data.pendingWorkspaceDigest
      delete socket.data.pendingWorkspaceDigest
      if (deferred !== undefined && deferred === digest) continue
      this.send(socket, { type: 'workspace-snapshot', snapshot, digest })
    }
  }

  /** Keep early connections current after the initial asynchronous boot restore. */
  async afterChatRestoration(registry: SessionRegistry, manager: { whenRestored(): Promise<void> }): Promise<void> {
    await manager.whenRestored()
    this.broadcast({ type: 'archive-summary', archivedCount: registry.archivedChatCount() })
  }

  /** Forward registry change events to every connected client. */
  wireRegistry(registry: SessionRegistry): void {
    registry.on('session-update', (session) => {
      this.broadcast({ type: 'session-update', session })
    })

    registry.on('chat-session-archived', (payload) => {
      this.broadcast({ type: 'chat-session-archived', ...payload })
    })
    registry.on('archive-summary', (payload) => {
      this.broadcast({ type: 'archive-summary', ...payload })
    })

    registry.on('sessions', (sessions) => {
      this.broadcast({ type: 'sessions', sessions })
    })

    registry.on('session-removed', (sessionId) => {
      this.broadcast({ type: 'session-removed', sessionId })
    })

    registry.on('agent-sessions', ({ active, hibernating, history }) => {
      this.broadcast({ type: 'agent-sessions', active, hibernating, history })
    })

    registry.on('agent-sessions-active', (active) => {
      this.broadcast({ type: 'agent-sessions-active', active })
    })
  }
}

export function createConnectionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }

  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

export function fireAndForget(promise: Promise<unknown>, context: string): void {
  promise.catch((err) => {
    logger.error('unhandled_async_error', {
      context,
      error: err instanceof Error ? err.message : String(err),
    })
  })
}
