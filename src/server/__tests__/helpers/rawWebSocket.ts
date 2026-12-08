import { connect } from 'node:net'
import { randomBytes } from 'node:crypto'
import { constants, deflateRawSync, inflateRawSync } from 'node:zlib'

/** Minimal loopback client that can stop consuming socket data after upgrade. */
export async function openRawWebSocket(port: number, offerDeflate = false) {
  const stream = connect({ host: '127.0.0.1', port })
  const attached = Promise.withResolvers<void>()
  const messages: string[] = []
  const frames: Array<{ text: string; compressed: boolean; bytes: number }> = []
  const trailer = Buffer.from([0, 0, 255, 255])
  let dictionary = Buffer.alloc(0)
  let negotiated = false
  let noContextTakeover = false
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
      const extensions = /^sec-websocket-extensions: (.+)$/im.exec(headers)?.[1] ?? ''
      negotiated = extensions.includes('permessage-deflate')
      noContextTakeover = extensions.includes('server_no_context_takeover')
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
      if ((pending[0]! & 0x0f) === 1) {
        const compressed = (pending[0]! & 0x40) !== 0
        const body = pending.subarray(header, header + length)
        const decoded = compressed ? inflateRawSync(Buffer.concat([body, trailer]), {
          dictionary, finishFlush: constants.Z_SYNC_FLUSH,
        }) : body
        if (compressed && !noContextTakeover) dictionary = Buffer.concat([dictionary, decoded]).subarray(-32_768)
        const text = decoded.toString()
        messages.push(text)
        frames.push({ text, compressed, bytes: length })
      }
      pending = pending.subarray(header + length)
    }
  })
  stream.write([
    'GET /ws HTTP/1.1', 'Host: localhost', 'Upgrade: websocket', 'Connection: Upgrade',
    'Sec-WebSocket-Version: 13', `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}`,
    ...(offerDeflate ? ['Sec-WebSocket-Extensions: permessage-deflate'] : []), '', '',
  ].join('\r\n'))
  await attached.promise
  return {
    messages, frames, negotiated,
    isClosed: () => closed,
    pause: () => { stream.pause() },
    resume: () => { stream.resume() },
    destroy: () => { stream.destroy() },
    send(command: string, compress = false) {
      const text = Buffer.from(command)
      const body = compress ? deflateRawSync(text, { finishFlush: constants.Z_SYNC_FLUSH }).subarray(0, -4) : text
      if (body.length > 65_535) throw new Error('Fixture frame exceeds two-byte length')
      const header = Buffer.alloc(body.length < 126 ? 2 : 4)
      header[0] = compress ? 0xc1 : 0x81
      header[1] = 0x80 | (body.length < 126 ? body.length : 126)
      if (header.length === 4) header.writeUInt16BE(body.length, 2)
      const mask = randomBytes(4)
      const masked = body.map((byte, index) => byte ^ mask[index % 4]!)
      stream.write(Buffer.concat([header, mask, masked]))
    },
  }
}
