import { connect } from 'node:net'
import { randomBytes } from 'node:crypto'

/** Minimal loopback client that can stop consuming socket data after upgrade. */
export async function openRawWebSocket(port: number) {
  const stream = connect({ host: '127.0.0.1', port })
  const attached = Promise.withResolvers<void>()
  const messages: string[] = []
  let pending = Buffer.alloc(0)
  let upgraded = false
  let closed = false
  stream.on('error', error => attached.reject(error))
  stream.on('close', () => { closed = true; if (!upgraded) attached.reject(new Error('Socket closed before upgrade')) })
  stream.on('data', chunk => {
    pending = Buffer.concat([pending, chunk])
    if (!upgraded) {
      const boundary = pending.indexOf('\r\n\r\n')
      if (boundary < 0) return
      const headers = pending.subarray(0, boundary).toString()
      if (!headers.startsWith('HTTP/1.1 101 ')) {
        attached.reject(new Error(`WebSocket upgrade failed: ${headers}`))
        stream.destroy()
        return
      }
      upgraded = true
      pending = pending.subarray(boundary + 4)
      attached.resolve()
    }
    while (pending.length >= 2) {
      let length = pending[1]! & 0x7f
      const header = length === 127 ? 10 : length === 126 ? 4 : 2
      if (pending.length < header) return
      if (length === 127) length = Number(pending.readBigUInt64BE(2))
      if (length === 126) length = pending.readUInt16BE(2)
      if (pending.length < header + length) return
      if ((pending[0]! & 0x0f) === 1) messages.push(pending.subarray(header, header + length).toString())
      pending = pending.subarray(header + length)
    }
  })
  stream.write([
    'GET /ws HTTP/1.1', 'Host: localhost', 'Upgrade: websocket', 'Connection: Upgrade',
    'Sec-WebSocket-Version: 13', `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}`, '', '',
  ].join('\r\n'))
  await attached.promise
  return {
    messages,
    isClosed: () => closed,
    pause: () => { stream.pause() },
    resume: () => { stream.resume() },
    destroy: () => { stream.destroy() },
    send(command: string) {
      const body = Buffer.from(command)
      if (body.length >= 126) throw new Error('Fixture text frame must fit a short frame')
      const mask = randomBytes(4)
      const masked = body.map((byte, index) => byte ^ mask[index % 4]!)
      stream.write(Buffer.concat([Buffer.from([0x81, 0x80 | body.length]), mask, masked]))
    },
  }
}
