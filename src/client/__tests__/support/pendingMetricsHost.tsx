// team-pending-feedback: the Team page's real host for the change's tests. A
// small shell reads the location store, as `TeamShell` does, and mounts
// `TeamWorkspaceView` on the location's team key, so a navigation or a
// team-key move re-renders the page the way the app does; the view migration
// runs on every workspace snapshot, as in the app; and every server frame goes
// through the real protocol router (`createMessageRouter`, hazard M1). One
// module-level sender serves a test's whole page: a per-render function would
// loop the views' effects.
import { expect } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { ClientMessage, SendClientMessage, ServerMessage, Session } from '@shared/types'
import TeamWorkspaceView from '../../components/team/TeamWorkspaceView'
import { resetTeamLocationForTests, useTeamLocationStore } from '../../hooks/useTeamLocation'
import { releaseStrandedWaits } from '../../protocol/connectionWaits'
import { useMetricsStore } from '../../stores/metricsStore'
import { useSessionStore } from '../../stores/sessionStore'
import { useTeamAuditStore } from '../../stores/teamAuditStore'
import { useTeamWorkspaceStore } from '../../stores/teamWorkspaceStore'
import { startTeamViewMigration } from '../../stores/teamViewMigration'
import { useWorkspaceStore } from '../../stores/workspaceStore'
import { clearTeamKeyAliases } from '../../utils/teamKeyAliases'
import type { TeamLocation } from '../../utils/teamLocation'
import { AT, REPOSITORY, RESULT_KIND, TEAM, WORKTREE, type Command } from './pendingMetricsFixtures'
import { buttonState, createRouterHarness, textOf } from './teamCommandHarness'

/** One button's observable state and a node's text, as the shared command harness reads them. */
export { buttonState, textOf }
/** design.md table P, row P4: every metrics command reads the same pending label. */
export const WORKING_LABEL = 'Working…'
export const WORKING = { label: WORKING_LABEL, disabled: true, busy: true }
export const plain = (label: string, disabled = false) => ({ label, disabled, busy: false })

const sent: ClientMessage[] = []
let router: ReturnType<typeof createRouterHarness>
let page: TestRenderer.ReactTestRenderer | null = null
let connected = true
let epoch = 0
let stopMigration: (() => void) | null = null
/** The one sender every view of the page gets. */
const send: SendClientMessage = message => { sent.push(message) }

/** `TeamShell`'s wiring: the location's team key is the page's key. */
function Shell() {
  const location = useTeamLocationStore(state => state.location)
  if (!location) return null
  return <TeamWorkspaceView teamKey={location.teamKey} location={location} sendMessage={send} connected={connected} connectionEpoch={epoch} />
}
const render = () => act(() => { page!.update(<Shell />) })

/** Reset every store the page reads, as a fresh app would hold them: a chat at each team key, no view, no repository discovered. */
function resetStores(): void {
  useSessionStore.setState({
    sessions: [
      { id: 'chat-1', name: 'lead', projectPath: TEAM, status: 'waiting', kind: 'chat' },
      { id: 'chat-2', name: 'worker', projectPath: WORKTREE, status: 'waiting', kind: 'chat' },
    ] as unknown as Session[],
    hasLoaded: true,
  })
  useTeamWorkspaceStore.setState({ views: {} })
  useMetricsStore.setState({ views: {}, revealedAdvice: {}, pinnedAdvice: {} })
  useTeamAuditStore.setState({ views: {} })
  useWorkspaceStore.setState({ snapshot: null })
  clearTeamKeyAliases()
  resetTeamLocationForTests()
}

export const originalFetch = globalThis.fetch

/** Before a test: a fresh router and page state; the migration listener runs as the app's does. */
export function resetPendingPage(): void {
  router = createRouterHarness()
  sent.length = 0
  page = null
  connected = true
  epoch = 0
  // The real host is mounted: nothing reaches the network.
  globalThis.fetch = (async () => Response.json({ groups: [], errors: [] })) as unknown as typeof fetch
  resetStores()
  stopMigration = startTeamViewMigration()
}

/** After a test: the page is gone, no chat is listed, and every other store is as `resetPendingPage` left it. */
export function restorePendingPage(): void {
  stopMigration?.()
  stopMigration = null
  globalThis.fetch = originalFetch
  if (page) act(() => page!.unmount())
  page = null
  resetStores()
  useSessionStore.setState({ sessions: [], hasLoaded: false })
}

/** The page on `location`; the tab's view asks for its data itself. */
export function mount(location: TeamLocation): void {
  useTeamLocationStore.setState({ location })
  act(() => { page = TestRenderer.create(<Shell />) })
}
/** A navigation through the location store, as the page's own controls navigate. */
export function go(location: TeamLocation): void {
  act(() => { useTeamLocationStore.getState().navigate(location) })
}
/** The page leaves Team mode. */
export function unmountPage(): void {
  if (page) act(() => page!.unmount())
  page = null
}
/**
 * The socket's status change as `useWebSocket` reports it: every status but
 * connected releases the stranded waits app-wide, and a reconnect raises the
 * epoch, so the views' subscriptions re-run.
 */
export function status(next: 'connected' | 'disconnected'): void {
  act(() => {
    releaseStrandedWaits(next)
    connected = next === 'connected'
    if (connected) epoch += 1
    render()
  })
}
/** The workspace snapshot now reports the repository (the discovery): the running migration moves every view under `WORKTREE` to `TEAM`. */
export function discover(): void {
  act(() => { useWorkspaceStore.setState({ snapshot: { repositories: [REPOSITORY], generatedAt: AT } as never }) })
}

/** The real router's harness for the current test: `push(...frames)` delivers server frames inside `act`. */
export const pendingRouter = () => router
/** Deliver server frames through the production router (`createMessageRouter`), inside `act`. */
export const push = (...frames: ServerMessage[]) => router.push(...frames)
export const insightsAt = (teamKey: string): TeamLocation => ({ teamKey, tab: 'insights', window: '7d' })
export const auditAt = (teamKey: string): TeamLocation => ({ teamKey, tab: 'audit' })
export const elsewhere: TeamLocation = { teamKey: TEAM, tab: 'today' }

// ---- lookups ----------------------------------------------------------------------------------

export const find = (testid: string): ReactTestInstance[] => page!.root.findAll(node => node.props['data-testid'] === testid && typeof node.type === 'string')
export const byTestId = (testid: string): ReactTestInstance => find(testid)[0]!
/** The host element carrying `testid` and `<attribute>={value}` (a row or a card of one record). */
export const tagged = (testid: string, attribute: string, value: string): ReactTestInstance =>
  page!.root.find(node => node.props['data-testid'] === testid && node.props[attribute] === value && typeof node.type === 'string')
export const card = (id: string): ReactTestInstance => page!.root.find(node => node.props['data-proposal'] === id && typeof node.type === 'string')
/** Every host element carrying `data-proposal={id}`. */
export const cards = (id: string): ReactTestInstance[] => page!.root.findAll(node => node.props['data-proposal'] === id && typeof node.type === 'string')
export const button = (scope: ReactTestInstance, label: string): ReactTestInstance => scope.find(node => node.type === 'button' && textOf(node) === label)
/** Every button on the page reading `label`. */
export const buttons = (label: string): ReactTestInstance[] => page!.root.findAll(node => node.type === 'button' && textOf(node) === label)
export const click = (node: ReactTestInstance) => act(() => { node.props.onClick() })
/** The form a submit control sits in: the nearest ancestor with an `onSubmit` (the control's own parent is its `PendingButton`). */
export const formOf = (node: ReactTestInstance): ReactTestInstance => {
  for (let above = node.parent; above; above = above.parent) if (typeof above.props.onSubmit === 'function') return above
  throw new Error('no form above the control')
}
/** A `PendingButton type="submit"` is armed by its form's submit, as in the DOM. */
export const submit = (node: ReactTestInstance) => act(() => { formOf(node).props.onSubmit({ preventDefault: () => {} }) })
export const field = (scope: ReactTestInstance, label: string): ReactTestInstance => scope.find(node => node.props['aria-label'] === label)
export const typeInto = (scope: ReactTestInstance, label: string, value: string) =>
  act(() => { field(scope, label).props.onChange({ target: { value } }) })
/** A `<select>`'s change, as the DOM delivers it. */
export const choose = (node: ReactTestInstance, value: string) => act(() => { node.props.onChange({ target: { value } }) })
export const alerts = (scope: ReactTestInstance): string[] => scope.findAll(node => node.type === 'p' && node.props.role === 'alert').map(textOf)
/** The control that armed the busy slot: alone it reads the pending label. */
export const expectWorking = (scope: ReactTestInstance, label?: string) =>
  expect(buttonState(button(scope, label ?? WORKING_LABEL)), label).toEqual(WORKING)

// ---- the wire ---------------------------------------------------------------------------------

/** Everything the page sent, in order. */
export const sentMessages = (): readonly ClientMessage[] => sent
/** The metrics commands the page sent (the report and view frames are no commands). */
export const commands = (): Command[] => sent.filter(next => next.type in RESULT_KIND) as Command[]
export const lastCommand = (): Command => commands().at(-1)!
/**
 * The server's answer to `command`, with its own kind, through the real
 * router. `teamPath` is the key the request named: after a team-key move the
 * router sends it to the view's new key (teamKeyAliases).
 */
export const reply = (command: Command, error?: string, teamPath: string = TEAM) =>
  router.push({ type: 'process-proposal-result', teamPath, commandId: command.commandId, kind: RESULT_KIND[command.type], ...(error === undefined ? {} : { error }) })
/** The server's answer to the newest command. */
export const answer = (error?: string) => reply(lastCommand(), error)
/** The server's answer to a keyed Refresh: one of the two `process-metrics-refresh-result` variants after the id. */
export type RefreshResult = { ok: true } | { ok: false; error: string; superseded?: true }
export const OK: RefreshResult = { ok: true }
export const refused = (error: string): RefreshResult => ({ ok: false, error })
/** The answer to the keyed Refresh `requestId`, through the real router; `teamPath` is the key the request named. */
export const refreshResult = (requestId: string, outcome: RefreshResult, teamPath: string = TEAM) =>
  router.push({ type: 'process-metrics-refresh-result', teamPath, requestId, ...outcome })
/** Every keyed Refresh the page sent, oldest first. */
export const refreshes = () => sent.filter(next => next.type === 'process-metrics-refresh') as Array<Extract<ClientMessage, { type: 'process-metrics-refresh' }> & { requestId: string }>
export const lastRefresh = () => refreshes().at(-1)
export const metricsView = (teamKey: string = TEAM) => useMetricsStore.getState().views[teamKey]
export const auditView = (teamKey: string = TEAM) => useTeamAuditStore.getState().views[teamKey]
