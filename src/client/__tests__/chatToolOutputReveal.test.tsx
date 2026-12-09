// Search reveal of a withheld result (quiet-tool-rows D3, "Search still finds
// elided text"): a search hit opened through `openSearchItem` reaches the
// mounted `ChatView`, whose real reveal (`useRevealRow`) finds the row by its
// anchor and opens it. Opening fires the row's toggle as the browser does,
// and the expanded entry loads the retained output over the route once and
// shows it whole. Host nodes are mocks that keep one node per anchored row
// and answer the scroller's `querySelector` from them.
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer'
import type { ChatEvent } from '@shared/chat'
import type { Session } from '@shared/types'
import ChatView from '../components/chat/ChatView'
import { useChatStore } from '../stores/chatStore'
import { openSearchItem } from '../utils/openSearchItem'
import { entryOf, outputUrl, shownIn, textOf } from './support/toolOutputFetch'

const session = {
  id: 'chat-reveal-output', name: 'Reveal output', projectPath: '/p', status: 'waiting', kind: 'chat',
  approvalPolicy: 'manual',
} as unknown as Session

const base = { turnId: 't', at: '2026-12-09T09:00:00.000Z', sequence: 0 }
// 10,000 bytes whose searched tail never reached the client.
const fullText = 'head\n' + 'a'.repeat(9_983) + 'SEARCH-TAIL!'
const bytes = new TextEncoder().encode(fullText)
const events: ChatEvent[] = [
  { ...base, type: 'user_message', id: 'u1', text: 'read it' },
  { ...base, type: 'tool_call', id: 'call-search-read', toolCallId: 'search-read', tool: 'Read', input: { file_path: '/p/big.txt' } },
  { ...base, type: 'tool_result', id: 'result-search-read', toolCallId: 'search-read', output: '', outputElided: { totalBytes: bytes.byteLength } },
]

interface FakeNode {
  tagName: string
  open?: boolean
  scrolls: ScrollIntoViewOptions[]
  scrollIntoView(options?: ScrollIntoViewOptions): void
  querySelector(selector: string): FakeNode | null
  classList: { add(token: string): void; remove(token: string): void }
  setSelectionRange(): void
  focus(): void
}

/** One fake node per anchored row; a `<details>` fires its toggle when `open` changes, as the browser does. */
function nodeMocks() {
  const anchored = new Map<string, FakeNode>()
  const plain = (tagName: string): FakeNode => {
    const node: FakeNode = {
      tagName, scrolls: [],
      scrollIntoView: options => { node.scrolls.push(options ?? {}) },
      querySelector: selector => {
        const anchor = /^\[data-anchor-id="(.*)"\]$/.exec(selector)?.[1]
        return anchor === undefined ? null : anchored.get(anchor) ?? null
      },
      classList: { add: () => {}, remove: () => {} },
      setSelectionRange: () => {}, focus: () => {},
    }
    return node
  }
  const createNodeMock = (element: { type: unknown; props: Record<string, unknown> }) => {
    const anchor = element.props['data-anchor-id']
    if (typeof anchor !== 'string') return plain(String(element.type).toUpperCase())
    const known = anchored.get(anchor)
    if (known) return known
    const node = plain(String(element.type).toUpperCase())
    if (element.type === 'details') {
      const onToggle = element.props.onToggle as (event: { currentTarget: FakeNode; target: FakeNode }) => void
      let open = false
      Object.defineProperty(node, 'open', {
        get: () => open,
        set: (value: boolean) => {
          if (value === open) return
          open = value
          onToggle({ currentTarget: node, target: node })
        },
      })
    }
    anchored.set(anchor, node)
    return node
  }
  return { anchored, createNodeMock }
}

/** `fetch` that holds tool-output downloads and answers every other request with a 404. */
function routeFetch() {
  const held: { url: string; resolve: (response: Response) => void }[] = []
  const spy = spyOn(globalThis, 'fetch').mockImplementation(Object.assign(
    (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (!url.includes('/tool-output/')) return Promise.resolve(new Response(null, { status: 404 }))
      expect(init?.method ?? 'GET').toBe('GET')
      expect(init?.signal).toBeInstanceOf(AbortSignal)
      const response = Promise.withResolvers<Response>()
      held.push({ url, resolve: response.resolve })
      return response.promise
    },
    { preconnect: () => { throw new Error('Unexpected preconnect') } },
  ))
  return { held, restore: () => spy.mockRestore() }
}

let renderer: ReactTestRenderer | undefined
let fetchDouble: ReturnType<typeof routeFetch> | undefined
beforeEach(() => { useChatStore.setState({ sessions: {}, pendingReveal: null }) })
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  fetchDouble?.restore()
  fetchDouble = undefined
  useChatStore.setState({ sessions: {}, pendingReveal: null })
})

// @covers: chat-sessions › Large tool outputs are elided from delivered events › Search still finds elided text
test('search reveal: a hit in a withheld result opens its entry, downloads the output once and shows it whole', async () => {
  fetchDouble = routeFetch()
  act(() => {
    useChatStore.getState().snapshot({
      type: 'chat-snapshot', sessionId: session.id, profileId: 'default', status: 'waiting', throughSequence: 0,
      events, pendingRequests: [], commands: { status: 'unavailable', commands: [] }, activity: null,
      contextUsage: null, usage: null, workers: [], backgroundTasks: [], notifications: [], model: null,
    })
  })
  const mocks = nodeMocks()
  act(() => {
    renderer = TestRenderer.create(
      <ChatView session={session} sendMessage={() => {}} connectionStatus="connected"
        connectionEpoch={0} error={null} onClose={() => {}} onKill={() => {}} />,
      { createNodeMock: mocks.createNodeMock },
    )
  })
  const entry = () => entryOf(renderer!.root, 'search-read')
  const row = mocks.anchored.get('tool:search-read')!
  expect(row.open).toBe(false)
  expect(shownIn(entry())).toEqual({ pre: [JSON.stringify({ file_path: '/p/big.txt' }, null, 2)], status: [], retry: 0 })
  expect(fetchDouble.held).toEqual([])

  // The search result the server returned for the tail (T4's anchor), opened as the search list opens it.
  act(() => openSearchItem({ id: 'search-opt', kind: 'snippet', sessionId: session.id, eventId: 'result-search-read', anchorId: 'tool:search-read' }))
  expect(row.open).toBe(true)
  expect(row.scrolls).toEqual([{ block: 'center' }])
  expect(useChatStore.getState().pendingReveal).toBeNull()
  expect(fetchDouble.held.map(request => request.url)).toEqual([outputUrl(session.id, 'result-search-read')])
  expect(shownIn(entry()).status).toEqual(['Loading output — 10 KB…'])
  expect(shownIn(entry()).pre).toHaveLength(1)

  await act(async () => { fetchDouble!.held[0]!.resolve(new Response(bytes)) })
  expect(shownIn(entry())).toEqual({ pre: [JSON.stringify({ file_path: '/p/big.txt' }, null, 2), fullText], status: [], retry: 0 })
  expect(textOf(entry()).includes('SEARCH-TAIL!')).toBe(true)
  expect(fetchDouble.held).toHaveLength(1)
})
