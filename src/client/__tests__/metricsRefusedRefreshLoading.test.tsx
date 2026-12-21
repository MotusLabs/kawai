// W4-metrics-loading (docs/architecture/metrics.md, "Metrics Refresh wait"):
// a Metrics view's shared `loading` is true exactly while its newest request
// owes an answer — its snapshot, or the refusal of the very Refresh that made
// it (I1). The server sends no snapshot with a refusal, so before this change
// a refused Refresh left the header on "Loading…" and ToolDrill disabled
// until some later snapshot arrived.
// MetricsView is mounted for real, as teamPendingMetricsRefresh.test.tsx
// mounts it; every server frame goes through the real protocol router
// (`createMessageRouter`, hazard M1), and a team-key merge runs through the
// real migration entry (`rekeyTeamViews`) over a second mounted view whose
// Refresh a real click began. The rows are data (`ROWS`): what the human and
// the server do, each step followed by a checkpoint, and one literal-titled
// test plays each row through the same driver. A checkpoint reads what must
// agree: the store's `loading`, the header ("Loading…" or the shown
// snapshot's "Computed …"), ToolDrill's button (held while loading), and the
// Refresh entry, which reads no shared flag (D10): its label and its inline
// refusal. Request ids and windows are read from the frames on the wire.
// The drill rows (a review finding on the first result) add what ToolDrill
// shows once such a refusal follows a window or slice switch: the display
// still holds the earlier snapshot, so the drill asks for its window and
// slice, a page naming the newer request is dropped, and the newer request's
// snapshot clears the drill's entries.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { ClientMessage, SendClientMessage, ServerMessage } from '@shared/types'
import type { ToolDrillPage } from '@shared/metricsMessages'
import { unknownTeamError } from '@shared/team'
import type { MetricWindow, ToolStreakEntry } from '@shared/processMetrics'
import MetricsView from '../components/team/metrics/MetricsView'
import { rekeyTeamViewsForTests } from '../stores/teamViewMigration'
import { type MetricsRequest, useMetricsStore } from '../stores/metricsStore'
import { useTeamWorkspaceStore } from '../stores/teamWorkspaceStore'
import { clearTeamKeyAliases } from '../utils/teamKeyAliases'
import { snapshotFrame } from './support/pendingMetricsSnapshot'
import { TEAM, buttonState, createRouterHarness, textOf } from './support/teamCommandHarness'

/** The server's answer to a keyed refresh, as its wire shape: one of the two `process-metrics-refresh-result` variants after the id. */
type Result = { ok: true } | { ok: false; error: string; superseded?: true }
/** Whose refresh a result answers: this view's first or second click, the wait a team-key move brought, or an id nobody waits for. */
type Refresh = 'first' | 'second' | 'moved' | 'foreign'
/** What ToolDrill's section shows: the streak rows it lists, and whether its button is back, a page is owed, or a page is open. */
type Drill =
  | { state: 'button'; factIds: number[]; total: string }
  | { state: 'asking'; factIds: number[] }
  | { state: 'page'; factIds: number[]; total: string }
/** What the store holds and the human sees at a checkpoint. */
interface Check {
  loading: boolean
  refresh: 'pending' | 'idle' | 'refused'
  /** The refusal shown beside Refresh, if any. */
  alert: string | null
  /** The window the period line names: the snapshot on display, which can be an earlier request's. */
  period?: MetricWindow
  /** ToolDrill's own state; absent while the row left it alone. */
  drill?: Drill
}
type Step =
  /** The human clicks Refresh. */
  | { step: 'refresh' }
  /** The human switches the window: the view closes and reopens, a newer request. */
  | { step: 'window'; to: MetricWindow }
  /** The human switches the slice: the view closes and reopens, a newer request. */
  | { step: 'slice'; to: 'group' | 'profile' }
  /** The server sends the newest request its snapshot, or a late one for the request before it. */
  | { step: 'snapshot'; of: 'newest' | 'earlier' }
  /** The server answers a keyed refresh. */
  | { step: 'result'; refresh: Refresh; outcome: Result }
  /** A team-key move brings another view's pending refresh onto this view. */
  | { step: 'merge' }
  /** The human asks ToolDrill for all abandoned streaks. */
  | { step: 'use drill' }
  /** The server answers a drill request with a page: one for the snapshot on display, or one naming the newest request. */
  | { step: 'page'; of: 'shown' | 'newest' }
type Item = Step | { check: Check }

const click: Item = { step: 'refresh' }
const switchWindow = (to: MetricWindow): Item => ({ step: 'window', to })
const switchSlice = (to: 'group' | 'profile'): Item => ({ step: 'slice', to })
/** The server sends the newest request its snapshot. */
const snapshot: Item = { step: 'snapshot', of: 'newest' }
/** A snapshot for the request before the newest one arrives late. */
const earlier: Item = { step: 'snapshot', of: 'earlier' }
const result = (refresh: Refresh, outcome: Result): Item => ({ step: 'result', refresh, outcome })
const merge: Item = { step: 'merge' }
const useDrill: Item = { step: 'use drill' }
const page = (of: 'shown' | 'newest'): Item => ({ step: 'page', of })
const sees = (loading: boolean, refresh: Check['refresh'], alert: string | null = null, display: Pick<Check, 'period' | 'drill'> = {}): Item =>
  ({ check: { loading, refresh, alert, ...display } })

const OK: Result = { ok: true }
const refused = (error: string): Result => ({ ok: false, error })
/** The server's own texts (`metricsConnections.ts`): an unknown team, a failed computation, and a newer request superseding. */
const UNKNOWN_TEAM = unknownTeamError('/nowhere')
const LOCKED = 'database is locked'
const SUPERSEDED: Result = { ok: false, error: 'Superseded by a newer metrics request', superseded: true }
/** The other team key's refresh was refused; the reason is that view's, not this one's. */
const MOVED_REFUSAL = 'The refresh sent under the other team key was refused.'

/**
 * The contract's rows (A1-A3, I1). Every checkpoint reads `loading`, the
 * header, ToolDrill and the Refresh entry; `snapshot` answers the newest
 * request, and `result` answers the refresh it names. The change shows in
 * the rows that end on the refusal of the Refresh behind the view's newest
 * request (A1, and the kept view's own wait in A3): a refusal sends no
 * snapshot, so before it they left `loading` on. Every other row holds at
 * the base too.
 */
const ROWS: Record<string, Item[]> = {
  // A1: the refusal of the Refresh that made the newest request is that request's answer.
  A1: [click, sees(true, 'pending'), result('first', refused(UNKNOWN_TEAM)), sees(false, 'refused', UNKNOWN_TEAM), useDrill],
  // A2: `loading` stays as at the base. A success never ends it: its snapshot does.
  success: [click, sees(true, 'pending'), snapshot, sees(false, 'pending'), result('first', OK), sees(false, 'idle')],
  'success before its snapshot': [click, sees(true, 'pending'), result('first', OK), sees(true, 'idle'), snapshot, sees(false, 'idle')],
  superseded: [click, switchWindow('1d'), sees(true, 'pending'), result('first', SUPERSEDED), sees(true, 'idle'), snapshot, sees(false, 'idle')],
  'a foreign id': [
    click, sees(true, 'pending'), result('foreign', OK), sees(true, 'pending'), result('foreign', refused(LOCKED)), sees(true, 'pending'),
    result('foreign', SUPERSEDED), sees(true, 'pending'), snapshot, sees(false, 'pending'), result('first', OK), sees(false, 'idle'),
  ],
  'a settled id': [
    click, snapshot, sees(false, 'pending'), result('first', OK), sees(false, 'idle'), result('first', refused(LOCKED)), sees(false, 'idle'),
    switchWindow('1d'), sees(true, 'idle'), result('first', refused(LOCKED)), sees(true, 'idle'), result('first', OK), sees(true, 'idle'),
    snapshot, sees(false, 'idle'),
  ],
  // A refusal of a Refresh that a later request followed still shows inline, as at the base, and the later
  // request's snapshot is still owed. Another Refresh can follow only once the first settled: a second
  // activation while one waits sends nothing (I1).
  'refused after a window change': [
    click, switchWindow('1d'), sees(true, 'pending'), result('first', refused(LOCKED)), sees(true, 'refused', LOCKED), snapshot, sees(false, 'refused', LOCKED),
  ],
  'refused after a slice change': [
    click, switchSlice('group'), sees(true, 'pending'), result('first', refused(LOCKED)), sees(true, 'refused', LOCKED), snapshot, sees(false, 'refused', LOCKED),
  ],
  'an earlier refresh refused': [
    click, snapshot, sees(false, 'pending'), result('first', OK), sees(false, 'idle'), click, sees(true, 'pending'), result('first', refused(LOCKED)),
    sees(true, 'pending'), snapshot, sees(false, 'pending'), result('second', OK), sees(false, 'idle'),
  ],
  // I1: a snapshot for an older window or slice never clears it.
  'an older window snapshot': [click, switchWindow('1d'), sees(true, 'pending'), earlier, sees(true, 'pending'), snapshot, sees(false, 'pending')],
  'an older slice snapshot': [click, switchSlice('group'), sees(true, 'pending'), earlier, sees(true, 'pending'), snapshot, sees(false, 'pending')],
  // A3: a wait the move brought answers no request of the kept view; only the Refresh behind its own newest request ends `loading`.
  'merged beside an owed request': [
    click, merge, sees(true, 'pending'), result('moved', refused(MOVED_REFUSAL)), sees(true, 'pending'), snapshot, sees(false, 'pending'),
    result('first', OK), sees(false, 'refused', MOVED_REFUSAL),
  ],
  'merged beside a shown snapshot': [
    click, merge, snapshot, sees(false, 'pending'), result('moved', refused(MOVED_REFUSAL)), sees(false, 'pending'), result('first', OK),
    sees(false, 'refused', MOVED_REFUSAL),
  ],
  'own wait refused first': [click, merge, result('first', refused(LOCKED)), sees(false, 'pending'), result('moved', OK), sees(false, 'refused', LOCKED)],
  'merged wait leading': [
    click, snapshot, sees(false, 'pending'), result('first', OK), sees(false, 'idle'), switchWindow('1d'), sees(true, 'idle'), merge, sees(true, 'pending'),
    result('moved', refused(MOVED_REFUSAL)), sees(true, 'refused', MOVED_REFUSAL), snapshot, sees(false, 'refused', MOVED_REFUSAL),
  ],
}

/** The fact id of the streak each snapshot carries inline: `INLINE` for the first, one more for each later one. */
const INLINE = 2501
/** The fact id of the streak a drill page carries, unlike any snapshot's own. */
const PAGED = 9601
/**
 * The drill rows (a review finding on the first result), each behind one
 * switch. The switch opens a newer request; a Refresh clicks before its
 * snapshot, and that Refresh's refusal ends `loading` while the display
 * still shows the 7d snapshot. `asked` ends where ToolDrill, usable again
 * over it, asked for the shown window and slice, ignored a page naming the
 * newer request and shows the shown one's page. `replaced` goes on to the
 * newer request's snapshot, which clears the drill's entries, and to the
 * drill's next request, which names that snapshot (of window `next`).
 */
const drillRows = (change: Item, next: MetricWindow): Record<'asked' | 'replaced', Item[]> => {
  const over = (period: MetricWindow, drill: Drill, then?: Item): Item[] => [sees(false, 'refused', LOCKED, { period, drill }), ...(then ? [then] : [])]
  const asking: Drill = { state: 'asking', factIds: [] }
  const asked: Item[] = [
    change, sees(true, 'idle'), click, sees(true, 'pending'), result('first', refused(LOCKED)),
    ...over('7d', { state: 'button', factIds: [INLINE], total: 'Abandoned streaks: 1' }, useDrill),
    ...over('7d', asking, page('newest')), ...over('7d', asking, page('shown')),
    ...over('7d', { state: 'page', factIds: [PAGED], total: 'Abandoned streaks: 3' }),
  ]
  return {
    asked,
    replaced: [...asked, snapshot, ...over(next, { state: 'button', factIds: [INLINE + 1], total: 'Abandoned streaks: 1' }, useDrill)],
  }
}
const WINDOW = drillRows(switchWindow('1d'), '1d')
const SLICE = drillRows(switchSlice('group'), '7d')

/** The other team key: its view moves onto `TEAM` when the repository is discovered. */
const MOVED = 'dev-other'
const sent: ClientMessage[] = []
/** One stable sender for every render: MetricsView's open effect lists `sendMessage`, so a fresh function per render would re-open the view without end. */
const send: SendClientMessage = message => { sent.push(message) }
/** The windows the rendered radios asked the host for, oldest first. */
const asked: MetricWindow[] = []
let h: ReturnType<typeof createRouterHarness>
/** This view's renderer; the moved view mounts its own and is gone before the move. */
let renderer: TestRenderer.ReactTestRenderer | null

/** The Metrics tab's view as its host mounts it under `teamKey`, reading its store. */
function Host({ teamKey, window: chosen }: { teamKey: string; window: MetricWindow }) {
  const view = useMetricsStore(state => state.views[teamKey])
  return <MetricsView teamPath={teamKey} view={view} locationWindow={chosen} reportId={undefined} sendMessage={send} connected
    connectionEpoch={0} nameOf={sessionId => sessionId} onWindow={next => { asked.push(next) }} onOpenReport={() => {}}
    onOpenTask={() => {}} onOpenThread={() => {}} />
}
const mountAt = (teamKey: string): TestRenderer.ReactTestRenderer => {
  let created!: TestRenderer.ReactTestRenderer
  act(() => { created = TestRenderer.create(<Host teamKey={teamKey} window="7d" />) })
  return created
}
const rerender = (window: MetricWindow) => act(() => { renderer!.update(<Host teamKey={TEAM} window={window} />) })

type Open = Extract<ClientMessage, { type: 'process-metrics-open' }>
/** A keyed refresh frame, read as keyed: a frame without its `requestId` fails the row that reads it. */
type Keyed = Extract<ClientMessage, { type: 'process-metrics-refresh' }> & { requestId: string }
const opens = (): Open[] => sent.filter(next => next.type === 'process-metrics-open') as Open[]
/** The keyed refresh frames sent under `teamKey`, oldest first. */
const refreshes = (teamKey = TEAM): Keyed[] => sent.filter(next => next.type === 'process-metrics-refresh' && next.teamPath === teamKey) as Keyed[]
/** The window and slice a request frame names. */
const askedFor = (request: Open | Keyed): MetricsRequest => ({ window: request.window, slice: request.slice })

const at = (root: TestRenderer.ReactTestRenderer, id: string): ReactTestInstance =>
  root.root.findAll(node => node.props['data-testid'] === id && typeof node.type === 'string')[0]!
const byTestId = (id: string): ReactTestInstance => at(renderer!, id)
const refreshButton = () => byTestId('metrics-refresh')
/** Refresh reads its own entry alone (D10), never the shared `loading`. */
const PENDING = { label: 'Refreshing…', disabled: true, busy: true }
const IDLE = { label: 'Refresh', disabled: false, busy: false }
/** The alerts inside the Metrics controls (a refusal of Refresh shows here). */
const alerts = () => byTestId('metrics-controls').findAll(node => node.props.role === 'alert').map(textOf)
const header = () => textOf(byTestId('metrics-computed-at'))
/** Whether ToolDrill's own button is there: once the shown snapshot carries abandoned streaks and no page is open. */
const hasDrillButton = (): boolean => renderer!.root.findAll(node => node.type === 'button' && textOf(node) === 'Show all abandoned streaks').length > 0
/** ToolDrill's own button, "Show all abandoned streaks". */
const drillButton = () => renderer!.root.find(node => node.type === 'button' && textOf(node) === 'Show all abandoned streaks')!
/** What ToolDrill's section shows: the streak rows it lists, and whether its button is back, a page is owed, or a page is open. */
const drillShown = (): Drill => {
  const section = renderer!.root.find(node => node.type === 'section' && node.props['aria-label'] === 'Tool streak drill')
  const label = (node: ReactTestInstance): string => { const value = node.props['aria-label']; return typeof value === 'string' ? value : '' }
  const factIds = section.findAll(node => node.type === 'button' && label(node).startsWith('Open abandoned streak '))
    .map(node => Number(label(node).slice('Open abandoned streak '.length)))
  if (hasDrillButton()) return { state: 'button', factIds, total: textOf(at(renderer!, 'tool-drill-total')) }
  if (section.findAll(node => node.props.role === 'status').length > 0) return { state: 'asking', factIds }
  return { state: 'page', factIds, total: textOf(at(renderer!, 'tool-drill-total')) }
}
const view = () => useMetricsStore.getState().views[TEAM]!
/** A pending wait, as the Refresh entry holds it. */
const waiting = (requestId: string) => ({ requestId, state: 'pending' as const, error: null })

/** One abandoned streak, by its fact id: a snapshot's own entry and a page's are told apart by it. */
const streakAt = (factId: number): ToolStreakEntry => ({ factId, tool: 'Bash', length: 2, sessionId: '', turnId: 'turn-1', firstCallId: 'call-1',
  firstAt: '2026-12-18T09:00:00.000Z', closedAt: '2026-12-18T09:00:01.000Z' })
/** The `computedAt` of the snapshot the server computes at `minute`; each frame a test sends has its own. */
const stamp = (minute: number): string => `2026-12-19T10:${String(minute).padStart(2, '0')}:00.000Z`
/** The server's snapshot answering `request`: every metric empty but one abandoned streak, so the view renders ToolDrill. */
const frame = (request: MetricsRequest, minute: number): ServerMessage => {
  const message = snapshotFrame(TEAM, stamp(minute), { window: request.window })
  const metrics = { ...message.metrics, slice: request.slice, metrics: message.metrics.metrics.map(metric => metric.id === 'tool_abandoned_streaks'
    ? { ...metric, drill: { ...metric.drill, toolStreaks: { entries: [streakAt(INLINE + minute)], total: 1, longestRecovered: [] } } }
    : metric) }
  return { ...message, slice: request.slice, metrics }
}
/** The header's text for the snapshot computed at `minute`. */
const computed = (minute: number): string => `Computed ${new Date(stamp(minute)).toLocaleString()}`

beforeEach(() => {
  useMetricsStore.setState({ views: {}, revealedAdvice: {}, pinnedAdvice: {} })
  useTeamWorkspaceStore.setState({ views: {} })
  clearTeamKeyAliases()
  sent.length = 0; asked.length = 0; h = createRouterHarness(); renderer = null
  renderer = mountAt(TEAM)
  // The first open is answered: the view shows a snapshot, and ToolDrill's button is usable.
  h.push(frame({ window: '7d', slice: null }, 0))
  expect(header()).toBe(computed(0))
  expect(buttonState(drillButton()).disabled).toBe(false)
})
afterEach(() => {
  if (renderer) act(() => renderer!.unmount())
  clearTeamKeyAliases()
  useMetricsStore.setState({ views: {} })
})

/**
 * Play one row through the mounted view and the real router. `requests` are
 * the requests the view sent, oldest first, so a snapshot answers what the
 * server would answer; `own` are this view's refresh ids by click order.
 */
function play(row: Item[]): void {
  const requests: MetricsRequest[] = opens().map(askedFor)
  /** The snapshot on display, which ToolDrill follows: the newest request's once its snapshot arrived. */
  let displayed = requests.at(-1)!
  const own: string[] = []
  let moved: string | null = null
  /** The snapshot the view shows was computed at this minute; each frame sent takes the next. */
  let shown = 0
  let minute = 0
  for (const item of row) {
    if ('check' in item) {
      const { loading, refresh, alert, period, drill } = item.check
      // The store's flag, the header and ToolDrill agree; Refresh reads its own entry alone.
      expect(view().loading).toBe(loading)
      expect(header()).toBe(loading ? 'Loading…' : computed(shown))
      // ToolDrill's button, present while no page is open, is held while loading.
      if (drill === undefined || drill.state === 'button') {
        expect(hasDrillButton()).toBe(true)
        expect(buttonState(drillButton()).disabled).toBe(loading)
      }
      expect(buttonState(refreshButton())).toEqual(refresh === 'pending' ? PENDING : IDLE)
      expect(alerts()).toEqual(alert === null ? [] : [alert])
      // The period names the window of the snapshot on display; ToolDrill shows the rows its state names.
      if (period !== undefined) expect(textOf(byTestId('metrics-period'))).toMatch(new RegExp(`^${period} window `))
      if (drill !== undefined) expect(drillShown()).toEqual(drill)
      expect(h.transientErrors).toEqual([])
    } else if (item.step === 'refresh') {
      const before = refreshes().length
      act(() => { refreshButton().props.onClick() })
      // One click is one keyed frame, asking for the view's newest window and slice again.
      expect(refreshes()).toHaveLength(before + 1)
      own.push(refreshes().at(-1)!.requestId)
      requests.push(askedFor(refreshes().at(-1)!))
    } else if (item.step === 'window' || item.step === 'slice') {
      // The switch is a newer request: the view closes once and opens once more.
      if (item.step === 'window') {
        act(() => { byTestId(`metrics-window-${item.to}`).props.onClick() })
        rerender(asked.at(-1)!)
      } else act(() => { byTestId('metrics-slice').props.onChange({ target: { value: item.to } }) })
      expect(sent.slice(-2).map(next => next.type)).toEqual(['process-metrics-close', 'process-metrics-open'])
      requests.push(askedFor(opens().at(-1)!))
      expect(requests.at(-1)![item.step]).toEqual(item.step === 'window' ? item.to : { kind: item.to })
    } else if (item.step === 'snapshot') {
      // The newest request's snapshot is shown; a late one for the request before it is dropped.
      h.push(frame(item.of === 'newest' ? requests.at(-1)! : requests.at(-2)!, ++minute))
      if (item.of === 'newest') { shown = minute; displayed = requests.at(-1)! }
    } else if (item.step === 'result') {
      const requestId = item.refresh === 'moved' ? moved! : item.refresh === 'foreign' ? 'r-nobody' : own[item.refresh === 'first' ? 0 : 1]
      // A brought wait's result names the key its frame went under; the router takes it to the view's new key.
      h.push({ type: 'process-metrics-refresh-result', teamPath: item.refresh === 'moved' ? MOVED : TEAM, requestId, ...item.outcome })
    } else if (item.step === 'merge') {
      // Whether this view owes a Refresh of its own right now: read before the move, which brings one.
      const mine = view().refresh.state === 'pending' ? waiting(own.at(-1)!) : null
      // Another team key's view has a Refresh of its own waiting, begun by a click on its own mounted
      // view; its tab is left, and the wait outlives that (D10).
      const other = mountAt(MOVED)
      act(() => { at(other, 'metrics-refresh').props.onClick() })
      moved = refreshes(MOVED).at(-1)!.requestId
      act(() => { other.unmount() })
      // Discovery moves that view onto this one (the real migration entry): its wait joins this view's
      // beside its own, or takes the entry alone.
      act(() => { rekeyTeamViewsForTests(MOVED, TEAM) })
      expect(useMetricsStore.getState().views[MOVED]).toBeUndefined()
      expect(view().refresh).toEqual(mine === null ? waiting(moved) : { ...mine, also: [waiting(moved)] })
    } else if (item.step === 'page') {
      // The server answers a drill request, echoing its window and slice: the display's, or the newer request's.
      const { window, slice } = item.of === 'shown' ? displayed : requests.at(-1)!
      const answered: ToolDrillPage = { teamId: 'team', window, slice, pageSize: 50, total: 3, entries: [streakAt(PAGED)], nextCursor: null }
      h.push({ type: 'process-tool-drill-page', teamPath: TEAM, cursor: null, ...answered })
    } else {
      // ToolDrill is usable again: its button asks for the first page of the snapshot on display, whichever request made it.
      const before = sent.length
      expect(buttonState(drillButton()).disabled).toBe(false)
      act(() => { drillButton().props.onClick() })
      expect(sent.slice(before)).toEqual([{ type: 'process-tool-drill-page', teamPath: TEAM, ...displayed, pageSize: 50, cursor: null }])
    }
  }
}

// @covers: team-command-feedback › Metrics Refresh answers with its own result › A refused refresh shows inline
test('A1: Refresh is refused while its request is the newest → loading ends, the header shows the snapshot again, ToolDrill is usable, and the refusal shows inline', () => {
  play(ROWS.A1)
})
test('A1: Refresh is refused before any snapshot arrived → loading ends and the view says no metrics are loaded', () => {
  act(() => { renderer!.unmount() })
  useMetricsStore.setState({ views: {} })
  renderer = mountAt(TEAM)
  act(() => { refreshButton().props.onClick() })
  expect(header()).toBe('Loading…')
  expect(renderer!.root.findAll(node => node.props['data-testid'] === 'metrics-empty')).toHaveLength(0)
  h.push({ type: 'process-metrics-refresh-result', teamPath: TEAM, requestId: refreshes().at(-1)!.requestId, ok: false, error: UNKNOWN_TEAM })
  expect(view().loading).toBe(false)
  expect(header()).toBe('')
  expect(textOf(byTestId('metrics-empty'))).toBe('No metrics loaded.')
  expect(buttonState(refreshButton())).toEqual(IDLE)
  expect(alerts()).toEqual([UNKNOWN_TEAM])
})
test('A2: Refresh succeeds after its snapshot → loading stays ended and the result leaves it ended', () => {
  play(ROWS.success)
})
test('A2: Refresh succeeds before its snapshot → loading stays until the snapshot', () => {
  play(ROWS['success before its snapshot'])
})
// @covers: team-command-feedback › Metrics Refresh answers with its own result › A superseded refresh releases quietly
test('A2: Refresh is superseded after a window change → loading stays until the newer request snapshot, and Refresh is enabled with no refusal', () => {
  play(ROWS.superseded)
})
test('A2: results for a foreign id arrive, a success, a refusal and a superseded one → loading stays until the snapshot', () => {
  play(ROWS['a foreign id'])
})
test('A2: results for a settled id arrive → loading stays as it is', () => {
  play(ROWS['a settled id'])
})
test('A2: Refresh is refused after a window change → loading stays until the newer request snapshot, and the refusal shows inline', () => {
  play(ROWS['refused after a window change'])
})
test('A2: Refresh is refused after a slice change → loading stays until the newer request snapshot, and the refusal shows inline', () => {
  play(ROWS['refused after a slice change'])
})
test('A1: Refresh is refused after a window change, before the newer snapshot → ToolDrill asks for the shown 7d, a 1d page is ignored, and the 7d page shows', () => {
  play(WINDOW.asked)
})
test('A1: Refresh is refused after a slice change, before the newer snapshot → ToolDrill asks for the shown slice, a page for the requested slice is ignored', () => {
  play(SLICE.asked)
})
test('A1: the newer window snapshot arrives over an open drill page → the entries clear, and the next request is 1d', () => {
  play(WINDOW.replaced)
})
test('A1: the newer slice snapshot arrives over an open drill page → the entries clear, and the next request names the slice', () => {
  play(SLICE.replaced)
})
test('A2: a refusal for an earlier Refresh arrives while a later one waits → loading stays until the later request snapshot', () => {
  play(ROWS['an earlier refresh refused'])
})
test('I1: a snapshot for an older window arrives late → loading stays until the newest request snapshot', () => {
  play(ROWS['an older window snapshot'])
})
test('I1: a snapshot for an older slice arrives late → loading stays until the newest request snapshot', () => {
  play(ROWS['an older slice snapshot'])
})
test('A3: after a team-key merge, the brought wait is refused while the kept view owes a request → loading stays', () => {
  play(ROWS['merged beside an owed request'])
})
test('A3: after a team-key merge, the brought wait is refused while the kept view shows its snapshot → loading stays ended', () => {
  play(ROWS['merged beside a shown snapshot'])
})
test('A3: after a team-key merge, the own wait of the kept view is refused while the brought one still waits → loading ends', () => {
  play(ROWS['own wait refused first'])
})
test('A3: a brought wait leads the entry and is refused while the kept view owes a request → loading stays', () => {
  play(ROWS['merged wait leading'])
})
