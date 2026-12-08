// Composer key map, held-list rows, and returned-entry restore
// (chat-held-messages D7-D9, tasks 5.1-5.3; contract A7, A8).
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { ChatCommandState, ChatHeldMessage } from '@shared/chat'
import type { ClientMessage, ServerMessage, Session, SessionStatus } from '@shared/types'
import ChatView from '../components/chat/ChatView'
import { useChatStore } from '../stores/chatStore'
import { useChatImageDrafts } from '../stores/chatImageDrafts'
import { submitImageDraft } from '../stores/chatImageSends'
import { handleChatMessage } from '../protocol/chatMessages'
import { handleError } from '../protocol/serverMessages'

const COMMANDS: ChatCommandState = {
  status: 'ready',
  commands: [
    { name: 'clear', description: 'Start a new session', argumentHint: '[name]', aliases: ['reset', 'new'], source: 'builtin' },
    { name: 'compact', description: 'Compact the conversation', aliases: [], source: 'builtin' },
  ],
}
const imageRef = (n: number) => ({ id: `${String(n).repeat(64)}.png`, mediaType: 'image/png' as const, byteSize: 8 })
const entry = (id: string, text: string, images = [] as ReturnType<typeof imageRef>[]): ChatHeldMessage =>
  ({ id, text, images, createdAt: '2026-12-08T10:00:00.000Z' })
const textOf = (node: ReactTestInstance): string =>
  node.children.map(child => typeof child === 'string' ? child : textOf(child)).join('')
const buttons = (root: ReactTestInstance) => root.findAllByType('button').map(textOf).map(text => text.trim())
const route = (message: ServerMessage) => handleChatMessage(message as Extract<ServerMessage, { type: `chat-${string}` }>, {} as never)
/** An `error` frame through the router's own error handler (the connection consumer). */
const routeError = (message: Extract<ServerMessage, { type: 'error' }>) => handleError(message, { setTransientError: () => {} } as never)

let renderer: TestRenderer.ReactTestRenderer | undefined
beforeEach(() => {
  useChatStore.setState({ sessions: {}, drafts: {}, held: {}, closedAccountNotices: {} })
  useChatImageDrafts.setState({ drafts: {}, revisions: {}, attempts: {}, errors: {} })
})
afterEach(() => { if (renderer) act(() => renderer!.unmount()); renderer = undefined })

function render(status: SessionStatus) {
  const session = { id: 'chat-1', name: 'Chat', projectPath: '/tmp/project', status, kind: 'chat' } as unknown as Session
  useChatStore.getState().setCommands({ type: 'chat-commands', sessionId: session.id, state: COMMANDS })
  const sent: ClientMessage[] = []
  act(() => {
    renderer = TestRenderer.create(<ChatView session={session} sendMessage={message => { sent.push(message) }}
      connectionStatus="connected" connectionEpoch={0} error={null} onClose={() => {}} onKill={() => {}} />)
  })
  const root = renderer!.root
  const submit = () => act(() => { root.findByType('form').props.onSubmit({ preventDefault: () => {} }) })
  const form = { requestSubmit: submit }
  const type = (value: string) => act(() => { root.findByType('textarea').props.onChange({ target: { value } }) })
  const key = (name: string, mods: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean } = {}) =>
    act(() => { root.findByType('textarea').props.onKeyDown({ key: name, ...mods, preventDefault: () => {}, currentTarget: { form } }) })
  const click = (label: string) => act(() => {
    root.findAllByType('button').find(button => textOf(button).trim() === label)!.props.onClick?.({ currentTarget: { form } })
  })
  const sends = () => sent.filter((m): m is Extract<ClientMessage, { type: 'chat-send' }> => m.type === 'chat-send')
    .map(m => ({ text: m.text, delivery: m.delivery }))
  return { root, sent, sends, type, key, click, submit }
}

describe('composer key map (D7)', () => {
  // @covers: chat-sessions › Messages sent during a turn are held until it ends › Enter in an idle chat sends at once
  test('idle chat: Enter sends when-idle, Ctrl/Cmd+Enter sends now, Shift+Enter sends nothing, only Send shows', () => {
    const h = render('waiting')
    expect(buttons(h.root)).toContain('Send')
    expect(buttons(h.root)).not.toContain('Queue')
    expect(buttons(h.root)).not.toContain('Send now')
    h.type('one'); h.key('Enter')
    h.type('two'); h.key('Enter', { ctrlKey: true })
    h.type('three'); h.key('Enter', { metaKey: true })
    h.type('four'); h.key('Enter', { shiftKey: true })
    expect(h.sends()).toEqual([
      { text: 'one', delivery: 'when-idle' },
      { text: 'two', delivery: 'now' },
      { text: 'three', delivery: 'now' },
    ])
    expect(useChatStore.getState().drafts['chat-1']).toBe('four')
  })

  // @covers: chat-sessions › Messages sent during a turn are held until it ends › Enter during a working turn holds the message
  // @covers: chat-sessions › Send now delivers into the running turn › Send now is reachable without a keyboard shortcut
  test('working turn: Queue and Send now show; Enter and Queue send when-idle, Send now sends now', () => {
    const h = render('working')
    expect(buttons(h.root)).toEqual(expect.arrayContaining(['Queue', 'Send now', 'Stop']))
    expect(buttons(h.root)).not.toContain('Send')
    h.type('one'); h.key('Enter')
    h.type('two'); h.submit()
    h.type('three'); h.click('Send now')
    h.type('four'); h.key('Enter', { ctrlKey: true })
    expect(h.sends()).toEqual([
      { text: 'one', delivery: 'when-idle' },
      { text: 'two', delivery: 'when-idle' },
      { text: 'three', delivery: 'now' },
      { text: 'four', delivery: 'now' },
    ])
  })

  // @covers: chat-sessions › Messages sent during a turn are held until it ends › Enter while an approval card is pending holds the message
  test('permission status and a non-empty idle list both show Queue and Send now', () => {
    const card = render('permission')
    expect(buttons(card.root)).toEqual(expect.arrayContaining(['Queue', 'Send now']))
    act(() => renderer!.unmount()); renderer = undefined
    useChatStore.getState().setHeld('chat-1', [entry('h1', 'one')])
    const idleHeld = render('waiting')
    expect(buttons(idleHeld.root)).toEqual(expect.arrayContaining(['Queue', 'Send now']))
    idleHeld.type('two'); idleHeld.key('Enter')
    expect(idleHeld.sends()).toEqual([{ text: 'two', delivery: 'when-idle' }])
  })

  test('slash menu: Enter and Tab choose the highlight; Ctrl+Enter sends now with the menu open', () => {
    const h = render('working')
    h.type('/comp'); h.key('Enter')
    expect(useChatStore.getState().drafts['chat-1']).toBe('/compact ')
    h.type('/comp'); h.key('Tab')
    expect(useChatStore.getState().drafts['chat-1']).toBe('/compact ')
    expect(h.sends()).toEqual([])
    h.type('/comp'); h.key('Enter', { ctrlKey: true })
    expect(h.sends()).toEqual([{ text: '/comp', delivery: 'now' }])
  })

  // @covers: chat-sessions › Some messages are never held › /clear during a working turn
  test('/clear during a working turn takes the reset path and never sends a chat-send', () => {
    const h = render('working')
    h.type('/clear'); h.key('Enter', { ctrlKey: false })
    expect(h.sends()).toEqual([])
    expect(h.sent.some(m => m.type === 'chat-send')).toBe(false)
  })

  // @covers: chat-sessions › Some messages are never held › /compact during a working turn is held
  test('/compact typed in full during a working turn goes out as a when-idle send', () => {
    const h = render('working')
    h.type('/compact extra'); h.key('Enter')
    expect(h.sends()).toEqual([{ text: '/compact extra', delivery: 'when-idle' }])
  })
})

describe('held rows (D9)', () => {
  // @covers: chat-sessions › Messages sent during a turn are held until it ends › Held entries keep their order
  // @covers: chat-sessions › Users see, cancel, and edit held messages › Cancel removes one entry
  test('rows render in order with an image count; Edit and cancel send the entry id', () => {
    const h = render('working')
    act(() => route({ type: 'chat-held-messages', sessionId: 'chat-1', held: [entry('h1', 'one', [imageRef(1)]), entry('h2', 'two'), entry('h3', 'three')] }))
    const rows = h.root.findAllByProps({ 'data-testid': 'held-message' })
    expect(rows.map(row => textOf(row))).toEqual(['Queuedone1 imageEdit×', 'QueuedtwoEdit×', 'QueuedthreeEdit×'])
    act(() => rows[1]!.findByProps({ 'aria-label': 'Cancel queued message' }).props.onClick())
    act(() => rows[0]!.findByProps({ 'aria-label': 'Edit queued message' }).props.onClick())
    expect(h.sent.filter(m => m.type.startsWith('chat-held-'))).toEqual([
      { type: 'chat-held-cancel', sessionId: 'chat-1', heldId: 'h2' },
      { type: 'chat-held-take', sessionId: 'chat-1', heldId: 'h1' },
    ])
    act(() => route({ type: 'chat-held-messages', sessionId: 'chat-1', held: [entry('h3', 'three')] }))
    expect(h.root.findAllByProps({ 'data-testid': 'held-message' })).toHaveLength(1)
  })

  // @covers: chat-sessions › Users see, cancel, and edit held messages › Reconnect restores the list
  test('a reconnect snapshot restores the list; a snapshot without the field reads empty', () => {
    const h = render('working')
    const snapshot: Extract<ServerMessage, { type: 'chat-snapshot' }> = {
      type: 'chat-snapshot', sessionId: 'chat-1', profileId: 'default', events: [], pendingRequests: [], status: 'working',
      throughSequence: 0, commands: COMMANDS, activity: null, contextUsage: null, model: null, usage: null,
      workers: [], backgroundTasks: [], notifications: [],
    }
    act(() => route({ ...snapshot, heldMessages: [entry('h1', 'one')] }))
    expect(h.root.findAllByProps({ 'data-testid': 'held-message' }).map(row => textOf(row))).toEqual(['QueuedoneEdit×'])
    act(() => route(snapshot))
    expect(h.root.findAllByProps({ 'data-testid': 'held-message' })).toHaveLength(0)
  })
})

describe('returned entries (D8)', () => {
  // @covers: chat-sessions › Users see, cancel, and edit held messages › Edit takes an entry back into the composer
  // @covers: chat-sessions › Held messages carry their images › Edit restores the image to the draft
  test('a returned entry appends below the draft and its image sends without an upload', async () => {
    useChatStore.getState().setDraft('chat-1', 'draft')
    route({ type: 'chat-held-returned', sessionId: 'chat-1', entries: [entry('h1', 'one', [imageRef(1)])] })
    expect(useChatStore.getState().drafts['chat-1']).toBe('draft\n\none')
    const draft = useChatImageDrafts.getState().drafts['chat-1']!
    expect(draft.map(image => ({ stored: image.stored, id: image.uploaded?.id, url: image.url }))).toEqual([
      { stored: true, id: imageRef(1).id, url: `/api/chat/chat-1/images/${imageRef(1).id}` },
    ])
    const fetched: string[] = []
    const sent: ClientMessage[] = []
    await submitImageDraft({
      sessionId: 'chat-1', text: 'draft\n\none', scope: null, send: m => sent.push(m), connected: () => true,
      fetch: (async (url: string) => { fetched.push(url); return Response.json({}) }) as unknown as typeof fetch,
      delivery: 'when-idle',
    })
    expect(fetched).toEqual([])
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ type: 'chat-send', text: 'draft\n\none', images: [{ id: imageRef(1).id }], delivery: 'when-idle' })
  })

  // @covers: chat-sessions › Stop returns held messages to the composer › Stop with two held messages
  // @covers: chat-sessions › Stop returns held messages to the composer › Stop keeps the existing draft first
  test('a Stop return of several entries joins them by blank lines after any draft', () => {
    route({ type: 'chat-held-returned', sessionId: 'chat-1', entries: [entry('h1', 'one'), entry('h2', 'two')] })
    expect(useChatStore.getState().drafts['chat-1']).toBe('one\n\ntwo')
    useChatStore.getState().setDraft('chat-2', 'draft')
    route({ type: 'chat-held-returned', sessionId: 'chat-2', entries: [entry('h3', 'one')] })
    expect(useChatStore.getState().drafts['chat-2']).toBe('draft\n\none')
  })

  test('a return past four images keeps the first four and names the rest as not restored', () => {
    route({ type: 'chat-held-returned', sessionId: 'chat-1', entries: [
      entry('h1', 'one', [imageRef(1), imageRef(2), imageRef(3)]), entry('h2', 'two', [imageRef(4), imageRef(5)]),
    ] })
    expect(useChatImageDrafts.getState().drafts['chat-1']!.map(image => image.uploaded?.id)).toEqual([1, 2, 3, 4].map(n => imageRef(n).id))
    expect(useChatImageDrafts.getState().errors['chat-1']).toBe('1 returned image was not restored: a message holds at most four images.')
    expect(useChatStore.getState().drafts['chat-1']).toBe('one\n\ntwo')
  })
})

describe('a refused Queue send keeps its text (D1, H10)', () => {
  const requestIdOf = (sent: ClientMessage[], text: string) =>
    (sent.find(m => m.type === 'chat-send' && m.text === text) as Extract<ClientMessage, { type: 'chat-send' }>).requestId

  // @covers: chat-sessions › Held messages carry their images › A refused hold keeps the draft
  test('a correlated refusal of a text Queue send returns its text to the draft, below edits typed since', () => {
    const h = render('working')
    h.type('queued text'); h.submit()
    const requestId = requestIdOf(h.sent, 'queued text')
    expect(typeof requestId).toBe('string')
    // The composer cleared on submit; the human types on.
    expect(useChatStore.getState().drafts['chat-1'] ?? '').toBe('')
    h.type('newer edit')
    routeError({ type: 'error', message: 'This chat is archived. Restore it to continue.', sessionId: 'chat-1', requestId })
    expect(useChatStore.getState().drafts['chat-1']).toBe('newer edit\n\nqueued text')
    // The answer is consumed once: a repeat changes nothing.
    routeError({ type: 'error', message: 'This chat is archived. Restore it to continue.', sessionId: 'chat-1', requestId })
    expect(useChatStore.getState().drafts['chat-1']).toBe('newer edit\n\nqueued text')
  })

  test('a correlated refusal of an Enter send into an empty draft restores the text alone', () => {
    const h = render('working')
    h.type('enter text'); h.key('Enter')
    routeError({ type: 'error', message: 'refused', sessionId: 'chat-1', requestId: requestIdOf(h.sent, 'enter text') })
    expect(useChatStore.getState().drafts['chat-1']).toBe('enter text')
  })

  test('an accepted Queue send settles its entry: a later error with its id, or an uncorrelated one, restores nothing', () => {
    const h = render('working')
    h.type('held text'); h.submit()
    const requestId = requestIdOf(h.sent, 'held text')
    route({ type: 'chat-send-result', sessionId: 'chat-1', requestId: requestId!, accepted: true, held: true })
    routeError({ type: 'error', message: 'late', sessionId: 'chat-1', requestId })
    h.type('other'); h.submit()
    const other = requestIdOf(h.sent, 'other')
    routeError({ type: 'error', message: 'wrong session', sessionId: 'chat-2', requestId: other })
    routeError({ type: 'error', message: 'no id', sessionId: 'chat-1' })
    expect(useChatStore.getState().drafts['chat-1'] ?? '').toBe('')
  })

  test('Send now keeps its uncorrelated frame', () => {
    const h = render('working')
    h.type('now text'); h.click('Send now')
    expect(h.sent.filter(m => m.type === 'chat-send')).toEqual([{ type: 'chat-send', sessionId: 'chat-1', text: 'now text', delivery: 'now' }])
  })
})

// F6: the remote plain-HTTP UI is not a secure context, so `crypto.randomUUID`
// is absent there. Correlated sends must still emit their frame.
describe('without crypto.randomUUID (non-secure context)', () => {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
  const own = Object.getOwnPropertyDescriptor(crypto, 'randomUUID')
  beforeEach(() => { Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true, writable: true }) })
  afterEach(() => {
    if (own) Object.defineProperty(crypto, 'randomUUID', own)
    else delete (crypto as { randomUUID?: unknown }).randomUUID
  })
  const frames = (sent: ClientMessage[]) => sent.filter((m): m is Extract<ClientMessage, { type: 'chat-send' }> => m.type === 'chat-send')

  test('the stub hides randomUUID for the duration of each test', () => {
    expect(typeof crypto.randomUUID).toBe('undefined')
  })

  test('idle Send, idle Enter, working Enter and working Queue each emit one correlated when-idle frame', () => {
    const idle = render('waiting')
    // The primary button is the form's submit button: its click submits the form.
    expect(buttons(idle.root)).toContain('Send')
    idle.type('idle send'); idle.submit()
    idle.type('idle enter'); idle.key('Enter')
    const idleFrames = frames(idle.sent)
    act(() => renderer!.unmount()); renderer = undefined
    const working = render('working')
    working.type('working enter'); working.key('Enter')
    expect(buttons(working.root)).toContain('Queue')
    working.type('working queue'); working.submit()
    const all = [...idleFrames, ...frames(working.sent)]
    expect(all.map(m => ({ text: m.text, delivery: m.delivery }))).toEqual([
      { text: 'idle send', delivery: 'when-idle' },
      { text: 'idle enter', delivery: 'when-idle' },
      { text: 'working enter', delivery: 'when-idle' },
      { text: 'working queue', delivery: 'when-idle' },
    ])
    for (const m of all) expect(m.requestId).toMatch(UUID)
    expect(new Set(all.map(m => m.requestId)).size).toBe(4)
  })

  test('a correlated refusal still returns the text to the draft', () => {
    const h = render('working')
    h.type('queued'); h.submit()
    h.type('typed since')
    routeError({ type: 'error', message: 'refused', sessionId: 'chat-1', requestId: frames(h.sent)[0]!.requestId })
    expect(useChatStore.getState().drafts['chat-1']).toBe('typed since\n\nqueued')
  })

  test('Ctrl+Enter still sends an uncorrelated now frame', () => {
    const h = render('working')
    h.type('now text'); h.key('Enter', { ctrlKey: true })
    expect(frames(h.sent)).toEqual([{ type: 'chat-send', sessionId: 'chat-1', text: 'now text', delivery: 'now' }])
  })

  test('a returned image comes back to the draft and sends without an upload', async () => {
    route({ type: 'chat-held-returned', sessionId: 'chat-1', entries: [entry('h1', 'one', [imageRef(1)])] })
    expect(useChatImageDrafts.getState().drafts['chat-1']!.map(image => image.clientId)).toEqual([expect.stringMatching(UUID)])
    const sent: ClientMessage[] = [], fetched: string[] = []
    await submitImageDraft({
      sessionId: 'chat-1', text: 'one', scope: null, send: m => sent.push(m), connected: () => true,
      fetch: (async (url: string) => { fetched.push(url); return Response.json({}) }) as unknown as typeof fetch,
      delivery: 'when-idle',
    })
    expect(fetched).toEqual([])
    expect(frames(sent)).toHaveLength(1)
    expect(frames(sent)[0]!.requestId).toMatch(UUID)
  })
})
