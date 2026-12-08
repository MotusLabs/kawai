export class Socket {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSED = 3
  static sockets: Socket[] = []
  readonly sent: Array<{ type: string; seq: number }> = []
  readyState = Socket.CONNECTING
  onopen?: () => void
  onclose?: (event: { code: number; reason: string; wasClean: boolean }) => void
  onmessage?: (event: { data: string }) => void

  constructor() { Socket.sockets.push(this) }
  send(text: string) { this.sent.push(JSON.parse(text)) }
  open() { this.readyState = Socket.OPEN; this.onopen?.() }
  close() {
    this.readyState = Socket.CLOSED
    this.onclose?.({ code: 1006, reason: '', wasClean: false })
  }
  receive(data: string) { this.onmessage?.({ data }) }
}

function fakeClock() {
  const queue = new Map<number, { callback: () => void; due: number; period: number }>()
  let now = 0
  let next = 0
  const add = (callback: () => void, delay: number, period = 0) => {
    const id = ++next
    queue.set(id, { callback, due: now + delay, period })
    return id
  }
  const clear = (id: number) => { queue.delete(id) }
  return {
    now: () => now,
    window: {
      location: { protocol: 'http:', host: 'fixture.test' },
      setTimeout: add, clearTimeout: clear, clearInterval: clear,
      setInterval: (callback: () => void, delay: number) => add(callback, delay, delay),
      addEventListener() {}, removeEventListener() {},
    },
    advance(ms: number) {
      const until = now + ms
      while (true) {
        const entry = [...queue.entries()].sort(([, a], [, b]) => a.due - b.due)[0]
        if (!entry || entry[1].due > until) break
        const [id, timer] = entry
        now = timer.due
        if (timer.period) timer.due += timer.period
        else clear(id)
        timer.callback()
      }
      now = until
    },
  }
}

export function installWebSocketBrowser() {
  const original = { window: globalThis.window, document: globalThis.document, WebSocket: globalThis.WebSocket }
  const clock = fakeClock()
  const listeners = new Map<string, () => void>()
  let visibilityState = 'visible'
  Object.assign(globalThis, { window: clock.window, WebSocket: Socket, document: {
    get visibilityState() { return visibilityState },
    addEventListener: (type: string, callback: () => void) => { listeners.set(type, callback) },
    removeEventListener: (type: string) => { listeners.delete(type) },
  } })
  Socket.sockets.length = 0
  return {
    clock,
    visibility(state: 'visible' | 'hidden') {
      visibilityState = state
      listeners.get('visibilitychange')?.()
    },
    restore() { Object.assign(globalThis, original) },
  }
}
