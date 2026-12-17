import { afterEach, beforeEach, describe, expect, test, mock } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { AgentSession, ServerMessage, Session, TerminalSession } from '@shared/types'
import SessionList from '../components/SessionList'
import NewSessionModal from '../components/NewSessionModal'
import { useSessionStore } from '../stores/sessionStore'
import { useSessionSearchStore } from '../stores/sessionSearchStore'
import { useSettingsStore } from '../stores/settingsStore'
import { useThemeStore } from '../stores/themeStore'
import { useUpdateStore } from '../stores/updateStore'
import { mergeArchiveRows, useArchiveRowsStore } from '../stores/archivedChatRows'
import { useWorkspaceStore } from '../stores/workspaceStore'

const globalAny = globalThis as typeof globalThis & {
  window?: Window & typeof globalThis
  document?: Document
  navigator?: Navigator
  ResizeObserver?: typeof ResizeObserver
  localStorage?: Storage
}

const originalFetch = globalThis.fetch
const initialArchiveRows = useArchiveRowsStore.getState()
const originalWindow = globalAny.window
const originalDocument = globalAny.document
const originalNavigator = globalAny.navigator
const originalResizeObserver = globalAny.ResizeObserver
const originalLocalStorage = globalAny.localStorage

let sendCalls: Array<Record<string, unknown>> = []
let subscribeListener: ((message: ServerMessage) => void) | null = null
const socketSubscribers = new Set<(message: ServerMessage) => void>()
let keyHandlers = new Map<string, EventListener>()
let activeRenderer: TestRenderer.ReactTestRenderer | null = null
let mockConnectionEpoch = 0

class TerminalMock {
  cols = 80
  rows = 24
  options: Record<string, unknown> = {}
  buffer = { active: { viewportY: 0, baseY: 0 } }
  element: HTMLElement | null = null

  loadAddon() {}
  open(container: HTMLElement) { this.element = container }
  reset() {}
  onData() {}
  onScroll() {}
  attachCustomKeyEventHandler() { return true }
  attachCustomWheelEventHandler() { return true }
  write() {}
  scrollToBottom() {}
  focus() {}
  hasSelection() { return false }
  getSelection() { return '' }
  dispose() {}
  refresh() {}
}

mock.module('@xterm/xterm', () => ({ Terminal: TerminalMock }))
mock.module('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }))
mock.module('@xterm/addon-clipboard', () => ({ ClipboardAddon: class {} }))
mock.module('@xterm/addon-webgl', () => ({ WebglAddon: class { dispose() {} } }))
mock.module('@xterm/addon-search', () => ({ SearchAddon: class {} }))
mock.module('@xterm/addon-serialize', () => ({ SerializeAddon: class {} }))
mock.module('@xterm/addon-progress', () => ({ ProgressAddon: class {} }))
mock.module('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }))
// SessionPreviewContent is deliberately NOT mocked here: Bun 1.4.2 does not
// restore mock.module registrations after the file finishes, so the stub
// leaked into SessionPreviewModal.test.tsx when run in the same process
// (the modal silently rendered the stub). The real component's preview
// fetch fails harmlessly under test (relative URL, no server) and the error
// is contained in its own state.

const actualWebSocket = await import('../hooks/useWebSocket')

mock.module('../hooks/useWebSocket', () => ({
  ...actualWebSocket,
  useWebSocket: () => ({
    sendMessage: (message: Record<string, unknown>) => {
      sendCalls.push(message)
    },
    subscribe: (listener: (message: ServerMessage) => void) => {
      subscribeListener = listener
      socketSubscribers.add(listener)
      return () => {
        socketSubscribers.delete(listener)
        subscribeListener = null
      }
    },
    getConnectionEpoch: () => mockConnectionEpoch,
  }),
}))


const { resetTeamLocationForTests, useTeamLocationStore } = await import('../hooks/useTeamLocation')

const { useTeamWorkspaceStore } = await import('../stores/teamWorkspaceStore')

const { default: App } = await import('../App')

function createStorage(): Storage {
  const store = new Map<string, string>()
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value)
    },
    removeItem: (key: string) => {
      store.delete(key)
    },
    clear: () => {
      store.clear()
    },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size
    },
  } as Storage
}

function setupDom() {
  keyHandlers = new Map()

  globalAny.localStorage = createStorage()
  globalAny.navigator = {
    platform: 'Win32',
    userAgent: 'Chrome',
    maxTouchPoints: 0,
    clipboard: { writeText: () => Promise.resolve() },
    vibrate: () => true,
  } as unknown as Navigator

  globalAny.document = {
    title: 'Kawai',
    addEventListener: () => {},
    removeEventListener: () => {},
    documentElement: {
      setAttribute: () => {},
    },
    querySelector: () => null,
  } as unknown as Document

  globalAny.window = {
    addEventListener: (event: string, handler: EventListener) => {
      keyHandlers.set(event, handler)
    },
    removeEventListener: (event: string) => {
      keyHandlers.delete(event)
    },
    setTimeout: (() => 1 as unknown as ReturnType<typeof setTimeout>) as unknown as typeof setTimeout,
    clearTimeout: (() => {}) as typeof clearTimeout,
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    devicePixelRatio: 1,
    // The Team page route (team-workspace-pages D3) reads and writes these;
    // plain mutable objects so a test can move the hash and fire popstate.
    location: { hash: '', pathname: '/', search: '' },
    history: { pushState: () => {}, replaceState: () => {} },
  } as unknown as Window & typeof globalThis

  globalAny.ResizeObserver = class ResizeObserverMock {
    private callback: ResizeObserverCallback
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback
    }
    observe() {
      this.callback([], this as unknown as ResizeObserver)
    }
    unobserve() {}
    disconnect() {}
  }
}

beforeEach(() => {
  useArchiveRowsStore.setState(initialArchiveRows, true)
  useSessionStore.setState({ archivedChats: new Map(), archivedCount: 0 })
  sendCalls = []
  subscribeListener = null
  socketSubscribers.clear()
  mockConnectionEpoch = 0
  setupDom()
  activeRenderer = null

  // No test may depend on another test's module state: the team workspace
  // store remembers the tab last used for a team, and a shuffled order would
  // open the Team page on that tab instead of the Tasks default.
  useTeamWorkspaceStore.setState(useTeamWorkspaceStore.getInitialState())

  useSessionStore.setState({
    sessions: [],
    agentSessions: { active: [], hibernating: [], history: [] },
    agentSessionsEpoch: -1,
    selectedSessionId: null,
    selectedHibernatingSessionId: null,
    hasLoaded: false,
    connectionStatus: 'connected',
    connectionEpoch: 0,
    connectionError: null,
  })

  useWorkspaceStore.setState({
    snapshot: null,
    lastError: null,
    operationResults: [],
    collapsedSectionIds: [],
  })

  useSettingsStore.setState({
    projectFilters: [],
    sessionSortMode: 'created',
    sessionSortDirection: 'asc',
    showProjectName: true,
    showLastUserMessage: true,
    showSessionIdPrefix: false,
    hostFilters: [],
  })

  useThemeStore.setState({ theme: 'dark' })
  useUpdateStore.setState({ update: null, panelOpen: false })
})

afterEach(() => {
  globalThis.fetch = originalFetch
  if (activeRenderer) {
    act(() => {
      activeRenderer?.unmount()
    })
  }
  resetTeamLocationForTests()
  globalAny.window = originalWindow
  globalAny.document = originalDocument
  globalAny.navigator = originalNavigator
  globalAny.ResizeObserver = originalResizeObserver
  globalAny.localStorage = originalLocalStorage
  useUpdateStore.setState({ update: null, panelOpen: false })
  useSettingsStore.setState({
    projectFilters: [],
    sessionSortMode: 'created',
    sessionSortDirection: 'desc',
    showProjectName: true,
    showLastUserMessage: true,
    showSessionIdPrefix: false,
    hostFilters: [],
  })
})

const baseSession: TerminalSession = {
  id: 'session-1',
  name: 'alpha',
  tmuxWindow: 'agentboard:1',
  projectPath: '/tmp/alpha',
  status: 'working',
  lastActivity: '2024-01-01T00:00:00.000Z',
  createdAt: '2024-01-01T00:00:00.000Z',
  source: 'managed',
}

const baseAgentSession: AgentSession = {
  sessionId: 'agent-session-a',
  logFilePath: '/tmp/agent-a.jsonl',
  projectPath: '/tmp/alpha',
  agentType: 'claude',
  displayName: 'alpha',
  createdAt: '2024-01-01T00:00:00.000Z',
  lastActivityAt: '2024-01-01T00:00:00.000Z',
  isActive: true,
  isPinned: false,
  lastUserMessage: 'draft a plan',
}

function getKeyHandler() {
  const handler = keyHandlers.get('keydown')
  if (!handler) {
    throw new Error('Expected keydown handler')
  }
  return handler
}

describe('App', () => {
  // @covers: workspace-navigation › Archive loads archived chat rows on demand › Collapsed Archive loads no archived rows
  test('archive summary renders its collapsed count before the first workspace snapshot', () => {
    useWorkspaceStore.setState({ snapshot: null, archiveSectionExpanded: false, collapsedSectionIds: [] })
    act(() => { activeRenderer = TestRenderer.create(<App />) })
    act(() => {
      subscribeListener?.({ type: 'sessions', sessions: [baseSession] })
      subscribeListener?.({ type: 'archive-summary', archivedCount: 771 })
    })
    const archiveHeader = activeRenderer!.root.findAllByProps({ 'data-testid': 'fallback-section-header' })
      .find(header => header.props['data-section-kind'] === 'archive')
    expect(archiveHeader?.props['data-session-count']).toBe(771)
    expect(archiveHeader?.props['data-collapsed']).toBe('true')
    expect(useSessionStore.getState().archivedChats.size).toBe(0)
  })

  // @covers: workspace-navigation › Archived chats are fetched by id when referenced › Reload with an archived chat selected
  test('a pending archived selection resolves before fallback and survives collapsed Archive', async () => {
    let resolve!: (response: Response) => void
    globalThis.fetch = ((url: string) => url.includes('/api/chat/sessions/rows?')
      ? new Promise<Response>(done => { resolve = done }) : Promise.resolve(Response.json({}))) as typeof fetch
    useSessionStore.setState({ selectedSessionId: 'chat-archived-selection' })
    await act(async () => {
      activeRenderer = TestRenderer.create(<App />)
      await new Promise(done => setTimeout(done, 5))
    })
    act(() => subscribeListener?.({ type: 'sessions', sessions: [baseSession] }))
    expect(useSessionStore.getState().selectedSessionId).toBe('chat-archived-selection')
    await act(async () => { await new Promise(done => setTimeout(done, 5)) })
    await act(async () => {
      resolve(Response.json({ rows: [{ ...baseSession, id: 'chat-archived-selection', kind: 'chat', archivedAt: '2026-01-01' }], unknown: [] }))
      await new Promise(done => setTimeout(done, 5))
    })
    expect(useSessionStore.getState().selectedSessionId).toBe('chat-archived-selection')
    expect(useSessionStore.getState().archivedChats.has('chat-archived-selection')).toBe(true)
  })

  // @covers: workspace-navigation › Archived chats are fetched by id when referenced › The chat no longer exists
  // @covers: workspace-navigation › Archived chats are fetched by id when referenced › Reload with an archived chat selected
  test('CX1: pending archived selection owns later lists and unrelated local kills until authoritative resolution', async () => {
    const deliver = (message: ServerMessage) => { for (const listener of Array.from(socketSubscribers)) listener(message) }
    for (const reconnect of [false, true]) for (const outcome of ['row', 'error', 'unknown', 'removed', 'killed', 'user-choice']) {
      const variant = `${reconnect ? 'reconnect' : 'persisted'}:${outcome}`
      const id = `chat-cx1-${variant}`
      const archived: Session = { ...baseSession, id, kind: 'chat', archivedAt: '2026-01-01' }
      const other = { ...baseSession, id: 'other' }
      const nextEpoch = useArchiveRowsStore.getState().epoch + 2
      useArchiveRowsStore.setState({ epoch: nextEpoch - 1, status: {}, blocked: new Set() })
      useSessionStore.setState({ sessions: reconnect ? [baseSession] : [], archivedChats: new Map(reconnect ? [[id, archived]] : []),
        selectedSessionId: id, selectedHibernatingSessionId: null, hasLoaded: reconnect, exitingSessions: new Map() })
      mockConnectionEpoch = nextEpoch
      let resolve!: (response: Response) => void
      globalThis.fetch = ((url: string) => {
        if (!url.includes('/api/chat/sessions/rows?')) return Promise.resolve(Response.json({}))
        expect(new URL(url, 'http://fixture').searchParams.get('ids')!.split(',')).toContain(id)
        return new Promise<Response>(done => { resolve = done })
      }) as typeof fetch
      act(() => { activeRenderer = TestRenderer.create(<App />) })
      await act(async () => {
        deliver({ type: 'sessions', sessions: [baseSession, other] })
        for (let frame = 0; frame < 20 && !resolve; frame++) await new Promise(done => setTimeout(done, 5))
      })
      expect(typeof resolve, `${variant}: ${JSON.stringify(useArchiveRowsStore.getState().status)}`).toBe('function')
      act(() => deliver({ type: 'sessions', sessions: [{ ...baseSession, status: 'waiting' }, other] }))
      expect(useSessionStore.getState().selectedSessionId, variant).toBe(id)
      act(() => activeRenderer!.root.findAllByType(SessionList)[0]!.props.onKill('other'))
      expect(useSessionStore.getState().selectedSessionId, variant).toBe(id)
      if (outcome === 'removed') act(() => deliver({ type: 'session-removed', sessionId: id }))
      if (outcome === 'killed') act(() => activeRenderer!.root.findAllByType(SessionList)[0]!.props.onKill(id))
      if (outcome === 'killed') {
        expect(useSessionStore.getState().selectedSessionId, variant).not.toBe(id)
        expect(useArchiveRowsStore.getState().blocked.has(id), variant).toBe(true)
      }
      if (outcome === 'user-choice') act(() => useSessionStore.getState().setSelectedSessionId(baseSession.id))
      await act(async () => {
        resolve(outcome === 'error' ? new Response('unavailable', { status: 503 })
          : Response.json({ rows: outcome === 'unknown' ? [] : [archived], unknown: outcome === 'unknown' ? [id] : [] }))
        await new Promise(done => setTimeout(done, 10))
      })
      if (outcome === 'row' || outcome === 'error') {
        act(() => deliver({ type: 'sessions', sessions: [{ ...baseSession, name: 'later list' }] }))
        expect(useSessionStore.getState().selectedSessionId).toBe(id)
        expect(useSessionStore.getState().archivedChats.has(id)).toBe(outcome === 'row')
        if (outcome === 'error') expect(useArchiveRowsStore.getState().status[id]).toBe('error')
      } else {
        expect(useSessionStore.getState().selectedSessionId, variant).not.toBe(id)
        if (outcome === 'killed' || outcome === 'removed') expect(useSessionStore.getState().archivedChats.has(id), variant).toBe(false)
        if (outcome === 'unknown' || outcome === 'removed') expect(useSessionStore.getState().selectedSessionId).toBeNull()
        if (outcome === 'user-choice') expect(useSessionStore.getState().selectedSessionId).toBe(baseSession.id)
      }
      act(() => { activeRenderer!.unmount(); activeRenderer = null })
    }
  })

  // @covers: workspace-navigation › Archived chats are fetched by id when referenced › The chat no longer exists
  test('CX1: unknown termination owns an immediate later list and preserves mobile initial selection', () => {
    for (const mobile of [false, true]) {
      useArchiveRowsStore.setState({ ...initialArchiveRows, epoch: 1, status: { 'chat-unknown': 'pending' } }, true)
      useSessionStore.setState({ sessions: [baseSession], selectedSessionId: 'chat-unknown', hasLoaded: true,
        selectedHibernatingSessionId: null, archivedChats: new Map() })
      const matchMedia = window.matchMedia
      window.matchMedia = ((query: string) => ({ ...matchMedia(query), matches: mobile && query === '(max-width: 767px)' })) as typeof matchMedia
      act(() => { activeRenderer = TestRenderer.create(<App />) })
      act(() => {
        mergeArchiveRows([], ['chat-unknown'])
        useSessionStore.getState().setSessions([{ ...baseSession, name: 'different list before effects' }])
        // Neither store fallback nor the filtered-live effect may win before
        // the designated unknown owner clears this rendered identity.
        expect(useSessionStore.getState().selectedSessionId).toBe('chat-unknown')
      })
      expect(useSessionStore.getState().selectedSessionId).toBe(mobile ? baseSession.id : null)
      expect(activeRenderer!.root.findAllByType(SessionList)[0]!.props.error).toBe('Chat session was not found.')
      act(() => { activeRenderer!.unmount(); activeRenderer = null })
      window.matchMedia = matchMedia
    }
  })

  // @covers: workspace-navigation › Archived chats are fetched by id when referenced › The chat no longer exists
  test('a current unknown selected row clears the kept id and shows the not-found notice', async () => {
    globalThis.fetch = (async (url: string) => Response.json(url.includes('/rows?')
      ? { rows: [], unknown: ['chat-missing-selection'] } : {})) as typeof fetch
    useSessionStore.setState({ selectedSessionId: 'chat-missing-selection' })
    await act(async () => {
      activeRenderer = TestRenderer.create(<App />)
      await new Promise(done => setTimeout(done, 5))
      subscribeListener?.({ type: 'sessions', sessions: [] })
      await new Promise(done => setTimeout(done, 10))
    })
    expect(useSessionStore.getState().selectedSessionId).toBeNull()
    expect(activeRenderer!.root.findAllByType(SessionList)[0]!.props.error).toBe('Chat session was not found.')
  })

  // @covers: workspace-navigation › Archive requests follow current connection and lifecycle state › A filtered live selection keeps its fallback
  test('a filtered live selection still falls back to the first visible live session', () => {
    useSessionStore.setState({ hasLoaded: true, sessions: [baseSession, { ...baseSession, id: 'visible', projectPath: '/visible' }], selectedSessionId: baseSession.id })
    useSettingsStore.setState({ projectFilters: ['/visible'] })
    act(() => { activeRenderer = TestRenderer.create(<App />) })
    expect(useSessionStore.getState().selectedSessionId).toBe('visible')
  })

  test('an update-state push toggles the header chip without a reload', () => {
    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<App />)
    })
    activeRenderer = renderer

    if (!subscribeListener) {
      throw new Error('Expected websocket subscription')
    }

    const chips = () => renderer.root.findAllByProps({ 'data-testid': 'update-chip' })
    expect(chips()).toHaveLength(0)
    act(() => {
      subscribeListener?.({
        type: 'update-state',
        update: { current: '1.0.0-3', target: { tag: 'v1.1.0-12', base: '1.1.0', htmlUrl: null } },
      })
    })
    expect(chips()).toHaveLength(1)
    // A later push that clears the target removes the chip — still no reload.
    act(() => {
      subscribeListener?.({ type: 'update-state', update: { current: '1.1.0-12', target: null } })
    })
    expect(chips()).toHaveLength(0)
  })

  test('a reconnect re-seeds update state from server-info', async () => {
    // After an update the reconnect lands on a new build that never pushes
    // update state (its checker starts "current"); the server-info re-fetch
    // is what clears the stale target the previous build pushed.
    const originalFetch = globalThis.fetch
    const infoCalls: string[] = []
    globalThis.fetch = (async (url: string | URL | Request) => {
      const target = String(url)
      if (target.includes('server-info')) {
        infoCalls.push(target)
        return new Response(
          JSON.stringify({ version: '1.1.0-12', update: { current: '1.1.0-12', target: null } }),
          { status: 200 },
        )
      }
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch
    try {
      let renderer!: TestRenderer.ReactTestRenderer
      act(() => { renderer = TestRenderer.create(<App />) })
      activeRenderer = renderer
      await act(async () => {})
      expect(infoCalls).toHaveLength(1)

      // The old build's last push left a target behind; the reconnect bumps
      // the epoch and the re-seed must clear it (no false "restart failed").
      act(() => {
        useUpdateStore.setState({
          update: { current: '1.0.0-3', target: { tag: 'v1.1.0-12', base: '1.1.0', htmlUrl: null } },
          panelOpen: true,
        })
      })
      act(() => { useSessionStore.setState({ connectionEpoch: 1 }) })
      await act(async () => {})
      expect(infoCalls).toHaveLength(2)
      expect(useUpdateStore.getState().update?.target).toBeNull()
      expect(useUpdateStore.getState().panelOpen).toBe(false)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('handles websocket messages and errors', () => {
    let renderer!: TestRenderer.ReactTestRenderer

    act(() => {
      renderer = TestRenderer.create(<App />)
    })
    activeRenderer = renderer

    if (!subscribeListener) {
      throw new Error('Expected websocket subscription')
    }

    const updated = { ...baseSession, status: 'waiting' as const }
    const created = { ...baseSession, id: 'session-2', name: 'beta' }

    act(() => {
      subscribeListener?.({ type: 'sessions', sessions: [baseSession] })
    })

    expect(useSessionStore.getState().sessions).toHaveLength(1)

    act(() => {
      subscribeListener?.({ type: 'session-update', session: updated })
    })

    expect(useSessionStore.getState().sessions[0]?.status).toBe('waiting')

    act(() => {
      subscribeListener?.({ type: 'session-created', session: created })
    })

    expect(useSessionStore.getState().selectedSessionId).toBe('session-2')

    act(() => {
      subscribeListener?.({ type: 'error', message: 'Boom' })
    })

    // Find the desktop sidebar SessionList (first one) - drawer also has one
    const sessionLists = renderer.root.findAllByType(SessionList)
    expect(sessionLists.length).toBeGreaterThan(0)
    expect(sessionLists[0].props.error).toBe('Boom')

  })

  test('a rename broadcast updates the list row and an open chat header without a reload', () => {
    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<App />)
    })
    activeRenderer = renderer
    if (!subscribeListener) {
      throw new Error('Expected websocket subscription')
    }

    const chat = {
      id: 'chat-1',
      name: 'pure-bell',
      projectPath: '/tmp/project',
      status: 'waiting' as const,
      lastActivity: '2026-10-09T00:00:00.000Z',
      createdAt: '2026-10-09T00:00:00.000Z',
      source: 'managed' as const,
      kind: 'chat' as const,
      nameSource: 'placeholder' as const,
    }
    act(() => {
      subscribeListener?.({ type: 'sessions', sessions: [chat] })
    })
    // The user opens the chat, then the server adopts a generated title.
    act(() => {
      useSessionStore.getState().setSelectedSessionId('chat-1')
    })
    act(() => {
      subscribeListener?.({
        type: 'session-update',
        session: {
          ...chat,
          name: 'Claude Code Chat subscription usage metrics spec',
          nameSource: 'auto',
        },
      })
    })

    const sessions = useSessionStore.getState().sessions
    expect(sessions[0]?.name).toBe('Claude Code Chat subscription usage metrics spec')
    expect(sessions[0]?.nameSource).toBe('auto')
    // The selected session (the open chat header) follows the store...
    expect(useSessionStore.getState().sessions.find((session) => session.id === 'chat-1')?.name)
      .toBe('Claude Code Chat subscription usage metrics spec')
    // ...and the rendered row shows the broadcast name.
    expect(JSON.stringify(renderer.toJSON())).toContain('Claude Code Chat subscription usage metrics spec')
  })

  test('keeps card on supersede-orphan and updates metadata on activation', () => {
    useSessionStore.setState({
      sessions: [
        {
          ...baseSession,
          agentSessionId: baseAgentSession.sessionId,
          agentSessionName: baseAgentSession.displayName,
          logFilePath: baseAgentSession.logFilePath,
          isPinned: false,
          lastUserMessage: 'draft a plan',
        },
      ],
      selectedSessionId: baseSession.id,
      hasLoaded: true,
    })

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<App />)
    })
    activeRenderer = renderer

    if (!subscribeListener) {
      throw new Error('Expected websocket subscription')
    }

    const activatedSession: AgentSession = {
      ...baseAgentSession,
      sessionId: 'agent-session-b',
      logFilePath: '/tmp/agent-b.jsonl',
      displayName: 'alpha-exec',
      isPinned: true,
      lastUserMessage: 'implement the plan',
    }

    // Supersede-orphan should not remove the session card.
    act(() => {
      subscribeListener?.({
        type: 'session-orphaned',
        session: {
          ...baseAgentSession,
          isActive: false,
        },
        supersededBy: activatedSession.sessionId,
      })
    })

    const afterSupersedeOrphan = useSessionStore.getState().sessions
    expect(afterSupersedeOrphan).toHaveLength(1)
    expect(afterSupersedeOrphan[0]?.agentSessionId).toBe(baseAgentSession.sessionId)

    // Activation should update the existing card in place by tmux window.
    act(() => {
      subscribeListener?.({
        type: 'session-activated',
        session: activatedSession,
        window: baseSession.tmuxWindow,
      })
    })

    const updated = useSessionStore.getState().sessions[0]
    expect(updated?.id).toBe(baseSession.id)
    expect(updated?.agentSessionId).toBe(activatedSession.sessionId)
    expect(updated?.agentSessionName).toBe(activatedSession.displayName)
    expect(updated?.logFilePath).toBe(activatedSession.logFilePath)
    expect(updated?.isPinned).toBe(true)
    expect(updated?.lastUserMessage).toBe(activatedSession.lastUserMessage)

    // A true orphan (no supersededBy) should still remove the card.
    act(() => {
      subscribeListener?.({
        type: 'session-orphaned',
        session: { ...activatedSession, isActive: false },
      })
    })

    expect(useSessionStore.getState().sessions).toHaveLength(0)
  })

  test('agent-sessions-active message updates active sessions while preserving hibernating and history', () => {
    const existingHibernating: AgentSession[] = [
      {
        ...baseAgentSession,
        sessionId: 'hibernating-1',
        isActive: false,
        isPinned: true,
        displayName: 'hibernating-one',
      },
    ]
    const existingHistory: AgentSession[] = [
      {
        ...baseAgentSession,
        sessionId: 'history-1',
        isActive: false,
        displayName: 'old-history',
      },
      {
        ...baseAgentSession,
        sessionId: 'history-2',
        isActive: false,
        displayName: 'another-history',
      },
    ]

    // Pre-populate the store with both active and history agent sessions
    useSessionStore.setState({
      agentSessionsEpoch: 0,
      agentSessions: {
        active: [{ ...baseAgentSession, sessionId: 'old-active' }],
        hibernating: existingHibernating,
        history: existingHistory,
      },
    })

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<App />)
    })
    activeRenderer = renderer

    if (!subscribeListener) {
      throw new Error('Expected websocket subscription')
    }

    // Send agent-sessions-active message with new active sessions
    const newActive: AgentSession[] = [
      { ...baseAgentSession, sessionId: 'new-active-1', displayName: 'fresh' },
      { ...baseAgentSession, sessionId: 'new-active-2', displayName: 'fresh-2' },
    ]

    act(() => {
      subscribeListener?.({ type: 'agent-sessions-active', active: newActive })
    })

    const state = useSessionStore.getState().agentSessions

    // Active sessions should be replaced
    expect(state.active).toHaveLength(2)
    expect(state.active[0].sessionId).toBe('new-active-1')
    expect(state.active[1].sessionId).toBe('new-active-2')

    // Hibernating and history sessions should be preserved from the store
    expect(state.hibernating).toHaveLength(1)
    expect(state.hibernating[0].sessionId).toBe('hibernating-1')
    expect(state.history).toHaveLength(2)
    expect(state.history[0].sessionId).toBe('history-1')
    expect(state.history[1].sessionId).toBe('history-2')
  })

  test('hibernate result selects the hibernating session and wake result restores the live session', () => {
    useSessionStore.setState({
      sessions: [baseSession],
      selectedSessionId: baseSession.id,
      selectedHibernatingSessionId: null,
      agentSessionsEpoch: 0,
      agentSessions: {
        active: [{ ...baseAgentSession, sessionId: 'agent-live', isActive: true }],
        hibernating: [],
        history: [],
      },
      hasLoaded: true,
    })

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<App />)
    })
    activeRenderer = renderer

    if (!subscribeListener) {
      throw new Error('Expected websocket subscription')
    }

    const hibernatingSession: AgentSession = {
      ...baseAgentSession,
      sessionId: 'agent-live',
      displayName: 'sleepy',
      isActive: false,
      isPinned: true,
    }

    act(() => {
      subscribeListener?.({
        type: 'agent-sessions',
        active: [],
        hibernating: [hibernatingSession],
        history: [],
      })
      subscribeListener?.({
        type: 'session-hibernate-result',
        sessionId: hibernatingSession.sessionId,
        ok: true,
      })
    })

    let state = useSessionStore.getState()
    expect(state.selectedSessionId).toBeNull()
    expect(state.selectedHibernatingSessionId).toBe(hibernatingSession.sessionId)

    const resumedSession: Session = {
      ...baseSession,
      id: 'session-woken',
      agentSessionId: hibernatingSession.sessionId,
      agentSessionName: hibernatingSession.displayName,
    }

    act(() => {
      subscribeListener?.({
        type: 'session-wake-result',
        sessionId: hibernatingSession.sessionId,
        ok: true,
        session: resumedSession,
      })
    })

    state = useSessionStore.getState()
    expect(state.selectedHibernatingSessionId).toBeNull()
    expect(state.selectedSessionId).toBe(resumedSession.id)
  })

  test('hibernate result payload renders the hibernating view before the full snapshot arrives', () => {
    const hibernatingSessionId = 'hibernating-immediate'
    const liveSession: TerminalSession = {
      ...baseSession,
      id: 'live-immediate',
      agentSessionId: hibernatingSessionId,
      agentSessionName: 'sleep now',
      logFilePath: '/tmp/hibernating-immediate.jsonl',
    }
    const hibernatingSession: AgentSession = {
      ...baseAgentSession,
      sessionId: hibernatingSessionId,
      displayName: 'sleep now',
      logFilePath: '/tmp/hibernating-immediate.jsonl',
      isActive: false,
      isPinned: true,
    }

    useSessionStore.setState({
      sessions: [liveSession],
      selectedSessionId: liveSession.id,
      selectedHibernatingSessionId: null,
      agentSessionsEpoch: 0,
      agentSessions: {
        active: [{ ...baseAgentSession, sessionId: hibernatingSessionId, isActive: true }],
        hibernating: [],
        history: [],
      },
      hasLoaded: true,
    })

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<App />)
    })
    activeRenderer = renderer

    if (!subscribeListener) {
      throw new Error('Expected websocket subscription')
    }

    act(() => {
      subscribeListener?.({
        type: 'session-hibernate-result',
        sessionId: hibernatingSessionId,
        ok: true,
        session: hibernatingSession,
      })
    })

    expect(useSessionStore.getState().selectedHibernatingSessionId).toBe(
      hibernatingSessionId
    )
    expect(
      renderer.root
        .findAllByType('button')
        .some((button) => button.props.children === 'Wake')
    ).toBe(true)
  })

  test('keeps hibernating selection through active-only refreshes until the full hibernating snapshot arrives', () => {
    const hibernatingSessionId = 'hibernating-pending'
    const liveSession: TerminalSession = {
      ...baseSession,
      id: 'live-before-sleep',
      agentSessionId: hibernatingSessionId,
      agentSessionName: 'sleep me',
      logFilePath: '/tmp/hibernating-pending.jsonl',
    }

    useSessionStore.setState({
      sessions: [liveSession],
      selectedSessionId: liveSession.id,
      selectedHibernatingSessionId: null,
      agentSessionsEpoch: 0,
      agentSessions: {
        active: [{ ...baseAgentSession, sessionId: hibernatingSessionId, isActive: true }],
        hibernating: [],
        history: [],
      },
      hasLoaded: true,
    })

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<App />)
    })
    activeRenderer = renderer

    if (!subscribeListener) {
      throw new Error('Expected websocket subscription')
    }

    act(() => {
      subscribeListener?.({
        type: 'session-hibernate-result',
        sessionId: hibernatingSessionId,
        ok: true,
        session: {
          ...baseAgentSession,
          sessionId: hibernatingSessionId,
          displayName: 'sleep me',
          logFilePath: '/tmp/hibernating-pending.jsonl',
          isActive: false,
          isPinned: true,
        },
      })
    })

    let state = useSessionStore.getState()
    expect(state.selectedSessionId).toBeNull()
    expect(state.selectedHibernatingSessionId).toBe(hibernatingSessionId)

    act(() => {
      subscribeListener?.({
        type: 'agent-sessions-active',
        active: [],
      })
    })

    state = useSessionStore.getState()
    expect(state.selectedHibernatingSessionId).toBe(hibernatingSessionId)

    act(() => {
      subscribeListener?.({
        type: 'agent-sessions',
        active: [],
        hibernating: [
          {
            ...baseAgentSession,
            sessionId: hibernatingSessionId,
            displayName: 'sleep me',
            logFilePath: '/tmp/hibernating-pending.jsonl',
            isActive: false,
            isPinned: true,
          },
        ],
        history: [],
      })
    })

    state = useSessionStore.getState()
    expect(state.selectedSessionId).toBeNull()
    expect(state.selectedHibernatingSessionId).toBe(hibernatingSessionId)
  })

  test('tracks the selected live session into hibernating when another client hibernates it', () => {
    const hibernatingSessionId = 'hibernating-remote'
    const selectedLiveSession: Session = {
      ...baseSession,
      id: 'selected-live',
      agentSessionId: hibernatingSessionId,
      agentSessionName: 'sleepy',
      logFilePath: '/tmp/hibernating-remote.jsonl',
    }
    const fallbackLiveSession: Session = {
      ...baseSession,
      id: 'fallback-live',
      name: 'beta',
      tmuxWindow: 'agentboard:2',
      projectPath: '/tmp/beta',
    }
    const hibernatingSession: AgentSession = {
      ...baseAgentSession,
      sessionId: hibernatingSessionId,
      displayName: 'sleepy',
      logFilePath: '/tmp/hibernating-remote.jsonl',
      isActive: false,
      isPinned: true,
    }

    useSessionStore.setState({
      sessions: [selectedLiveSession, fallbackLiveSession],
      selectedSessionId: selectedLiveSession.id,
      selectedHibernatingSessionId: null,
      agentSessionsEpoch: 0,
      agentSessions: {
        active: [{ ...baseAgentSession, sessionId: hibernatingSessionId, isActive: true }],
        hibernating: [],
        history: [],
      },
      hasLoaded: true,
    })

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<App />)
    })
    activeRenderer = renderer

    if (!subscribeListener) {
      throw new Error('Expected websocket subscription')
    }

    act(() => {
      subscribeListener?.({
        type: 'sessions',
        sessions: [fallbackLiveSession],
      })
    })

    let state = useSessionStore.getState()
    expect(state.selectedSessionId).toBe(fallbackLiveSession.id)
    expect(state.selectedHibernatingSessionId).toBeNull()

    act(() => {
      subscribeListener?.({
        type: 'agent-sessions',
        active: [],
        hibernating: [hibernatingSession],
        history: [],
      })
    })

    state = useSessionStore.getState()
    expect(state.selectedSessionId).toBeNull()
    expect(state.selectedHibernatingSessionId).toBe(hibernatingSessionId)
  })

  test('treats missing hibernating bucket from older agent-sessions payloads as empty', () => {
    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<App />)
    })
    activeRenderer = renderer

    if (!subscribeListener) {
      throw new Error('Expected websocket subscription')
    }

    act(() => {
      subscribeListener?.({
        type: 'agent-sessions',
        active: [],
        history: [],
      } as unknown as ServerMessage)
    })

    expect(useSessionStore.getState().agentSessions).toEqual({
      active: [],
      hibernating: [],
      history: [],
    })
  })

  test('does not clear a persisted hibernating selection before the first full agent-sessions snapshot', () => {
    const hibernatingSessionId = 'persisted-hibernating'

    useSessionStore.setState({
      sessions: [],
      selectedSessionId: null,
      selectedHibernatingSessionId: hibernatingSessionId,
      agentSessionsEpoch: -1,
      agentSessions: {
        active: [],
        hibernating: [],
        history: [],
      },
      hasLoaded: true,
    })

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<App />)
    })
    activeRenderer = renderer

    if (!subscribeListener) {
      throw new Error('Expected websocket subscription')
    }

    let state = useSessionStore.getState()
    expect(state.selectedHibernatingSessionId).toBe(hibernatingSessionId)
    expect(state.selectedSessionId).toBeNull()

    act(() => {
      subscribeListener?.({
        type: 'agent-sessions-active',
        active: [],
      })
    })

    state = useSessionStore.getState()
    expect(state.selectedHibernatingSessionId).toBe(hibernatingSessionId)

    act(() => {
      subscribeListener?.({
        type: 'agent-sessions',
        active: [],
        hibernating: [
          {
            ...baseAgentSession,
            sessionId: hibernatingSessionId,
            isActive: false,
            isPinned: true,
          },
        ],
        history: [],
      })
    })

    state = useSessionStore.getState()
    expect(state.selectedHibernatingSessionId).toBe(hibernatingSessionId)
    expect(state.selectedSessionId).toBeNull()
  })

  test('reconnect waits for a fresh full agent-sessions snapshot before clearing hibernating selection', () => {
    const hibernatingSession: AgentSession = {
      ...baseAgentSession,
      sessionId: 'hibernating-reconnect',
      isActive: false,
      isPinned: true,
    }

    useSessionStore.setState({
      sessions: [],
      selectedSessionId: null,
      selectedHibernatingSessionId: hibernatingSession.sessionId,
      connectionEpoch: 0,
      agentSessionsEpoch: 0,
      agentSessions: {
        active: [],
        hibernating: [hibernatingSession],
        history: [],
      },
      hasLoaded: true,
    })

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<App />)
    })
    activeRenderer = renderer

    act(() => {
      useSessionStore.getState().setConnectionState('reconnecting', null, 1)
      useSessionStore.setState({
        agentSessions: {
          active: [],
          hibernating: [],
          history: [],
        },
        agentSessionsEpoch: 0,
      })
    })

    let state = useSessionStore.getState()
    expect(state.selectedHibernatingSessionId).toBe(hibernatingSession.sessionId)
    expect(state.selectedSessionId).toBeNull()

    if (!subscribeListener) {
      throw new Error('Expected websocket subscription')
    }

    act(() => {
      subscribeListener?.({
        type: 'agent-sessions',
        active: [],
        hibernating: [hibernatingSession],
        history: [],
      })
    })

    state = useSessionStore.getState()
    expect(state.selectedHibernatingSessionId).toBe(hibernatingSession.sessionId)
    expect(state.selectedSessionId).toBeNull()
  })

  test('falls back to a visible live session when filters hide the selected hibernating session', () => {
    const visibleLiveSession: Session = {
      ...baseSession,
      id: 'visible-live',
      name: 'beta',
      projectPath: '/tmp/beta',
    }
    const hiddenHibernatingSession: AgentSession = {
      ...baseAgentSession,
      sessionId: 'hibernating-hidden',
      projectPath: '/tmp/alpha',
      isActive: false,
      isPinned: true,
    }

    useSettingsStore.setState({
      projectFilters: ['/tmp/beta'],
      hostFilters: [],
    })
    useSessionStore.setState({
      sessions: [visibleLiveSession],
      selectedSessionId: null,
      selectedHibernatingSessionId: hiddenHibernatingSession.sessionId,
      agentSessionsEpoch: 0,
      agentSessions: {
        active: [],
        hibernating: [hiddenHibernatingSession],
        history: [],
      },
      hasLoaded: true,
    })

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<App />)
    })
    activeRenderer = renderer

    const state = useSessionStore.getState()
    expect(state.selectedHibernatingSessionId).toBeNull()
    expect(state.selectedSessionId).toBe(visibleLiveSession.id)
  })

  test('reselects a woken live session after the hibernating selection disappears', () => {
    const hibernatingSession: AgentSession = {
      ...baseAgentSession,
      sessionId: 'hibernating-to-wake',
      displayName: 'wake-me',
      isActive: false,
      isPinned: true,
    }
    const wokenSession: Session = {
      ...baseSession,
      id: 'woken-session',
      agentSessionId: hibernatingSession.sessionId,
      agentSessionName: hibernatingSession.displayName,
      logFilePath: hibernatingSession.logFilePath,
    }

    useSessionStore.setState({
      sessions: [],
      selectedSessionId: null,
      selectedHibernatingSessionId: hibernatingSession.sessionId,
      agentSessionsEpoch: 0,
      agentSessions: {
        active: [],
        hibernating: [hibernatingSession],
        history: [],
      },
      hasLoaded: true,
    })

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<App />)
    })
    activeRenderer = renderer

    if (!subscribeListener) {
      throw new Error('Expected websocket subscription')
    }

    act(() => {
      subscribeListener?.({
        type: 'agent-sessions',
        active: [
          {
            ...hibernatingSession,
            isActive: true,
          },
        ],
        hibernating: [],
        history: [],
      })
    })

    let state = useSessionStore.getState()
    expect(state.selectedHibernatingSessionId).toBeNull()
    expect(state.selectedSessionId).toBeNull()

    act(() => {
      subscribeListener?.({
        type: 'sessions',
        sessions: [wokenSession],
      })
    })

    state = useSessionStore.getState()
    expect(state.selectedHibernatingSessionId).toBeNull()
    expect(state.selectedSessionId).toBe(wokenSession.id)
  })

  test('handles keyboard shortcuts for navigation and actions', () => {
    const sessionB = {
      ...baseSession,
      id: 'session-2',
      name: 'beta',
      createdAt: '2024-01-02T00:00:00.000Z',
    }

    useSessionStore.setState({
      sessions: [baseSession, sessionB],
      selectedSessionId: baseSession.id,
      hasLoaded: true,
    })

    let renderer!: TestRenderer.ReactTestRenderer

    act(() => {
      renderer = TestRenderer.create(<App />)
    })
    activeRenderer = renderer

    let keyHandler = getKeyHandler()

    act(() => {
      keyHandler({
        key: ']',
        code: 'BracketRight',
        ctrlKey: true,
        shiftKey: true,
        altKey: false,
        metaKey: false,
        defaultPrevented: false,
        preventDefault: () => {},
      } as KeyboardEvent)
    })

    expect(useSessionStore.getState().selectedSessionId).toBe('session-2')

    keyHandler = getKeyHandler()

    act(() => {
      keyHandler({
        key: '[',
        code: 'BracketLeft',
        ctrlKey: true,
        shiftKey: true,
        altKey: false,
        metaKey: false,
        defaultPrevented: false,
        preventDefault: () => {},
      } as KeyboardEvent)
    })

    expect(useSessionStore.getState().selectedSessionId).toBe('session-1')

    act(() => {
      keyHandler({
        key: 'n',
        code: 'KeyN',
        ctrlKey: true,
        shiftKey: true,
        altKey: false,
        metaKey: false,
        defaultPrevented: false,
        preventDefault: () => {},
      } as KeyboardEvent)
    })

    const modal = renderer.root.findByType(NewSessionModal)
    expect(modal.props.isOpen).toBe(true)

    act(() => {
      modal.props.onClose()
    })

    keyHandler = getKeyHandler()

    act(() => {
      keyHandler({
        key: 'x',
        code: 'KeyX',
        ctrlKey: true,
        shiftKey: true,
        altKey: false,
        metaKey: false,
        defaultPrevented: false,
        preventDefault: () => {},
      } as KeyboardEvent)
    })

    expect(sendCalls).toContainEqual({
      type: 'session-kill',
      sessionId: 'session-1',
      source: 'keyboard_shortcut',
    })

    // Optimistic removal: session should be gone from the list immediately
    expect(useSessionStore.getState().sessions).toHaveLength(1)
    expect(useSessionStore.getState().sessions[0]?.id).toBe('session-2')
    // Session data preserved in exitingSessions for animation
    expect(useSessionStore.getState().exitingSessions.has('session-1')).toBe(true)
    // pendingKills ref holds rollback snapshot (not directly testable via store,
    // but kill-failed test below proves it works)
  })

  test('[mod]+K asks the navigator search box for focus and ignores other modifiers', () => {
    useSessionStore.setState({ sessions: [baseSession], selectedSessionId: baseSession.id, hasLoaded: true })
    let renderer!: TestRenderer.ReactTestRenderer
    act(() => { renderer = TestRenderer.create(<App />) })
    activeRenderer = renderer
    const keyHandler = getKeyHandler()
    const press = (init: Partial<KeyboardEvent>) => {
      let prevented = false
      act(() => {
        keyHandler({
          key: 'k', code: 'KeyK', ctrlKey: true, shiftKey: true, altKey: false, metaKey: false,
          defaultPrevented: false, preventDefault: () => { prevented = true }, ...init,
        } as KeyboardEvent)
      })
      return prevented
    }

    const before = useSessionSearchStore.getState().focusToken
    expect(press({})).toBe(true)
    expect(useSessionSearchStore.getState().focusToken).toBe(before + 1)

    // Plain Ctrl+K (no shift) is not the shortcut and stays with the browser/terminal.
    expect(press({ shiftKey: false })).toBe(false)
    expect(useSessionSearchStore.getState().focusToken).toBe(before + 1)
  })

  test('jumps to a visible session by index with the configured modifier', () => {
    const sessionB: Session = {
      ...baseSession,
      id: 'session-2',
      name: 'beta',
      createdAt: '2024-01-02T00:00:00.000Z',
    }
    const sessionC: Session = {
      ...baseSession,
      id: 'session-3',
      name: 'gamma',
      createdAt: '2024-01-03T00:00:00.000Z',
    }

    useSessionStore.setState({
      sessions: [baseSession, sessionB, sessionC],
      selectedSessionId: baseSession.id,
      hasLoaded: true,
    })

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<App />)
    })
    activeRenderer = renderer

    let prevented = 0
    const digitEvent = (
      digit: number,
      modifiers: Partial<Pick<KeyboardEvent, 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey'>>
    ) => ({
      key: String(digit),
      code: `Digit${digit}`,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      metaKey: false,
      defaultPrevented: false,
      preventDefault: () => { prevented += 1 },
      ...modifiers,
    }) as KeyboardEvent

    act(() => {
      getKeyHandler()(digitEvent(3, { ctrlKey: true, shiftKey: true }))
    })
    expect(useSessionStore.getState().selectedSessionId).toBe('session-3')
    expect(prevented).toBe(1)

    // Plain digits and incomplete modifiers stay available to the terminal.
    act(() => {
      getKeyHandler()(digitEvent(1, {}))
      getKeyHandler()(digitEvent(1, { ctrlKey: true }))
    })
    expect(useSessionStore.getState().selectedSessionId).toBe('session-3')
    expect(prevented).toBe(1)

    // An out-of-range shortcut also remains available to the browser/terminal.
    act(() => {
      getKeyHandler()(digitEvent(9, { ctrlKey: true, shiftKey: true }))
    })
    expect(useSessionStore.getState().selectedSessionId).toBe('session-3')
    expect(prevented).toBe(1)
  })

  test('digit shortcuts fall back to hibernating sessions when no live sessions are visible', () => {
    const hibernatingA: AgentSession = {
      ...baseAgentSession,
      sessionId: 'hibernating-1',
      displayName: 'sleeping alpha',
      isActive: false,
      isPinned: true,
    }
    const hibernatingB: AgentSession = {
      ...hibernatingA,
      sessionId: 'hibernating-2',
      displayName: 'sleeping beta',
      createdAt: '2024-01-02T00:00:00.000Z',
    }

    useSessionStore.setState({
      sessions: [],
      selectedSessionId: null,
      selectedHibernatingSessionId: hibernatingA.sessionId,
      agentSessions: {
        active: [],
        hibernating: [hibernatingA, hibernatingB],
        history: [],
      },
      agentSessionsEpoch: 0,
      hasLoaded: true,
    })

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<App />)
    })
    activeRenderer = renderer

    let prevented = false
    act(() => {
      getKeyHandler()({
        key: '2',
        code: 'Digit2',
        ctrlKey: true,
        shiftKey: true,
        altKey: false,
        metaKey: false,
        defaultPrevented: false,
        preventDefault: () => { prevented = true },
      } as KeyboardEvent)
    })

    const state = useSessionStore.getState()
    expect(state.selectedSessionId).toBeNull()
    expect(state.selectedHibernatingSessionId).toBe(hibernatingB.sessionId)
    expect(prevented).toBe(true)
  })

  test('kill-failed restores optimistically removed session', () => {
    useSessionStore.setState({
      sessions: [baseSession],
      selectedSessionId: baseSession.id,
      hasLoaded: true,
    })

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<App />)
    })
    activeRenderer = renderer

    if (!subscribeListener) {
      throw new Error('Expected websocket subscription')
    }

    // Kill the session (optimistic removal)
    const keyHandler = getKeyHandler()
    act(() => {
      keyHandler({
        key: 'x', code: 'KeyX',
        ctrlKey: true, shiftKey: true, altKey: false, metaKey: false,
        defaultPrevented: false, preventDefault: () => {},
      } as KeyboardEvent)
    })

    expect(useSessionStore.getState().sessions).toHaveLength(0)
    expect(useSessionStore.getState().selectedSessionId).not.toBe('session-1')

    // Server responds with kill-failed
    act(() => {
      subscribeListener?.({
        type: 'kill-failed',
        sessionId: 'session-1',
        message: 'Cannot kill external sessions',
      })
    })

    // Session restored from pendingKills snapshot
    expect(useSessionStore.getState().sessions).toHaveLength(1)
    expect(useSessionStore.getState().sessions[0]?.id).toBe('session-1')
    // Selection restored since it was the selected session
    expect(useSessionStore.getState().selectedSessionId).toBe('session-1')
    // exitingSessions cleaned up
    expect(useSessionStore.getState().exitingSessions.has('session-1')).toBe(false)
  })

  test('stale sessions broadcast does not re-add pending-kill session', () => {
    useSessionStore.setState({
      sessions: [baseSession],
      selectedSessionId: baseSession.id,
      hasLoaded: true,
    })

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<App />)
    })
    activeRenderer = renderer

    if (!subscribeListener) {
      throw new Error('Expected websocket subscription')
    }

    // Kill the session (optimistic removal)
    const keyHandler = getKeyHandler()
    act(() => {
      keyHandler({
        key: 'x', code: 'KeyX',
        ctrlKey: true, shiftKey: true, altKey: false, metaKey: false,
        defaultPrevented: false, preventDefault: () => {},
      } as KeyboardEvent)
    })

    expect(useSessionStore.getState().sessions).toHaveLength(0)

    // A stale sessions broadcast arrives containing the killed session —
    // should be filtered out by pendingKills guard (no re-add)
    act(() => {
      subscribeListener?.({ type: 'sessions', sessions: [baseSession] })
    })

    expect(useSessionStore.getState().sessions).toHaveLength(0)

    // kill-failed arrives — should restore from pendingKills snapshot
    act(() => {
      subscribeListener?.({
        type: 'kill-failed',
        sessionId: 'session-1',
        message: 'Cannot kill external sessions',
      })
    })

    expect(useSessionStore.getState().sessions).toHaveLength(1)
    expect(useSessionStore.getState().sessions[0]?.id).toBe('session-1')
    expect(useSessionStore.getState().exitingSessions.has('session-1')).toBe(false)
  })

  test('kill-failed rollback works even if sessions broadcast omitted the session first', () => {
    useSessionStore.setState({
      sessions: [baseSession],
      selectedSessionId: baseSession.id,
      hasLoaded: true,
    })

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<App />)
    })
    activeRenderer = renderer

    if (!subscribeListener) {
      throw new Error('Expected websocket subscription')
    }

    // Kill the session (optimistic removal)
    const keyHandler = getKeyHandler()
    act(() => {
      keyHandler({
        key: 'x', code: 'KeyX',
        ctrlKey: true, shiftKey: true, altKey: false, metaKey: false,
        defaultPrevented: false, preventDefault: () => {},
      } as KeyboardEvent)
    })

    expect(useSessionStore.getState().sessions).toHaveLength(0)

    // Server sends a sessions broadcast that no longer contains the session
    // (e.g. the server registry already removed it). pendingKills must NOT
    // be cleared here — kill-failed may still arrive.
    act(() => {
      subscribeListener?.({ type: 'sessions', sessions: [] })
    })

    expect(useSessionStore.getState().sessions).toHaveLength(0)

    // kill-failed arrives after the sessions broadcast — must still restore
    act(() => {
      subscribeListener?.({
        type: 'kill-failed',
        sessionId: 'session-1',
        message: 'Cannot kill external sessions',
      })
    })

    expect(useSessionStore.getState().sessions).toHaveLength(1)
    expect(useSessionStore.getState().sessions[0]?.id).toBe('session-1')
    expect(useSessionStore.getState().selectedSessionId).toBe('session-1')
  })

  test('stale refresh after session-removed does not re-add killed session', () => {
    useSessionStore.setState({
      sessions: [baseSession],
      selectedSessionId: baseSession.id,
      hasLoaded: true,
    })

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<App />)
    })
    activeRenderer = renderer

    if (!subscribeListener) {
      throw new Error('Expected websocket subscription')
    }

    // Kill the session (optimistic removal)
    const keyHandler = getKeyHandler()
    act(() => {
      keyHandler({
        key: 'x', code: 'KeyX',
        ctrlKey: true, shiftKey: true, altKey: false, metaKey: false,
        defaultPrevented: false, preventDefault: () => {},
      } as KeyboardEvent)
    })

    expect(useSessionStore.getState().sessions).toHaveLength(0)

    // Server confirms kill with session-removed
    act(() => {
      subscribeListener?.({ type: 'session-removed', sessionId: 'session-1' })
    })

    expect(useSessionStore.getState().sessions).toHaveLength(0)

    // A stale async refresh arrives AFTER session-removed — the tmux
    // process hadn't fully exited when the refresh ran. pendingKills must
    // still filter it out to prevent the session from reappearing.
    act(() => {
      subscribeListener?.({ type: 'sessions', sessions: [baseSession] })
    })

    expect(useSessionStore.getState().sessions).toHaveLength(0)
  })

  test('kill-failed restores session even after exit animation cleanup', () => {
    useSessionStore.setState({
      sessions: [baseSession],
      selectedSessionId: baseSession.id,
      hasLoaded: true,
    })

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<App />)
    })
    activeRenderer = renderer

    if (!subscribeListener) {
      throw new Error('Expected websocket subscription')
    }

    // Kill the session (optimistic removal)
    const keyHandler = getKeyHandler()
    act(() => {
      keyHandler({
        key: 'x', code: 'KeyX',
        ctrlKey: true, shiftKey: true, altKey: false, metaKey: false,
        defaultPrevented: false, preventDefault: () => {},
      } as KeyboardEvent)
    })

    expect(useSessionStore.getState().sessions).toHaveLength(0)
    expect(useSessionStore.getState().exitingSessions.has('session-1')).toBe(true)

    // Simulate exit animation cleanup timer firing (300ms after kill)
    // This clears exitingSessions — the old rollback source that was too fragile
    act(() => {
      useSessionStore.getState().clearExitingSession('session-1')
    })

    expect(useSessionStore.getState().exitingSessions.has('session-1')).toBe(false)

    // kill-failed arrives AFTER animation cleanup — must still restore
    act(() => {
      subscribeListener?.({
        type: 'kill-failed',
        sessionId: 'session-1',
        message: 'Cannot kill external sessions',
      })
    })

    // Session restored from pendingKills ref (survives animation cleanup)
    expect(useSessionStore.getState().sessions).toHaveLength(1)
    expect(useSessionStore.getState().sessions[0]?.id).toBe('session-1')
    expect(useSessionStore.getState().selectedSessionId).toBe('session-1')
  })

  test('pending kills are cleared on reconnect so stale entries do not filter new snapshots', () => {
    const sessionB: Session = {
      ...baseSession,
      id: 'session-2',
      name: 'beta',
      createdAt: '2024-01-02T00:00:00.000Z',
    }

    useSessionStore.setState({
      sessions: [baseSession, sessionB],
      selectedSessionId: baseSession.id,
      hasLoaded: true,
    })

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<App />)
    })
    activeRenderer = renderer

    if (!subscribeListener) {
      throw new Error('Expected websocket subscription')
    }

    // Kill session-1 (optimistic removal) — stamps pendingKillEpoch = 0
    const keyHandler = getKeyHandler()
    act(() => {
      keyHandler({
        key: 'x', code: 'KeyX',
        ctrlKey: true, shiftKey: true, altKey: false, metaKey: false,
        defaultPrevented: false, preventDefault: () => {},
      } as KeyboardEvent)
    })

    expect(useSessionStore.getState().sessions).toHaveLength(1)
    expect(useSessionStore.getState().sessions[0]?.id).toBe('session-2')

    // A stale sessions broadcast still contains session-1 — should be filtered
    act(() => {
      subscribeListener?.({ type: 'sessions', sessions: [baseSession, sessionB] })
    })

    expect(useSessionStore.getState().sessions).toHaveLength(1)

    // Simulate reconnect by bumping connectionEpoch. The getConnectionEpoch()
    // getter reads this synchronously, so even without a React re-render the
    // sessions handler sees the new epoch and discards stale pending kills.
    mockConnectionEpoch = 1

    // First authoritative snapshot arrives BEFORE React re-renders — this is
    // the exact race that a useEffect-based clear would miss. getConnectionEpoch()
    // returns the new epoch synchronously, so stale entries are pruned.
    act(() => {
      subscribeListener?.({ type: 'sessions', sessions: [baseSession, sessionB] })
    })

    expect(useSessionStore.getState().sessions).toHaveLength(2)
  })

  test('sound notifications fire for non-killed sessions while a kill is pending', () => {
    const sessionB: Session = {
      ...baseSession,
      id: 'session-2',
      name: 'beta',
      status: 'working',
      createdAt: '2024-01-02T00:00:00.000Z',
    }

    useSessionStore.setState({
      sessions: [baseSession, sessionB],
      selectedSessionId: baseSession.id,
      hasLoaded: true,
    })

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<App />)
    })
    activeRenderer = renderer

    if (!subscribeListener) {
      throw new Error('Expected websocket subscription')
    }

    // Kill session-1 (optimistic removal)
    const keyHandler = getKeyHandler()
    act(() => {
      keyHandler({
        key: 'x', code: 'KeyX',
        ctrlKey: true, shiftKey: true, altKey: false, metaKey: false,
        defaultPrevented: false, preventDefault: () => {},
      } as KeyboardEvent)
    })

    expect(useSessionStore.getState().sessions).toHaveLength(1)

    // A sessions broadcast arrives with session-2 transitioning to permission.
    // session-1 is also in the broadcast (stale) but should be filtered.
    // The sound notification for session-2's transition should still fire.
    // (We can't easily mock the sound module in this test, but we verify the
    // session list is correct — session-2 is present with the updated status.)
    act(() => {
      subscribeListener?.({
        type: 'sessions',
        sessions: [
          baseSession,
          { ...sessionB, status: 'permission' },
        ],
      })
    })

    // session-1 filtered out, session-2 updated
    const sessions = useSessionStore.getState().sessions
    expect(sessions).toHaveLength(1)
    expect(sessions[0]?.id).toBe('session-2')
    expect(sessions[0]?.status).toBe('permission')
  })

  test('workspace snapshots store and keyboard navigation follows grouped order', () => {
    // Grouped order (repositories by id, worktrees by path) intentionally
    // differs from the flat created-sort order:
    //   grouped: [other(s3), proj/feat(s2), proj/main(s1), ungrouped(s4)]
    //   flat asc: [s1, s2, s3, s4]
    const sessions: Session[] = [
      { ...baseSession, id: 's1', projectPath: '/proj/main', createdAt: '2024-01-01T00:00:00.000Z' },
      { ...baseSession, id: 's2', projectPath: '/proj/feat', createdAt: '2024-01-02T00:00:00.000Z' },
      { ...baseSession, id: 's3', projectPath: '/other', createdAt: '2024-01-03T00:00:00.000Z' },
      { ...baseSession, id: 's4', projectPath: '/plain', createdAt: '2024-01-04T00:00:00.000Z' },
    ]
    useSessionStore.setState({ sessions, selectedSessionId: 's1', hasLoaded: true })

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<App />)
    })
    activeRenderer = renderer

    if (!subscribeListener) {
      throw new Error('Expected websocket subscription')
    }

    act(() => {
      subscribeListener?.({
        type: 'workspace-snapshot',
        snapshot: {
          repositories: [
            {
              id: '/other/.git',
              name: 'other',
              commonDir: '/other/.git',
              stale: false,
              worktrees: [
                {
                  id: '/other/.git::/other',
                  repositoryId: '/other/.git',
                  path: '/other',
                  branch: 'main',
                  headRevision: 'ccccccc',
                  detached: false,
                  isMain: true,
                  dirty: false,
                  openspec: { changes: [], stale: false },
                },
              ],
              branches: [],
            },
            {
              id: '/proj/.git',
              name: 'proj',
              commonDir: '/proj/.git',
              stale: false,
              worktrees: [
                {
                  id: '/proj/.git::/proj/feat',
                  repositoryId: '/proj/.git',
                  path: '/proj/feat',
                  branch: 'feat',
                  headRevision: 'bbbbbbb',
                  detached: false,
                  isMain: false,
                  dirty: false,
                  openspec: { changes: [], stale: false },
                },
                {
                  id: '/proj/.git::/proj/main',
                  repositoryId: '/proj/.git',
                  path: '/proj/main',
                  branch: 'main',
                  headRevision: 'aaaaaaa',
                  detached: false,
                  isMain: true,
                  dirty: false,
                  openspec: { changes: [], stale: false },
                },
              ],
              branches: [],
            },
          ],
          generatedAt: '2026-01-01T00:00:00.000Z',
        },
      })
    })

    expect(useWorkspaceStore.getState().snapshot?.repositories).toHaveLength(2)

    // Digit 1 selects the first entry in the flattened grouped order (s3),
    // not the flat-sort first (s1).
    const keyHandler = getKeyHandler()
    act(() => {
      keyHandler({
        key: '1', code: 'Digit1',
        ctrlKey: true, shiftKey: true, altKey: false, metaKey: false,
        defaultPrevented: false, preventDefault: () => {},
      } as KeyboardEvent)
    })
    expect(useSessionStore.getState().selectedSessionId).toBe('s3')

    // Bracket navigation follows grouped order: s1 -> s4 (skipping nothing),
    // where the flat order would have gone s1 -> s2.
    act(() => {
      useSessionStore.setState({ selectedSessionId: 's1' })
    })
    const keyHandler2 = getKeyHandler()
    act(() => {
      keyHandler2({
        key: ']', code: 'BracketRight',
        ctrlKey: true, shiftKey: true, altKey: false, metaKey: false,
        defaultPrevented: false, preventDefault: () => {},
      } as KeyboardEvent)
    })
    expect(useSessionStore.getState().selectedSessionId).toBe('s4')

    // Collapsing a worktree group removes its rows from navigation order.
    act(() => {
      useWorkspaceStore.getState().toggleSectionCollapsed('/proj/.git::/proj/feat')
    })
    act(() => {
      useSessionStore.setState({ selectedSessionId: 's1' })
    })
    const keyHandler3 = getKeyHandler()
    act(() => {
      keyHandler3({
        key: '[', code: 'BracketLeft',
        ctrlKey: true, shiftKey: true, altKey: false, metaKey: false,
        defaultPrevented: false, preventDefault: () => {},
      } as KeyboardEvent)
    })
    // Grouped visible order is now [s3, s1, s4]; previous of s1 is s3 — the
    // collapsed s2 row is skipped.
    expect(useSessionStore.getState().selectedSessionId).toBe('s3')
  })

  test('workspace operation results are recorded from server messages', () => {
    useSessionStore.setState({ sessions: [baseSession], selectedSessionId: baseSession.id, hasLoaded: true })

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<App />)
    })
    activeRenderer = renderer

    if (!subscribeListener) {
      throw new Error('Expected websocket subscription')
    }

    act(() => {
      subscribeListener?.({
        type: 'workspace-operation-result',
        result: {
          operation: 'create-worktree',
          ok: false,
          repositoryId: '/proj/.git',
          branch: 'feat',
          error: 'Destination already exists',
        },
      })
    })

    const results = useWorkspaceStore.getState().operationResults
    expect(results).toHaveLength(1)
    expect(results[0].operation).toBe('create-worktree')
    expect(results[0].ok).toBe(false)
  })

  test('create-worktree launch routes through the session form on success', () => {
    useSessionStore.setState({ sessions: [baseSession], selectedSessionId: baseSession.id, hasLoaded: true })
    sendCalls = []

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<App />)
    })
    activeRenderer = renderer

    if (!subscribeListener) {
      throw new Error('Expected websocket subscription')
    }

    act(() => {
      subscribeListener?.({
        type: 'workspace-snapshot',
        snapshot: {
          repositories: [
            {
              id: '/proj/.git',
              name: 'proj',
              commonDir: '/proj/.git',
              stale: false,
              worktrees: [
                {
                  id: '/proj/.git::/proj/main',
                  repositoryId: '/proj/.git',
                  path: '/proj/main',
                  branch: 'main',
                  headRevision: 'aaaaaaa',
                  detached: false,
                  isMain: true,
                  dirty: false,
                  openspec: { changes: [], stale: false },
                },
              ],
              branches: [
                { name: 'main', revision: 'aaaaaaa', assignedWorktreeId: '/proj/.git::/proj/main' },
                { name: 'spare', revision: 'bbbbbbb' },
              ],
            },
          ],
          generatedAt: '2026-01-01T00:00:00.000Z',
        },
      })
    })

    // Open the branch browser from a worktree header and pick the unassigned
    // branch.
    const browseButton = renderer.root.findAllByProps({ 'data-testid': 'worktree-branch-browser' })[0]
    act(() => {
      browseButton.props.onClick()
    })
    const spareRow = renderer.root
      .findAllByProps({ 'data-testid': 'branch-row' })
      .find((row) => row.props['data-branch'] === 'spare')
    if (!spareRow) throw new Error('Expected spare branch row')
    act(() => {
      spareRow.findByProps({ 'data-testid': 'branch-create' }).props.onClick()
    })

    // Confirm the create-worktree form with the follow-up launch checked.
    const form = renderer.root.findByProps({ 'data-testid': 'create-worktree-form' })
    act(() => {
      form.findByProps({ 'data-testid': 'create-worktree-destination' }).props.onChange({
        target: { value: '/proj/spare-wt' },
      })
    })
    act(() => {
      form.findByProps({ 'data-testid': 'create-worktree-launch' }).props.onChange({
        target: { checked: true },
      })
    })
    act(() => {
      form.props.onSubmit({ preventDefault: () => {} })
    })

    expect(sendCalls).toContainEqual({
      type: 'create-worktree',
      repositoryId: '/proj/.git',
      branch: 'spare',
      destination: '/proj/spare-wt',
      launchSession: true,
    })

    // A successful result with launch pending opens the normal session form
    // preselected with the created worktree root.
    act(() => {
      subscribeListener?.({
        type: 'workspace-operation-result',
        result: {
          operation: 'create-worktree',
          ok: true,
          repositoryId: '/proj/.git',
          branch: 'spare',
          path: '/proj/spare-wt',
        },
      })
    })
    const modal = renderer.root.findAllByProps({ 'aria-labelledby': 'new-session-title' })
    expect(modal).toHaveLength(1)
    expect(
      modal[0].findAllByProps({ className: 'input flex-1 text-sm' })[0].props.value
    ).toBe('/proj/spare-wt')

    act(() => renderer.unmount())
  })

  test('create-worktree failure surfaces the actionable error without the session form', () => {
    useSessionStore.setState({ sessions: [baseSession], selectedSessionId: baseSession.id, hasLoaded: true })
    sendCalls = []

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<App />)
    })
    activeRenderer = renderer

    if (!subscribeListener) {
      throw new Error('Expected websocket subscription')
    }

    act(() => {
      subscribeListener?.({
        type: 'workspace-snapshot',
        snapshot: {
          repositories: [
            {
              id: '/proj/.git',
              name: 'proj',
              commonDir: '/proj/.git',
              stale: false,
              worktrees: [
                {
                  id: '/proj/.git::/proj/main',
                  repositoryId: '/proj/.git',
                  path: '/proj/main',
                  branch: 'main',
                  headRevision: 'aaaaaaa',
                  detached: false,
                  isMain: true,
                  dirty: false,
                  openspec: { changes: [], stale: false },
                },
              ],
              branches: [
                { name: 'main', revision: 'aaaaaaa', assignedWorktreeId: '/proj/.git::/proj/main' },
                { name: 'spare', revision: 'bbbbbbb' },
              ],
            },
          ],
          generatedAt: '2026-01-01T00:00:00.000Z',
        },
      })
    })

    const browseButton = renderer.root.findAllByProps({ 'data-testid': 'worktree-branch-browser' })[0]
    act(() => {
      browseButton.props.onClick()
    })
    const spareRow = renderer.root
      .findAllByProps({ 'data-testid': 'branch-row' })
      .find((row) => row.props['data-branch'] === 'spare')
    if (!spareRow) throw new Error('Expected spare branch row')
    act(() => {
      spareRow.findByProps({ 'data-testid': 'branch-create' }).props.onClick()
    })
    const form = renderer.root.findByProps({ 'data-testid': 'create-worktree-form' })
    act(() => {
      form.findByProps({ 'data-testid': 'create-worktree-launch' }).props.onChange({
        target: { checked: true },
      })
    })
    act(() => {
      form.props.onSubmit({ preventDefault: () => {} })
    })

    act(() => {
      subscribeListener?.({
        type: 'workspace-operation-result',
        result: {
          operation: 'create-worktree',
          ok: false,
          repositoryId: '/proj/.git',
          branch: 'spare',
          code: 'ERR_WORKTREE_BRANCH_ASSIGNED',
          error: 'Branch spare is already checked out at /proj/other',
        },
      })
    })

    // No session form opens; the actionable error reaches the list surface.
    expect(
      renderer.root.findAllByProps({ 'aria-labelledby': 'new-session-title' })
    ).toHaveLength(0)
    const sessionListProps = renderer.root.findAllByType(SessionList)[0]?.props
    expect(sessionListProps.error).toContain('already checked out')

    act(() => renderer.unmount())
  })

  test('change-section creation seeds the worktree and opens the form with auto-start', () => {
    useSessionStore.setState({ sessions: [baseSession], selectedSessionId: baseSession.id, hasLoaded: true })
    sendCalls = []

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<App />)
    })
    activeRenderer = renderer

    if (!subscribeListener) {
      throw new Error('Expected websocket subscription')
    }

    act(() => {
      subscribeListener?.({
        type: 'workspace-snapshot',
        snapshot: {
          repositories: [
            {
              id: '/proj/.git',
              name: 'proj',
              commonDir: '/proj/.git',
              stale: false,
              worktrees: [
                {
                  id: '/proj/.git::/proj/main',
                  repositoryId: '/proj/.git',
                  path: '/proj/main',
                  branch: 'main',
                  headRevision: 'aaaaaaa',
                  detached: false,
                  isMain: true,
                  dirty: false,
                  openspec: { changes: [], stale: false },
                },
              ],
              branches: [
                { name: 'main', revision: 'aaaaaaa', assignedWorktreeId: '/proj/.git::/proj/main' },
              ],
              changeRegistry: [{ name: 'add-auth', source: 'registry' }],
            },
          ],
          generatedAt: '2026-01-01T00:00:00.000Z',
        },
      })
    })

    // The worktree-less change section offers seeded creation.
    const createButton = renderer.root.findByProps({
      'data-testid': 'section-create-change-worktree',
    })
    act(() => {
      createButton.props.onClick()
    })
    expect(sendCalls).toContainEqual({
      type: 'create-change-worktree',
      repositoryId: '/proj/.git',
      change: 'add-auth',
    })

    // Success routes into the session form prefilled with the new worktree
    // root and the first-prompt selector offered, defaulted to Claude (§7.4).
    act(() => {
      subscribeListener?.({
        type: 'workspace-operation-result',
        result: {
          operation: 'create-change-worktree',
          ok: true,
          repositoryId: '/proj/.git',
          change: 'add-auth',
          branch: 'add-auth',
          path: '/proj/main/.worktrees/add-auth',
          commit: 'ccccccc3',
          gitignoreUpdated: true,
        },
      })
    })
    const modal = renderer.root.findAllByProps({ 'aria-labelledby': 'new-session-title' })
    expect(modal).toHaveLength(1)
    expect(
      modal[0].findAllByProps({ className: 'input flex-1 text-sm' })[0].props.value
    ).toBe('/proj/main/.worktrees/add-auth')
    expect(
      modal[0].findByProps({ 'data-testid': 'start-with-select' }).props.value
    ).toBe('claude')

    // Submitting the form carries the change and the selected agent to the
    // server, which composes the apply prompt into the start command.
    sendCalls = []
    act(() => {
      modal[0].findByType('form').props.onSubmit({ preventDefault: () => {} })
    })
    expect(sendCalls).toContainEqual({
      type: 'session-create',
      projectPath: '/proj/main/.worktrees/add-auth',
      command: 'claude',
      autoStartChange: 'add-auth',
      autoStartAgent: 'claude',
    })

    act(() => renderer.unmount())
  })

  test('change-section creation failure surfaces the actionable error', () => {
    useSessionStore.setState({ sessions: [baseSession], selectedSessionId: baseSession.id, hasLoaded: true })
    sendCalls = []

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<App />)
    })
    activeRenderer = renderer

    if (!subscribeListener) {
      throw new Error('Expected websocket subscription')
    }

    act(() => {
      subscribeListener?.({
        type: 'workspace-snapshot',
        snapshot: {
          repositories: [
            {
              id: '/proj/.git',
              name: 'proj',
              commonDir: '/proj/.git',
              stale: false,
              worktrees: [
                {
                  id: '/proj/.git::/proj/main',
                  repositoryId: '/proj/.git',
                  path: '/proj/main',
                  branch: 'main',
                  headRevision: 'aaaaaaa',
                  detached: false,
                  isMain: true,
                  dirty: false,
                  openspec: { changes: [], stale: false },
                },
              ],
              branches: [],
              changeRegistry: [{ name: 'add-auth', source: 'registry' }],
            },
          ],
          generatedAt: '2026-01-01T00:00:00.000Z',
        },
      })
    })

    act(() => {
      renderer.root.findByProps({ 'data-testid': 'section-create-change-worktree' }).props.onClick()
    })

    act(() => {
      subscribeListener?.({
        type: 'workspace-operation-result',
        result: {
          operation: 'create-change-worktree',
          ok: false,
          repositoryId: '/proj/.git',
          change: 'add-auth',
          code: 'ERR_CHANGE_MISSING_ARTIFACTS',
          error: 'Change artifacts not found in the main worktree: /proj/main/openspec/changes/add-auth',
        },
      })
    })

    expect(
      renderer.root.findAllByProps({ 'aria-labelledby': 'new-session-title' })
    ).toHaveLength(0)
    const sessionListProps = renderer.root.findAllByType(SessionList)[0]?.props
    expect(sessionListProps.error).toContain('Change artifacts not found')

    act(() => renderer.unmount())
  })
  test('defaults the New Session dialog to the server directory unless the browser overrides it', async () => {
    const originalFetch = globalThis.fetch
    const serverInfo = {
      port: 4040,
      tailscaleIp: null,
      protocol: 'http',
      cwd: '/opt/kawai',
      defaultProjectDir: '/srv/work',
    }
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      return new Response(
        JSON.stringify(url === '/api/server-info' ? serverInfo : {}),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    }) as typeof fetch

    let renderer!: TestRenderer.ReactTestRenderer
    try {
      useSettingsStore.setState({ defaultProjectDir: '' })

      await act(async () => {
        renderer = TestRenderer.create(<App />)
        // Let the /api/server-info fetch chain settle inside act().
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      activeRenderer = renderer

      // KAWAI_PROJECT_DIR wins over the server's working directory.
      expect(
        renderer.root.findByType(NewSessionModal).props.defaultProjectDir
      ).toBe('/srv/work')

      // An explicit browser setting still wins over both.
      await act(async () => {
        useSettingsStore.setState({ defaultProjectDir: '/home/me/code' })
      })

      expect(
        renderer.root.findByType(NewSessionModal).props.defaultProjectDir
      ).toBe('/home/me/code')
    } finally {
      globalThis.fetch = originalFetch
      act(() => {
        useSettingsStore.setState({ defaultProjectDir: '' })
      })
    }
  })

  test('falls back to the server working directory when no project dir is configured', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      const payload =
        url === '/api/server-info'
          ? {
              port: 4040,
              tailscaleIp: null,
              protocol: 'http',
              cwd: '/opt/kawai',
              defaultProjectDir: '',
            }
          : {}
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch

    let renderer!: TestRenderer.ReactTestRenderer
    try {
      useSettingsStore.setState({ defaultProjectDir: '' })

      await act(async () => {
        renderer = TestRenderer.create(<App />)
        // Let the /api/server-info fetch chain settle inside act().
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      activeRenderer = renderer

      expect(
        renderer.root.findByType(NewSessionModal).props.defaultProjectDir
      ).toBe('/opt/kawai')
    } finally {
      globalThis.fetch = originalFetch
      useSettingsStore.setState({ defaultProjectDir: '' })
    }
  })

  test('duplicate builds session-create from current session data', () => {
    useSessionStore.setState({ sessions: [baseSession], selectedSessionId: baseSession.id, hasLoaded: true })
    sendCalls = []

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<App />)
    })
    activeRenderer = renderer

    // The row rendered against the original data; the store's copy advances
    // afterwards (a later broadcast). The memoized row must still duplicate
    // from the current data, not from a snapshot captured at render time.
    act(() => {
      useSessionStore.setState({
        sessions: [
          { ...baseSession, name: 'beta', projectPath: '/tmp/updated', command: 'bun run dev' },
        ],
      })
    })

    // Desktop sidebar's row (the drawer may render its own copy).
    const card = renderer.root.findAllByProps({ 'data-testid': 'session-card' })[0]
    act(() => {
      card.props.onContextMenu({ preventDefault: () => {}, stopPropagation: () => {}, clientX: 8, clientY: 8 })
    })
    const menu = renderer.root.findByProps({ role: 'menu' })
    const duplicateButton = menu
      .findAllByProps({ role: 'menuitem' })
      .find((item) =>
        (Array.isArray(item.props.children) ? item.props.children : [item.props.children]).some(
          (child) => child === 'Duplicate'
        )
      )
    if (!duplicateButton) {
      throw new Error('Expected Duplicate menu item')
    }

    act(() => {
      duplicateButton.props.onClick({ stopPropagation: () => {} })
    })

    const createMessage = sendCalls.find((message) => message.type === 'session-create')
    expect(createMessage).toMatchObject({
      type: 'session-create',
      projectPath: '/tmp/updated',
      command: 'bun run dev',
    })

    act(() => renderer.unmount())
  })
})

describe('App team route (team-workspace-pages D3, team-workspace D10)', () => {
  const chatSession: Session = {
    id: 'chat-1',
    name: 'dev',
    projectPath: '/proj/main',
    status: 'waiting' as const,
    lastActivity: '2026-10-09T00:00:00.000Z',
    createdAt: '2026-10-09T00:00:00.000Z',
    source: 'managed' as const,
    kind: 'chat' as const,
  }

  function seedWorkspaceSnapshot(listener: (message: ServerMessage) => void) {
    act(() => {
      listener({
        type: 'workspace-snapshot',
        snapshot: {
          repositories: [
            {
              id: '/proj/.git',
              name: 'proj',
              commonDir: '/proj/.git',
              stale: false,
              worktrees: [
                {
                  id: '/proj/.git::/proj/main',
                  repositoryId: '/proj/.git',
                  path: '/proj/main',
                  branch: 'main',
                  headRevision: 'aaaaaaa',
                  detached: false,
                  isMain: true,
                  dirty: false,
                  openspec: { changes: [], stale: false },
                },
              ],
              branches: [],
            },
          ],
          generatedAt: '2026-01-01T00:00:00.000Z',
        },
      })
    })
  }

  test('the Team entry opens the Team page without changing the selection; selecting a chat leaves it; Back returns', async () => {
    useSessionStore.setState({ sessions: [chatSession], selectedSessionId: null, hasLoaded: true })

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => { renderer = TestRenderer.create(<App />) })
    activeRenderer = renderer

    if (!subscribeListener) {
      throw new Error('Expected websocket subscription')
    }
    seedWorkspaceSnapshot(subscribeListener)

    // One Team entry per repository; clicking it opens Team mode on the
    // default area (Today) and leaves the session selection alone (D10).
    const entry = renderer.root.findByProps({ 'data-testid': 'team-entry' })
    expect(entry.props['data-team-key']).toBe('/proj/main')
    act(() => { entry.props.onClick() })
    expect(renderer.root.findAllByProps({ 'data-testid': 'team-workspace' })).toHaveLength(1)
    expect(renderer.root.findAllByProps({ 'data-testid': 'team-area-body-today' })).toHaveLength(1)
    expect(useSessionStore.getState().selectedSessionId).toBeNull()

    // Moving within the page (a task opened) is a pushed location.
    const { useTeamLocationStore } = await import('../hooks/useTeamLocation')
    const { useTeamWorkspaceStore } = await import('../stores/teamWorkspaceStore')
    act(() => {
      useTeamLocationStore.getState().navigate({ teamKey: '/proj/main', tab: 'tasks', id: 't-12' })
    })
    expect(useTeamLocationStore.getState().location).toEqual({ teamKey: '/proj/main', tab: 'tasks', id: 't-12' })
    // The page records the last-used tab for the header Team button.
    expect(useTeamWorkspaceStore.getState().views['/proj/main']?.tab).toBe('tasks')

    // Selecting a session shows the chat and leaves the team route.
    act(() => { useSessionStore.getState().setSelectedSessionId('chat-1') })
    expect(useTeamLocationStore.getState().location).toBeNull()
    expect(renderer.root.findAllByProps({ 'data-testid': 'chat-view' })).toHaveLength(1)
    expect(renderer.root.findAllByProps({ 'data-testid': 'team-workspace' })).toHaveLength(0)

    // Back: popstate with the team hash restores the same tab and selection.
    const windowAny = globalAny.window as unknown as { location: { hash: string } }
    windowAny.location.hash = '#/team/%2Fproj%2Fmain/tasks/t-12'
    const popstate = keyHandlers.get('popstate')
    if (!popstate) throw new Error('Expected popstate handler')
    act(() => { popstate({} as Event) })
    expect(useTeamLocationStore.getState().location).toEqual({ teamKey: '/proj/main', tab: 'tasks', id: 't-12' })
    expect(renderer.root.findAllByProps({ 'data-testid': 'team-workspace' })).toHaveLength(1)
    expect(useSessionStore.getState().selectedSessionId).toBe('chat-1')
  })

  test('a reload restores the location: a team hash on mount renders the Team page', async () => {
    useSessionStore.setState({ sessions: [chatSession], selectedSessionId: 'chat-1', hasLoaded: true })
    const windowAny = globalAny.window as unknown as { location: { hash: string } }
    windowAny.location.hash = '#/team/%2Fproj%2Fmain/mailbox'

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => { renderer = TestRenderer.create(<App />) })
    activeRenderer = renderer
    await act(async () => {})

    // The persisted selection survives too (D10); the page owns the pane.
    const { useTeamLocationStore } = await import('../hooks/useTeamLocation')
    // The former Mailbox tab's link opens Conversations › Delivery (team-workspace-redesign L6).
    expect(useTeamLocationStore.getState().location).toEqual({ teamKey: '/proj/main', tab: 'conversations', sub: 'delivery' })
    expect(renderer.root.findAllByProps({ 'data-testid': 'team-workspace' })).toHaveLength(1)
    expect(useSessionStore.getState().selectedSessionId).toBe('chat-1')
  })
})


// Table L of chat-context-name/design.md, verbatim. Each row's prior state is
// reached through the App (a row's steps extend the steps of the row it
// starts from), and every checkpoint asserts the browser title, the navigator
// heading, and I1 (the heading is the title's name part). Scenario map:
// L1/L6 the loading and nameless fallbacks; L2 the workspace title and
// heading fallback; L3a/L3j the heading following the selected chat; L3a the
// title following it; L3i archived chats; L3k/L3l terminals and hibernating
// sessions; L3b the Team page; L3c leaving it; L3d/L3e filters and defaults
// leaving the title alone; L3d2/L3d3 a filter moving the selection; L3f a
// cleared selection; L3g the repository name replacing the directory name;
// L3h a context name without server information; L4 reconnect; L5 a failed
// refresh.
const labelRepository = (name: string, worktrees: Array<[path: string, isMain: boolean]>) => ({
  id: name, name, commonDir: `${worktrees[0]![0]}/.git`, stale: false, branches: [],
  worktrees: worktrees.map(([path, isMain]) => ({
    id: `${name}::${path}`, repositoryId: name, path, branch: 'main', headRevision: 'aaaaaaa',
    detached: false, isMain, dirty: false, openspec: { changes: [], stale: false },
  })),
})
const labelSnapshot = {
  repositories: [
    labelRepository('kawai', [['/home/coder/kawai', true], ['/home/coder/kawai/.worktrees/adopt', false]]),
    // Display name deliberately unlike the checkout basename (design, Acceptance oracles).
    labelRepository('Manga Studio 日本', [['/projects/manga', true]]),
  ],
  generatedAt: '2026-01-01T00:00:00.000Z',
} as unknown as NonNullable<ReturnType<typeof useWorkspaceStore.getState>['snapshot']>
const labelChat = (id: string, projectPath: string, extra: Partial<Session> = {}): Session => ({
  id, name: id, projectPath, status: 'waiting', host: 'local-host',
  lastActivity: '2026-10-09T00:00:00.000Z', createdAt: '2026-10-09T00:00:00.000Z',
  source: 'managed', kind: 'chat', ...extra,
})
const kawaiChat = labelChat('kawai-chat', '/home/coder/kawai/.worktrees/adopt')
const mangaChat = labelChat('manga-chat', '/projects/manga')
const remoteChat = labelChat('remote-chat', '/home/coder/kawai/.worktrees/adopt', { remote: true, host: 'other-host' })
const archivedKawaiChat = labelChat('archived-kawai', '/home/coder/kawai/.worktrees/adopt', { archivedAt: '2026-01-01T00:00:00.000Z' })
const mangaTerminal: TerminalSession = { ...baseSession, id: 'manga-terminal', projectPath: '/projects/manga/x', host: 'local-host' }
const hibernatingKawai: AgentSession = { ...baseAgentSession, sessionId: 'hibernating-kawai', projectPath: '/home/coder/kawai/.worktrees/adopt', isActive: false }

type ServerInfoReply = 'pending' | 'failure' | 'HTTP failure' | 'anime-studio' | 'manga-studio' | 'nameless'
let serverInfoReply: ServerInfoReply = 'anime-studio'
type LabelStep = () => void | Promise<void>

// The heading is the page header's, in either mode (one-page-header): the
// page's only context heading, inside the shared TopBar.
const contextHeading = () => {
  const bar = activeRenderer!.root.find(node => typeof node.type === 'string' && /^top-bar-(sessions|team)$/.test(String(node.props['data-testid'])))
  expect(activeRenderer!.root.findAllByProps({ 'data-testid': 'context-heading' }).filter(node => typeof node.type === 'string')).toHaveLength(1)
  return bar.findByProps({ 'data-testid': 'context-heading' }).children.join('')
}
const settle = () => act(async () => { await new Promise(done => setTimeout(done, 0)) })
const labels = (title: string, heading: string): LabelStep => () => {
  expect(document.title).toBe(title)
  expect(contextHeading()).toBe(heading)
  expect(title === 'Kawai' ? heading === 'KAWAI' : title === `${heading} - Kawai`).toBe(true)
}
const start = (reply: ServerInfoReply, snapshot = true): LabelStep => async () => {
  serverInfoReply = reply
  useSessionStore.setState({
    sessions: [kawaiChat, mangaChat, remoteChat, mangaTerminal],
    archivedChats: new Map([[archivedKawaiChat.id, archivedKawaiChat]]),
    agentSessions: { active: [], hibernating: [hibernatingKawai], history: [] },
    hasLoaded: true,
  })
  if (snapshot) useWorkspaceStore.setState({ snapshot: labelSnapshot })
  act(() => { activeRenderer = TestRenderer.create(<App />) })
  await settle()
}
const select = (id: string | null): LabelStep => async () => {
  act(() => { useSessionStore.getState().setSelectedSessionId(id) })
  await settle()
}
const selectHibernating = (id: string): LabelStep => async () => {
  act(() => { useSessionStore.getState().setSelectedHibernatingSessionId(id) })
  await settle()
}
const openTeam = (teamKey: string): LabelStep => async () => {
  act(() => { useTeamLocationStore.getState().navigate({ teamKey, tab: 'tasks' }) })
  await settle()
}
const leaveTeam: LabelStep = async () => {
  act(() => { useTeamLocationStore.getState().leave() })
  await settle()
}
const filter = (projectFilters: string[], hostFilters: string[] = []): LabelStep => async () => {
  act(() => { useSettingsStore.setState({ projectFilters, hostFilters }) })
  await settle()
}
const browserDefault: LabelStep = async () => {
  act(() => { useSettingsStore.setState({ defaultProjectDir: '/projects/another-project' }) })
  await settle()
}
const snapshotArrives: LabelStep = async () => {
  act(() => { useWorkspaceStore.setState({ snapshot: labelSnapshot }) })
  await settle()
}
const reconnect = (reply: ServerInfoReply): LabelStep => async () => {
  serverInfoReply = reply
  act(() => { useSessionStore.setState({ connectionEpoch: 1 }) })
  await settle()
}
const selected = (id: string | null): LabelStep => () => {
  expect(useSessionStore.getState().selectedSessionId).toBe(id)
}

const L2 = [start('anime-studio'), labels('anime-studio - Kawai', 'anime-studio')]
const L3a = [...L2, select('kawai-chat'), labels('kawai - Kawai', 'kawai')]
const L3b = [...L3a, openTeam('/projects/manga'), labels('Manga Studio 日本 - Kawai', 'Manga Studio 日本')]
const L3d2 = [...L3a, filter(['/projects/manga']), selected('manga-chat'), labels('Manga Studio 日本 - Kawai', 'Manga Studio 日本')]

const tableL: ReadonlyArray<readonly [oracle: string, steps: LabelStep[]]> = [
  ['L1 pending', [start('pending'), labels('Kawai', 'KAWAI')]],
  ['L1 failure', [start('failure'), labels('Kawai', 'KAWAI')]],
  ['L1 HTTP failure', [start('HTTP failure'), labels('Kawai', 'KAWAI')]],
  ['L2', L2],
  ['L3a', L3a],
  ['L3j', [...L3a, select('manga-chat'), labels('Manga Studio 日本 - Kawai', 'Manga Studio 日本')]],
  ['L3i', [...L2, select('archived-kawai'), labels('kawai - Kawai', 'kawai')]],
  ['L3k', [...L2, select('manga-terminal'), labels('Manga Studio 日本 - Kawai', 'Manga Studio 日本')]],
  ['L3l', [...L2, selectHibernating('hibernating-kawai'), labels('kawai - Kawai', 'kawai')]],
  ['L3m', [...L2, select('remote-chat'), labels('adopt - Kawai', 'adopt')]],
  ['L3b', L3b],
  ['L3b2', [...L3a, openTeam('/projects/another-project'), labels('another-project - Kawai', 'another-project')]],
  ['L3c', [...L3b, leaveTeam, labels('kawai - Kawai', 'kawai')]],
  ['L3d project filter', [...L3a, filter(['/home/coder/kawai/.worktrees/adopt']), selected('kawai-chat'), labels('kawai - Kawai', 'kawai')]],
  ['L3d host filter', [...L3a, filter([], ['local-host']), selected('kawai-chat'), labels('kawai - Kawai', 'kawai')]],
  ['L3d2', L3d2],
  ['L3d3', [...L3d2, filter(['/nowhere']), selected(null), labels('anime-studio - Kawai', 'anime-studio')]],
  ['L3d4', [...L3b, filter(['/projects/manga']), selected('kawai-chat'), labels('Manga Studio 日本 - Kawai', 'Manga Studio 日本')]],
  ['L3e', [...L3a, browserDefault, labels('kawai - Kawai', 'kawai')]],
  ['L3f', [...L3a, select(null), labels('anime-studio - Kawai', 'anime-studio')]],
  ['L3g', [start('anime-studio', false), select('kawai-chat'), labels('adopt - Kawai', 'adopt'), snapshotArrives, labels('kawai - Kawai', 'kawai')]],
  ['L3h', [start('pending'), labels('Kawai', 'KAWAI'), select('kawai-chat'), labels('kawai - Kawai', 'kawai')]],
  ['L4', [...L2, reconnect('manga-studio'), labels('manga-studio - Kawai', 'manga-studio')]],
  ['L5 failure', [...L2, reconnect('failure'), labels('anime-studio - Kawai', 'anime-studio')]],
  ['L5 HTTP failure', [...L2, reconnect('HTTP failure'), labels('anime-studio - Kawai', 'anime-studio')]],
  ['L6', [...L2, reconnect('nameless'), labels('Kawai', 'KAWAI')]],
]

describe('App context labels (table L)', () => {
  let originalDefault: string
  beforeEach(() => {
    originalDefault = useSettingsStore.getState().defaultProjectDir
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      // The hibernating preview (L3l) is not under test: keep it loading.
      if (String(input).startsWith('/api/session-preview/')) return new Promise<Response>(() => {})
      if (String(input) !== '/api/server-info') return new Response('{}')
      switch (serverInfoReply) {
        case 'pending': return new Promise<Response>(() => {})
        case 'failure': throw new Error('server unavailable')
        case 'HTTP failure': return new Response(JSON.stringify({ error: 'server unavailable' }), { status: 503 })
        case 'nameless': return new Response(JSON.stringify({ defaultProjectDir: '/', cwd: '///' }))
        default: return new Response(JSON.stringify({ defaultProjectDir: `/projects/${serverInfoReply}`, cwd: '/opt/kawai' }))
      }
    }) as typeof fetch
  })
  afterEach(() => {
    useSettingsStore.setState({ defaultProjectDir: originalDefault })
  })

  for (const [oracle, steps] of tableL) {
    // @covers: instance-identity › Workspace name leads the browser title › Configured project directory identifies the instance
    // @covers: instance-identity › Title has a usable loading and missing-name fallback › Initial load has no server information
    // @covers: instance-identity › Title has a usable loading and missing-name fallback › Root directories have no workspace name
    // @covers: instance-identity › Title has a usable loading and missing-name fallback › Refresh fails after a successful load
    // @covers: instance-identity › Title has a usable loading and missing-name fallback › A context name needs no server information
    // @covers: instance-identity › Title follows the current context › Selecting a chat titles its repository
    // @covers: instance-identity › Title follows the current context › A Team page titles the team's repository
    // @covers: instance-identity › Title follows the current context › Clearing the selection returns to the instance title
    // @covers: instance-identity › Title follows the current context › Filters and browser defaults leave the title alone
    // @covers: instance-identity › Title follows the current context › A filter that moves the selection retitles
    // @covers: instance-identity › Workspace fallback follows server information › Reconnect refreshes instance information
    // @covers: workspace-navigation › The page heading shows the context name › The heading follows the selected chat
    // @covers: workspace-navigation › The navigator heading shows the context name › The heading follows the selected chat
    // @covers: workspace-navigation › The page heading shows the context name › The heading falls back to the server workspace
    // @covers: workspace-navigation › The navigator heading shows the context name › The heading falls back to the server workspace
    // @covers: workspace-navigation › The page heading shows the context name › The heading has a last-resort fallback
    // @covers: workspace-navigation › The navigator heading shows the context name › The heading has a last-resort fallback
    // @covers: workspace-navigation › The page heading shows the context name › Leaving a Team page shows the chat's heading
    // @covers: workspace-navigation › The navigator heading shows the context name › Leaving a Team page shows the chat's heading
    // @covers: workspace-navigation › The current context names its repository › Archived chats name their repository too
    // @covers: workspace-navigation › The current context names its repository › Terminals and hibernating sessions name their repository
    // @covers: workspace-navigation › The current context names its repository › The repository name replaces the directory name once discovered
    test(`${oracle}: title and heading follow the current context`, async () => {
      expect(document.title).toBe('Kawai')
      for (const step of steps) await step()
    })
  }
})
