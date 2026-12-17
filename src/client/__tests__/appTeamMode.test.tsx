// Drive Team mode through App's real router, stores and shells with a fake
// browser socket and terminal.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { ServerMessage, Session } from '@shared/types'
import type { TeamWorkspaceSnapshot } from '@shared/teamWorkspace'
import SessionList from '../components/SessionList'
import SettingsModal from '../components/SettingsModal'
import { toastManager } from '../components/Toast'
import { useSessionStore } from '../stores/sessionStore'
import { useSettingsStore } from '../stores/settingsStore'
import { useWorkspaceStore } from '../stores/workspaceStore'
import { useTeamWorkspaceDataStore } from '../stores/teamWorkspaceDataStore'
import { mergeArchiveRows, useArchiveRowsStore } from '../stores/archivedChatRows'

mock.module('@xterm/xterm', () => ({ Terminal: class {
  cols = 80; rows = 24; options = {}; buffer = { active: { viewportY: 0, baseY: 0 } }; element = null
  loadAddon() {} open() {} reset() {} onData() {} onScroll() {} attachCustomKeyEventHandler() { return true }
  attachCustomWheelEventHandler() { return true } write() {} scrollToBottom() {} focus() {} hasSelection() { return false }
  getSelection() { return '' } dispose() {} refresh() {}
} }))
mock.module('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }))
mock.module('@xterm/addon-clipboard', () => ({ ClipboardAddon: class {} }))
mock.module('@xterm/addon-webgl', () => ({ WebglAddon: class { dispose() {} } }))
mock.module('@xterm/addon-search', () => ({ SearchAddon: class {} }))
mock.module('@xterm/addon-serialize', () => ({ SerializeAddon: class {} }))
mock.module('@xterm/addon-progress', () => ({ ProgressAddon: class {} }))
mock.module('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }))

let sent: Array<Record<string, unknown>> = []
const subscribers = new Set<(message: ServerMessage) => void>()
const socket = {
  sendMessage: (message: Record<string, unknown>) => { sent.push(message) },
  subscribe: (listener: (message: ServerMessage) => void) => { subscribers.add(listener); return () => { subscribers.delete(listener) } },
  getConnectionEpoch: () => 0,
}
const actualWebSocket = await import('../hooks/useWebSocket')
mock.module('../hooks/useWebSocket', () => ({
  ...actualWebSocket,
  useWebSocket: () => socket,
}))

const { resetTeamLocationForTests, useTeamLocationStore } = await import('../hooks/useTeamLocation')
const { useTeamWorkspaceStore } = await import('../stores/teamWorkspaceStore')
const { openParticipantChat } = await import('../components/chat/openParticipant')
const { default: App } = await import('../App')

const globalAny = globalThis as typeof globalThis & { window?: Window & typeof globalThis; document?: Document; navigator?: Navigator; localStorage?: Storage }
const saved = { window: globalAny.window, document: globalAny.document, navigator: globalAny.navigator, localStorage: globalAny.localStorage, fetch: globalThis.fetch }
const listeners = new Map<string, Set<(event: Event) => void>>()
const fakeLocation = { hash: '', pathname: '/', search: '' }
let pushes: string[] = []
let replaces: string[] = []
let renderer: TestRenderer.ReactTestRenderer | null = null
let focused: string | null = null

const storage = (): Storage => {
  const map = new Map<string, string>()
  return { getItem: key => map.get(key) ?? null, setItem: (key, value) => { map.set(key, value) }, removeItem: key => { map.delete(key) },
    clear: () => map.clear(), key: index => [...map.keys()][index] ?? null, get length() { return map.size } } as Storage
}

const chat = (id: string, projectPath: string, extra: Partial<Session> = {}): Session => ({
  id, name: id, projectPath, status: 'waiting', lastActivity: '2026-10-09T00:00:00.000Z',
  createdAt: '2026-10-09T00:00:00.000Z', source: 'managed', kind: 'chat', ...extra,
})
const repository = (name: string, path: string) => ({
  id: `${path}/.git`, name, commonDir: `${path}/.git`, stale: false, branches: [],
  worktrees: [{ id: `${path}/.git::${path}`, repositoryId: `${path}/.git`, path, branch: 'main', headRevision: 'aaaaaaa',
    detached: false, isMain: true, dirty: false, openspec: { changes: [], stale: false } }],
})
const snapshot = { repositories: [repository('proj', '/proj/main'), repository('other', '/other/main')], generatedAt: '2026-01-01T00:00:00.000Z' }
const c1 = chat('c1', '/proj/main')
const c2 = chat('c2', '/proj/main/.worktrees/feat')
const c3 = chat('c3', '/proj/main')
const T = { teamKey: '/proj/main', tab: 'tasks' as const, id: 't-12' }

const empty = { items: [] }
const teamSnapshot = (attention: TeamWorkspaceSnapshot['attention'], tasks: TeamWorkspaceSnapshot['tasks'] = []): TeamWorkspaceSnapshot => ({
  tasks, attention, members: [], approvalDefault: null, autoRequestedBy: [], directory: [],
  summary: { since: '2026-10-14T00:00:00.000Z', completedResults: empty, capacityWaits: empty, approvals: empty,
    uncertainDeliveries: empty, finishedTurnsWithoutResult: empty, outbound: empty,
    landings: empty, stops: empty, stallAlerts: empty, decisions: empty, overrides: empty, leadRevisions: empty, leadPlanActions: empty },
})
const approvalItem = (sessionId: string) => ({ id: `approval:${sessionId}:r1`, kind: 'approval', cause: 'Approval requested: Bash',
  owner: { kind: 'session' as const, id: sessionId, label: sessionId }, impact: {}, nextAction: 'Answer approval',
  link: { kind: 'chat' as const, id: sessionId }, requiresHuman: true })

// The chat header's base-ui Switch tests its ref with `instanceof HTMLElement`;
// the renderer has no DOM, so a placeholder class stands in (node mocks are
// never instances of it, which base-ui treats as a non-element) and is
// removed after the file.
const hadHTMLElement = 'HTMLElement' in globalThis
beforeAll(() => { if (!hadHTMLElement) (globalThis as { HTMLElement?: unknown }).HTMLElement = class {} })
afterAll(() => { if (!hadHTMLElement) delete (globalThis as { HTMLElement?: unknown }).HTMLElement })

beforeEach(() => {
  sent = []
  subscribers.clear()
  listeners.clear()
  pushes = []
  replaces = []
  focused = null
  fakeLocation.hash = ''
  globalAny.localStorage = storage()
  globalAny.navigator = { platform: 'MacIntel', userAgent: 'Chrome', maxTouchPoints: 0, clipboard: { writeText: () => Promise.resolve() }, vibrate: () => true } as unknown as Navigator
  globalAny.document = { title: 'Kawai', addEventListener: () => {}, removeEventListener: () => {}, documentElement: { setAttribute: () => {} },
    querySelector: () => null, body: { style: {} } } as unknown as Document
  globalAny.window = {
    addEventListener: (event: string, handler: (event: Event) => void) => {
      const set = listeners.get(event) ?? new Set()
      set.add(handler)
      listeners.set(event, set)
    },
    removeEventListener: (event: string, handler: (event: Event) => void) => { listeners.get(event)?.delete(handler) },
    setTimeout: (() => 1) as unknown as typeof setTimeout, clearTimeout: (() => {}) as typeof clearTimeout,
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    devicePixelRatio: 1,
    // base-ui reads the element's window class too (`ownerWindow(el).HTMLElement`).
    HTMLElement: (globalThis as { HTMLElement?: unknown }).HTMLElement,
    location: fakeLocation,
    history: {
      pushState: (_s: unknown, _t: string, url: string) => { pushes.push(url); fakeLocation.hash = url.startsWith('#') ? url : '' },
      replaceState: (_s: unknown, _t: string, url: string) => { replaces.push(url); fakeLocation.hash = url.startsWith('#') ? url : '' },
    },
  } as unknown as Window & typeof globalThis
  globalThis.fetch = (async () => new Response('{}')) as unknown as typeof fetch
  useArchiveRowsStore.setState(useArchiveRowsStore.getInitialState(), true)
  useTeamWorkspaceStore.setState(useTeamWorkspaceStore.getInitialState())
  useTeamWorkspaceDataStore.setState({ views: {}, seen: new Set() })
  useSessionStore.setState({
    sessions: [c1, c2, c3], archivedChats: new Map(), archivedCount: 0,
    agentSessions: { active: [], hibernating: [], history: [] }, agentSessionsEpoch: -1,
    selectedSessionId: 'c1', selectedHibernatingSessionId: null, hasLoaded: true, connectionStatus: 'connected',
    connectionEpoch: 0, connectionError: null, selectionEpoch: 0,
  })
  mergeArchiveRows([c1, c2, c3], [])
  useWorkspaceStore.setState({ snapshot: snapshot as never, lastError: null, operationResults: [], collapsedSectionIds: [] })
  useSettingsStore.setState({ projectFilters: [], hostFilters: [], shortcutModifier: 'auto' })
  resetTeamLocationForTests()
})

afterEach(() => {
  if (renderer) act(() => { renderer?.unmount() })
  renderer = null
  resetTeamLocationForTests()
  globalAny.window = saved.window
  globalAny.document = saved.document
  globalAny.navigator = saved.navigator
  globalAny.localStorage = saved.localStorage
  globalThis.fetch = saved.fetch
  useSettingsStore.setState({ projectFilters: [], hostFilters: [] })
})

const mountApp = () => {
  act(() => {
    renderer = TestRenderer.create(<App />, {
      createNodeMock: element => ({ focus: () => { focused = (element.props['data-testid'] as string | undefined) ?? String(element.type) }, scrollIntoView: () => {} }),
    })
  })
  return renderer!
}
const byTestId = (testId: string) => renderer!.root.findAll(node => node.props['data-testid'] === testId && typeof node.type === 'string')
const one = (testId: string) => {
  const found = byTestId(testId)
  if (found.length !== 1) throw new Error(`expected one ${testId}, found ${found.length}`)
  return found[0]!
}
const location = () => useTeamLocationStore.getState().location
const fire = (event: string, payload: Partial<KeyboardEvent> = {}) => act(() => {
  for (const handler of listeners.get(event) ?? []) handler({ defaultPrevented: false, preventDefault: () => {}, ...payload } as unknown as Event)
})
const back = (hash: string) => { fakeLocation.hash = hash; fire('popstate') }
const textOf = (node: TestRenderer.ReactTestInstance | string): string => typeof node === 'string' ? node : node.children.map(textOf).join('')

describe('SH — shell mount', () => {
  // @covers: team-workspace › Team mode has its own shell › Team mode hides the session navigator
  test('SH1–SH2: a team hash mounts only TeamShell; no team hash mounts only SessionsShell', () => {
    fakeLocation.hash = '#/team/%2Fproj%2Fmain/today'
    mountApp()
    expect(byTestId('team-shell')).toHaveLength(1)
    expect(byTestId('sessions-shell')).toHaveLength(0)
    expect(renderer!.root.findAllByType(SessionList)).toHaveLength(0)
    expect(byTestId('top-bar-sessions')).toHaveLength(0)
    expect(useSessionStore.getState().selectedSessionId).toBe('c1')
    // SH2: leaving the route mounts the Sessions shell and no Team shell.
    act(() => { one('mode-sessions').props.onClick() })
    expect(byTestId('team-shell')).toHaveLength(0)
    expect(byTestId('sessions-shell')).toHaveLength(1)
    expect(renderer!.root.findAllByType(SessionList)).toHaveLength(1)
  })

  // @covers: team-workspace › Team mode has its own shell › Team mode hides the session navigator
  test('SH1: a cold load at a team hash never commits the Sessions shell, the header, or the navigator first', async () => {
    fakeLocation.hash = '#/team/%2Fproj%2Fmain/today'
    const commits: Array<{ team: number; sessions: number; lists: number; headers: number }> = []
    const observe = () => commits.push({ team: byTestId('team-shell').length, sessions: byTestId('sessions-shell').length,
      lists: renderer!.root.findAllByType(SessionList).length, headers: byTestId('top-bar-sessions').length })
    // Outside act the first commit is observable before its effects run.
    renderer = TestRenderer.create(<App />, { createNodeMock: () => ({ focus: () => {}, scrollIntoView: () => {} }) })
    observe()
    await act(async () => { await Promise.resolve() })
    observe()
    expect(commits[0]).toEqual({ team: 0, sessions: 0, lists: 0, headers: 0 })
    expect(commits[1]).toEqual({ team: 1, sessions: 0, lists: 0, headers: 0 })
  })

  test('SH3: a filtered-out selection is not corrected while Team mode shows; it is on return', () => {
    useSettingsStore.setState({ projectFilters: ['/other/main'] })
    useSessionStore.setState({ sessions: [c1, chat('o1', '/other/main')] })
    mergeArchiveRows([chat('o1', '/other/main')], [])
    fakeLocation.hash = '#/team/%2Fproj%2Fmain/tasks'
    mountApp()
    expect(byTestId('team-shell')).toHaveLength(1)
    expect(useSessionStore.getState().selectedSessionId).toBe('c1')
    act(() => { one('mode-sessions').props.onClick() })
    // Back in Sessions the filtered-live fallback runs as before (CX1, I5).
    expect(useSessionStore.getState().selectedSessionId).toBe('o1')
  })

  test('checkpoint failure path: a malformed key renders no route and does not throw', () => {
    fakeLocation.hash = '#/team/%E0%A4/tasks'
    mountApp()
    expect(location()).toBeNull()
    expect(byTestId('sessions-shell')).toHaveLength(1)
    expect(replaces).toEqual([])
  })

  test('checkpoint failure path: a legacy Members link replaces into Agents without a history entry', () => {
    fakeLocation.hash = '#/team/%2Fproj%2Fmain/members'
    mountApp()
    expect(location()).toEqual({ teamKey: '/proj/main', tab: 'agents' })
    expect([replaces, pushes]).toEqual([['#/team/%2Fproj%2Fmain/agents'], []])
    expect(byTestId('team-members')).toHaveLength(1)
  })
})

describe('M — mode switch', () => {
  // @covers: team-workspace › Team mode has its own shell › Team mode hides the session navigator
  // @covers: team-workspace › Team mode has its own shell › Switching back restores the chat
  // @covers: team-workspace › A Team workspace opens at repository level, independent of the selected chat › The workspace survives chat selection
  test('M1, M3, M8: Team reopens the last location without changing the chat; Sessions restores it with one entry; Back returns', () => {
    mountApp()
    act(() => { useTeamLocationStore.getState().navigate(T) })
    act(() => { one('mode-sessions').props.onClick() })
    expect(location()).toBeNull()
    // M1: Sessions, chat c1, last team location T → Team shows T; the selection stays c1.
    act(() => { one('mode-team').props.onClick() })
    expect(location()).toEqual(T)
    expect(useSessionStore.getState().selectedSessionId).toBe('c1')
    // Full width without the navigator: the shell takes the row's free space
    // (flex-1) and sets no width of its own; the page header holds the team
    // switcher and no New session.
    expect(renderer!.root.findAllByType(SessionList)).toHaveLength(0)
    const shellClasses = String(one('team-shell').props.className).split(/\s+/)
    expect(shellClasses).toContain('flex-1')
    expect(shellClasses.filter(name => /^(w|max-w|basis)-/.test(name))).toEqual([])
    expect(one('top-bar-team').findAll(node => node.props['data-testid'] === 'team-switcher' && typeof node.type === 'string')).toHaveLength(1)
    expect(one('top-bar-team').findAll(node => node.props['aria-label'] === 'New session')).toHaveLength(0)
    // M3: Team at T → Sessions: chat c1 shown, no team route, one history entry.
    pushes = []
    act(() => { one('mode-sessions').props.onClick() })
    expect(pushes).toHaveLength(1)
    expect(location()).toBeNull()
    expect(byTestId('chat-view')).toHaveLength(1)
    expect(useSessionStore.getState().selectedSessionId).toBe('c1')
    // M8: browser Back after M3 shows T.
    back('#/team/%2Fproj%2Fmain/tasks/t-12')
    expect(location()).toEqual(T)
    expect(byTestId('team-shell')).toHaveLength(1)
  })

  test('M2: with no last location Team opens Today of the selected chat\'s team', () => {
    useSessionStore.setState({ selectedSessionId: 'c2' })
    mountApp()
    act(() => { one('mode-team').props.onClick() })
    expect(location()).toEqual({ teamKey: '/proj/main', tab: 'today' })
    expect(useSessionStore.getState().selectedSessionId).toBe('c2')
  })

  // @covers: team-workspace › Opening a chat from Team offers a way back › Back to the same task
  // @covers: team-workspace › Opening a chat from Team offers a way back › Navigating elsewhere drops the way back
  // @covers: chat-header › Team views open from one Team button › Back to Team after opening a chat from Team
  test('M4–M6: a chat opened from Team offers Back to Team to the same location; another selection drops it', () => {
    mountApp()
    act(() => { useTeamLocationStore.getState().navigate(T) })
    // M4: open chat c2 from an agent row.
    act(() => { openParticipantChat('c2') })
    expect(location()).toBeNull()
    expect(useSessionStore.getState().selectedSessionId).toBe('c2')
    expect(byTestId('back-to-team')).toHaveLength(1)
    // M5: Back to Team shows T with its selection.
    act(() => { one('back-to-team').props.onClick() })
    expect(location()).toEqual(T)
    expect(useSessionStore.getState().selectedSessionId).toBe('c2')
    // M6: from the M4 state, selecting c3 in the navigator drops Back to Team.
    act(() => { openParticipantChat('c2') })
    expect(byTestId('back-to-team')).toHaveLength(1)
    act(() => { useSessionStore.getState().setSelectedSessionId('c3') })
    expect(byTestId('back-to-team')).toHaveLength(0)
    expect(useTeamWorkspaceStore.getState().returnTo).toBeNull()
  })

  // @covers: team-workspace › Team mode has its own shell › The shortcut leaves typing alone
  test('M7: ⌘. toggles the mode, except while focus is in a text field', () => {
    mountApp()
    const period = (target: unknown) => fire('keydown', { code: 'Period', key: '.', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, target } as never)
    period({ tagName: 'BODY' })
    expect(location()).toEqual({ teamKey: '/proj/main', tab: 'today' })
    // M7: focus in a textarea — the key goes to the text, the mode stays.
    period({ tagName: 'TEXTAREA' })
    period({ tagName: 'INPUT', type: 'text' })
    period({ tagName: 'DIV', isContentEditable: true })
    expect(location()).toEqual({ teamKey: '/proj/main', tab: 'today' })
    period({ tagName: 'BUTTON' })
    expect(location()).toBeNull()
    expect(useSessionStore.getState().selectedSessionId).toBe('c1')
  })

  // @covers: team-workspace › Team mode has its own shell › Switching teams keeps the area
  test('switching teams keeps the area: Tasks of team A becomes Tasks of team B', () => {
    mountApp()
    act(() => { useTeamLocationStore.getState().navigate(T) })
    act(() => { one('team-switcher').props.onChange({ target: { value: '/other/main' } }) })
    expect(location()).toEqual({ teamKey: '/other/main', tab: 'tasks' })
  })
})

describe('E — entry points', () => {
  // @covers: workspace-navigation › A Team entry opens the team workspace at repository level › The entry opens the workspace
  // @covers: team-workspace › A Team workspace opens at repository level, independent of the selected chat › Open the workspace from the navigator
  // @covers: chat-header › Team views open from one Team button › First open lands on Tasks
  // @covers: chat-header › Team views open from one Team button › Team opens the team's page
  test('E1–E2: the navigator Team entry and the chat header Team button open Today first, then the team\'s last area', () => {
    mountApp()
    const entry = renderer!.root.findAll(node => node.props['data-testid'] === 'team-entry' && node.props['data-team-key'] === '/proj/main')[0]!
    act(() => { entry.props.onClick() })
    expect(location()).toEqual({ teamKey: '/proj/main', tab: 'today' })
    expect(useSessionStore.getState().selectedSessionId).toBe('c1')
    act(() => { useTeamLocationStore.getState().navigate({ teamKey: '/proj/main', tab: 'conversations', sub: 'threads' }) })
    act(() => { one('mode-sessions').props.onClick() })
    // E2 later: the header's Team button opens the team's last area.
    act(() => { one('chat-team-button').props.onClick() })
    expect(location()).toEqual({ teamKey: '/proj/main', tab: 'conversations', sub: 'threads' })
    expect(useSessionStore.getState().selectedSessionId).toBe('c1')
  })

  test('E2 first time: the chat header Team button opens Today', () => {
    mountApp()
    act(() => { one('chat-team-button').props.onClick() })
    expect(location()).toEqual({ teamKey: '/proj/main', tab: 'today' })
  })

  // @covers: team-workspace › Team views are mounted only on the Team page › A task chip opens the Team page
  // @covers: team-workspace › Team views are mounted only on the Team page › Same record from any entry point
  test('E3: the chat task chip opens Tasks with that task selected', () => {
    useSessionStore.setState({ sessions: [{ ...c1, taskId: 't-7', taskTitle: 'Export' }, c2, c3] })
    mergeArchiveRows([{ ...c1, taskId: 't-7', taskTitle: 'Export' }], [])
    mountApp()
    act(() => { one('chat-task').props.onClick() })
    expect(location()).toEqual({ teamKey: '/proj/main', tab: 'tasks', id: 't-7' })
  })
})

describe('MK — mode switch markers', () => {
  const apply = (attention: TeamWorkspaceSnapshot['attention']) => act(() => {
    useTeamWorkspaceDataStore.getState().apply({ type: 'team-workspace-attention', teamPath: '/proj/main', teamId: 'team', attention })
  })
  // @covers: team-workspace › The mode switch shows where the human is needed › A team approval counts on Team only
  // @covers: team-workspace › The mode switch shows where the human is needed › A solo chat's question marks Sessions
  test('MK1–MK4: a member approval counts on Team only, a solo chat marks Sessions, both show both, each named', () => {
    fakeLocation.hash = '#/team/%2Fproj%2Fmain/today'
    mountApp()
    // MK1: one member approval; the member chat itself waits on permission.
    act(() => { useSessionStore.setState({ sessions: [{ ...c2, status: 'permission' }, c1, c3] }) })
    apply([approvalItem('c2')])
    expect(textOf(one('mode-team-marker'))).toContain('1 item needs you')
    expect(byTestId('mode-sessions-marker')).toHaveLength(0)
    // MK3: plus a chat outside the team asking a question.
    act(() => { useSessionStore.setState({ sessions: [{ ...c2, status: 'permission' }, c1, chat('solo', '/elsewhere', { status: 'permission' })] }) })
    expect(textOf(one('mode-team-marker'))).toContain('1 item needs you')
    // MK4: the Sessions marker names one chat needing the human.
    expect(textOf(one('mode-sessions-marker'))).toBe('1 chat needs you')
    // MK2: only the non-member question.
    apply([])
    expect(byTestId('mode-team-marker')).toHaveLength(0)
    expect(byTestId('mode-sessions-marker')).toHaveLength(1)
  })

  test('the Team marker stays subscribed in Sessions mode for the last team', () => {
    mountApp()
    act(() => { useTeamLocationStore.getState().navigate(T) })
    act(() => { one('mode-sessions').props.onClick() })
    // The area router closed its subscription; the Sessions shell reopened it.
    const opens = sent.filter(message => message.type === 'team-workspace-open')
    const closes = sent.filter(message => message.type === 'team-workspace-close')
    expect(opens.length - closes.length).toBe(1)
    expect(opens.at(-1)).toEqual({ type: 'team-workspace-open', teamPath: '/proj/main', scope: 'attention' })
    apply([approvalItem('c2')])
    expect(textOf(one('mode-team-marker'))).toContain('1 item needs you')
  })
})

describe('CP — command palette', () => {
  test('CP1–CP3: ⌘K opens a labelled listbox from loaded stores; a typed task id and Enter selects it; Esc returns focus', () => {
    fakeLocation.hash = '#/team/%2Fproj%2Fmain/today'
    mountApp()
    act(() => {
      useTeamWorkspaceDataStore.getState().apply({ type: 'team-workspace-snapshot', teamPath: '/proj/main', teamId: 'team', ...teamSnapshot([], [{
        id: 't-42', title: 'Export rows', status: 'open', stage: 'implementing', accountable: null, groupId: null, worktree: null,
        waitingReason: null, needsReevaluation: false, acknowledgement: null, nextAction: null, requiresHuman: false,
        stageSince: '2026-10-14T00:00:00.000Z', reworkRounds: 0, planId: null, reworkStuck: false,
      } as never]) })
    })
    const before = sent.length
    fire('keydown', { code: 'KeyK', key: 'k', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, target: { tagName: 'BODY' } } as never)
    expect(byTestId('command-palette')).toHaveLength(1)
    expect(one('command-palette-results').props.role).toBe('listbox')
    expect(one('command-palette-results').props['aria-label']).toBe('Results')
    const input = one('command-palette-input')
    act(() => { input.props.onChange({ target: { value: 't-42' } }) })
    // CP3: opening and searching sent nothing.
    expect(sent.length).toBe(before)
    expect(byTestId('command-palette-option')[0]!.props['data-entry-id']).toBe('task:t-42')
    act(() => { one('command-palette-input').props.onKeyDown({ key: 'Enter', preventDefault: () => {} }) })
    expect(location()).toEqual({ teamKey: '/proj/main', tab: 'tasks', id: 't-42' })
    expect(byTestId('command-palette')).toHaveLength(0)
    // CP2: Esc closes and returns focus to the trigger.
    act(() => { one('command-palette-trigger').props.onClick() })
    focused = null
    act(() => { one('command-palette-input').props.onKeyDown({ key: 'Escape', preventDefault: () => {} }) })
    expect(byTestId('command-palette')).toHaveLength(0)
    expect(focused as string | null).toBe('command-palette-trigger')
    // Arrows move the active option.
    act(() => { one('command-palette-trigger').props.onClick() })
    act(() => { one('command-palette-input').props.onKeyDown({ key: 'ArrowDown', preventDefault: () => {} }) })
    expect(byTestId('command-palette-option')[1]!.props['aria-selected']).toBe(true)
  })
})
// @covers: team-workspace › The Sessions-mode marker subscribes to attention only › Entering Team mode loads the full snapshot
// @covers: team-workspace › The Sessions-mode marker subscribes to attention only › Cached rows wait for the returning full snapshot
// @covers: team-workspace › The Sessions-mode marker subscribes to attention only › A new approval updates the count live
// @covers: team-workspace › Full opens correlate their direct snapshots › The pending full open waits for its own reply
test('OW3/M6: App changes subscription scope and waits for the current full reply', () => {
  const teamPath = '/proj/main'
  const wire = (message: ServerMessage) => act(() => { for (const receive of subscribers) receive(message) })
  const open = () => sent.filter(message => message.type === 'team-workspace-open').at(-1)
  const full = (requestId: string, attention = [approvalItem('c1')]): ServerMessage => ({
    type: 'team-workspace-snapshot', teamPath, teamId: 'team', ...teamSnapshot(attention), requestId, closedRows: false,
  })
  fakeLocation.hash = '#/team/%2Fproj%2Fmain/today'
  mountApp()
  const prior = open()?.requestId as string
  expect(open()).toEqual({ type: 'team-workspace-open', teamPath, requestId: expect.any(String) })
  wire(full(prior))
  act(() => { one('mode-sessions').props.onClick() })
  expect(open()).toEqual({ type: 'team-workspace-open', teamPath, scope: 'attention' })
  const attention = [approvalItem('c1'), approvalItem('c2')]
  const toast = spyOn(toastManager, 'add').mockReturnValue('fixture')
  try { wire({ type: 'team-workspace-attention', teamPath, teamId: 'team', attention }) } finally { toast.mockRestore() }
  expect(textOf(one('mode-team-marker'))).toContain('2 items need you')
  // A plain HTTP LAN page can reopen Team without a secure-context UUID API.
  const uuid = spyOn(crypto, 'randomUUID').mockImplementation(() => { throw new Error('randomUUID requires a secure context') })
  try {
    act(() => { one('mode-team').props.onClick() })
  } finally { uuid.mockRestore() }
  const current = open()?.requestId as string
  expect(current).not.toBe(prior)
  wire(full(prior))
  expect(byTestId('today-summary')).toHaveLength(0)
  wire(full(current, attention))
  expect(byTestId('today-summary')).toHaveLength(1)
  act(() => { useTeamLocationStore.getState().navigate(T) })
  expect(open()).toEqual({ type: 'team-workspace-open', teamPath, closedRows: true, requestId: expect.any(String) })
  expect(open()?.requestId).not.toBe(current)
})
describe('RL3', () => {
  test('RL3: #/team/<key>/mailbox lands on Conversations › Delivery with the Mailbox sections', () => {
    fakeLocation.hash = '#/team/%2Fproj%2Fmain/mailbox'
    mountApp()
    expect(location()).toEqual({ teamKey: '/proj/main', tab: 'conversations', sub: 'delivery' })
    act(() => {
      for (const listener of subscribers) listener({ type: 'team-mailbox-snapshot', teamPath: '/proj/main', teamId: 'team', messages: [], waiting: {}, directory: [], routing: null } as never)
    })
    expect(byTestId('team-mailbox')).toHaveLength(1)
    expect(one('conversations-sub-delivery').props['aria-pressed']).toBe(true)
  })
})

describe('PH — one page header in both modes', () => {
  /** The header's landmarks in document order: heading, the shell's slot content, Settings, connection state. */
  const landmarks = (mode: 'sessions' | 'team') => one(`top-bar-${mode}`).findAll(node => typeof node.type === 'string' && (
    ['mode-switch', 'context-heading', 'team-switcher', 'back-to-team', 'command-palette-trigger', 'connection-state'].includes(node.props['data-testid'])
    || ['New session', 'Settings'].includes(node.props['aria-label']))).map(node => node.props['data-testid'] ?? node.props['aria-label'])

  // @covers: team-workspace › Sessions and Team share one page header › Both modes show the same header
  test('Sessions and Team render the same header: mode switch, heading, slot controls, Settings, connection', () => {
    mountApp()
    expect(landmarks('sessions')).toEqual(['mode-switch', 'context-heading', 'New session', 'Settings', 'connection-state'])
    act(() => { one('mode-team').props.onClick() })
    expect(landmarks('team')).toEqual(['mode-switch', 'context-heading', 'team-switcher', 'command-palette-trigger', 'Settings', 'connection-state'])
    // The Sessions navigator keeps no header of its own: one heading, one
    // New session and one Settings on the page, all in the page header.
    act(() => { one('mode-sessions').props.onClick() })
    const onPage = (match: (node: TestRenderer.ReactTestInstance) => boolean) => renderer!.root.findAll(node => typeof node.type === 'string' && match(node))
    const inBar = (match: (node: TestRenderer.ReactTestInstance) => boolean) => one('top-bar-sessions').findAll(node => typeof node.type === 'string' && match(node))
    for (const match of [(node: TestRenderer.ReactTestInstance) => node.props['data-testid'] === 'context-heading',
      (node: TestRenderer.ReactTestInstance) => node.props['aria-label'] === 'New session',
      (node: TestRenderer.ReactTestInstance) => node.props['aria-label'] === 'Settings']) {
      expect(onPage(match)).toHaveLength(1)
      expect(inBar(match)).toHaveLength(1)
    }
  })

  test('Settings in Team opens the Settings dialog and Team stays shown', () => {
    mountApp()
    act(() => { one('mode-team').props.onClick() })
    const settingsOpen = () => renderer!.root.findByType(SettingsModal).props.isOpen as boolean
    expect(settingsOpen()).toBe(false)
    const settings = one('top-bar-team').find(node => node.type === 'button' && node.props['aria-label'] === 'Settings')
    act(() => { settings.props.onClick() })
    expect(settingsOpen()).toBe(true)
    expect(renderer!.root.findAll(node => node.type === 'div' && node.props.role === 'dialog' && node.props['aria-labelledby'] === 'settings-title')).toHaveLength(1)
    expect(byTestId('team-shell')).toHaveLength(1)
    expect(location()).toEqual({ teamKey: '/proj/main', tab: 'today' })
  })

  // @covers: team-workspace › Sessions and Team share one page header › Back to Team follows the heading
  test('a terminal opened from Team puts Back to Team in the page header, directly after the heading', () => {
    const t1: Session = { ...chat('t1', '/proj/main'), kind: undefined }
    useSessionStore.setState({ sessions: [c1, c2, c3, t1] })
    // A terminal pane under the renderer: it opens xterm only once fonts are
    // ready (terminal/setup.ts), which the fake document's never are, and its
    // container needs listeners and a ResizeObserver.
    Object.assign(globalAny.document, { fonts: { ready: new Promise(() => {}) } })
    const g = globalThis as { ResizeObserver?: unknown }
    const hadObserver = 'ResizeObserver' in g
    if (!hadObserver) g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
    const noop = () => {}
    try {
      act(() => {
        renderer = TestRenderer.create(<App />, { createNodeMock: () => ({ focus: noop, scrollIntoView: noop, addEventListener: noop,
          removeEventListener: noop, appendChild: noop, querySelector: () => null, getBoundingClientRect: () => ({ width: 0, height: 0 }), style: {} }) })
      })
      act(() => { useTeamLocationStore.getState().navigate(T) })
      act(() => { useSessionStore.getState().setSelectedSessionId('t1') })
      expect(location()).toBeNull()
      expect(landmarks('sessions')).toEqual(['mode-switch', 'context-heading', 'back-to-team', 'New session', 'Settings', 'connection-state'])
      act(() => { one('back-to-team').props.onClick() })
      expect(location()).toEqual(T)
      act(() => { renderer?.unmount() })
      renderer = null
    } finally {
      if (!hadObserver) delete g.ResizeObserver
    }
  })
})

describe('N — narrow viewport shell', () => {
  // @covers: team-workspace › The workspace supports one-handed list and detail navigation › A narrow viewport shows the phone layout
  // @covers: team-workspace › Phones show the compact page header › The More areas menu leaves Sessions to the mode switch
  test('below 768 px the real TeamShell renders the compact page header, the bottom bar, and the phone inbox', () => {
    (globalAny.window as unknown as { matchMedia: unknown }).matchMedia = (query: string) =>
      ({ matches: query === '(max-width: 767px)', addEventListener: () => {}, removeEventListener: () => {} })
    fakeLocation.hash = '#/team/%2Fproj%2Fmain/today'
    mountApp()
    expect(one('top-bar-team').props['data-compact']).toBe('true')
    expect(byTestId('team-bottom-bar')).toHaveLength(1)
    expect(byTestId('team-rail')).toHaveLength(0)
    expect(byTestId('phone-today')).toHaveLength(1)
    act(() => { one('team-bottom-plans').props.onClick() })
    expect(location()).toEqual({ teamKey: '/proj/main', tab: 'plans' })
    act(() => { one('team-compact-menu').props.onClick() })
    // More areas lists the areas the bottom bar leaves out, and no Sessions entry.
    expect(one('team-compact-menu-list').findAll(node => node.type === 'button').map(node => textOf(node)))
      .toEqual(['Strategy', 'Agents', 'Insights', 'Outbound audit'])
    expect(byTestId('team-menu-sessions')).toHaveLength(0)
    act(() => { one('team-menu-agents').props.onClick() })
    expect(location()).toEqual({ teamKey: '/proj/main', tab: 'agents' })
    // The compact header keeps the mode switch: Sessions is one tap away.
    act(() => { one('mode-sessions').props.onClick() })
    expect(byTestId('sessions-shell')).toHaveLength(1)
    expect(byTestId('team-shell')).toHaveLength(0)
  })
})
