// team-pending-feedback table R (design.md D10), table P's row P12, and the
// client half of I1: the Metrics tab's keyed Refresh reads its own wait, which
// only the `process-metrics-refresh-result` carrying its request id settles. MetricsView
// is mounted for real; every server frame goes through the real protocol
// router (`createMessageRouter`, hazard M1), and a reconnect is the app's
// `releaseStrandedWaits`.
//
// Table R, the client rows (design.md, "R — Metrics Refresh (F6)"), verbatim:
// | R1 | Refresh with id r; its snapshot, then `process-metrics-refresh-result` r `ok: true` | "Refreshing…" until the result, then idle |
// | R2 | Refresh pending; an unsolicited snapshot for the same window and slice (`publish`, `publishAll`) | still "Refreshing…" |
// | R3 | Refresh pending; result r `ok: false` E (bad window, bad slice, unknown team, compute error) | enabled; E inline |
// | R4 | Refresh pending; result r `ok: false, superseded: true` | enabled; no alert |
// | R5 | Refresh pending; connection drops and reconnects | enabled; no alert |
// Table P, row P12 (design.md D8), verbatim:
// | P12 | Metrics Refresh | the view's `refresh` entry pending (D10), never the shared `loading` | "Refreshing…" |
// Each row is one test named for its condition and expectation (a title holds
// no backtick, so a coverage map can cite it); R3 turns over its four reasons.
// R4 is driven through the rendered window radio, which must stay enabled
// while Refresh waits. Its variant, and the three split R5 rows (the drop
// alone, a connected status alone, a second waiting team), pin what R5's one
// collapsed drop-and-return step cannot tell apart.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { ClientMessage, SendClientMessage, ServerMessage } from '@shared/types'
import { unknownTeamError } from '@shared/team'
import { METRIC_WINDOWS, type MetricWindow } from '@shared/processMetrics'
import MetricsView from '../components/team/metrics/MetricsView'
import { releaseStrandedWaits } from '../protocol/connectionWaits'
import { type RefreshEntry, useMetricsStore } from '../stores/metricsStore'
import { useTeamWorkspaceStore } from '../stores/teamWorkspaceStore'
import { rekeyTeamViewsForTests } from '../stores/teamViewMigration'
import { clearTeamKeyAliases } from '../utils/teamKeyAliases'
import { snapshotFrame } from './support/pendingMetricsSnapshot'
import { TEAM, buttonState, createRouterHarness, textOf } from './support/teamCommandHarness'

type Refresh = Extract<ClientMessage, { type: 'process-metrics-refresh' }>
/** The server's answer, as its wire shape: one of the two `process-metrics-refresh-result` variants after the id. */
type Result = { ok: true } | { ok: false; error: string; superseded?: true }

const sent: ClientMessage[] = []
/** One stable sender for every render: MetricsView's open effect lists `sendMessage`, so a fresh function per render would re-open the view without end. */
const send: SendClientMessage = message => { sent.push(message) }
let h: ReturnType<typeof createRouterHarness>
let renderer: TestRenderer.ReactTestRenderer | null

/** The server's snapshot for `window`: `publish` computes fresh (a newer `computedAt`), `publishAll` sends cached numerics (the older one). */
const snapshot = (computedAt: string, window: MetricWindow = '7d'): ServerMessage => snapshotFrame(TEAM, computedAt, { window })

interface Props { window: MetricWindow; connected: boolean; connectionEpoch: number }
/** The windows the rendered radios asked the host for, oldest first. */
const asked: MetricWindow[] = []
/** The Metrics tab's view as its host mounts it, reading its store; the frames it sends are collected. */
function Host({ window: chosen, connected, connectionEpoch }: Props) {
  const view = useMetricsStore(state => state.views[TEAM])
  return <MetricsView teamPath={TEAM} view={view} locationWindow={chosen} reportId={undefined} sendMessage={send} connected={connected}
    connectionEpoch={connectionEpoch} nameOf={sessionId => sessionId} onWindow={next => { asked.push(next) }} onOpenReport={() => {}}
    onOpenTask={() => {}} onOpenThread={() => {}} />
}
const mount = (props: Partial<Props> = {}) => act(() => {
  renderer = TestRenderer.create(<Host window={props.window ?? '7d'} connected={props.connected ?? true} connectionEpoch={props.connectionEpoch ?? 0} />)
})
const rerender = (props: Partial<Props>) => act(() => {
  renderer!.update(<Host window={props.window ?? '7d'} connected={props.connected ?? true} connectionEpoch={props.connectionEpoch ?? 0} />)
})
const byTestId = (id: string): ReactTestInstance =>
  renderer!.root.findAll(node => node.props['data-testid'] === id && typeof node.type === 'string')[0]!
const refreshButton = () => byTestId('metrics-refresh')
const state = () => buttonState(refreshButton())
/** The alerts inside the Metrics controls (a refusal of Refresh shows here). */
const alerts = () => byTestId('metrics-controls').findAll(node => node.props.role === 'alert').map(textOf)
const computedAt = () => textOf(byTestId('metrics-computed-at'))
const entry = () => useMetricsStore.getState().views[TEAM]!.refresh
const clickRefresh = (times = 1) => act(() => { const handler = refreshButton().props.onClick; for (let i = 0; i < times; i++) handler() })
const refreshes = () => sent.filter(next => next.type === 'process-metrics-refresh') as Refresh[]
/** The newest refresh frame, read as keyed: a frame without its `requestId` fails the row that reads it (R1 asserts it). */
type Keyed = Refresh & { requestId: string }
const lastRefresh = (): Keyed => refreshes().at(-1) as Keyed
/** The window radio the view renders for `option`. */
const radio = (option: MetricWindow): ReactTestInstance => byTestId(`metrics-window-${option}`)
/** A click on the rendered window radio, and the host following it as the location does. */
const clickRadio = (next: MetricWindow) => {
  act(() => { radio(next).props.onClick() })
  rerender({ window: asked.at(-1)! })
}
/** Whether each window radio and the slice select is disabled. */
const windowControls = () => ({ radios: METRIC_WINDOWS.map(option => radio(option).props.disabled === true), slice: byTestId('metrics-slice').props.disabled === true })
/** The server's answer to the keyed refresh `requestId`, through the real router. */
const result = (requestId: string, outcome: Result) =>
  h.push({ type: 'process-metrics-refresh-result', teamPath: TEAM, requestId, ...outcome })
const PENDING = { label: 'Refreshing…', disabled: true, busy: true }
const IDLE = { label: 'Refresh', disabled: false, busy: false }

beforeEach(() => {
  useMetricsStore.setState({ views: {}, revealedAdvice: {}, pinnedAdvice: {} })
  useTeamWorkspaceStore.setState({ views: {} })
  clearTeamKeyAliases()
  sent.length = 0; asked.length = 0; h = createRouterHarness(); renderer = null
  mount()
  expect(refreshes()).toHaveLength(0)
})
afterEach(() => {
  if (renderer) act(() => renderer!.unmount())
  clearTeamKeyAliases()
  useMetricsStore.setState({ views: {} })
})

test('R1: Refresh with id r; its snapshot, then process-metrics-refresh-result r ok: true → "Refreshing…" until the result, then idle', () => {
  clickRefresh()
  // The frame carries the id of the wait it began.
  expect(refreshes()).toHaveLength(1)
  const { requestId, window } = lastRefresh()
  expect(requestId).toEqual(expect.any(String))
  expect(entry()).toEqual({ requestId, state: 'pending', error: null })
  expect(lastRefresh()).toEqual({ type: 'process-metrics-refresh', teamPath: TEAM, window: '7d', slice: null, requestId })
  expect(state()).toEqual(PENDING)
  expect(computedAt()).toBe('Loading…')
  // Its own snapshot lands first (the server sends it right before the result).
  h.push(snapshot('2026-12-19T10:00:02.000Z', window))
  expect(computedAt()).not.toBe('Loading…')
  expect(state()).toEqual(PENDING)
  result(requestId, { ok: true })
  expect(state()).toEqual(IDLE)
  expect(entry()).toEqual({ requestId: null, state: 'idle', error: null })
  expect(alerts()).toEqual([])
})

// @covers: team-command-feedback › Metrics Refresh answers with its own result › Refresh settles on its own result
test('R2: Refresh pending; an unsolicited snapshot for the same window and slice (publish, publishAll) → still "Refreshing…"', () => {
  clickRefresh()
  const first = lastRefresh().requestId!
  // `publish` (a committed report): a fresh computation for the same window.
  h.push(snapshot('2026-12-19T10:00:05.000Z'))
  expect(computedAt()).not.toBe('Loading…')
  expect(state()).toEqual(PENDING)
  expect(entry().state).toBe('pending')
  // It still reads "Refreshing…" until its own result arrives.
  result(first, { ok: true })
  expect(state()).toEqual(IDLE)

  clickRefresh()
  const second = lastRefresh().requestId!
  expect(second).not.toBe(first)
  // `publishAll` (a tool-status change): cached numerics, the older `computedAt`.
  h.push(snapshot('2026-12-19T09:00:00.000Z'))
  expect(computedAt()).not.toBe('Loading…')
  expect(state()).toEqual(PENDING)
  result(second, { ok: true })
  expect(state()).toEqual(IDLE)
  expect(alerts()).toEqual([])
})

// @covers: team-command-feedback › Metrics Refresh answers with its own result › A refused refresh shows inline
test('R3: Refresh pending; result r ok: false E (bad window, bad slice, unknown team, compute error) → enabled; E inline', () => {
  // The server's own refusal texts (`metricsConnections.ts`, `parseSlice`).
  const refusals: Array<[string, string]> = [
    ['bad window', 'Unknown metrics window: 30d'],
    ['bad slice', 'Unknown slice kind "nope". Allowed: group, profile, groupFileHash, memoryFile.'],
    ['unknown team', unknownTeamError('/nowhere')],
    ['compute error', 'database is locked'],
  ]
  for (const [reason, error] of refusals) {
    clickRefresh()
    const { requestId } = lastRefresh()
    result(requestId, { ok: false, error })
    // Enabled again, and E shows inline by the button — not in the error banner.
    expect(state(), reason).toEqual(IDLE)
    expect(entry(), reason).toEqual({ requestId, state: 'refused', error })
    expect(alerts(), reason).toEqual([error])
    expect(h.transientErrors).toEqual([])
  }
  // The next click clears the refusal.
  clickRefresh()
  expect(alerts()).toEqual([])
  expect(state()).toEqual(PENDING)
})

// @covers: team-command-feedback › Metrics Refresh answers with its own result › A superseded refresh releases quietly
test('R4: Refresh pending; result r ok: false, superseded: true → enabled; no alert', () => {
  clickRefresh()
  const { requestId } = lastRefresh()
  // While Refresh waits, the window radios and the slice select stay enabled: they share no
  // signal with it, and a newer open is what supersedes it.
  const enabled = { radios: [false, false, false], slice: false }
  expect(windowControls()).toEqual(enabled)
  // The newer open that supersedes it: a click on the rendered window radio closes and re-opens the view.
  clickRadio('1d')
  expect(radio('1d').props['aria-checked']).toBe(true)
  expect(refreshes()).toHaveLength(1)
  // The request is still unsettled: the re-open's snapshot does not release it, and the controls stay enabled.
  h.push(snapshot('2026-12-19T10:00:06.000Z', '1d'))
  expect(computedAt()).not.toBe('Loading…')
  expect(state()).toEqual(PENDING)
  expect(windowControls()).toEqual(enabled)
  result(requestId, { ok: false, error: 'Superseded by a newer metrics request', superseded: true })
  expect(state()).toEqual(IDLE)
  expect(entry()).toEqual({ requestId: null, state: 'idle', error: null })
  expect(alerts()).toEqual([])
  expect(h.transientErrors).toEqual([])
})

test('R5: Refresh pending; connection drops and reconnects → enabled; no alert', () => {
  clickRefresh()
  const { requestId } = lastRefresh()
  h.reconnect()
  expect(state()).toEqual(IDLE)
  expect(entry()).toEqual({ requestId: null, state: 'idle', error: null })
  expect(alerts()).toEqual([])
  // The lost request's answer settles nothing once it is released.
  result(requestId, { ok: false, error: 'database is locked' })
  expect(state()).toEqual(IDLE)
  expect(alerts()).toEqual([])
  // A new click is a new request.
  clickRefresh()
  expect(lastRefresh().requestId).not.toBe(requestId)
  expect(state()).toEqual(PENDING)
})

// A reconnect is two statuses, the drop and the return (`releaseStrandedWaits('disconnected')`, then
// `('connected')`). R5 above runs both in one step; the rows below take them apart.

test('R4 variant: Refresh pending; the view closes, its superseded result arrives while it is closed, and the view mounts again idle', () => {
  clickRefresh()
  const { requestId } = lastRefresh()
  // Leaving the tab closes the view; the wait keeps its id until its own result.
  act(() => { renderer!.unmount() }); renderer = null
  expect(sent.at(-1)).toEqual({ type: 'process-metrics-close', teamPath: TEAM })
  expect(useMetricsStore.getState().views[TEAM]!.open).toBe(false)
  expect(entry()).toEqual({ requestId, state: 'pending', error: null })
  // The server answers a closed view's refresh as superseded, with no view mounted to see it.
  result(requestId, { ok: false, error: 'Superseded by a newer metrics request', superseded: true })
  expect(entry()).toEqual({ requestId: null, state: 'idle', error: null })
  // Back on the tab: idle, no alert, and a click is a new request.
  mount()
  expect(state()).toEqual(IDLE)
  expect(alerts()).toEqual([])
  clickRefresh()
  expect(lastRefresh().requestId).not.toBe(requestId)
  expect(state()).toEqual(PENDING)
})

test('R5 split: Refresh pending; the connection drops → idle at once, before any reconnect; no alert', () => {
  clickRefresh()
  const { requestId } = lastRefresh()
  // Only the drop has happened: the status change away from connected, and no reconnect yet.
  act(() => { releaseStrandedWaits('disconnected') })
  expect(entry()).toEqual({ requestId: null, state: 'idle', error: null })
  expect(state()).toEqual(IDLE)
  expect(alerts()).toEqual([])
  // The view learns that it is disconnected: Refresh is idle, held only by the connection.
  rerender({ connected: false })
  expect(buttonState(refreshButton())).toEqual({ label: 'Refresh', disabled: true, busy: false })
  // The lost request's answer, should it still come, settles nothing and shows nothing.
  result(requestId, { ok: false, error: 'database is locked' })
  expect(entry()).toEqual({ requestId: null, state: 'idle', error: null })
  expect(alerts()).toEqual([])
})

test('R5 split: Refresh pending; a "connected" status with no drop before it → still "Refreshing…"', () => {
  clickRefresh()
  // A connected status strands nothing: only a change away from connected releases.
  act(() => { releaseStrandedWaits('connected') })
  expect(state()).toEqual(PENDING)
  expect(entry().state).toBe('pending')
  // Its own result still settles it.
  result(lastRefresh().requestId!, { ok: true })
  expect(state()).toEqual(IDLE)
  expect(alerts()).toEqual([])
})

test('R5 split: two teams wait on a Refresh; the connection drops → both idle', () => {
  // Another team's view exists for its wait alone; no control of it is mounted here.
  const other = useMetricsStore.getState().beginRefresh('dev-other')!
  clickRefresh()
  expect(lastRefresh().requestId).not.toBe(other)
  act(() => { releaseStrandedWaits('disconnected') })
  const idle: RefreshEntry = { requestId: null, state: 'idle', error: null }
  expect(entry()).toEqual(idle)
  expect(useMetricsStore.getState().views['dev-other']!.refresh).toEqual(idle)
})

test('P12: Metrics Refresh; a pending refresh entry (D10), never the shared loading → "Refreshing…", disabled, busy; "Refresh" once it clears', () => {
  // The shared `loading` alone (the open still waits for its snapshot) is no Refresh wait.
  expect(useMetricsStore.getState().views[TEAM]!.loading).toBe(true)
  expect(entry().state).toBe('idle')
  expect(state()).toEqual(IDLE)
  clickRefresh()
  expect(state()).toEqual(PENDING)
  expect(entry().state).toBe('pending')
  // The snapshot clears the shared flag; the entry still waits for its own result.
  h.push(snapshot('2026-12-19T10:00:02.000Z'))
  expect(useMetricsStore.getState().views[TEAM]!.loading).toBe(false)
  expect(state()).toEqual(PENDING)
  result(lastRefresh().requestId!, { ok: true })
  expect(entry().state).toBe('idle')
  expect(state()).toEqual(IDLE)
})

test('I1: Refresh pending; the handler runs again → no second frame; still "Refreshing…"', () => {
  clickRefresh(2)
  expect(refreshes()).toHaveLength(1)
  expect(state()).toEqual(PENDING)
})

test('I1: Refresh pending; a result for another id (ok, refused, superseded) → still "Refreshing…"; no alert', () => {
  clickRefresh()
  const { requestId } = lastRefresh()
  const others: Result[] = [{ ok: true }, { ok: false, error: 'database is locked' },
    { ok: false, error: 'Superseded by a newer metrics request', superseded: true }]
  for (const outcome of others) {
    result(`${requestId}-other`, outcome)
    expect(state()).toEqual(PENDING)
    expect(alerts()).toEqual([])
  }
  result(requestId, { ok: true })
  expect(state()).toEqual(IDLE)
})

test('I1: a result nobody waits for (before any click, or twice) changes nothing', () => {
  result('r-nobody', { ok: false, error: 'database is locked' })
  expect(state()).toEqual(IDLE)
  expect(alerts()).toEqual([])
  clickRefresh()
  const { requestId } = lastRefresh()
  result(requestId, { ok: false, error: 'database is locked' })
  result(requestId, { ok: true })
  expect(entry()).toEqual({ requestId, state: 'refused', error: 'database is locked' })
  expect(alerts()).toEqual(['database is locked'])
})

test('I1: Refresh refused; connection drops and reconnects → the refusal is kept', () => {
  clickRefresh()
  const { requestId } = lastRefresh()
  result(requestId, { ok: false, error: 'database is locked' })
  h.reconnect()
  expect(state()).toEqual(IDLE)
  expect(alerts()).toEqual(['database is locked'])
  expect(entry()).toEqual({ requestId, state: 'refused', error: 'database is locked' })
})

test('I1: a Refresh waiting under the old team key is released by the result that names the old key', () => {
  clickRefresh()
  const { requestId } = lastRefresh()
  act(() => { rekeyTeamViewsForTests(TEAM, 'dev-moved') })
  expect(useMetricsStore.getState().views[TEAM]).toBeUndefined()
  expect(useMetricsStore.getState().views['dev-moved']!.refresh.state).toBe('pending')
  h.push({ type: 'process-metrics-refresh-result', teamPath: TEAM, requestId, ok: true })
  expect(useMetricsStore.getState().views['dev-moved']!.refresh).toEqual({ requestId: null, state: 'idle', error: null })
})

test('I1: Refresh pending; the connection drops (the view closes) and returns → idle, and the re-open sends only its open frame', () => {
  clickRefresh()
  rerender({ connected: false })
  h.reconnect()
  rerender({ connected: true, connectionEpoch: 1 })
  expect(refreshes()).toHaveLength(1)
  expect(state()).toEqual(IDLE)
  expect(alerts()).toEqual([])
  expect(sent.filter(next => next.type === 'process-metrics-open')).toHaveLength(2)
})
