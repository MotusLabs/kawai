// One mounted transcript for the table G rows of quiet-tool-rows: a
// `ChatMessages` subscribed to the chat store's loaded events, as
// `ChatSurface` passes them, kept mounted while a test folds snapshots, pages
// and live batches into the store.
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { ChatEvent } from '@shared/chat'
import ChatMessages from '../../components/chat/ChatMessages'
import { useChatStore } from '../../stores/chatStore'

const NONE: ChatEvent[] = []

function StoreTranscript({ sessionId }: { sessionId: string }) {
  const events = useChatStore(state => state.sessions[sessionId]?.events ?? NONE)
  return <ChatMessages events={events} sessionId={sessionId} connected />
}

const textOf = (node: ReactTestInstance): string =>
  node.children.map(child => typeof child === 'string' ? child : textOf(child)).join('')
const byTestId = (root: ReactTestInstance, id: string) =>
  root.findAll(node => typeof node.type === 'string' && node.props['data-testid'] === id)

export interface MarkState { rows: number; marked: string[]; standalone: number }

/** Mount the store-backed transcript of `sessionId` once; read it after each store change. */
export function mountTranscript(sessionId: string) {
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => { renderer = TestRenderer.create(<StoreTranscript sessionId={sessionId} />) })
  const rowsFor = (toolCallId: string) =>
    renderer.root.findAll(node => node.type === 'details' && node.props['data-anchor-id'] === `tool:${toolCallId}`)
  return {
    /** The rows of call `toolCallId`, the marks inside them, and standalone grant rows. */
    read(toolCallId: string): MarkState {
      const rows = rowsFor(toolCallId)
      return {
        rows: rows.length,
        marked: rows.flatMap(row => byTestId(row, 'tool-auto-approved')).map(textOf),
        standalone: byTestId(renderer.root, 'auto-approved').length,
      }
    },
    unmount: () => act(() => renderer.unmount()),
  }
}
