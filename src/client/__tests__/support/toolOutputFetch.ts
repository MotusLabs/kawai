// Shared doubles for the expanded tool entry tests (quiet-tool-rows table C):
// a fake `fetch` that holds each download open until the test settles it and
// checks the URL and signal it receives, a streamed response, and readers of
// what the expanded entry shows.
import { expect, spyOn } from 'bun:test'
import type { ReactTestInstance } from 'react-test-renderer'

export interface HeldRequest {
  url: string
  signal: AbortSignal
  resolve: (response: Response) => void
  reject: (error: Error) => void
}

export const outputUrl = (sessionId: string, eventId: string) =>
  `/api/chat/sessions/${encodeURIComponent(sessionId)}/tool-output/${encodeURIComponent(eventId)}`

/**
 * Replace `fetch`: each request must be the next URL pushed on `expected`
 * (client logs are answered at once and recorded), and stays pending,
 * ignoring abort, so a stale settlement is exercised. Call `restore` after.
 */
export function holdFetch() {
  const requests: HeldRequest[] = []
  const logs: string[] = []
  const expected: string[] = []
  const spy = spyOn(globalThis, 'fetch').mockImplementation(Object.assign(
    (input: RequestInfo | URL, init?: RequestInit) => {
      if (input === '/api/client-log') {
        expect(init?.method).toBe('POST')
        logs.push(JSON.parse(String(init?.body)).event)
        return Promise.resolve(new Response(null, { status: 204 }))
      }
      const url = expected[requests.length]
      expect(url).toBeDefined()
      expect(input).toBe(url!)
      expect(init?.method ?? 'GET').toBe('GET')
      expect(init?.signal).toBeInstanceOf(AbortSignal)
      const response = Promise.withResolvers<Response>()
      requests.push({ url: String(input), signal: init!.signal!, resolve: response.resolve, reject: response.reject })
      return response.promise
    },
    { preconnect: () => { throw new Error('Unexpected preconnect') } },
  ))
  return { requests, logs, expected, spy, restore: () => spy.mockRestore() }
}

export function streamingResponse() {
  let stream!: ReadableStreamDefaultController<Uint8Array>
  const response = new Response(new ReadableStream<Uint8Array>({ start: controller => { stream = controller } }))
  return { response, push: (part: Uint8Array) => stream.enqueue(part), finish: () => stream.close() }
}

export const textOf = (node: ReactTestInstance): string =>
  node.children.map(child => typeof child === 'string' ? child : textOf(child)).join('')

/** The tool entry anchored at `tool:<toolCallId>`. */
export const entryOf = (root: ReactTestInstance, toolCallId: string) =>
  root.findAllByType('details').find(row => row.props['data-anchor-id'] === `tool:${toolCallId}`)!

/** Open or close an entry as the browser's toggle event would. */
export const toggleEntry = (entry: ReactTestInstance, open: boolean) => {
  const target = { open }
  entry.props.onToggle({ currentTarget: target, target })
}

/** What the expanded entry shows: its `<pre>` bodies, status line and Retry buttons. */
export function shownIn(entry: ReactTestInstance) {
  const status = entry.findAll(node => node.type === 'p' && node.props.role === 'status').map(textOf)
  return {
    pre: entry.findAllByType('pre').map(textOf),
    status,
    retry: entry.findAllByType('button').filter(button => textOf(button) === 'Retry').length,
  }
}
